/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Mirror, snapshot } from 'rrweb-snapshot';
import MutationBuffer from '../../src/record/mutation';
import type { MutationBufferParam } from '../../src/types';

function createBuffer(
  doc: Document,
  mirror: Mirror,
  mutationCb: (p: unknown) => void = () => undefined,
): MutationBuffer {
  const buffer = new MutationBuffer();
  const noopManager = {
    hasShadowRoots: false,
    addShadowRoot: vi.fn(),
    removeShadowRootsIn: vi.fn(),
    reset: vi.fn(),
  };
  buffer.init({
    mutationCb: mutationCb as never,
    blockClass: 'rr-block',
    blockSelector: null,
    unblockSelector: null,
    maskAllText: false,
    maskTextClass: 'rr-mask',
    unmaskTextClass: null,
    maskTextSelector: null,
    unmaskTextSelector: null,
    inlineStylesheet: true,
    maskInputOptions: {},
    maskAttributeFn: undefined,
    maskTextFn: undefined,
    maskInputFn: undefined,
    keepIframeSrcFn: () => false,
    recordCanvas: false,
    inlineImages: false,
    slimDOMOptions: {},
    dataURLOptions: {},
    doc,
    mirror,
    iframeManager: {
      addIframe: vi.fn(),
      attachIframe: vi.fn(),
    },
    stylesheetManager: {
      trackLinkElement: vi.fn(),
      attachLinkElement: vi.fn(),
    },
    shadowDomManager: noopManager,
    canvasManager: {
      addWindow: vi.fn(),
      freeze: vi.fn(),
      unfreeze: vi.fn(),
      lock: vi.fn(),
      unlock: vi.fn(),
      reset: vi.fn(),
      addShadowRoot: vi.fn(),
      resetShadowRoots: vi.fn(),
    },
    processedNodeManager: {
      inOtherBuffer: () => false,
      add: () => undefined,
    },
    ignoreCSSAttributes: new Set<string>(),
  } as unknown as MutationBufferParam);
  return buffer;
}

function childListMutation(
  target: Node,
  added: Node[] = [],
  removed: Node[] = [],
): MutationRecord {
  return {
    type: 'childList',
    target,
    addedNodes: added as unknown as NodeList,
    removedNodes: removed as unknown as NodeList,
    previousSibling: null,
    nextSibling: null,
    attributeName: null,
    attributeNamespace: null,
    oldValue: null,
  } as unknown as MutationRecord;
}

/** Stencil-like dropdown: host + light-DOM slotted header + shadow tree w/ named slot. */
function createDropdown(doc: Document): {
  host: HTMLElement;
  header: HTMLElement;
  slot: HTMLSlotElement;
} {
  const host = doc.createElement('test-dropdown');
  const header = doc.createElement('span');
  header.setAttribute('slot', 'dropdown-head');
  header.textContent = 'Dropdown header';
  host.appendChild(header);
  const shadowRoot = host.attachShadow({ mode: 'open' });
  const slot = doc.createElement('slot');
  slot.setAttribute('name', 'dropdown-head');
  shadowRoot.appendChild(slot);
  return { host, header, slot };
}

describe('MutationBuffer child list removals', () => {
  it('checks shared ancestors once and removes siblings in order on unfreeze', () => {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = '<ul><li></li><li></li><li></li></ul>';
    const parent = doc.body.firstElementChild!;
    const children = Array.from(parent.children);
    const mirror = new Mirror();
    snapshot(doc, { mirror });
    const parentId = mirror.getId(parent);
    const bodyId = mirror.getId(doc.body);
    const ids = children.map((child) => mirror.getId(child));
    const mutationCb = vi.fn();
    const buffer = createBuffer(doc, mirror, mutationCb);
    const has = vi.spyOn(mirror, 'has');

    buffer.freeze();
    parent.replaceChildren();
    buffer.processMutations([childListMutation(parent, [], children)]);

    // Each walk up from the list checks whether the body is in the mirror.
    expect(has.mock.calls.filter(([id]) => id === bodyId)).toHaveLength(1);
    expect(mutationCb).not.toHaveBeenCalled();
    expect(ids.map((id) => mirror.getNode(id))).toEqual(children);

    buffer.unfreeze();
    expect(mutationCb).toHaveBeenCalledWith(
      expect.objectContaining({ removes: ids.map((id) => ({ parentId, id })) }),
    );
    for (const id of ids) expect(mirror.getNode(id)).toBeNull();
  });

  it.each(['throws', 're-enters emit'])(
    'processes each queued node once when mirror cleanup %s',
    (scenario) => {
      const doc = document.implementation.createHTMLDocument();
      doc.body.innerHTML = '<div></div><p></p><span></span>';
      const children = Array.from(doc.body.children);
      const mirror = new Mirror();
      snapshot(doc, { mirror });
      const buffer = createBuffer(doc, mirror);
      const remove = mirror.removeNodeFromMap.bind(mirror);
      const cleanup = vi
        .spyOn(mirror, 'removeNodeFromMap')
        .mockImplementationOnce(remove)
        .mockImplementationOnce((node) => {
          remove(node);
          if (scenario === 'throws') throw new Error('failed removal');
          buffer.emit();
        });

      doc.body.replaceChildren();
      const flush = () =>
        buffer.processMutations([childListMutation(doc.body, [], children)]);
      if (scenario === 'throws') {
        expect(flush).toThrow('failed removal');
        buffer.emit();
      } else {
        flush();
      }

      expect(cleanup.mock.calls.map(([node]) => node)).toEqual(children);
      for (const child of children)
        expect(mirror.getNode(mirror.getId(child))).toBeNull();
    },
  );
});

describe('MutationBuffer shadow DOM mirror cleanup (regression)', () => {
  let doc: Document;
  let mirror: Mirror;

  beforeEach(() => {
    doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = '';
    mirror = new Mirror();
    snapshot(doc, { mirror });
  });

  it('Test A: removes host with open shadow root from the mirror', () => {
    const buffer = createBuffer(doc, mirror);
    const { host, header, slot } = createDropdown(doc);
    doc.body.appendChild(host);
    buffer.processMutations([childListMutation(doc.body, [host])]);

    const hostId = mirror.getId(host);
    const headerId = mirror.getId(header);
    const slotId = mirror.getId(slot);
    expect(hostId).toBeGreaterThan(0);
    expect(headerId).toBeGreaterThan(0);
    expect(slotId).toBeGreaterThan(0);

    host.remove();
    buffer.processMutations([childListMutation(doc.body, [], [host])]);

    expect(mirror.getNode(hostId)).toBeNull();
    expect(mirror.getNode(headerId)).toBeNull();
    expect(mirror.getNode(slotId)).toBeNull();
  });

  it('Test B: named slot does not remain tracked after host removal', () => {
    const buffer = createBuffer(doc, mirror);
    const { host, slot } = createDropdown(doc);
    doc.body.appendChild(host);
    buffer.processMutations([childListMutation(doc.body, [host])]);
    const slotId = mirror.getId(slot);
    expect(slotId).toBeGreaterThan(0);

    host.remove();
    buffer.processMutations([childListMutation(doc.body, [], [host])]);

    expect(mirror.has(slotId)).toBe(false);
  });

  it('Test C: nested shadow roots are released recursively', () => {
    const buffer = createBuffer(doc, mirror);
    const { host } = createDropdown(doc);
    const nestedHost = doc.createElement('inner-box');
    const nestedShadow = nestedHost.attachShadow({ mode: 'open' });
    const nestedChild = doc.createElement('b');
    nestedChild.textContent = 'nested';
    nestedShadow.appendChild(nestedChild);
    host.shadowRoot!.appendChild(nestedHost);
    doc.body.appendChild(host);
    buffer.processMutations([childListMutation(doc.body, [host])]);

    const nestedHostId = mirror.getId(nestedHost);
    const nestedChildId = mirror.getId(nestedChild);
    expect(nestedHostId).toBeGreaterThan(0);
    expect(nestedChildId).toBeGreaterThan(0);

    host.remove();
    buffer.processMutations([childListMutation(doc.body, [], [host])]);

    expect(mirror.getNode(nestedHostId)).toBeNull();
    expect(mirror.getNode(nestedChildId)).toBeNull();
  });

  it('Test D: repeated create/remove cycles do not grow the mirror', () => {
    const buffer = createBuffer(doc, mirror);
    const baseline = mirror.getIds().length;
    for (let i = 0; i < 20; i++) {
      const { host } = createDropdown(doc);
      doc.body.appendChild(host);
      buffer.processMutations([childListMutation(doc.body, [host])]);
      host.remove();
      buffer.processMutations([childListMutation(doc.body, [], [host])]);
    }
    expect(mirror.getIds().length).toBe(baseline);
  });

  it('Test E: moving a host preserves its mirror entry', () => {
    const buffer = createBuffer(doc, mirror);
    const { host, slot } = createDropdown(doc);
    const other = doc.createElement('div');
    doc.body.appendChild(other);
    doc.body.appendChild(host);
    buffer.processMutations([
      childListMutation(doc.body, [other]),
      childListMutation(doc.body, [host]),
    ]);
    const hostId = mirror.getId(host);
    const slotId = mirror.getId(slot);

    // move host under `other`
    other.appendChild(host);
    buffer.processMutations([
      childListMutation(doc.body, [], [host]),
      childListMutation(other, [host]),
    ]);

    expect(mirror.getId(host)).toBe(hostId);
    expect(mirror.getNode(hostId)).toBe(host);
    expect(mirror.getNode(slotId)).toBe(slot);
  });

  it('Test F: removals queued while frozen are released after unfreeze', () => {
    const buffer = createBuffer(doc, mirror);
    const { host, slot } = createDropdown(doc);
    doc.body.appendChild(host);
    buffer.processMutations([childListMutation(doc.body, [host])]);
    const hostId = mirror.getId(host);
    const slotId = mirror.getId(slot);

    buffer.freeze();
    host.remove();
    buffer.processMutations([childListMutation(doc.body, [], [host])]);
    // frozen: mirror still holds the detached subtree (pending)
    expect(mirror.getNode(hostId)).toBe(host);

    buffer.unfreeze();
    expect(mirror.getNode(hostId)).toBeNull();
    expect(mirror.getNode(slotId)).toBeNull();
  });
});

describe('MutationBuffer style diff under a strict CSP', () => {
  it('detects removed style properties when setAttribute("style") is blocked', () => {
    const doc = document.implementation.createHTMLDocument();
    const mirror = new Mirror();
    const target = doc.createElement('div');
    // enough remaining declarations that the compact style diff is shorter than the
    // full attribute string, otherwise emit() falls back to the plain string
    target.style.cssText =
      'color: red; background-color: blue; border-top-color: green; display: none;';
    doc.body.appendChild(target);
    snapshot(doc, { mirror });

    const emitted: unknown[] = [];
    const buffer = createBuffer(doc, mirror, (payload) =>
      emitted.push(payload),
    );

    // emulate `style-src-attr 'none'`: the browser silently drops style attributes set via
    // setAttribute, while CSSOM (element.style) stays allowed
    const originalSetAttribute = Element.prototype.setAttribute;
    const spy = vi
      .spyOn(Element.prototype, 'setAttribute')
      .mockImplementation(function (
        this: Element,
        name: string,
        value: string,
      ) {
        if (name.toLowerCase() === 'style') return;
        originalSetAttribute.call(this, name, value);
      });
    try {
      const oldValue = target.getAttribute('style');
      target.style.removeProperty('display');
      buffer.processMutations([
        {
          type: 'attributes',
          target,
          addedNodes: [] as unknown as NodeList,
          removedNodes: [] as unknown as NodeList,
          previousSibling: null,
          nextSibling: null,
          attributeName: 'style',
          attributeNamespace: null,
          oldValue,
        } as unknown as MutationRecord,
      ]);
    } finally {
      spy.mockRestore();
    }

    expect(emitted).toHaveLength(1);
    const { attributes } = emitted[0] as {
      attributes: {
        id: number;
        attributes: { style: Record<string, unknown> };
      }[];
    };
    expect(attributes).toHaveLength(1);
    expect(attributes[0].id).toBe(mirror.getId(target));
    expect(attributes[0].attributes.style).toEqual({ display: false });
  });
});
