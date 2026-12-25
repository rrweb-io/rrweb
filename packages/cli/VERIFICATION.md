# Verify replay evidence

Test runners can import `captureTest`, `verifyCapture` and `verifyReplay` from
`@rrweb/cli/verification`. Use `captureReceiptSchema`, `eventsResponseSchema`,
`replayShareCreationResponseSchema` and `verificationExpectationsSchema` from
the same module to validate inputs before checking evidence. Keep share
artifacts private. A capture receipt alone does not prove browser playback.

The shipped verifier accepts shares only from the CLI's trusted rrweb Cloud API
origins (`https://api.rrweb.com` and `https://api.rrwebcloud.com`) and its
short-link origin (`https://s.rrweb.com`). Unknown origins fail with
`API_ORIGIN_UNTRUSTED` before any network request or browser launch.
The share JSON cannot nominate its own trusted origin. This origin check does not
make receipts authentic or freeze the recording's future contents.

`replay verify` reads an existing protocol-1 share from stdin. It never creates or
revokes a share, loads CLI credentials, or updates a development platform. Keep
share files private. The separate `rrweb.verification/1` report omits the bearer
URL and recorded text.

```sh
rrweb replay verify --stdin < private-share.json > verification.json
rrweb replay verify --stdin --browser --expect journey.expect.json \
  --capture-receipt journey.capture.json --max-duration-seconds 7200 \
  < private-share.json > verification.json
```

Playwright is an optional peer dependency. Install it in the CLI's environment and
provision Chromium explicitly before using `--browser`. Verification never installs
a browser. Missing packages or binaries produce `BROWSER_UNAVAILABLE` and an
unverified result. A fresh context gets no auth headers, cookies, or storage state.
The hosted player may load external resources. Resource or script failures fail
playback; blocking those resources can reduce fidelity.

All reports distinguish `passed`, `failed`, `unverified` and `not_applicable`.
Exit 0 means all checks passed, 1 means failed or unverified requirements, and 2
means invalid input. API-only verification reports playback as unverified and
exits 1 even when anonymous API checks pass. Empty assertion, caption and privacy
arrays request no checks in those categories. A browser-only pass does not claim
any unrequested assertions or privacy coverage.

## Journey expectations

A single file can describe checkpoints from one longer user story. Times are
milliseconds from the earliest event. The default recording duration limit is one
hour. Set `--max-duration-seconds` to any integer from 1 through 86400 to choose a
limit up to one day. The selected limit and actual duration appear in the report.
The original 60-second cap was a conservative verifier choice, not an rrweb
recording or server limit. This command checks journey checkpoints and plays short
preceding intervals; it does not play every intervening minute in real time.

Long timelines make pixel clicks imprecise. The verifier reads the hosted progress
indicator, uses the player's keyboard controls and short playback to correct the
position, and requires it within 100ms of the requested checkpoint. Each evaluated
check records the requested and observed time. Missing controls, uncertain timing,
or inability to reach that tolerance produce `CHECKPOINT_TIMING_UNVERIFIED`.
Playback remains bounded to at most 64 corrective keyboard steps and five seconds
of corrective playback per seek. Older players can pass when their pixel seeking
is sufficiently precise; they cannot pass an imprecise long-recording checkpoint.

This version supports 20 checks per category, unpacked inline events up to 10 MiB
and 100,000 events. Expectations and receipts are limited to 64 KiB.

```json
{
  "schemaVersion": "rrweb.expectations/1",
  "assertions": [
    {
      "id": "confirmation",
      "atMs": 5000,
      "selector": "#result",
      "text": "Change applied"
    }
  ],
  "captions": [
    {
      "id": "result-caption",
      "atMs": 5000,
      "text": "The confirmation now shows Change applied."
    }
  ],
  "privacy": [
    {
      "id": "synthetic-input",
      "atMs": 5000,
      "selector": "#email",
      "sentinel": "synthetic-secret@example.test"
    }
  ]
}
```

Selectors target elements inside the replay iframe. Assertions require one visible
element with exact text. Each checkpoint plays a short preceding interval and
seeks to the requested state. Captions require dedicated type-8 events, a visible
hosted caption, and the same caption after seeking away and back. Tagged custom
events cannot substitute for annotations. Unsupported caption UI is unverified.
Privacy checks require one visible input with a nonempty value consisting of
asterisks and the sentinel absent from event data and replay DOM. These checks
cover those synthetic cases, not all PII. Canvas, inaccessible iframe content,
unsupported controls and inaccessible targets remain unverified.

## Capture receipt

Use `captureTest` from `@rrweb/cli/verification` around an existing correctness test.
Forward all start options so the browser client records `jsEntrypoint: 'cli'`.
The adapter starts one dedicated recorder with `includePii: false` and
`maskAllInputs: true`, obtains its client-owned recording UUID, emits the terminal
custom event only after the test resolves, and calls `stop(false)`. Failure calls
best-effort `stop(true)` and throws, producing no passing receipt.

```ts
import { captureTest } from '@rrweb/cli/verification';
import { randomUUID } from 'node:crypto';

// page is a dedicated Playwright page with an annotation-capable official
// browser-client loaded. Resolve publicApiKey with the existing capture-key
// helper. Do not pass a private share-management credential into the page.
const receipt = await captureTest({
  source: {
    runId: randomUUID(),
    commit: applicationCommit,
    testId: 'checkout confirms order',
    recorderVersion: exactRecorderVersion,
  },
  client: {
    start: (options) =>
      page.evaluate(
        ({ options, publicApiKey }) => {
          if (typeof window.rrwebBrowserClient.addAnnotation !== 'function')
            throw new Error('Annotation-capable recorder required');
          window.rrwebBrowserClient.start({ ...options, publicApiKey });
        },
        { options, publicApiKey },
      ),
    getRecordingId: () =>
      page.evaluate(() => window.rrwebBrowserClient.getRecordingId()),
    complete: (payload) =>
      page.evaluate((payload) => {
        const beforeEmission = Date.now();
        window.rrwebBrowserClient.addCustomEvent(
          'verification-complete',
          payload,
        );
        return beforeEmission;
      }, payload),
    stop: (reset) =>
      page.evaluate((reset) => window.rrwebBrowserClient.stop(reset), reset),
  },
  test: async () => {
    // Reuse the application journey, including its visible assertions,
    // dedicated captions and final caption reading pause from browser-capture.md.
    await existingCheckoutJourney(page);
  },
});
// Save receipt privately as journey.capture.json. Do not log publicApiKey.
```

The receipt schema is `rrweb.capture/1`. It contains the recording UUID, run UUID,
40-character application commit SHA, test identity, recorder version, privacy
settings, assertion status, and `terminalTimestamp`, the clock immediately before
marker emission. Verification requires exactly one ingested
`verification-complete` custom event with the same run, commit and test identity,
a timestamp at or after that clock, and a preceding FullSnapshot and incremental
interaction in ordered events after the snapshot. Supported evidence includes
nonempty DOM mutations and identifiable pointer, scroll or input events; font,
style and resize bookkeeping cannot pass completeness. A FullSnapshot alone
cannot pass completeness.
Delayed ingestion fails with `CAPTURE_TERMINAL_NOT_INGESTED`; retry verification
when the recording has flushed. No general private recording-read grant is needed.

The report records the ingested terminal event index and timestamp, exact
response-byte SHA-256 and event count, then fetches
again to detect recording changes during verification. The browser's event
response must match that digest too. Copy a previous report's `eventsSha256` into
the receipt to reject changes on a later run. This does not freeze recordings or
make future playback immutable.

A receipt is self-reported evidence, not an authenticity guarantee. The terminal
marker proves ingestion of that marker, not that the application assertion was
correct or that a business operation succeeded. Replay assertions and the source
test result are separate results. Historical PR journeys belong to their tested
commit. A later wizard step may invalidate the old journey without invalidating
its historical evidence; the capture script need not become an enduring
regression test.

## Local validation

Unit tests use synthetic events. Real-browser tests accept local assets from an
annotation-capable player build and serve them with a synthetic recording:

```sh
RRWEB_VERIFY_PLAYER_JS=/absolute/path/rrweb-player.js \
RRWEB_VERIFY_PLAYER_CSS=/absolute/path/style.css \
  yarn workspace @rrweb/cli test src/replay/browser-verification.test.ts
```

Without those asset paths, the integration tests are explicitly skipped. No CDN
requests, uploads, production shares or private recordings are used. Run the CLI
suite, lint, typecheck, build and root aggregate checks before accepting changes.
Attachment, publication, post-cleanup playback, screenshots and application
correctness orchestration are outside this command's scope.
