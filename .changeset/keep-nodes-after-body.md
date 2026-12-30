---
"rrweb-snapshot": patch
"rrweb": patch
"@rrweb/replay": patch
---

Keep elements that follow `<body>` in their place when rebuilding a snapshot. `<body>` was moved to the end of the document, after elements that browser extensions add there.
