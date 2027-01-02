---
"@rrweb/browser-client": patch
---

Retry transient oversized HTTP POST uploads and let them finish after `stop()`, end the recording when too many events wait behind one, and keep packed initial snapshots intact before flushing.
