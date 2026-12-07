---
"rrweb": minor
"@rrweb/replay": minor
---

Manually sending `SET_SPEED` to the Replayer's `speedService` while it is skipping over inactive periods no longer exits skip mode; it records the new normal speed, which applies when the skip ends. Clients intending to interrupt 'Skip Inactive' should first send `BACK_TO_NORMAL` before `SET_SPEED`, or use `replayer.setConfig({ skipInactive: false })`.
