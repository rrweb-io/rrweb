# Entire project trails

Publish to the main project trail description. An individual change, comment, or check is easy to miss. Use the current branch in its linked checkout. If it has no trail, follow the project's normal trail creation workflow or ask for the destination. Never infer a trail number from a change number.

Confirm the audience and permission to share. If visibility is uncertain, ask before posting. Keep the CLI share JSON in a private temporary file outside the checkout (use `umask 077`). Never paste its URL into a command, transcript, or check. Once a trail contains proof, capture any further trail reads privately, including CLI output that might echo the description. For browser verification, read the file inside your automation, disable tracing and network logs, and redact navigation errors.

After successful signed-out playback, remove any stale blocker you wrote for this replay, then run this from the checkout. Resolve the script relative to the installed skill. Pass only a short plain-text description as the argument.

```sh
node "$skill/scripts/entire-proof.mjs" "Submitting the form changes Draft to Ready." < "$share"
```

The helper discovers the project, jurisdiction, and parent trail with `entire trail show --json`. It edits the Markdown `intent` through authenticated `entire api` using JSON on stdin. It preserves other Proof paragraphs and uses no HTML markers. Never use `trail update --body` for bearer links.

The helper reads the project trail again and requires the exact share URL in a link mark in `bodyDocument.content_json`. Plain text can omit links and formatting. If Entire returns a plain snapshot, the helper recovers supported formatting from the document and stops on unsupported rich text. After success, stop local capture services and play that same verified URL from the private file in a new signed-out context. Check the action, result, masking, and captions again. Report the project trail number and verification result without the bearer URL.

If publication is uncertain, inspect the stored link marks privately before retrying or revoking. Never revoke a link that may be attached. If the description cannot be updated safely, report the blocker.
