---
"rrweb": patch
---

fix(replay): do not drop removals from mutation events when their node is missing from the mirror. The filtered removal list is no longer written back onto the event, so seeking or replaying the same events again still removes the node. The suppression of "Node not found" warnings for text/attribute mutations now consults the event's full removal list, so a node removed in the same event no longer warns even when its removal was skipped as transiently absent.
