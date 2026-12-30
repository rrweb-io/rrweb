---
"rrdom": patch
"rrweb": patch
---

Speed up fast-forward in recordings with many inline style changes: the virtual DOM keeps the parsed `style` of an element between changes, and writes the attribute's text when it is read.
