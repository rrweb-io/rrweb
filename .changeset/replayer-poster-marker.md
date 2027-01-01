---
"rrweb": patch
"@rrweb/replay": patch
---

Fix the replayer skipping the first FullSnapshot after building a later one. The marker for the FullSnapshot built as a poster on mount was only cleared when that same snapshot was cast, so after playing from a later page load to the end, seeking back to the first page (which emits no PlayBack) skipped its rebuild and applied its mutations to the later page's document.
