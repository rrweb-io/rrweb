// @vitest-environment happy-dom
import { EventType } from '@rrweb/types';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type QueueLike = {
  items: string[];
  add(value: string): void;
  clear(): void;
  length(): number;
  read(): string | undefined;
};

type MockState = {
  buffers: QueueLike[];
  lastRecordOptions?: Record<string, unknown>;
  lastWebsocketUrl?: string;
  addAnnotation: ReturnType<typeof vi.fn>;
  addCustomEvent: ReturnType<typeof vi.fn>;
  send: ReturnType<typeof vi.fn>;
  timestamp: number;
};

const mockState = vi.hoisted(
  (): MockState => ({
    buffers: [],
    addAnnotation: vi.fn(),
    addCustomEvent: vi.fn(),
    send: vi.fn(),
    timestamp: 100,
  }),
);

vi.mock('@rrweb/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@rrweb/utils')>()),
  nowTimestamp: () => mockState.timestamp,
}));

vi.mock('@rrweb/record', () => {
  const record = vi.fn((options: { emit?: (event: unknown) => void }) => {
    mockState.lastRecordOptions = options as Record<string, unknown>;
    options.emit?.({
      timestamp: 1,
      type: 4,
      data: {
        href: document.location.href,
        width: 1024,
        height: 768,
      },
    });
    return vi.fn();
  });
  record.addCustomEvent = mockState.addCustomEvent;
  record.addAnnotation = mockState.addAnnotation;
  record.freezePage = vi.fn();
  return { record };
});

vi.mock('websocket-ts', () => {
  class ArrayQueue {
    items: string[] = [];
    add(value: string) {
      this.items.push(value);
    }
    clear() {
      this.items = [];
    }
    length() {
      return this.items.length;
    }
    read() {
      return this.items.shift();
    }
  }

  class ExponentialBackoff {
    constructor(
      public readonly initial: number,
      public readonly exponent: number,
    ) {}
  }

  class Websocket {
    send = mockState.send;
    close = vi.fn();
    addEventListener = vi.fn();
  }

  class WebsocketBuilder {
    constructor(private readonly url: string) {}
    withBuffer(buffer: QueueLike) {
      mockState.buffers.push(buffer);
      return this;
    }
    withBackoff() {
      return this;
    }
    build() {
      mockState.lastWebsocketUrl = this.url;
      return new Websocket();
    }
  }

  return {
    ArrayQueue,
    ExponentialBackoff,
    Websocket,
    WebsocketBuilder,
    WebsocketEvent: {
      open: 'open',
      message: 'message',
      close: 'close',
    },
  };
});

function packageVersion(): string {
  const packageJson = JSON.parse(
    readFileSync(resolve(__dirname, '../package.json'), 'utf8'),
  ) as { version: string };
  return packageJson.version;
}

function setCurrentScript(script: HTMLScriptElement | null) {
  Object.defineProperty(document, 'currentScript', {
    configurable: true,
    value: script,
  });
}

async function importFreshClient() {
  vi.resetModules();
  mockState.buffers = [];
  mockState.lastRecordOptions = undefined;
  mockState.lastWebsocketUrl = undefined;
  mockState.timestamp = 100;
  return await import('../src/index');
}

function latestRecordingMetaPayload(): Record<string, unknown> {
  const [buffer] = mockState.buffers;
  expect(buffer).toBeDefined();
  const event = JSON.parse(buffer.items[0]) as {
    type: EventType;
    data: {
      tag: string;
      payload: Record<string, unknown>;
    };
  };
  expect(event.type).toBe(EventType.Custom);
  expect(event.data.tag).toBe('recording-meta');
  return event.data.payload;
}

function storedRecordingId(): string {
  const recordingId = sessionStorage.getItem(
    'rrweb-browser-client-recording-id',
  );
  expect(recordingId).toBeTruthy();
  return recordingId as string;
}

function expectBrowserClientDiagnostics(
  payload: Record<string, unknown>,
  expected: Record<string, unknown>,
) {
  expect(payload).toMatchObject({
    recordVersion: packageVersion(),
    recordCommitHash: expect.any(String),
    ...expected,
  });
  expect(payload.recordCommitHash).not.toBe('');
}

beforeEach(() => {
  sessionStorage.clear();
  document.body.innerHTML = '';
  setCurrentScript(null);
  window.history.replaceState({}, '', 'http://localhost/');
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('@rrweb/browser-client load diagnostics', () => {
  it('emits annotations immediately while recording', async () => {
    const client = await importFreshClient();
    const annotation = { type: 'caption', text: 'Save the project' } as const;

    expect(client.default).toHaveProperty(
      'addAnnotation',
      client.addAnnotation,
    );

    client.start({
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
      includePii: false,
      emit: () => undefined,
    });
    client.addAnnotation(annotation);

    expect(mockState.addAnnotation).toHaveBeenCalledWith(annotation);
    expect(mockState.buffers[0].items).not.toContainEqual(
      expect.stringContaining('Save the project'),
    );
  });

  it.each(['function', 'global'])(
    'delivers queued custom events and annotations once through %s emit',
    async (callbackType) => {
      const client = await importFreshClient();
      const emit = vi.fn();
      const annotation = {
        type: 'timelineMarker' as const,
        text: 'Checkpoint',
      };
      const payload = { value: 1 };
      client.addCustomEvent('before-start', payload);
      client.addAnnotation(annotation);
      payload.value = 2;
      annotation.text = 'Changed after enqueue';
      expect(emit).not.toHaveBeenCalled();
      mockState.timestamp = 200;
      Object.defineProperty(window, 'queuedEventEmit', {
        configurable: true,
        value: emit,
      });
      client.start({
        serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
        publicApiKey: 'public_key_rr_test',
        includePii: false,
        emit: callbackType === 'function' ? emit : 'queuedEventEmit',
      });
      const expected = [
        {
          type: EventType.Custom,
          timestamp: 100,
          data: { tag: 'before-start', payload: { value: 1 } },
        },
        {
          type: EventType.Annotation,
          timestamp: 100,
          data: { type: 'timelineMarker', text: 'Checkpoint' },
        },
      ].map((event, index) => ({
        ...event,
        // Each event carries its place in the recording, and the callback
        // sees the same number that is sent. The recorder's Meta event, left
        // out below, took 0.
        sequenceId: index + 1,
      }));
      expect(
        emit.mock.calls
          .map(([event]) => event)
          .filter((event) => event.type !== EventType.Meta),
      ).toEqual(expected);
      expect(
        mockState.send.mock.calls
          .map(([event]) => JSON.parse(event))
          .filter((event) => event.type !== EventType.Meta),
      ).toEqual(expected);
      expect(mockState.addAnnotation).not.toHaveBeenCalled();
      expect(mockState.addCustomEvent).not.toHaveBeenCalled();
      expect(
        mockState.buffers[0].items.map((item) => JSON.parse(item).data.tag),
      ).toEqual(['recording-meta']);
      client.stop(false);
      delete (window as unknown as Record<string, unknown>).queuedEventEmit;
    },
  );

  it('clears queued events on stop and delivers new events only to the next recording', async () => {
    const client = await importFreshClient();
    client.addCustomEvent('discarded', {});
    client.addAnnotation({ type: 'caption', text: 'Discarded' });
    client.stop(false);
    const emit = vi.fn();
    const options = {
      publicApiKey: 'public_key_rr_test',
      includePii: false,
      emit,
    };
    client.start(options);
    expect(emit.mock.calls.map(([event]) => event.type)).toEqual([
      EventType.Meta,
    ]);
    client.stop(false);
    emit.mockClear();
    mockState.send.mockClear();
    client.addCustomEvent('next-session', {});
    client.addAnnotation({ type: 'caption', text: 'Next session' });
    client.start(options);
    expect(emit.mock.calls.map(([event]) => event.type)).toEqual([
      EventType.Meta,
      EventType.Custom,
      EventType.Annotation,
    ]);
    expect(mockState.send).toHaveBeenCalledTimes(3);
    client.stop(false);
  });

  it('adds programmatic diagnostics without jsSource by default', async () => {
    const client = await importFreshClient();

    client.start({
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
      includePii: false,
      autostart: false,
      emit: () => undefined,
    });

    const payload = latestRecordingMetaPayload();
    expectBrowserClientDiagnostics(payload, {
      jsEntrypoint: 'programmatic',
    });
    expect(payload).not.toHaveProperty('jsSource');
  });

  it.each([false, undefined])(
    'omits webdriver metadata when navigator.webdriver is %s',
    async (webdriver) => {
      const client = await importFreshClient();
      vi.stubGlobal('navigator', { webdriver });
      try {
        client.start({
          publicApiKey: 'public_key_rr_test',
          includePii: false,
          meta: { webdriver: true },
        });

        expect(latestRecordingMetaPayload()).not.toHaveProperty('webdriver');
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it.each([202, 503])(
    'resumes a recording after metadata POST returns %s',
    async (status) => {
      let client = await importFreshClient();
      const options = { publicApiKey: 'public_key_rr_test', includePii: false };
      vi.stubGlobal('navigator', { webdriver: true });
      const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
      fetchMock.mockResolvedValueOnce(new Response(null, { status }));
      vi.stubGlobal('fetch', fetchMock);
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      try {
        client.start(options);
        const recordingId = storedRecordingId();
        expect(latestRecordingMetaPayload()).toMatchObject({
          includePii: false,
          webdriver: true,
        });
        client.stop(false);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));

        client = await importFreshClient();
        client.start(options);
        expect(storedRecordingId()).toBe(recordingId);
        if (status === 202) {
          expect(latestRecordingMetaPayload()).not.toHaveProperty('webdriver');
        } else {
          expect(latestRecordingMetaPayload()).toHaveProperty(
            'webdriver',
            true,
          );
        }
        client.stop(true);
        expect(
          sessionStorage.getItem(
            `rrweb-browser-client-webdriver:${recordingId}`,
          ),
        ).toBeNull();

        client = await importFreshClient();
        client.start(options);
        expect(storedRecordingId()).not.toBe(recordingId);
        expect(latestRecordingMetaPayload()).toHaveProperty('webdriver', true);
      } finally {
        client.stop(true);
        consoleError.mockRestore();
        vi.unstubAllGlobals();
      }
    },
  );

  it.each([
    'enabled',
    'disabled',
    'denied',
    'stopped',
    'partial',
    'unsupported',
    'empty',
    'overridden',
    'updated',
  ] as const)(
    'handles user-agent client hints when recording is %s',
    async (scenario) => {
      const client = await importFreshClient();
      const hints = {
        model: 'Pixel 8',
        platformVersion: '15.0.0',
        architecture: 'arm',
      };
      const userAgentData = {
        brands: [{ brand: 'Chromium', version: '130' }],
        mobile: false,
        platform: 'Android',
      };
      const getHighEntropyValues = vi.fn(async () => {
        if (scenario === 'denied') throw new Error('Client hints denied');
        if (scenario === 'partial') {
          return { ...userAgentData, model: hints.model, architecture: '' };
        }
        if (scenario === 'empty') {
          return { model: '', platformVersion: '', architecture: '' };
        }
        return { ...userAgentData, ...hints };
      });
      vi.stubGlobal('navigator', {
        language: 'en',
        userAgentData: {
          ...userAgentData,
          getHighEntropyValues:
            scenario === 'unsupported' ? undefined : getHighEntropyValues,
        },
      });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(null, { status: 202 })),
      );
      try {
        client.start({
          publicApiKey: 'public_key_rr_test',
          includePii: scenario !== 'disabled',
          meta:
            scenario === 'overridden' ? { model: 'Custom model' } : undefined,
        });
        const initialPayload = latestRecordingMetaPayload();
        for (const key of Object.keys(hints)) {
          if (scenario === 'overridden' && key === 'model') {
            expect(initialPayload).toHaveProperty(key, 'Custom model');
          } else {
            expect(initialPayload).not.toHaveProperty(key);
          }
        }
        if (scenario === 'disabled') {
          for (const key of Object.keys(userAgentData)) {
            expect(initialPayload).not.toHaveProperty(key);
          }
        } else {
          expect(initialPayload).toMatchObject(userAgentData);
        }
        if (scenario === 'unsupported' || scenario === 'disabled') {
          expect(getHighEntropyValues).not.toHaveBeenCalled();
        } else {
          expect(getHighEntropyValues).toHaveBeenCalledTimes(1);
          expect(getHighEntropyValues).toHaveBeenCalledWith([
            'model',
            'platformVersion',
            'architecture',
          ]);
        }
        if (scenario === 'updated') client.addMeta({ model: 'Custom model' });
        if (scenario === 'stopped') client.stop(true);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));

        const updates = mockState.send.mock.calls
          .map(([event]) => JSON.parse(event))
          .filter((event) => event.data.tag === 'recording-meta');
        const expectedPayloads = [];
        if (scenario === 'enabled') expectedPayloads.push(hints);
        if (scenario === 'partial')
          expectedPayloads.push({ model: hints.model });
        if (scenario === 'overridden' || scenario === 'updated') {
          expectedPayloads.push({
            platformVersion: hints.platformVersion,
            architecture: hints.architecture,
          });
        }
        expect(updates.map((event) => event.data.payload)).toEqual(
          expectedPayloads,
        );
        if (updates.length) expect(updates[0]).not.toHaveProperty('sequenceId');
        if (scenario === 'stopped')
          expect(mockState.buffers[0].items).toEqual([]);
      } finally {
        client.stop(true);
        vi.unstubAllGlobals();
      }
    },
  );

  it('uses the default api.rrweb.com endpoint for programmatic start without serverUrl', async () => {
    const client = await importFreshClient();

    client.start({
      publicApiKey: 'public_key_rr_test',
      includePii: false,
      autostart: false,
      emit: () => undefined,
    });

    expect(mockState.lastWebsocketUrl).toBe(
      `wss://api.rrweb.com/recordings/${storedRecordingId()}/events/ws?token=public_key_rr_test`,
    );
  });

  it('uses an explicit serverUrl for programmatic start', async () => {
    const client = await importFreshClient();

    client.start({
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
      includePii: false,
      autostart: false,
      emit: () => undefined,
    });

    expect(mockState.lastWebsocketUrl).toBe(
      `ws://localhost:8787/recordings/${storedRecordingId()}/events/ws?token=public_key_rr_test`,
    );
  });

  it('sanitizes explicit programmatic jsSource and strips diagnostics before record()', async () => {
    const client = await importFreshClient();

    client.start({
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
      includePii: false,
      autostart: false,
      jsSource: 'https://example.com/recorder.js?token=secret#section',
      jsEntrypoint: 'internal-loader',
      emit: () => undefined,
    });

    expect(latestRecordingMetaPayload()).toMatchObject({
      jsSource: 'https://example.com/recorder.js',
      jsEntrypoint: 'internal-loader',
    });
    expect(mockState.lastRecordOptions).not.toHaveProperty('jsSource');
    expect(mockState.lastRecordOptions).not.toHaveProperty('jsEntrypoint');
  });

  it('uses script-tag diagnostics from currentScript', async () => {
    const script = document.createElement('script');
    script.src =
      'https://cdn.rrweb.com/browser-client/current/browser-client.umd.min.cjs?v=123#loaded';
    script.setAttribute('autostart', '');
    script.text = JSON.stringify({
      publicApiKey: 'public_key_rr_test',
      includePii: false,
      emit: 'emitFnName',
    });
    (window as unknown as Record<string, unknown>).emitFnName = () => undefined;
    setCurrentScript(script);

    await importFreshClient();

    expectBrowserClientDiagnostics(latestRecordingMetaPayload(), {
      jsSource:
        'https://cdn.rrweb.com/browser-client/current/browser-client.umd.min.cjs',
      jsEntrypoint: 'script-tag',
    });
    expect(mockState.lastWebsocketUrl).toContain('wss://api.rrweb.com/');
  });

  it('uses data-rrweb-entrypoint for bookmarklet script loads', async () => {
    const script = document.createElement('script');
    script.src =
      'https://cdn.rrweb.com/browser-client/next/browser-client.umd.min.cjs';
    script.dataset.rrwebEntrypoint = 'bookmarklet';
    script.setAttribute('autostart', '');
    script.text = JSON.stringify({
      publicApiKey: 'public_key_rr_test',
      includePii: false,
      emit: 'emitFnName',
    });
    (window as unknown as Record<string, unknown>).emitFnName = () => undefined;
    setCurrentScript(script);

    await importFreshClient();

    expect(latestRecordingMetaPayload()).toMatchObject({
      jsSource:
        'https://cdn.rrweb.com/browser-client/next/browser-client.umd.min.cjs',
      jsEntrypoint: 'bookmarklet',
    });
  });

  it('prevents user metadata from overriding diagnostics', async () => {
    const client = await importFreshClient();

    client.start({
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
      includePii: false,
      autostart: false,
      meta: {
        recordVersion: 'wrong',
        recordCommitHash: 'wrong',
        jsEntrypoint: 'wrong',
        jsSource: 'https://wrong.example/recorder.js',
      },
      jsSource: 'https://example.com/right.js?token=secret#hash',
      jsEntrypoint: 'programmatic',
      emit: () => undefined,
    });

    expectBrowserClientDiagnostics(latestRecordingMetaPayload(), {
      jsSource: 'https://example.com/right.js',
      jsEntrypoint: 'programmatic',
    });
  });
});

describe('@rrweb/browser-client device metadata', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const chromeUA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
  const firefoxUA =
    'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
  // what Safari on iPadOS sends by default, identical to Safari on a Mac
  const macSafariUA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15';
  const androidUA =
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
  const chromeBrands = [
    { brand: 'Not?A_Brand', version: '99' },
    { brand: 'Chromium', version: '130' },
    { brand: 'Google Chrome', version: '130' },
  ];
  const throws = () => {
    throw new Error('blocked');
  };

  type Device = {
    userAgent?: unknown;
    userAgentData?: unknown;
    maxTouchPoints?: unknown;
    // the value of the `pointer` media feature, or a matchMedia replacement
    pointer?: 'coarse' | 'fine' | 'none' | (() => never) | null;
  };

  function stubDevice({ pointer, ...navigatorProps }: Device) {
    const stub = Object.create(navigator) as Navigator;
    for (const name of ['userAgent', 'userAgentData', 'maxTouchPoints']) {
      const value = navigatorProps[name as keyof typeof navigatorProps];
      Object.defineProperty(
        stub,
        name,
        typeof value === 'function'
          ? { get: value as () => unknown }
          : { value },
      );
    }
    vi.stubGlobal('navigator', stub);
    vi.stubGlobal(
      'matchMedia',
      typeof pointer === 'string'
        ? (query: string) => ({ matches: query === `(pointer: ${pointer})` })
        : pointer ?? undefined,
    );
  }

  async function startedPayload(config: Record<string, unknown> = {}) {
    const client = await importFreshClient();
    client.start({
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
      includePii: true,
      emit: () => undefined,
      ...config,
    });
    return latestRecordingMetaPayload();
  }

  const deviceKeys = [
    'userAgent',
    'brands',
    'mobile',
    'platform',
    'maxTouchPoints',
    'primaryPointer',
  ];

  function devicePayload(payload: Record<string, unknown>) {
    return Object.fromEntries(
      Object.entries(payload).filter(([key]) => deviceKeys.includes(key)),
    );
  }

  it.each<[string, Device, Record<string, unknown>]>([
    [
      'Chromium with userAgentData, mouse only',
      {
        userAgent: chromeUA,
        userAgentData: { brands: chromeBrands, mobile: false },
        maxTouchPoints: 0,
        pointer: 'fine',
      },
      {
        userAgent: chromeUA,
        brands: chromeBrands,
        mobile: false,
        maxTouchPoints: 0,
        primaryPointer: 'fine',
      },
    ],
    [
      'Firefox, which has no userAgentData',
      { userAgent: firefoxUA, maxTouchPoints: 0, pointer: 'fine' },
      { userAgent: firefoxUA, maxTouchPoints: 0, primaryPointer: 'fine' },
    ],
    [
      'a Mac running Safari',
      { userAgent: macSafariUA, maxTouchPoints: 0, pointer: 'fine' },
      { userAgent: macSafariUA, maxTouchPoints: 0, primaryPointer: 'fine' },
    ],
    [
      'an iPad reporting as a Mac, told apart by its touch points',
      { userAgent: macSafariUA, maxTouchPoints: 5, pointer: 'coarse' },
      { userAgent: macSafariUA, maxTouchPoints: 5, primaryPointer: 'coarse' },
    ],
    [
      'a touchscreen laptop, whose primary pointer is still fine',
      {
        userAgent: chromeUA,
        userAgentData: { brands: chromeBrands, mobile: false },
        maxTouchPoints: 10,
        pointer: 'fine',
      },
      {
        userAgent: chromeUA,
        brands: chromeBrands,
        mobile: false,
        maxTouchPoints: 10,
        primaryPointer: 'fine',
      },
    ],
    [
      'an Android phone',
      {
        userAgent: androidUA,
        userAgentData: { brands: chromeBrands, mobile: true },
        maxTouchPoints: 5,
        pointer: 'coarse',
      },
      {
        userAgent: androidUA,
        brands: chromeBrands,
        mobile: true,
        maxTouchPoints: 5,
        primaryPointer: 'coarse',
      },
    ],
    [
      'a device with no pointer',
      { userAgent: chromeUA, maxTouchPoints: 0, pointer: 'none' },
      { userAgent: chromeUA, maxTouchPoints: 0, primaryPointer: 'none' },
    ],
    [
      'userAgentData without brands',
      {
        userAgent: chromeUA,
        userAgentData: { brands: [] },
        maxTouchPoints: 0,
        pointer: 'fine',
      },
      { userAgent: chromeUA, maxTouchPoints: 0, primaryPointer: 'fine' },
    ],
    [
      'every API missing',
      {},
      // undefined is dropped from the JSON that is sent
      { primaryPointer: 'unknown' },
    ],
    [
      'every API throwing',
      {
        userAgent: throws,
        userAgentData: throws,
        maxTouchPoints: throws,
        pointer: throws,
      },
      { userAgent: 'unknown', primaryPointer: 'unknown' },
    ],
  ])('describes %s', async (_, device, expected) => {
    stubDevice(device);

    const payload = await startedPayload();

    expect(devicePayload(payload)).toEqual(expected);
    // the rest of the metadata is unaffected and recording has started
    expect(payload).toMatchObject({ screenWidth: screen.width });
    expect(mockState.lastRecordOptions).toBeDefined();
  });

  it('lets options.meta override the device metadata', async () => {
    stubDevice({ userAgent: firefoxUA, maxTouchPoints: 0, pointer: 'fine' });
    const meta = { userAgent: 'custom', maxTouchPoints: 2 };

    expect(await startedPayload({ meta })).toMatchObject(meta);
  });

  it('sends no device metadata without includePii', async () => {
    stubDevice({
      userAgent: chromeUA,
      userAgentData: { brands: chromeBrands },
      maxTouchPoints: 10,
      pointer: 'fine',
    });

    const payload = await startedPayload({ includePii: false });

    expect(devicePayload(payload)).toEqual({});
  });
});

describe('@rrweb/browser-client HTTP fallback batching', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function queueEvents() {
    vi.useFakeTimers();
    const client = await importFreshClient();
    client.start({
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
    });
    const [buffer] = mockState.buffers;
    buffer.clear();
    const events = Array.from({ length: 5 }, (_, id) =>
      JSON.stringify({ id, payload: 'x'.repeat(30000) }),
    );
    events.forEach((event) => buffer.add(event));
    return { buffer };
  }

  it('uploads each queued event once across successful batches', async () => {
    const fetchMock = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>(
      async () => new Response(null, { status: 202 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { buffer } = await queueEvents();

    await vi.advanceTimersByTimeAsync(5000);

    expect(
      fetchMock.mock.calls.map(([, init]) =>
        String(init?.body)
          .split('\n')
          .map((event) => JSON.parse(event).id),
      ),
    ).toEqual([[0, 1], [2, 3], [4]]);
    expect(buffer.length()).toBe(0);
  });

  it('requeues only the failed batch, not earlier successful batches', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(new Response('{}', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { buffer } = await queueEvents();

    await vi.advanceTimersByTimeAsync(5000);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(buffer.items.map((event) => JSON.parse(event).id)).toEqual([
      2, 3, 4,
    ]);
  });

  it('requeues the failed batch ahead of events buffered during the request', async () => {
    const fetchMock = vi.fn(async () => {
      const [buffer] = mockState.buffers;
      buffer.add(JSON.stringify({ id: 99, payload: 'x'.repeat(30000) }));
      return new Response('{}', { status: 502 });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { buffer } = await queueEvents();

    await vi.advanceTimersByTimeAsync(5000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(buffer.items.map((event) => JSON.parse(event).id)).toEqual([
      0, 1, 2, 3, 4, 99,
    ]);
  });
});
