---
"rrweb": patch
"@rrweb/replay": patch
---

Stop Chrome from offering the viewer's saved addresses when the replay focuses a recorded field. With a screen reader on, Chrome treats that focus as a click, so the field is now read-only during the focus call. Unless interaction is enabled, typing in a recorded field no longer edits it or opens autofill. Navigation keys and shortcuts with Control or Command keep working.
