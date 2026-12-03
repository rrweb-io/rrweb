---
"@rrweb/rrweb-plugin-sequential-id-record": minor
"@rrweb/rrweb-plugin-sequential-id-replay": minor
---

Add `start`, `storageKey` and `skip` options to the sequential id record plugin, and `start` to the replay plugin. The replay plugin now accepts a first id of `start` or lower, so recordings that count from 0 and from 1 both pass without configuration. The defaults keep the existing behaviour: ids count from 1 in memory.
