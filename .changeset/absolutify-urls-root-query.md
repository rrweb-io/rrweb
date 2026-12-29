---
"rrweb-snapshot": patch
"@rrweb/record": patch
---

`absolutifyURLs`: a `..` at the root no longer drops the host (`url(../a.woff2)` in `https://example.com/style.css` now gives `https://example.com/a.woff2`), and a `/` in the query of the base URL is no longer read as a path segment. Relative urls are left as they are when the base URL has no host (`about:blank`)
