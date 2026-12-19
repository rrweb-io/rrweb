---
"rrweb-snapshot": patch
"@rrweb/record": patch
---

`absolutifyURLs`: handle whitespace inside `url( ... )`, e.g. `url( 'a.png' )` in a `style` attribute no longer becomes the invalid `url(http://host/ 'a.png' )`
