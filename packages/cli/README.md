# @rrweb/cli

The `rrweb` command authenticates with rrweb Cloud and publishes revocable replay
links to GitHub pull requests. It also exports reusable authentication utilities
through `@rrweb/cli/auth`.

## Install

Use Node.js 22 or later. You can run the CLI without a global install.

```sh
npx @rrweb/cli --help
```

To use the `rrweb` command from any directory, install the CLI globally.

```sh
npm install --global @rrweb/cli
rrweb --version
rrweb replay share --check --skill-protocol 1
```

Create an [rrweb Cloud account](https://app.rrweb.com/signup) if you need one.
Run `rrweb auth login`, select your organization, and approve access in your
browser. The CLI prints `Signed in to rrweb Cloud.` when you approve. Run
`rrweb auth status` to check authorization, and `rrweb auth whoami` to print
your user ID and organization ID.

For agent-driven capture and PR proof, see the
[rrweb replay skill](https://github.com/rrweb-io/rrweb/tree/main/skills/rrweb-proof).

## Log in from an agent or remote terminal

Run `rrweb auth login --device` when the CLI cannot open a browser or receive a
local browser callback. Open the printed URL in your browser, enter the code,
select your organization, and approve access. The CLI waits up to 10 minutes
for approval, subject to the code's expiration, and stores the OAuth grant.
When the operating-system credential store is unavailable, pass
`--credential-store secure-file --credential-file <absolute-path>`. Use the same
options on subsequent commands that read the login. Keep the file in a private
directory.

## Share a replay on any development platform

Authenticate rrweb with `rrweb auth login`. Capture and verify a privacy-safe
recording, then create its share from any directory:

```sh
rrweb replay share --check --skill-protocol 1
rrweb replay share \
  --skill-protocol 1 \
  --recording-id 550e8400-e29b-41d4-a716-446655440000 \
  --json
```

Replace the example UUID with the client-owned recording UUID. Successful JSON
contains `recordingId`, `url`, and `expiresAt` as Unix seconds. The URL grants
replay access. This explicit output is intended for the authorized destination;
authentication credentials and diagnostic share URLs remain redacted.

The command checks readiness and the share API, but does not verify browser
playback or contact GitHub, GitLab, Bitbucket, or Jira. The agent skill verifies
signed-out playback and masked inputs, then attaches the link, expiry, and a
short overview through the destination's existing connector or CLI. The URL
allows signed-out access until it expires or is revoked.

Captions inside playback are dedicated rrweb annotation events emitted during capture
with `rrwebBrowserClient.addAnnotation({ type: 'caption', text: 'The confirmation appears' })`.
Captions persist until replaced or cleared with `text: null`, `text: false`, or `text: ''`.
They require an annotation-capable browser client and rrweb-player, with captions enabled
and inactive skipping disabled to preserve reading pauses. The capture skill checks the
recorder capability before starting. Custom events tagged `annotation` do not set captions.
Captions are separate from the overview attached beside a link. Annotation text is not input-masked.

To revoke an unused share, supply the returned JSON to
`rrweb replay revoke --skill-protocol 1` on stdin. Keep any temporary JSON file
private and remove it afterward. Creation/validation failures attempt automatic
revocation of a known share. If attachment fails, the skill checks the destination
before revoking or retrying. Repeat signed-out playback after relevant cleanup.

## Replay link lifetime

Links created by `replay share` and `replay publish` expire after 30 days by
default. To use seven days, add this line to your project or repository `.env` file.

```dotenv
RRWEB_SHARE_EXPIRES_IN_SECONDS=604800
```

The CLI uses the first value it finds in this order.

1. `--expires-in-seconds` for one command
2. `RRWEB_SHARE_EXPIRES_IN_SECONDS` in the process environment
3. `.env` in the directory where you run the command
4. `.env` at the nearest Git repository root

Use whole seconds from 3600 to 2592000 (one hour to 30 days). An invalid value
stops sharing. Changing this setting affects new links only. It does not change
how long rrweb Cloud stores the recording.

## Optional GitHub publication

`rrweb replay publish` remains a convenience adapter that creates a share and
updates only a GitHub PR's replay section. It requires authenticated `gh` and a
repository checkout. Its `--caption` option is a PR overview, not an in-player
caption:

```sh
rrweb replay publish \
  --skill-protocol 1 \
  --recording-id 550e8400-e29b-41d4-a716-446655440000 \
  --pr 123 \
  --caption 'Submit the synthetic form and watch the confirmation appear'
```

Public repositories still require explicit approval and
`--public-repository-approved`. CLI success does not verify playback. For CI,
inject `RRWEB_PRIVATE_API_KEY` as a masked secret instead of an interactive login.

See [Verify replay evidence](https://github.com/rrweb-io/rrweb/blob/main/packages/cli/VERIFICATION.md) for signed-out playback checks.

## Build and test locally

From the rrweb checkout, run the following commands. Bun is needed for the
CLI tests that exercise Bun consumers.

```sh
yarn install --frozen-lockfile
yarn workspace @rrweb/cli test
yarn workspace @rrweb/cli check-types
npm pack ./packages/cli --pack-destination /tmp
```

Install the resulting archive in a clean directory to test the distributed
package. The pack step checks the production CLI configuration and builds
the executable.
