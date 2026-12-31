import { z } from 'zod';
import type { VerifiedShareData } from './replay-api.js';
import {
  unavailable,
  browserVerificationSettingsSchema,
  type BrowserChecks,
  type CheckResult,
  type VerificationExpectations,
} from './verification-contracts.js';

function containsSentinel(value: unknown, sentinel: string): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const item = pending.pop();
    if (typeof item === 'string' && item.includes(sentinel)) return true;
    if (Array.isArray(item)) {
      for (const entry of item) pending.push(entry);
    } else if (item !== null && typeof item === 'object') {
      for (const [key, entry] of Object.entries(item)) {
        if (key.includes(sentinel)) return true;
        pending.push(entry);
      }
    }
  }
  return false;
}

// Keep optional browser types out of Node/TypeScript consumers that do not install Playwright.
type Locator = {
  waitFor(options?: { state: 'attached' }): Promise<void>;
  boundingBox(): Promise<{ width: number; height: number } | null>;
  press(key: string): Promise<void>;
  click(options?: { position: { x: number; y: number } }): Promise<void>;
  getAttribute(name: string): Promise<string | null>;
  count(): Promise<number>;
  isVisible(): Promise<boolean>;
  textContent(): Promise<string | null>;
  innerText(): Promise<string>;
  evaluate(
    expression: (element: { tagName: string }) => boolean,
  ): Promise<boolean>;
  inputValue(): Promise<string>;
  innerHTML(): Promise<string>;
  first(): Locator;
};
type BrowserResponse = {
  status(): number;
  url(): string;
  body(): Promise<Buffer>;
};
type Page = {
  setDefaultTimeout(ms: number): void;
  on(event: 'response', listener: (response: BrowserResponse) => void): unknown;
  on(event: 'requestfailed' | 'pageerror', listener: () => void): unknown;
  goto(
    url: string,
    options: { waitUntil: 'networkidle'; timeout: number },
  ): Promise<{ ok(): boolean } | null>;
  url(): string;
  locator(selector: string): Locator;
  frameLocator(selector: string): { locator(selector: string): Locator };
  waitForTimeout(ms: number): Promise<void>;
};
export type VerificationBrowser = {
  newContext(options: {
    viewport: { width: number; height: number };
    serviceWorkers: 'block';
  }): Promise<{ newPage(): Promise<Page> }>;
  close(): Promise<void>;
};
const browserSchema = z.custom<VerificationBrowser>(
  (value) =>
    typeof value === 'object' &&
    value !== null &&
    'newContext' in value &&
    typeof value.newContext === 'function' &&
    'close' in value &&
    typeof value.close === 'function',
);
const PLAYWRIGHT_MODULE: string = 'playwright';
export type BrowserVerificationInput = {
  artifactUrl: string;
  data: VerifiedShareData;
  expectations: VerificationExpectations;
  maxDurationSeconds?: number;
};
export async function launchVerificationBrowser(): Promise<VerificationBrowser> {
  const module: unknown = await import(PLAYWRIGHT_MODULE);
  if (typeof module !== 'object' || module === null || !('chromium' in module))
    throw new Error('Browser unavailable');
  const chromium = module.chromium;
  if (
    typeof chromium !== 'object' ||
    chromium === null ||
    !('launch' in chromium) ||
    typeof chromium.launch !== 'function'
  )
    throw new Error('Browser unavailable');
  const browser: unknown = await chromium.launch({ headless: true });
  return browserSchema.parse(browser);
}

/** Use the hosted controls, never arbitrary application code supplied by an expectation. */
export async function verifyBrowser(
  input: BrowserVerificationInput,
  launch = launchVerificationBrowser,
): Promise<BrowserChecks> {
  const settings = browserVerificationSettingsSchema.parse({
    maxDurationSeconds: input.maxDurationSeconds,
  });
  let browser: VerificationBrowser;
  try {
    browser = await launch();
  } catch {
    return unavailable(input.expectations, 'BROWSER_UNAVAILABLE');
  }
  const checks = unavailable(input.expectations, 'PLAYBACK_UNAVAILABLE');
  try {
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      serviceWorkers: 'block',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    let resourceFailure = false;
    let playerError = false;
    let eventsMatched = false;
    page.on('requestfailed', () => {
      resourceFailure = true;
    });
    page.on('response', (response) => {
      if (response.status() >= 400) resourceFailure = true;
    });
    page.on('pageerror', () => {
      playerError = true;
    });
    // Bind the browser to the same bytes validated anonymously. Do not replace its response.
    page.on('response', async (response) => {
      if (response.url() !== input.data.eventsUrl) return;
      try {
        const { createHash } = await import('node:crypto');
        eventsMatched =
          createHash('sha256')
            .update(await response.body())
            .digest('hex') === input.data.eventsSha256;
      } catch {
        playerError = true;
      }
    });
    const response = await page.goto(input.artifactUrl, {
      waitUntil: 'networkidle',
      timeout: 10_000,
    });
    if (!response?.ok() || page.url() !== input.data.playerUrl)
      throw new Error();
    await page
      .locator('#recording-player-ready')
      .waitFor({ state: 'attached' });
    const frame = page.frameLocator('.replayer-wrapper iframe');
    await frame.locator('body').waitFor();
    const duration =
      input.data.events.reduce(
        (max, event) => Math.max(max, event.timestamp),
        -Infinity,
      ) -
      input.data.events.reduce(
        (min, event) => Math.min(min, event.timestamp),
        Infinity,
      );
    if (duration <= 0 || duration > settings.maxDurationSeconds * 1000)
      return unavailable(input.expectations, 'PLAYBACK_DURATION_LIMIT');
    const progress = page.locator('.rr-progress');
    const toggle = page.locator('.rr-controller__btns button').first();
    class CheckpointTimingError extends Error {}
    const observedTime = async (): Promise<number> => {
      const style = await page
        .locator('.rr-progress__handler')
        .getAttribute('style');
      const percent = Number(style?.match(/left:\s*([+\-\d.eE]+)%/)?.[1]);
      if (!Number.isFinite(percent) || percent < 0 || percent > 100)
        throw new CheckpointTimingError();
      return (duration * percent) / 100;
    };
    const seek = async (atMs: number): Promise<void> => {
      if (atMs > duration) throw new CheckpointTimingError();
      const box = await progress.boundingBox();
      if (!box) throw new CheckpointTimingError();
      await progress.click({
        position: {
          x: Math.max(
            1,
            Math.min(box.width - 1, (box.width * atMs) / duration),
          ),
          y: box.height / 2,
        },
      });
      await page.waitForTimeout(100);
      let actual = await observedTime();
      if (Math.abs(actual - atMs) <= 100) return;
      const slider = page.locator('.rr-progress__slider');
      if ((await slider.count()) !== 1) throw new CheckpointTimingError();
      if (atMs === 0) {
        await slider.press('Home');
        await page.waitForTimeout(100);
        actual = await observedTime();
      }
      // Pixel clicks lose precision on long recordings. The hosted keyboard
      // controls move in five-second steps, then real playback closes the gap.
      for (
        let attempts = 0;
        attempts < 64 && (actual > atMs || atMs - actual > 5000);
        attempts++
      ) {
        const prior = actual;
        await slider.press(actual > atMs ? 'ArrowLeft' : 'ArrowRight');
        await page.waitForTimeout(50);
        actual = await observedTime();
        if (Math.abs(actual - prior) < 1) throw new CheckpointTimingError();
      }
      if (actual > atMs + 100 || atMs - actual > 5000)
        throw new CheckpointTimingError();
      if (atMs - actual > 100) {
        await toggle.click();
        await page.waitForTimeout(atMs - actual);
        await toggle.click();
        await page.waitForTimeout(100);
        actual = await observedTime();
      }
      if (Math.abs(actual - atMs) > 100) throw new CheckpointTimingError();
    };
    // A changing progress indicator plus a rendered replay proves execution beyond a shell.
    const before = await page
      .locator('.rr-progress__handler')
      .getAttribute('style');
    await toggle.click();
    await page.waitForTimeout(Math.min(400, duration / 2));
    const after = await page
      .locator('.rr-progress__handler')
      .getAttribute('style');
    await toggle.click();
    checks.playback =
      before !== after && eventsMatched
        ? { status: 'passed', code: 'PLAYBACK_EXECUTED' }
        : { status: 'failed', code: 'PLAYBACK_DID_NOT_ADVANCE' };
    const run = async (
      id: string,
      atMs: number,
      operation: () => Promise<CheckResult>,
    ): Promise<CheckResult> => {
      if (atMs >= duration)
        return { id, status: 'unverified', code: 'CHECKPOINT_OUT_OF_RANGE' };
      try {
        const start = Math.max(0, atMs - 200);
        await seek(start);
        await toggle.click();
        await page.waitForTimeout(Math.max(50, atMs - start));
        await toggle.click();
        await seek(atMs);
        const result = await operation();
        const observedMs = await observedTime();
        if (Math.abs(observedMs - atMs) > 100)
          throw new CheckpointTimingError();
        return {
          ...result,
          timing: {
            requestedMs: atMs,
            observedMs,
            toleranceMs: 100,
          },
        };
      } catch (error) {
        return {
          id,
          status: 'unverified',
          code:
            error instanceof CheckpointTimingError
              ? 'CHECKPOINT_TIMING_UNVERIFIED'
              : 'REPLAY_TARGET_UNAVAILABLE',
        };
      }
    };
    checks.assertions = [];
    for (const assertion of input.expectations.assertions)
      checks.assertions.push(
        await run(assertion.id, assertion.atMs, async () => {
          const target = frame.locator(assertion.selector);
          if ((await target.count()) !== 1)
            return {
              id: assertion.id,
              status: 'failed',
              code: 'REPLAY_ASSERTION_FAILED',
            };
          if (
            await target.evaluate(
              (element) =>
                element.tagName === 'CANVAS' || element.tagName === 'IFRAME',
            )
          )
            return {
              id: assertion.id,
              status: 'unverified',
              code: 'REPLAY_TARGET_UNSUPPORTED',
            };
          const passed =
            (await target.isVisible()) &&
            (await target.innerText()) === assertion.text;
          return {
            id: assertion.id,
            status: passed ? 'passed' : 'failed',
            code: passed
              ? 'REPLAY_ASSERTION_PASSED'
              : 'REPLAY_ASSERTION_FAILED',
          };
        }),
      );
    checks.captions = [];
    for (const caption of input.expectations.captions)
      checks.captions.push(
        await run(caption.id, caption.atMs, async () => {
          if (
            !input.data.events.some(
              (event) =>
                event.type === 8 &&
                event.data.type === 'caption' &&
                event.data.text === caption.text,
            )
          )
            return {
              id: caption.id,
              status: 'failed',
              code: 'CAPTION_EVENT_MISSING',
            };
          const target = page.locator(
            '.rr-caption, .rr-player__caption, [data-rrweb-caption]',
          );
          if ((await target.count()) !== 1)
            return {
              id: caption.id,
              status: 'unverified',
              code: 'ANNOTATION_UNSUPPORTED',
            };
          const matches = async () =>
            (await target.isVisible()) &&
            (await target.innerText()) === caption.text;
          let passed = await matches();
          // Verify reconstruction after seeking away and back, not only initial text.
          await seek(0);
          await seek(caption.atMs);
          passed = passed && (await matches());
          return {
            id: caption.id,
            status: passed ? 'passed' : 'failed',
            code: passed ? 'CAPTION_SEEK_PASSED' : 'CAPTION_ASSERTION_FAILED',
          };
        }),
      );
    checks.privacy = [];
    for (const privacy of input.expectations.privacy)
      checks.privacy.push(
        await run(privacy.id, privacy.atMs, async () => {
          if (containsSentinel(input.data.events, privacy.sentinel))
            return {
              id: privacy.id,
              status: 'failed',
              code: 'PRIVACY_SENTINEL_FOUND',
            };
          const target = frame.locator(privacy.selector);
          if ((await target.count()) !== 1 || !(await target.isVisible()))
            return {
              id: privacy.id,
              status: 'unverified',
              code: 'PRIVACY_TARGET_UNAVAILABLE',
            };
          const value = await target.inputValue();
          const html = await frame.locator('html').innerHTML();
          const visibleText = await frame.locator('body').textContent();
          const passed =
            value.length > 0 &&
            /^\*+$/.test(value) &&
            !html.includes(privacy.sentinel) &&
            !visibleText?.includes(privacy.sentinel);
          return {
            id: privacy.id,
            status: passed ? 'passed' : 'failed',
            code: passed
              ? 'PRIVACY_SEEDED_INPUT_PASSED'
              : 'PRIVACY_MASK_FAILED',
          };
        }),
      );
    if (resourceFailure || playerError || !eventsMatched)
      checks.playback = {
        status: 'failed',
        code: resourceFailure
          ? 'PLAYBACK_RESOURCE_FAILED'
          : !eventsMatched
          ? 'BROWSER_EVIDENCE_CHANGED'
          : 'PLAYBACK_ERROR',
      };
  } catch {
    checks.playback = { status: 'failed', code: 'PLAYBACK_FAILED' };
  } finally {
    await browser.close().catch(() => undefined);
  }
  return checks;
}
