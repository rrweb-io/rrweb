---
"rrweb": patch
"@rrweb/record": patch
"rrweb-snapshot": patch
---

Release iframe `attachShadow` patches when their document unloads, make repeated stop calls harmless, and stop an old recording's stop handler from resetting a newer recording's canvas manager.

Cancel pending iframe and stylesheet loads when recording stops, their subtree is removed or their document unloads, and replace duplicate load callbacks after full snapshots. Cancel canvas animation loops and terminate their worker on stop.

Roll back observer setup, including delayed startup, if an observer or plugin fails partway. Leave shadow roots unobserved when DOM recording is disabled.

Rebind adopted shadow roots to their new document before releasing the old one, preserving frozen and locked buffer state.
