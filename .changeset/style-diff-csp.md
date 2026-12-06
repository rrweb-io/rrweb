---
"rrweb": patch
"@rrweb/record": patch
---

Fix mutation style diffing under a strict Content Security Policy (`style-src-attr 'none'`): using CSSOM (`elem.style.cssText`) instead of `setAttribute('style')` works around it. The previous `unattachedDoc` workaround from #846 no longer works so remove it. Fixes newer regression reports in #816 
