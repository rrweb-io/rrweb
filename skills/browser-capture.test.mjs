import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const guide = readFileSync(
  new URL('./rrweb-proof/references/browser-capture.md', import.meta.url),
  'utf8',
);
const example = guide
  .split('## Official fallback')[1]
  .split('```ts')[1]
  .split('```')[0];

for (const agent of ['unknown', 'claude-code']) {
  test(`capture example attributes the recording to rrweb-proof and ${agent}`, async () => {
    const source =
      agent === 'unknown'
        ? example
        : example.replace(
            "const agentSlug = 'unknown';",
            `const agentSlug = '${agent}';`,
          );
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    });
    let options;
    const client = {
      start(value) {
        options = value;
      },
      addAnnotation() {},
      addCustomEvent() {},
      getRecordingId: () => 'test-recording',
      stop() {},
    };
    const page = {
      goto() {},
      addScriptTag() {},
      evaluate: async (fn, arg) => fn(arg),
      getByRole: () => ({ click() {} }),
      getByTestId() {},
      waitForTimeout() {},
      close: async () => {},
    };
    await runInNewContext(`(async () => {\n${outputText}\n})()`, {
      browser: {
        newContext: () => ({ newPage: () => page, close: async () => {} }),
      },
      window: { rrwebBrowserClient: client },
      localTestUrl: 'http://localhost/',
      captureKeyPath: 'test-key',
      resolvePublicCaptureKey: () => 'public-key',
      expect: () => ({ toHaveText() {} }),
    });
    assert.deepEqual(structuredClone(options), {
      publicApiKey: 'public-key',
      jsEntrypoint: 'skill',
      meta: { skill: 'rrweb-proof', agent },
      includePii: false,
      maskAllInputs: true,
    });
  });
}
