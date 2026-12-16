# rrweb replay skill

Install [`rrweb-pr-replay`](rrweb-pr-replay/) to have a coding agent record, verify, and attach a replay to a PR that changes browser behavior. The same skill works for customer-facing pages, admin tools, and other browser interfaces.

## Install

Add the skill to your repository with the [`skills` CLI](https://github.com/vercel-labs/skills). It asks which coding agents to install it for and installs `SKILL.md` with its `references` and `scripts` directories.

```sh
npx skills add rrweb-io/rrweb --skill rrweb-pr-replay
```

To install it for all your projects, add `--global`. To install it by hand, copy the whole `rrweb-pr-replay` directory into a skill directory your agent scans.

Install Node.js 22 or later. The skill runs the rrweb CLI with `npx`, so you do not need to install it. Check that npm can download and run it:

```sh
npx --yes @rrweb/cli replay share --check --skill-protocol 1
```

Create or sign in to an rrweb Cloud account, then sign in the CLI. It prints a URL and a code; open the URL in any browser, enter the code, choose an organization and approve access. This works even when the agent runs on another machine. Create a public API key in your organization if it has none. [Create an account](https://app.rrweb.com/signup) · [Manage API keys](https://app.rrweb.com/api-keys)

```sh
npx --yes @rrweb/cli auth login --device
```

Anyone with the replay link can watch. For a public PR, the recording owner must explicitly approve public access before the agent posts the link.

The agent needs access to a local or test build, browser automation, and permission to update the PR description.

Ask your agent to use `rrweb-pr-replay` for a browser-visible PR. For example, "Use the rrweb-pr-replay skill to show the new captions toggle and attach the replay to my PR."

## Set the replay link lifetime

Replay links expire after 30 days by default. To use seven days for new links,
add this line to `.env` in the project directory or Git repository root.

```dotenv
RRWEB_SHARE_EXPIRES_IN_SECONDS=604800
```

The CLI accepts 3600 to 2592000 seconds. The project setting takes precedence
over the repository setting. Recording retention stays the same.

## Require proof in your repository

Skill discovery helps agents find the workflow. To require it on applicable changes, add this optional rule to your repository's `AGENTS.md` or the agent instructions for the relevant package.

```markdown
If a change affects what people see or do in the browser, including admin
tools, use the rrweb-pr-replay skill. Attach a verified replay under Proof in
the PR description. Get the recording owner's explicit approval before
posting a link publicly. If replay proof is blocked, report the blocker there.
```
