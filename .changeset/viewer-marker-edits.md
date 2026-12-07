---
"rrweb-player": minor
---

Add the `markerEditing` module, imported from `rrweb-player/marker-editing`. With it, `onMarkerChange` and `onRemove` let viewers adjust, rename and remove timeline markers.

Use `features.timeline.selection` to create points and ranges and display saved selections in their own lane. Each timeline feature has its own callbacks for editing and removing items.

Use `features.timeline.selectionTracks` to show named rows on the same timeline. Each row can display read-only items or let viewers create, edit, and remove items through callbacks.
