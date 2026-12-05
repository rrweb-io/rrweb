---
"rrweb": minor
"@rrweb/record": minor
"@rrweb/browser-client": patch
---

While a page is frozen, ensure background stylesheet and media events are treated similarly to mutations; queued up and emitted at the end rather than causing the page to automatically unfreeze.  Custom events and annotations can now pass through without triggering an unfreeze, so you will need to explicitly call `unfreezePage()` where previously you were relying on a custom event (e.g. `page-visible` custom event in browser-client package was doing this).
