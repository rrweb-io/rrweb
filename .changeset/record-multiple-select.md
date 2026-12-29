---
"rrweb": patch
"rrdom": patch
"@rrweb/record": patch
"@rrweb/replay": patch
---

Record and replay individual option selections and deselections in `<select multiple>` controls. Upgrade the replayer first, as older replayers don't show selections made in new recordings of these controls.

Masked selects omit option inputs and `selected` attribute changes, because the option ID would reveal the selection. They are still recorded if `maskInputFn` leaves all values of the select unchanged.
