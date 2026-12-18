---
'rrweb-snapshot': patch
---

Do not let a tainted canvas abort the recording: `is2DCanvasBlank` now reports a canvas whose pixels cannot be read (`SecurityError`, cross-origin image drawn without CORS) as blank instead of throwing. The data URL it gates would have been refused the same way, so nothing is lost for that canvas, and the rest of the snapshot is kept.
