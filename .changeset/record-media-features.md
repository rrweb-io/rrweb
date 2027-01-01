---
"rrweb": minor
"@rrweb/record": minor
"@rrweb/replay": minor
"@rrweb/types": minor
"@rrweb/browser-client": minor
---

Record the visitor's CSS media features (such as `prefers-color-scheme`, `pointer` and `hover`) in the Meta event, and replay pages in the color scheme they were recorded in. Recordings without a recorded color scheme now always replay as light, instead of following the viewer's own setting. Use the `mediaFeatures` record option to also record accessibility preferences (`'all'`) or to turn this off (`false`).
