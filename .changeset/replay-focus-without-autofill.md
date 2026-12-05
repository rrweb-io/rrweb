---
"rrweb": patch
"@rrweb/replay": patch
---

Keep the viewer's autofill out of replayed fields. A recorded focus makes the field read-only for the call, so Chrome with a screen reader on offers no saved addresses, and unless interaction is enabled, keys that would edit a recorded field do nothing.
