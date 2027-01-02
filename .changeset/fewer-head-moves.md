---
"rrdom": patch
"rrweb": patch
"@rrweb/replay": patch
---

Keep the `insertRule` rules of head styles that did not move when seeking, and clear them for styles that the page moved. The replayer now records which virtual nodes were inserted, so the diff only moves those.
