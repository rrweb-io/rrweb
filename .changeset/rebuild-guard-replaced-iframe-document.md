---
"rrweb-snapshot": patch
"rrweb": patch
"@rrweb/replay": patch
---

Fix replay failing with `rrweb-snapshot.rebuild() cannot rebuild into an unprotected browser document` in browsers that replace an iframe's initial `about:blank` document after insertion (e.g. Firefox 140 ESR). The protected-rebuild guard now tracks the iframe created by `createSandboxedIframe()` instead of its initial document; the sandbox policy check is unchanged.
