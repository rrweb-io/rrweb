---
"rrweb": patch
"@rrweb/replay": patch
---

Fix the replayer leaving out the last event when it pauses at the end, and events in the same millisecond as the one it was paused on.
