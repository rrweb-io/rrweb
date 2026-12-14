---
"rrweb": patch
"@rrweb/replay": patch
---

When 'Skip inactive' fast-forwards to the next user interaction, or playback reaches a stall marker, stop the playhead exactly there instead of up to a whole high-speed frame later (which could be several seconds of activity applied instantly)
