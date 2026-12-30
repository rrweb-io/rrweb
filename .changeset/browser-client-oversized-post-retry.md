---
"@rrweb/browser-client": patch
---

Retry transient oversized HTTP POST uploads, clean up in-flight requests on stop or terminal initial failures, and keep packed initial snapshots intact before flushing.
