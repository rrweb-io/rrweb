---
"rrdom": patch
"rrweb": patch
---

Fix vendor-prefixed and custom CSS properties in inline styles during fast-forward. Changing one property no longer renames others (`-webkit-line-clamp` lost its leading dash, `--myColor` became `--my-color`), and changes to mixed-case custom properties are no longer ignored.
