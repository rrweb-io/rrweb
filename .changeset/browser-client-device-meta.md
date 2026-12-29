---
"@rrweb/browser-client": patch
---

Include browser and device metadata when `includePii` is enabled, including touch capability and available user-agent client hints. Report `webdriver: true` once per automated recording, including when `includePii` is disabled.
