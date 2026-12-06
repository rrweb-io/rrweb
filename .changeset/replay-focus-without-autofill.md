---
"rrweb": patch
"@rrweb/replay": patch
---

Keep the viewer's autofill out of replayed fields. With Chrome's accessibility support on, a recorded focus opened the viewer's saved addresses; the field is now read-only during the focus call unless a recorded style hides read-only fields. Unless interaction is enabled, typing, deleting and Enter in a recorded field, and Up or Down in an input, do nothing.
