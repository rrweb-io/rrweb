---
"@rrweb/rrweb-plugin-sequential-id-replay": minor
---

Add a `start` option to the sequential id replay plugin: the highest id the first event may have, 1 by default. A recording that counts from 0 and one that counts from 1 both pass without configuration. Later ids must still each be one more than the last.
