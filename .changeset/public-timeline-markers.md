---
"rrweb-player": minor
---

Add `features.timeline.markers` for the host's own timeline markers, with `setTimelineMarkers()` and `setActiveTimelineMarker()`, an active marker and a cancellable `onSelect`. `markers.color` sets the default marker color and falls back to `timelineMarkerColor`. Markers hang just below the track; markers less than 9 pixels apart share a stack, which shows up to three ticks and counts the rest. Hovering or focusing a marker previews it above the track; hovering a stack shows its markers to pick from, and Enter on a stack opens that list. Markers follow the compressed timeline, and replacing host markers leaves recorded annotations and recording events unchanged. The toolbar has a Captions switch in its settings panel and a Timeline markers switch in its Timeline activity panel. With a bundler, import `markers` from `rrweb-player/markers` and pass it in `modules`; selection uses the same import. The browser builds include it.
