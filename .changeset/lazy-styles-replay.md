---
"rrdom-nodejs": patch
---

Speed up inline styles: the `style` attribute is parsed when it is first read, and is no longer serialized after every property change. `removeAttribute('style')` now clears the style instead of throwing, and setting the attribute to invalid CSS no longer throws.
