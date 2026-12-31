---
"rrweb": patch
---

Record WebGPU canvases when `sampling.canvas` is set: read each frame after the page has drawn it and before it is presented, instead of capturing an expired (transparent) texture. This also covers canvases that only draw when something changes, and contexts that were created before recording started
