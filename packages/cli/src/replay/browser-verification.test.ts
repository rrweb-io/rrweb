import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { eventsResponseSchema } from './api-contracts.js';
import { verifyBrowser } from './browser-verification.js';
import { verificationExpectationsSchema } from './verification-contracts.js';
import type { VerifiedShareData } from './replay-api.js';

// Opt-in real player assets. No CDN requests, uploads or shares are created.
const playerJs = process.env.RRWEB_VERIFY_PLAYER_JS;
const playerCss = process.env.RRWEB_VERIFY_PLAYER_CSS;
const events = [
  {
    type: 4,
    timestamp: 1000,
    data: { href: 'https://synthetic.test/', width: 800, height: 600 },
  },
  {
    type: 2,
    timestamp: 1001,
    data: {
      initialOffset: { top: 0, left: 0 },
      node: {
        type: 0,
        id: 1,
        childNodes: [
          { type: 1, id: 2, name: 'html', publicId: '', systemId: '' },
          {
            type: 2,
            id: 3,
            tagName: 'html',
            attributes: {},
            childNodes: [
              {
                type: 2,
                id: 4,
                tagName: 'body',
                attributes: {},
                childNodes: [
                  {
                    type: 2,
                    id: 5,
                    tagName: 'div',
                    attributes: {
                      id: 'result',
                      style: 'width:100px;height:20px',
                    },
                    childNodes: [
                      {
                        type: 2,
                        id: 8,
                        tagName: 'span',
                        attributes: {},
                        childNodes: [
                          { type: 3, id: 6, textContent: 'Pending' },
                        ],
                      },
                    ],
                  },
                  {
                    type: 2,
                    id: 7,
                    tagName: 'input',
                    attributes: {
                      id: 'secret',
                      type: 'text',
                      value: '********',
                    },
                    childNodes: [],
                  },
                ],
              },
            ],
          },
        ],
      },
    },
  },
  {
    type: 3,
    timestamp: 1800,
    data: {
      source: 0,
      adds: [],
      removes: [],
      attributes: [],
      texts: [{ id: 6, value: 'Done' }],
    },
  },
  {
    type: 8,
    timestamp: 1900,
    data: { type: 'caption', text: 'Done recorded' },
  },
  {
    type: 5,
    timestamp: 4000,
    data: { tag: 'verification-complete', payload: {} },
  },
];
let currentEvents: VerifiedShareData['events'] = events;
let text = JSON.stringify(currentEvents);
let omitSlider = false;
let origin = '';
let broken = false;
let captionsEnabled = true;
const server = createServer(async (request, response) => {
  if (request.url === '/shares/test') {
    response.writeHead(303, { location: '/shares/test/player' });
    response.end();
    return;
  }
  if (request.url === '/shares/test/events') {
    response.setHeader('content-type', 'application/json');
    response.end(text);
    return;
  }
  if (request.url === '/player.js' || request.url === '/style.css') {
    if (broken) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.setHeader(
      'content-type',
      request.url.endsWith('.js') ? 'text/javascript' : 'text/css',
    );
    response.end(
      await readFile(request.url.endsWith('.js') ? playerJs! : playerCss!),
    );
    return;
  }
  response.setHeader('content-type', 'text/html');
  response.end(
    `<!doctype html><link rel="stylesheet" href="/style.css"><div id="player-container"></div><script type="module">import Player from '/player.js'; const events=await (await fetch('/shares/test/events')).json();const player=new Player({target:document.getElementById('player-container'),props:{events,autoPlay:false,showCaptions:${captionsEnabled},skipInactive:false,width:800,height:600}});player.getReplayer().pause(0);requestAnimationFrame(()=>requestAnimationFrame(()=>{const ready=document.createElement('div');ready.id='recording-player-ready';ready.hidden=true;document.body.append(ready);${
      omitSlider
        ? "document.querySelector('.rr-progress__slider')?.remove();"
        : ''
    }}));</script>`,
  );
});
describe.skipIf(!playerJs || !playerCss)(
  'real signed-out player with synthetic recording',
  () => {
    beforeAll(async () => {
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error();
      origin = `http://127.0.0.1:${address.port}`;
    });
    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const run = async (
      overrides: Record<string, unknown> = {},
      maxDurationSeconds?: number,
    ) => {
      const expectations = verificationExpectationsSchema.parse({
        schemaVersion: 'rrweb.expectations/1',
        assertions: [
          { id: 'result', atMs: 1500, selector: '#result', text: 'Done' },
        ],
        captions: [{ id: 'caption', atMs: 1500, text: 'Done recorded' }],
        privacy: [
          {
            id: 'mask',
            atMs: 1500,
            selector: '#secret',
            sentinel: 'seeded-secret',
          },
        ],
        ...overrides,
      });
      return verifyBrowser({
        artifactUrl: `${origin}/shares/test`,
        data: {
          events: eventsResponseSchema.parse(currentEvents),
          eventsSha256: createHash('sha256').update(text).digest('hex'),
          playerUrl: `${origin}/shares/test/player`,
          eventsUrl: `${origin}/shares/test/events`,
        },
        expectations,
        maxDurationSeconds,
      });
    };
    it('executes playback, mutation, caption seeking and seeded input privacy', async () => {
      const checks = await run();
      expect(checks.playback).toEqual({
        status: 'passed',
        code: 'PLAYBACK_EXECUTED',
      });
      expect(checks.assertions[0]?.status).toBe('passed');
      expect(checks.captions[0]?.status).toBe('passed');
      expect(checks.privacy[0]?.status).toBe('passed');
    }, 20_000);
    it('rejects a sentinel exposed only in plugin metadata', async () => {
      currentEvents = events.map((event, index) =>
        index === 0 ? { ...event, plugin: { input: 'seeded-secret' } } : event,
      );
      text = JSON.stringify(currentEvents);
      try {
        const checks = await run({ assertions: [], captions: [] });
        expect(checks.privacy[0]?.code).toBe('PRIVACY_SENTINEL_FOUND');
      } finally {
        currentEvents = events;
        text = JSON.stringify(events);
      }
    }, 20_000);
    it('fails a missing result and reports absent privacy targets', async () => {
      const checks = await run({
        assertions: [
          { id: 'missing', atMs: 1500, selector: '#missing', text: 'Done' },
        ],
        privacy: [
          {
            id: 'mask',
            atMs: 1500,
            selector: '#missing',
            sentinel: 'seeded-secret',
          },
        ],
      });
      expect(checks.assertions[0]?.code).toBe('REPLAY_ASSERTION_FAILED');
      expect(checks.privacy[0]?.status).toBe('unverified');
    }, 20_000);
    it('rejects hidden descendant text inside a visible result container', async () => {
      currentEvents = [
        ...events.slice(0, 2),
        {
          type: 3,
          timestamp: 1500,
          data: {
            source: 0,
            adds: [],
            removes: [],
            texts: [],
            attributes: [{ id: 8, attributes: { hidden: '' } }],
          },
        },
        ...events.slice(2),
      ];
      text = JSON.stringify(currentEvents);
      try {
        const checks = await run({ captions: [], privacy: [] });
        expect(checks.playback.status).toBe('passed');
        expect(checks.assertions[0]?.code).toBe('REPLAY_ASSERTION_FAILED');
      } finally {
        currentEvents = events;
        text = JSON.stringify(events);
      }
    }, 20_000);
    it('reports unavailable captions and fails seeded data leaks', async () => {
      captionsEnabled = false;
      try {
        const checks = await run({
          privacy: [
            { id: 'leak', atMs: 1500, selector: '#secret', sentinel: 'Done' },
          ],
        });
        expect(checks.captions[0]?.status).toBe('unverified');
        expect(checks.privacy[0]?.code).toBe('PRIVACY_SENTINEL_FOUND');
      } finally {
        captionsEnabled = true;
      }
    }, 20_000);
    it('verifies a six-minute journey at a checkpoint after four minutes', async () => {
      currentEvents = events.map((event) => ({
        ...event,
        timestamp:
          event.type === 3
            ? 240800
            : event.type === 8
            ? 240900
            : event.type === 5
            ? 361000
            : event.timestamp,
      }));
      text = JSON.stringify(currentEvents);
      try {
        const checkpoints = {
          assertions: [
            {
              id: 'long-result',
              atMs: 240500,
              selector: '#result',
              text: 'Done',
            },
          ],
          captions: [
            { id: 'long-caption', atMs: 240500, text: 'Done recorded' },
          ],
          privacy: [],
        };
        const checks = await run(checkpoints);
        expect(checks.playback.status).toBe('passed');
        expect(checks.assertions[0]?.status).toBe('passed');
        expect(checks.captions[0]?.status).toBe('passed');
        const timing = checks.assertions[0]?.timing;
        expect(timing?.requestedMs).toBe(240500);
        expect(
          Math.abs((timing?.observedMs ?? Infinity) - 240500),
        ).toBeLessThanOrEqual(100);
        const limited = await run(checkpoints, 60);
        expect(limited.playback.code).toBe('PLAYBACK_DURATION_LIMIT');
        expect(limited.assertions[0]?.status).toBe('unverified');
      } finally {
        currentEvents = events;
        text = JSON.stringify(events);
      }
    }, 30_000);
    it('allows an explicit two-hour duration limit and rejects unavailable timing controls', async () => {
      currentEvents = events.map((event) => ({
        ...event,
        timestamp: event.type === 5 ? 7201000 : event.timestamp,
      }));
      text = JSON.stringify(currentEvents);
      try {
        const checkpoints = {
          assertions: [
            {
              id: 'two-hour-result',
              atMs: 240501,
              selector: '#result',
              text: 'Done',
            },
          ],
          captions: [],
          privacy: [],
        };
        expect((await run(checkpoints)).playback.code).toBe(
          'PLAYBACK_DURATION_LIMIT',
        );
        const checks = await run(checkpoints, 7200);
        expect(checks.playback.status).toBe('passed');
        expect(checks.assertions[0]?.status).toBe('passed');
        omitSlider = true;
        const unsupported = await run(checkpoints, 7200);
        expect(unsupported.assertions[0]?.code).toBe(
          'CHECKPOINT_TIMING_UNVERIFIED',
        );
      } finally {
        currentEvents = events;
        text = JSON.stringify(events);
        omitSlider = false;
      }
    }, 30_000);
    it('fails missing player JS/CSS rather than passing an HTML shell', async () => {
      broken = true;
      try {
        const checks = await run();
        expect(checks.playback.status).toBe('failed');
        expect(checks.assertions[0]?.status).toBe('unverified');
      } finally {
        broken = false;
      }
    }, 20_000);
  },
);
