# Browser capture

Capture only in a local/test environment with synthetic accounts and data. Never use customer or production data. Use a fresh browser context and page. The examples use Playwright.

Prefer an existing application integration only when the test can access `start`, `getRecordingId`, `addAnnotation`, `addCustomEvent`, and `stop`, and can verify `includePii: false` and `maskAllInputs: true`. Use the fallback only when no recorder is active. If an active integration cannot prove those settings, stop and report capture unavailable. Never run two recorders.

For every skill capture, set `jsEntrypoint: 'skill'` and pass `meta.skill` and `meta.agent` as shown below. Set `agent` to the running agent's stable product slug (e.g. `codex` or `claude-code`), or `unknown` if unavailable. Never include model versions, user names, prompts or session IDs. Configure an existing integration before it starts or use a fresh test page with autostart disabled. Keep the same attribution on reload.

## Load the public capture key

Resolve the helper relative to this installed skill's `SKILL.md`. It is a dependency-free Node.js module and does not depend on a Git checkout or package installation:

```ts
import { pathToFileURL } from 'node:url';

// `skillDocumentPath` is the absolute path used to load this SKILL.md.
const credentialModule = new URL(
  './scripts/public-capture-key.mjs',
  pathToFileURL(skillDocumentPath),
).href;
const { resolvePublicCaptureKey } = await import(credentialModule);
```

Inside the test-side capture code, call `resolvePublicCaptureKey({ env: { RRWEB_PUBLIC_API_KEY_FILE: captureKeyPath } })`. Use the path returned by `rrweb replay public-key --skill-protocol 1`. Pass only the public key to the browser. Keep the key out of logs and command arguments.

## Official fallback

Use an annotation-capable official browser-client bundle. The current release is available at: `https://cdn.rrweb.com/browser-client/current/browser-client.umd.min.cjs`.

```ts
type RrwebBrowserClient = {
  start(options: {
    publicApiKey: string;
    jsEntrypoint: 'skill';
    meta: { skill: 'rrweb-proof'; agent: string };
    includePii: boolean;
    maskAllInputs: boolean;
  }): void;
  getRecordingId(): string | undefined;
  addAnnotation(
    annotation:
      | { type: 'caption'; text: string | null | false }
      | { type: 'timelineMarker'; text: string },
  ): void;
  addCustomEvent(name: string, payload: Record<string, unknown>): void;
  stop(resetSession: boolean): void;
};

// Replace 'unknown' with the running agent's slug when known, e.g. 'codex'.
const agentSlug = 'unknown';
const context = await browser.newContext();
const page = await context.newPage();
let started = false;
let recordingId: string | undefined;

try {
  await page.goto(localTestUrl);
  const publicApiKey = await resolvePublicCaptureKey({
    env: { RRWEB_PUBLIC_API_KEY_FILE: captureKeyPath },
  });
  await page.addScriptTag({
    url: 'https://cdn.rrweb.com/browser-client/current/browser-client.umd.min.cjs',
  });
  await page.evaluate(
    ({ apiKey, agent }) => {
      const client = (
        window as typeof window & {
          rrwebBrowserClient: RrwebBrowserClient;
        }
      ).rrwebBrowserClient;
      if (typeof client.addAnnotation !== 'function') {
        throw new Error(
          'rrweb browser client does not support annotations; load an annotation-capable version before capture',
        );
      }
      client.start({
        publicApiKey: apiKey,
        jsEntrypoint: 'skill',
        meta: { skill: 'rrweb-proof', agent },
        includePii: false,
        maskAllInputs: true,
      });
    },
    { apiKey: publicApiKey, agent: agentSlug },
  );
  started = true;

  await page.evaluate(() => {
    const client = (
      window as typeof window & { rrwebBrowserClient: RrwebBrowserClient }
    ).rrwebBrowserClient;
    client.addAnnotation({
      type: 'caption',
      text: 'Apply the synthetic change and watch for the confirmation.',
    });
  });
  await page.getByRole('button', { name: 'Apply change' }).click();
  await expect(page.getByTestId('result')).toHaveText('Change applied');
  await page.evaluate(() => {
    const client = (
      window as typeof window & { rrwebBrowserClient: RrwebBrowserClient }
    ).rrwebBrowserClient;
    client.addAnnotation({
      type: 'caption',
      text: 'The confirmation now shows Change applied.',
    });
  });
  // Keep recording long enough for the result caption to be readable.
  await page.waitForTimeout(4000);

  recordingId = await page.evaluate(() => {
    const client = (
      window as typeof window & {
        rrwebBrowserClient: RrwebBrowserClient;
      }
    ).rrwebBrowserClient;
    return client.getRecordingId();
  });
  if (!recordingId) throw new Error('rrweb recording ID unavailable');

  await page.evaluate(() => {
    const client = (
      window as typeof window & {
        rrwebBrowserClient: RrwebBrowserClient;
      }
    ).rrwebBrowserClient;
    client.addCustomEvent('verification-complete', {});
    client.stop(false);
  });
  started = false;
} finally {
  if (started) {
    await page
      .evaluate(() => {
        (
          window as typeof window & {
            rrwebBrowserClient: RrwebBrowserClient;
          }
        ).rrwebBrowserClient.stop(true);
      })
      .catch(() => undefined);
  }
  await page.close().catch(() => undefined);
  await context.close().catch(() => undefined);
}
```

Adapt the local/test navigation and setup, selectors, and assertion. Start the recorder before the changed interaction. After the visible assertion, call `getRecordingId()` and fail if unavailable; only then add `verification-complete` and call `stop(false)`. Any failure runs best-effort `stop(true)` to reset and discard the ID before closing the dedicated page/context. An assertion failure must not leave the recorder or WebSocket active.

For a same-origin reload, keep the tab, reinject the bundle, and restart with the same privacy settings. Reject cross-origin or multiple-storage-context capture. Never read an undocumented `sessionStorage` key.

## In-player captions

Use `client.addAnnotation({ type: 'caption', text })`. This emits a dedicated `EventType.Annotation` event with the annotation in `data`. A caption persists until the next caption or `client.addAnnotation({ type: 'caption', text: null })`; an empty string or `false` also clears it. Recorded timestamps determine its duration. Custom events, including those tagged `annotation`, are ordinary timeline markers and do not set captions. Emit the action caption immediately before its interaction and the result caption only after the visible assertion passes. Keep captions short and leave enough recorded time to read the final caption. For an independent timeline marker, use `client.addAnnotation({ type: 'timelineMarker', text })`.

Check `addAnnotation` before starting capture, including when using an existing integration. If the current CDN bundle lacks it, stop and report the recorder dependency; use an explicitly selected official annotation-capable version once available. Do not fall back to tagged custom events or start a second recorder.

Use a player version that supports dedicated annotation events. Captions may need to be enabled with the player's captions control or `showCaptions: true`. Older players may ignore annotation events; a loaded player alone does not establish caption playback. Use `skipInactive: false` for captioned playback so reading pauses are preserved. The hosted preview selects this automatically for recordings with captions. Timeline marker color uses `timelineMarkerColor`, separate from custom-event `tags`. Verify the actual share player instead of assuming a local player or newer source checkout matches it. Annotation text and custom-event payloads are not masked by `maskAllInputs`; never copy sensitive input into `text`.

## Published-playback check

Open the actual share URL returned by the CLI (and read back from the destination after attachment) in a new browser context without rrweb authentication. Do not copy storage state, cookies, bearer headers, or capture-page routing into it. Start playback in the hosted player and observe the planned interaction and its visible result. Check sensitive synthetic inputs in the replay itself: values must be masked and the original text absent. Inspecting events can supplement this check, but cannot replace playing the recording.

Enable captions if needed and observe the action and result text in the player at the corresponding replay times. Confirm that the captions describe what actually played. Seeking back should show the corresponding caption again. Treat missing caption support as unverified captions, even if the underlying interaction plays. Record the observed interaction, result, masking, and any player or network failure. A loaded player shell or successful descriptor/events request alone is insufficient. If the flow is missing or privacy checks fail, report published playback as failed and stop claiming success. Report unavailable browser access as unverified.

Close the verification context. After stopping local capture services or logging out as applicable, open the same published URL in another fresh signed-out context and repeat playback.
