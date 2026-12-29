# User Action Recorder

rrweb records typed text and clicks, but not everything needed to repeat them. This plugin records the rest, so that a recording can be turned into an end-to-end test:

- `keydown`: the keys that leave no input event, such as Enter, Tab, Escape, arrow and function keys, and shortcuts such as Control+A
- `click`: whether a click came from a pointer, the keyboard or a script, and which modifier keys were held
- `submit`: whether a form was submitted, handled by the page, or stopped by the browser's validation, and which fields failed

## Enable User Action Recording

```js
import { record } from '@rrweb/record';
import { getRecordUserActionPlugin } from '@rrweb/rrweb-plugin-user-action-record';

record({
  emit: function emit(event) {
    events.push(event);
  },
  plugins: [getRecordUserActionPlugin()],
});
```

Each action is emitted as a plugin event:

```js
{
  type: EventType.Plugin,
  data: {
    plugin: 'rrweb/user-action@1',
    payload: {
      type: 'submit',
      id: 42, // node id of the form
      submitter: 57, // node id of the button
      outcome: 'invalid',
      invalid: [{ id: 48, reasons: ['valueMissing'] }],
    },
  },
  timestamp: 1700000000000,
}
```

## Payloads

Every payload has a `type` and the `id` of a node.

| type      | node            | other fields                                                                                                           |
| --------- | --------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `keydown` | focused element | `key`, `code`, `repeat`, `altKey`, `ctrlKey`, `metaKey`, `shiftKey`                                                    |
| `click`   | clicked element | `by` (`pointer`, `keyboard` or `script`), `altKey`, `ctrlKey`, `metaKey`, `shiftKey`                                   |
| `submit`  | form            | `submitter` (if known), `outcome` (`submitted`, `prevented` or `invalid`), `invalid` (the fields that failed, and why) |

One action can lead to several events. Pressing Enter in a form is recorded as a `keydown`, then a `click` by `keyboard` on its submit button, then a `submit`. A test only needs to repeat the key press.

A `click` by `keyboard` without a `keydown` before it was made with assistive technology.

The space bar is recorded only on controls, where it types nothing: links, buttons, checkboxes, radio buttons and elements with an interactive role such as `button`, `option` or `menuitem`. It is not recorded in text fields, on grid cells, on the page itself or on custom elements without an open shadow root, since it could be typed text there.

`prevented` means the page called `preventDefault()`. Pages that send forms themselves do this, so it does not mean the submission failed.

A `submit` is recorded after the page's own handlers have run. If they remove the form, look its id up in the page as it was before that.

## Options

| key             | default | description                                                                                                                                                                    |
| --------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| recordPrintable | false   | Also record keys that type a character. They are left out of masked fields, password fields and editable text, and only recorded on form fields, controls and the page itself. |

The plugin also takes the recorder's `blockClass`, `blockSelector`, `ignoreClass`, `ignoreSelector`, `maskAllInputs` and `maskInputOptions` [options](../../guide.md#privacy), with the same defaults. If you changed them for `record`, give the plugin the same values.

## Privacy

Clicks and submissions contain node ids and fixed words, never text or values from the page. The reasons a field failed are recorded for masked fields too, but not for custom elements, where the list is empty.

Nothing is recorded on blocked elements. On elements the recorder ignores, no keys are recorded, and they are not listed in `invalid`, which can leave that list empty.

## Limits

- Modifier keys pressed on their own, dead keys and key presses during IME composition are not recorded.
- On grid cells, custom elements without an open shadow root, and other elements that take focus but are not a field or control, only keys that type nothing are recorded. Text could be typed there, also in a password field that a closed shadow root hides.
- Forms inside a shadow root are not recorded, since their submit events do not leave it. Clicks and keys inside an open shadow root are.
- When validation stops a submission that no submit button started, nothing is recorded. This covers `form.requestSubmit()`, also in the click handler of a button that cancels its click, and Enter in a form without a submit button.
- `form.submit()` fires no event, so it is not recorded.
- Clicks and submissions on elements added in the same task are not recorded, since they have no node id yet. Only scripts act that fast.
- With `recordCrossOriginIframes`, ids from a cross-origin iframe are its own and do not match the merged recording.
