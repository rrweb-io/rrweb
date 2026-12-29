import type { IMirror, RecordPlugin } from '@rrweb/types';
import type { recordOptions } from 'rrweb';

export type UserActionRecordOptions = {
  /**
   * Also record keys that type a character. That text already reaches the
   * recording through input events; here it is left out of masked fields and
   * editable text, and always of password fields.
   */
  recordPrintable: boolean;
} & Pick<
  // the recorder's options of the same name: give the plugin the same values
  recordOptions<unknown>,
  | 'blockClass'
  | 'blockSelector'
  | 'ignoreClass'
  | 'ignoreSelector'
  | 'maskAllInputs'
  | 'maskInputOptions'
>;

type Modifiers = Pick<
  KeyboardEvent,
  'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'
>;

export type KeydownPayload = Modifiers & {
  type: 'keydown';
  // -1 when the target is not in the mirror
  id: number;
  key: string;
  code: string;
  repeat: boolean;
};

export type ClickPayload = Modifiers & {
  type: 'click';
  id: number;
  /**
   * `keyboard` includes assistive technology, and the click a browser makes on
   * the submit button when Enter is pressed in a field. `script` is a click the
   * page made itself.
   */
  by: 'pointer' | 'keyboard' | 'script';
};

export type InvalidReason = Exclude<keyof ValidityState, 'valid'>;

export type SubmitPayload = {
  type: 'submit';
  /** The form's node id. */
  id: number;
  /** Absent when no button was used, or the recording leaves the button out. */
  submitter?: number;
  /**
   * - `submitted`: the browser went ahead with the submission.
   * - `prevented`: the page called `preventDefault()`, as pages that send the
   *   form themselves do.
   * - `invalid`: the browser's validation stopped it; there was no submit event.
   */
  outcome: 'submitted' | 'prevented' | 'invalid';
  /** The fields that failed validation, except those the recorder skips. */
  invalid: { id: number; reasons: InvalidReason[] }[];
};

export type UserActionPayload = KeydownPayload | ClickPayload | SubmitPayload;

export const PLUGIN_NAME = 'rrweb/user-action@1';

const defaultOptions: UserActionRecordOptions = {
  recordPrintable: false,
};

type KeyKind = 'skipped' | 'text' | 'command';

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

type SubmitAttempt = Pick<SubmitPayload, 'id' | 'submitter' | 'invalid'> & {
  /** The submit event, or the button click while there is none. */
  event: Event;
  /** Whether a field failed validation, also when that field is not listed. */
  failed: boolean;
};

const SKIPPED_KEYS = [
  ...['Control', 'Alt', 'AltGraph', 'Shift', 'Meta'],
  // part of typing a character: `code` would tell which
  ...['Dead', 'Process', 'Unidentified'],
];
const INPUT_TAGS = ['INPUT', 'TEXTAREA', 'SELECT'];
// Controls that take keys as commands. Grids are not: keys can type in a cell.
const CONTROLS = [
  ...['a', 'body', 'button', 'summary'],
  ...['button', 'checkbox', 'image', 'radio', 'reset', 'submit'].map(
    (type) => `input[type=${type}]`,
  ),
  ...[
    ...['button', 'checkbox', 'link', 'radio', 'slider', 'switch', 'tab'],
    ...['listbox', 'option', 'radiogroup', 'tablist', 'tree', 'treeitem'],
    ...['menu', 'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio'],
  ].map((role) => `:not(input, select, textarea)[role=${role}]`),
].join();

function getKeyKind(event: KeyboardEvent): KeyKind {
  if (SKIPPED_KEYS.includes(event.key)) return 'skipped';
  // some layouts type several characters with one key
  if (/^[A-Z][A-Za-z0-9]+$/.test(event.key)) return 'command';
  // AltGr, and Option on macOS, compose characters; Alt alone is not a shortcut
  const shortcut =
    (event.ctrlKey || event.metaKey) && !event.getModifierState('AltGraph');
  return shortcut ? 'command' : 'text';
}

function getModifiers({
  altKey,
  ctrlKey,
  metaKey,
  shiftKey,
}: Modifiers): Modifiers {
  return { altKey, ctrlKey, metaKey, shiftKey };
}

function getEventTarget(event: Event): Element | null {
  // events from a shadow root reach the document retargeted to its host
  const target = (event.composedPath()[0] || event.target) as Node | null;
  // not instanceof: the target may belong to an iframe's realm
  return target && target.nodeType === 1 ? (target as Element) : null;
}

// rrweb sets data-rr-is-password when a password input's type is changed
function getInputType(target: Element): string {
  return target.hasAttribute('data-rr-is-password')
    ? 'password'
    : String((target as HTMLInputElement).type || '').toLowerCase();
}

function getInvalidReasons({ validity }: Field): InvalidReason[] {
  const reasons: InvalidReason[] = [];
  for (const key in validity) {
    const reason = key as keyof ValidityState;
    if (reason !== 'valid' && validity[reason]) reasons.push(reason);
  }
  return reasons;
}

function hasClass(el: Element, name: string | RegExp): boolean {
  return typeof name === 'string'
    ? el.classList.contains(name)
    : Array.from(el.classList).some((className) => name.test(className));
}

export const getRecordUserActionPlugin: (
  options?: Partial<UserActionRecordOptions>,
) => RecordPlugin<UserActionRecordOptions> = (options) => {
  const _options = Object.assign({}, defaultOptions, options);
  let mirror: IMirror<Node> | undefined;

  return {
    name: PLUGIN_NAME,
    options: _options,
    getMirror(mirrors) {
      mirror = mirrors.nodeMirror;
    },
    observer(
      emit,
      win,
      {
        recordPrintable,
        blockClass = 'rr-block',
        blockSelector,
        ignoreClass = 'rr-ignore',
        ignoreSelector,
        maskAllInputs,
        maskInputOptions = { password: true },
      },
    ) {
      const doc = win.document;
      const cb = (payload: UserActionPayload) => emit(payload);
      const attempts = new Map<HTMLFormElement, SubmitAttempt>();
      let labelled: { control: Element; by: ClickPayload['by'] } | undefined;

      const isBlocked = (target: Element): boolean => {
        let el: Element | null = target;
        while (el) {
          if (
            hasClass(el, blockClass) ||
            (blockSelector && el.matches(blockSelector))
          )
            return true;
          // a blocked host hides its shadow root too
          el = el.parentElement || (el.getRootNode() as ShadowRoot).host;
        }
        return false;
      };
      // the recorder's input observer skips the same fields
      const isIgnored = (target: Element): boolean =>
        hasClass(target, ignoreClass) ||
        Boolean(ignoreSelector && target.matches(ignoreSelector));
      const isControl = (target: Element): boolean =>
        target.matches(CONTROLS) &&
        !(target as HTMLElement).isContentEditable &&
        // a custom element can hide a password field in a closed shadow root
        (!target.tagName.includes('-') || Boolean(target.shadowRoot));
      const isMasked = (target: Element): boolean => {
        const type = getInputType(target);
        if (type === 'password') return true;
        if (!INPUT_TAGS.includes(target.tagName)) return !isControl(target);
        if (maskAllInputs) return true;
        const masked = maskInputOptions as Record<string, boolean | undefined>;
        return Boolean(masked[target.tagName.toLowerCase()] || masked[type]);
      };
      /** Undefined for anything the recording leaves out. */
      const getRecordedId = (target: Element): number | undefined => {
        const id = mirror ? mirror.getId(target) : -1;
        return id === -1 || isBlocked(target) ? undefined : id;
      };

      const shouldRecordKey = (
        event: KeyboardEvent,
        target: Element | null,
      ): boolean => {
        if (target && (isBlocked(target) || isIgnored(target))) return false;
        switch (getKeyKind(event)) {
          case 'skipped':
            return false;
          case 'command':
            return true;
          case 'text':
            if (!target) return false;
            // the space bar presses a control; on the body, an app may take text
            if (event.key === ' ' && isControl(target) && target !== doc.body)
              return true;
            return recordPrintable && !isMasked(target);
        }
      };

      const onKeydown = (event: KeyboardEvent) => {
        // 229: the browser is composing, also when it does not say so
        if (event.isComposing || event.keyCode === 229) return;
        const target = getEventTarget(event);
        if (!shouldRecordKey(event, target)) return;
        cb({
          type: 'keydown',
          id: target && mirror ? mirror.getId(target) : -1,
          key: event.key,
          code: event.code,
          ...getModifiers(event),
          repeat: event.repeat,
        });
      };

      const flushAttempts = () => {
        for (const { event, failed, ...attempt } of attempts.values()) {
          if (event.type === 'submit') {
            const outcome = event.defaultPrevented ? 'prevented' : 'submitted';
            cb({ type: 'submit', ...attempt, outcome });
          } else if (failed && !event.defaultPrevented) {
            cb({ type: 'submit', ...attempt, outcome: 'invalid' });
          }
          // otherwise the page cancelled the click, so nothing was attempted
        }
        attempts.clear();
      };

      /**
       * A button click, the validation it triggers and the submit event all
       * happen in one task. Collect them, and report once every handler has run.
       */
      const collect = (
        event: Event,
        form: HTMLFormElement,
        button: Element | null,
      ) => {
        const existing = attempts.get(form);
        if (existing) {
          if (event.type === 'submit') existing.event = event;
          return;
        }
        const id = getRecordedId(form);
        if (id === undefined) return;
        const submitter = button ? getRecordedId(button) : undefined;
        if (!attempts.size) win.setTimeout(flushAttempts, 0);
        attempts.set(form, {
          id,
          ...(submitter !== undefined && { submitter }),
          invalid: [],
          event,
          failed: false,
        });
      };

      /**
       * After a click on a label the browser clicks its control, in the same
       * task. That second click has no `detail`, like one from the keyboard.
       */
      const getClickSource = (
        event: MouseEvent,
        target: Element,
      ): ClickPayload['by'] => {
        if (!event.isTrusted) return 'script';
        if (event.detail > 0) return 'pointer';
        return labelled?.control === target ? labelled.by : 'keyboard';
      };

      const onClick = (event: MouseEvent) => {
        const target = getEventTarget(event);
        if (!target) return;
        const path = event.composedPath();
        const by = getClickSource(event, target);
        const label = path.find(
          (node) => (node as Element).tagName === 'LABEL',
        ) as HTMLLabelElement | undefined;
        if (label?.control) {
          labelled = { control: label.control, by };
          win.setTimeout(() => (labelled = undefined), 0);
        }
        const button = (path as HTMLButtonElement[]).find(
          ({ form, type }) => form && ['submit', 'image'].includes(type),
        );
        if (button) collect(event, button.form!, button);

        const id = getRecordedId(target);
        if (id === undefined) return;
        cb({ type: 'click', id, by, ...getModifiers(event) });
      };

      const onInvalid = (event: Event) => {
        const field = event.target as Field;
        // pages also validate as the user types; only a submit attempt counts
        // custom elements need not expose their form
        const form = field.form || field.closest('form');
        const attempt = form && attempts.get(form);
        if (!attempt) return;
        attempt.failed = true;
        const id = getRecordedId(field);
        if (id === undefined || isIgnored(field)) return;
        if (attempt.invalid.some((known) => known.id === id)) return;
        attempt.invalid.push({ id, reasons: getInvalidReasons(field) });
      };

      const onSubmit = (event: SubmitEvent) =>
        collect(event, event.target as HTMLFormElement, event.submitter);

      const listeners: [EventTarget, string, (event: never) => void][] = [
        [doc, 'keydown', onKeydown],
        [doc, 'click', onClick],
        [doc, 'invalid', onInvalid],
        [doc, 'submit', onSubmit],
        // a submission can leave the page before the timer fires
        [win, 'pagehide', flushAttempts],
      ];
      const listenerOptions = { capture: true, passive: true };
      for (const [target, type, listener] of listeners)
        target.addEventListener(
          type,
          listener as EventListener,
          listenerOptions,
        );

      return () => {
        for (const [target, type, listener] of listeners)
          target.removeEventListener(
            type,
            listener as EventListener,
            listenerOptions,
          );
        attempts.clear();
      };
    },
  };
};
