---
"rrweb-snapshot": patch
"rrweb": patch
"@rrweb/replay": patch
---

Speed up `adaptCssForReplay` on large stylesheets: the hover-class postcss plugin tracked visited rules in an array, so each rule's `indexOf` check made the pass quadratic in the number of rules. It now uses a `WeakSet`; output is unchanged.
