---
"rrweb": patch
"rrdom": patch
"@rrweb/record": patch
"@rrweb/replay": patch
---

Record and replay individual option selections and deselections in `<select multiple>` controls. Masked multiple selects omit option inputs because the option ID would reveal the selection.

Update the replayer before deploying the recorder. Older replayers can overwrite option values with empty strings when they encounter these events.
