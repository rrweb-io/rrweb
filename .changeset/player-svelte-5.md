---
"rrweb-player": minor
---

Build the player with Svelte 5. The constructor, methods and events stay the same, with these differences:

- During playback, the controls and the `ui-update-current-time` and `ui-update-progress` events update about 30 times a second instead of on every frame. Use `player.getReplayer().getCurrentTime()` for the exact time.
- Many of the controller's CSS selectors have a lower specificity, so page styles that the player used to override may now apply to it. This mostly affects page rules for generic class names such as `.label` and `.switch`.
- Subclasses can no longer override the player's methods.
- Svelte 4 internals such as `player.$$` are gone.
