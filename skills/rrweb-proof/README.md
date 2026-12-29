# rrweb replay skill

Install [`rrweb-proof`](SKILL.md) to have a coding agent record, verify, and attach a replay to a pull request or Entire project trail that changes browser behavior. The same skill works for customer-facing pages, admin tools, and other browser interfaces.

## Install

For noninteractive commands and how to invoke the skill, see [installation by coding agent](https://rrweb.com/docs/cloud/rrweb-proof-skill#install-a-reviewed-export).

Use Node.js 22.20.0 or later with npm. Add the skill to your repository with the [`skills` CLI](https://github.com/vercel-labs/skills). It asks which coding agents to install it for and installs `SKILL.md` with its `references` and `scripts` directories.

```sh
npx skills add rrweb-io/rrweb --skill rrweb-proof
```

To install it for all your projects, add `--global`. To install it by hand, copy the whole `rrweb-proof` directory into a skill directory your agent scans.

If you installed `rrweb-pr-replay` or `rrweb-frontend-replay-proof`, remove it from the same installation scope, install the renamed skill above, and update any instructions that reference the old name.

The rrweb CLI requires Node.js 22 or later. The skill uses the project’s rrweb CLI or runs it with `npx`. Check that npm can download and run it:

```sh
npx --yes @rrweb/cli replay share --check --skill-protocol 1
```

Sign in to rrweb Cloud through the CLI. Open the URL it prints in any browser, enter the code, choose an organization and approve access. This works even when the agent runs on another machine. Create a public API key in your organization if it has none. [Create an account](https://app.rrweb.com/signup) · [Manage API keys](https://app.rrweb.com/api-keys)

```sh
npx --yes @rrweb/cli auth login --device
```

Use only synthetic data. Input masking leaves captions and page text visible. Anyone with the replay link can watch. For a public PR or trail, the recording owner must explicitly approve public access before the agent posts the link.

The agent needs access to a local or test build, browser automation, and permission to update the review description.

To require replay proof for frontend changes, add the [recommended rule](#require-proof-in-your-repository) to your repository’s `AGENTS.md`.

## Codex discovery

Codex 0.176.0 and later list skill names and paths by default. Start a new session after installation. To include skill descriptions across projects, optionally set this in `~/.codex/config.toml` and restart Codex. If you already have a `[features]` section, add the setting there.

```toml
[features]
omit_skill_descriptions = false
```

Automatic selection can vary. Use `$rrweb-proof` to request the skill explicitly. See [Codex skill discovery](https://developers.openai.com/codex/skills/).

## Entire trails

For a branch linked to an Entire trail, sign in with the Entire CLI. The skill
publishes **Proof** in the main project trail description and verifies the
stored hyperlink. It discovers the project and parent trail from the current
branch. See [Entire trails](references/entire.md) for the
workflow.

## Set the replay link lifetime

Replay links expire after 30 days by default. To use seven days for new links,
add this line to `.env` in the project directory or Git repository root.

```dotenv
RRWEB_SHARE_EXPIRES_IN_SECONDS=604800
```

The CLI accepts 3600 to 2592000 seconds. The project setting takes precedence
over the repository setting. Recording retention stays the same.

## Require proof in your repository

Add this rule to the root `AGENTS.md` or scope it to the relevant package.

```markdown
If a change affects what people see or do in the browser, including admin
tools, use the rrweb-proof skill. Attach a verified replay
under Proof in the PR or trail description, or report the blocker there.
```
