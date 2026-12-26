---
"rrweb": patch
"@rrweb/replay": patch
"@rrweb/rrweb-player": patch
---

Get 'Skip inactivity' working correctly no matter whether currently playing, or jumping into an inactive area. This allows it to be used interactively in rrweb-player without needing to disable controls. Playback slower than 1x no longer lowers `inactivePeriodThreshold`, so pauses shorter than the threshold play in full
