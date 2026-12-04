---
"rrweb": patch
"@rrweb/replay": patch
---

fix(replay): do not modify the removals list in mutation events when applying the event. Fixes a bug when separate skipping/seeking actions may need to apply just this mutation, or multiple mutations at once.  Both are now idempotent.
