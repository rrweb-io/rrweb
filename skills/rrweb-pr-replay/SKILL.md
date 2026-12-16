---
name: rrweb-pr-replay
description: Record and attach verified rrweb replay proof to PRs that change browser-visible behavior, including customer-facing UI and admin tools.
---

# rrweb replay proof

For changes that affect what people see or do in a browser, plan a short demonstration before implementation. Recheck the final diff before handoff. If it has no browser-visible change, state why replay proof does not apply.

Use the repository's documented rrweb CLI command for every step. Otherwise, replace `rrweb` below with `npx --yes @rrweb/cli` (Node.js 22 or later).

1. Identify the PR, the action to demonstrate, and the visible result to assert. Run the repo's relevant correctness checks. Resolve failures before capture.
2. Check the rrweb CLI with `rrweb replay share --check --skill-protocol 1` and `rrweb replay public-key --check --skill-protocol 1`. If either fails, check the project setup or help the user install Node.js 22 or later and check npm access to `@rrweb/cli`. Pause until both checks pass.
3. Run `rrweb auth status`. If signed out, pause capture and ask the user to sign in. Start `rrweb auth login --device` and give the user the printed URL and code. It works whether or not their browser runs on the same machine. Direct new users to [create an rrweb Cloud account](https://app.rrweb.com/signup), then have them select their organization and approve access in their browser. Resume only when `rrweb auth status` reports `authenticated`. If login reports `timedOut`, start it again and give the user the new code. On macOS, check for a Keychain prompt on the host. If status is `indeterminate` or does not return within a minute, the system keychain may be unavailable, which is common on remote machines. Stop the command and add `--credential-store secure-file --credential-file <absolute-path>` to every `auth` and `replay` command, including login. If status is still `indeterminate` with the file store, rrweb Cloud may be unreachable: report the blocker.
4. Refresh the organization's public capture key with `rrweb replay public-key --skill-protocol 1`. If it reports that login is required, return to step 3. If the organization has no public API key, help the user create one in [the rrweb Cloud dashboard](https://app.rrweb.com/api-keys). Use the CLI-returned key file for capture. Launch replay commands with neither `RRWEB_PRIVATE_API_KEY` nor `RRWEB_PRIVATE_API_KEY_FILE` set in their environment so they use the same Cloud login.
5. Follow the [browser capture guide](references/browser-capture.md). Record the code from the PR branch in a local or test environment with synthetic data and masked inputs. Add in-player captions for the action and the asserted result. Use the recording ID returned by the recorder.
6. From the project directory, run `rrweb replay share --skill-protocol 1 --recording-id <recording-id> --json`. Let the CLI use the configured lifetime (default 30 days). Pass `--expires-in-seconds` only if the user requests an override. Keep the returned JSON private. Use the exact URL to play the replay in a fresh signed-out browser context and verify the action, result, captions, and masking.
7. For a public PR, confirm the recording owner has explicitly approved public access before posting the link. Anyone with it can watch. Add the link, expiry, and a sentence describing the flow under **Proof** in the PR description. Follow the repository's PR-editing conventions. Replace any previous replay proof while preserving other content. For Markdown, use `<!-- rrweb-replay:start -->` and `<!-- rrweb-replay:end -->` to delimit the replay block. Read the PR back and replay the attached link again in a fresh signed-out context after stopping local capture services.

## Completion gate

If a required step is blocked, report the failed step and what the user needs to do. Record the blocker under **Proof** if the PR exists. If playback or attachment fails and the link was never attached, revoke the unused share with `rrweb replay revoke --skill-protocol 1`, passing its JSON on stdin. Read the PR before revoking if the update result is unclear. Keep the share URL and credentials out of general logs. Update the proof if later edits change the demonstrated behavior.
