import { record } from 'rrweb';
import {
  getRecordUserActionPlugin,
  type UserActionRecordOptions,
} from '../../src/index';

for (const id of ['#host', '#blocked-host'])
  document.querySelector(id)!.attachShadow({ mode: 'open' }).innerHTML =
    '<button>Shadow</button><input type="password" /><input />';

document.querySelector('#open-control')!.attachShadow({ mode: 'open' });
for (const id of ['#closed-host', '#closed-control'])
  document.querySelector(id)!.attachShadow({
    mode: 'closed',
    delegatesFocus: true,
  }).innerHTML = '<input type="password" />';

customElements.define(
  'x-field',
  class extends HTMLElement {
    static formAssociated = true;
    constructor() {
      super();
      this.tabIndex = 0;
      this.attachInternals().setValidity({ valueMissing: true }, 'Required');
    }
  },
);

(window as any).mirror = record.mirror;
(window as any).startRecording = (
  options?: Partial<UserActionRecordOptions>,
) => {
  (window as any).stopRecording = record({
    ...options,
    emit: (event) => {
      // kept in Node, so that events survive the page being left
      (window as any).onEvent(event);
    },
    plugins: [getRecordUserActionPlugin(options)],
  });
};
