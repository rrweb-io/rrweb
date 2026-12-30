---
"rrweb": patch
"@rrweb/replay": patch
---

Keep changes to a constructed stylesheet when a seek passes both its creation and the change. The replayer applied the changes before the stylesheet existed, and lost them.
