---
"rrweb-player": patch
"rrweb-snapshot": patch
"rrweb": patch
"@rrweb/types": patch
"@rrweb/record": patch
"@rrweb/replay": patch
---

Add a `privacy` recorder option. Setting `privacy: {}` enables strong input masking for supported fields, replacing nonempty values with a fixed-length mask that hides the number of characters entered. Set `privacy.masking` to `'per-character'` for one mask character per character entered, or `false` to disable input masking.

Record `FocusInteraction` events when fields gain or lose focus. Replay uses these events to animate a typing indicator while a masked field has focus.

Use the current field value in full snapshots when a password field or textarea has been cleared.
