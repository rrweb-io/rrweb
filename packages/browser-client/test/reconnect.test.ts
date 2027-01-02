// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

type Listener = (socket: unknown, event: unknown) => void;

type QueueLike = {
  items: string[];
  add(value: string): void;
  clear(): void;
  length(): number;
  read(): string | undefined;
};

type MockSocket = {
  readyState: number;
  sent: string[];
  listeners: Record<string, Listener[]>;
  buffer: QueueLike;
  send(data: string): void;
  dispatch(type: string, event?: unknown): void;
  drop(): void;
  reopen(): void;
};

const mockState = vi.hoisted(() => ({
  sockets: [] as MockSocket[],
  emit: undefined as ((event: unknown) => void) | undefined,
  record: undefined as ReturnType<typeof vi.fn> | undefined,
  stopFns: [] as ReturnType<typeof vi.fn>[],
  syncInitial: undefined as unknown[] | undefined,
}));

vi.mock('@rrweb/record', () => {
  const record = vi.fn((options: { emit?: (event: unknown) => void }) => {
    mockState.emit = options.emit;
    const initial = mockState.syncInitial;
    mockState.syncInitial = undefined;
    initial?.forEach((item) => options.emit?.(item));
    const stopFn = vi.fn();
    mockState.stopFns.push(stopFn);
    return stopFn;
  });
  mockState.record = record;
  record.addCustomEvent = vi.fn();
  record.addAnnotation = vi.fn();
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

  class ExponentialBackoff {}

  class Websocket {
    readyState = 0;
    sent: string[] = [];
    listeners: Record<string, Listener[]> = {};
    closedByUser = false;
    constructor(readonly buffer: QueueLike) {}
    close() {
      this.closedByUser = true;
      this.readyState = 3;
    }
    addEventListener(type: string, listener: Listener) {
      (this.listeners[type] ??= []).push(listener);
    }
    send(data: string) {
      if (this.closedByUser) return;
      if (this.readyState === 1) {
        this.sent.push(data);
      } else {
        this.buffer.add(data);
      }
    }
    dispatch(type: string, event: unknown = {}) {
      (this.listeners[type] ?? []).forEach((listener) => listener(this, event));
    }
    drop() {
      this.readyState = 3;
      this.dispatch('close');
    }
    reopen() {
      this.readyState = 1;
      this.dispatch('open');
      for (
        let item = this.buffer.read();
        item !== undefined;
        item = this.buffer.read()
      ) {
        this.send(item);
      }
    }
  }

  class WebsocketBuilder {
    private buffer!: QueueLike;
    withBuffer(buffer: QueueLike) {
      this.buffer = buffer;
      return this;
    }
    withBackoff() {
      return this;
    }
    build() {
      const socket = new Websocket(this.buffer);
      mockState.sockets.push(socket as unknown as MockSocket);
      return socket;
    }
  }

  return {
    ArrayQueue,
    ExponentialBackoff,
    Websocket,
    WebsocketBuilder,
    WebsocketEvent: { open: 'open', message: 'message', close: 'close' },
  };
});

const event = (id: number) => ({ type: 3, timestamp: id, data: { id } });

function ids(payloads: string[]): number[] {
  return payloads
    .flatMap((payload) => payload.split('\n'))
    .map((line) => JSON.parse(line) as { data: { id?: number } })
    .map((parsed) => parsed.data.id)
    .filter((id): id is number => id !== undefined);
}

function deferredFetch() {
  let resolve!: (response: Response) => void;
  let reject!: (error: unknown) => void;
  const first = new Promise<Response>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const fetchMock = vi
    .fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
    .mockReturnValueOnce(first)
    .mockImplementation(async () => new Response(null, { status: 202 }));
  vi.stubGlobal('fetch', fetchMock);
  return {
    resolve,
    reject,
    urls: () => fetchMock.mock.calls.map(([url]) => String(url)),
    bodies: () => fetchMock.mock.calls.map(([, init]) => String(init?.body)),
  };
}

async function startClient(
  initial?: unknown[],
  extraOptions?: Partial<Parameters<typeof import('../src/index')['start']>[0]>,
) {
  vi.useFakeTimers();
  vi.resetModules();
  mockState.sockets = [];
  mockState.emit = undefined;
  mockState.stopFns = [];
  mockState.syncInitial = undefined;
  mockState.record?.mockClear();
  const client = await import('../src/index');
  client.start({
    // The reconnect fixtures start with an incremental event unless given a snapshot.
    recordDOM: initial !== undefined,
    serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
    publicApiKey: 'public_key_rr_test',
    ...extraOptions,
  });
  const emit = mockState.emit!;
  (initial ?? [event(1)]).forEach(emit);
  const [socket] = mockState.sockets;
  return { client, emit, socket };
}

describe('@rrweb/browser-client reconnect behaviour', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const meta = () => ({ type: 4, timestamp: 1, data: {} });
  const snapshot = (text: string) => ({
    type: 2,
    timestamp: 2,
    data: { text },
  });

  /** What a server received, in order: each event's name and number. */
  const received = (payloads: string[]) =>
    payloads
      .flatMap((payload) => payload.split('\n'))
      .map((line) => {
        const { type, sequenceId, data } = JSON.parse(line) as {
          type: number;
          sequenceId?: number;
          data: { id?: number; tag?: string };
        };
        const name = data.tag ?? data.id ?? (type === 2 ? 'snapshot' : 'meta');
        return sequenceId === undefined ? name : `${name} #${sequenceId}`;
      });

  it.each([
    [512, 'socket', 'x'],
    [999_999, 'socket', 'x'],
    [1_000_000, 'socket', 'x'],
    [1_000_001, 'POST', 'x'],
    [999_999, 'socket', '快'],
    [1_000_000, 'socket', '快'],
    [1_000_001, 'POST', '快'],
  ] as const)(
    'routes a %i-byte snapshot over %s (%s)',
    async (size, route, char) => {
      const post = deferredFetch();
      sessionStorage.clear();
      const pad =
        size - JSON.stringify({ ...snapshot(''), sequenceId: 1 }).length;
      const bytes = new Blob([char]).size;
      const frame = snapshot(
        char.repeat(Math.floor(pad / bytes)) + 'x'.repeat(pad % bytes),
      );
      const { client } = await startClient([meta(), frame]);
      expect(new Blob([JSON.stringify(frame)]).size).toBe(size);
      post.resolve(new Response(null, { status: 202 }));
      await vi.advanceTimersByTimeAsync(0);
      const [socket] = mockState.sockets;
      socket.reopen();
      await vi.advanceTimersByTimeAsync(15_000);
      const line = JSON.stringify(frame);
      expect(socket.sent.includes(line)).toBe(route === 'socket');
      expect(post.bodies()).toHaveLength(route === 'POST' ? 1 : 0);
      if (route === 'POST') expect(post.bodies()[0].endsWith(line)).toBe(true);
      client.stop(true);
    },
  );

  it.each(['快', '💡'])(
    'routes a large %s snapshot by UTF-8 bytes',
    async (char) => {
      const post = deferredFetch();
      const frame = snapshot(char.repeat(400_000));
      const { client } = await startClient([meta(), frame]);
      const line = JSON.stringify(frame);
      expect(line.length).toBeLessThan(1_000_000);
      expect(new Blob([line]).size).toBeGreaterThan(1_000_000);
      expect(post.bodies()).toHaveLength(1);
      expect(post.bodies()[0].endsWith(line)).toBe(true);
      post.resolve(new Response(null, { status: 200 }));
      await vi.advanceTimersByTimeAsync(0);
      const [socket] = mockState.sockets;
      socket.reopen();
      expect(socket.sent).toHaveLength(0);
      client.stop(true);
    },
  );

  it('keeps the initial metadata and snapshot together across a 503', async () => {
    sessionStorage.clear();
    const post = deferredFetch();
    const { emit, client } = await startClient([
      meta(),
      snapshot('x'.repeat(1_000_000)),
    ]);
    emit(event(3));
    await vi.advanceTimersByTimeAsync(5000);
    expect(post.bodies()).toHaveLength(1);
    expect(mockState.sockets).toHaveLength(0);
    expect(
      post
        .bodies()[0]
        .split('\n')
        .map((s) => JSON.parse(s)),
    ).toMatchObject([
      { data: { tag: 'recording-meta' } },
      { type: 4, sequenceId: 0 },
      { type: 2, sequenceId: 1 },
    ]);
    post.resolve(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(4999);
    expect(post.bodies()).toHaveLength(1);
    expect(mockState.sockets).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(post.bodies()).toHaveLength(2);
    expect(post.bodies()[1] === post.bodies()[0]).toBe(true);
    const [socket] = mockState.sockets;
    socket.reopen();
    socket.drop();
    emit(event(4));
    socket.reopen();
    expect(socket.sent.map((s) => JSON.parse(s))).toMatchObject([
      { data: { id: 3 }, sequenceId: 2 },
      { data: { id: 4 }, sequenceId: 3 },
    ]);
    client.stop(true);
    expect(post.bodies()).toHaveLength(2);
  });

  it('retries a later oversized event only by POST even if the socket reopens', async () => {
    const post = deferredFetch();
    const { emit, socket, client } = await startClient();
    socket.reopen();
    emit(snapshot('x'.repeat(1_000_000)));
    expect(post.bodies()).toHaveLength(1);
    post.reject(new TypeError('offline'));
    await vi.advanceTimersByTimeAsync(0);
    socket.drop();
    emit(event(3));
    socket.reopen();
    expect(ids(socket.sent)).toEqual([1, 3]);
    await vi.advanceTimersByTimeAsync(60_000);
    client.stop(true);
    expect(post.bodies()).toHaveLength(2);
    expect(post.bodies()[1] === post.bodies()[0]).toBe(true);
    expect(socket.sent.some((s) => JSON.parse(s).type === 2)).toBe(false);
  });

  it.each([
    [503, 3],
    [413, 1],
    [202, 1],
  ])(
    'withholds the tail after failed initial POSTs (%i)',
    async (status, attempts) => {
      const fetchMock = vi.fn(
        async () =>
          new Response('{"quarantined_rows":1}', {
            status,
            headers: { 'Content-Type': 'application/json' },
          }),
      );
      vi.stubGlobal('fetch', fetchMock);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { emit, client } = await startClient([
        meta(),
        snapshot('x'.repeat(1_000_000)),
      ]);
      emit(event(3));
      await vi.advanceTimersByTimeAsync(120_000);
      emit(event(4));
      client.stop(true);
      expect(fetchMock).toHaveBeenCalledTimes(attempts);
      expect(mockState.sockets).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('keeps retrying the first upload after stop(), then sends what waited', async () => {
    sessionStorage.clear();
    const post = deferredFetch();
    const { emit, client } = await startClient([meta()]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(mockState.sockets).toHaveLength(0);
    expect(post.bodies()).toHaveLength(0);
    emit(snapshot('x'.repeat(1_000_000)));
    emit(event(3));
    post.reject(new TypeError('offline'));
    await vi.advanceTimersByTimeAsync(0);
    client.stop(true);
    expect(post.bodies()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(post.bodies()).toHaveLength(3);
    expect(post.bodies()[1] === post.bodies()[0]).toBe(true);
    expect(received(post.bodies().slice(1))).toEqual([
      'recording-meta',
      'meta #0',
      'snapshot #1',
      '3 #2',
      'close-permanent #3',
    ]);
    expect(mockState.sockets).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds the queue behind an oversized POST by UTF-8 bytes', async () => {
    const post = deferredFetch();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { emit } = await startClient([
      meta(),
      snapshot('x'.repeat(1_000_000)),
    ]);
    // Two 3.6 MB events fit in the 10 MB queue, a third does not.
    const text = '快'.repeat(1_200_000);
    for (let id = 3; id <= 5; id++) emit({ ...event(id), text });
    expect(error).toHaveBeenCalledTimes(1);
    expect(post.bodies()).toHaveLength(1);
    post.resolve(new Response(null, { status: 200 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(ids(post.bodies())).toEqual([3, 4]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends the recording at the first event that does not fit behind the first upload', async () => {
    sessionStorage.clear();
    const post = deferredFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { emit, client } = await startClient([
      meta(),
      snapshot('x'.repeat(2_500_000)),
    ]);
    // Eleven 0.9 MB events fit in the 10 MB queue. The twelfth does not, and
    // the small one at the end would.
    const text = 'x'.repeat(900_000);
    // A plugin can still emit while the recorder stops.
    mockState.stopFns[0].mockImplementation(() => emit(event(15)));
    for (let id = 1; id <= 13; id++) emit({ ...event(id), text });
    emit(event(14));
    expect(mockState.stopFns[0]).toHaveBeenCalledTimes(1);

    // The first upload still gets its retry.
    post.resolve(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(post.bodies()[1] === post.bodies()[0]).toBe(true);
    expect(received(post.bodies().slice(1))).toEqual([
      'recording-meta',
      'meta #0',
      'snapshot #1',
      ...Array.from({ length: 11 }, (_, i) => `${i + 1} #${i + 2}`),
      // #13 is the event that did not fit.
      'close-temporary #14',
    ]);
    expect(mockState.sockets).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    client.stop(true);
    await vi.advanceTimersByTimeAsync(60_000);
    // Two attempts for the first upload, then one request per 0.9 MB event.
    // The close event travels with the last one.
    expect(post.bodies()).toHaveLength(13);
  });

  it('ends the recording at the first event that does not fit behind a later upload', async () => {
    sessionStorage.clear();
    const post = deferredFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { emit, socket } = await startClient();
    socket.reopen();
    const text = 'x'.repeat(4_000_000);
    emit({ ...event(2), text });
    emit({ ...event(3), text });
    emit(event(4));
    emit({ ...event(5), text });
    emit({ ...event(6), text });
    emit(event(7));
    expect(mockState.stopFns[0]).toHaveBeenCalledTimes(1);

    post.resolve(new Response(null, { status: 202 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(received(post.bodies())).toEqual(['2 #1', '3 #2', '5 #4']);
    expect(received(socket.sent)).toEqual([
      'recording-meta',
      '1 #0',
      '4 #3',
      'close-temporary #6',
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops the recorder when the queue fills up before record() returns', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    mockState.stopFns = [];
    const post = deferredFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const text = 'x'.repeat(6_000_000);
    mockState.syncInitial = [
      meta(),
      snapshot('x'.repeat(1_000_000)),
      { ...event(3), text },
      { ...event(4), text },
      event(5),
    ];
    const client = await import('../src/index');
    client.start({
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
    });
    expect(mockState.stopFns[0]).toHaveBeenCalledTimes(1);
    post.resolve(new Response(null, { status: 202 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(ids(post.bodies())).toEqual([3]);
    expect(post.bodies().at(-1)).toContain('"tag":"close-temporary"');
  });

  it('lets a slow upload finish', async () => {
    // 2.5 MB at 60 kB/s.
    const fetchMock = vi.fn<typeof fetch>(
      (_, init) =>
        new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
          setTimeout(
            () => resolve(new Response(null, { status: 202 })),
            42_000,
          );
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { client, emit } = await startClient([
      meta(),
      snapshot('x'.repeat(2_500_000)),
    ]);
    emit(event(3));
    await vi.advanceTimersByTimeAsync(42_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(false);
    const [socket] = mockState.sockets;
    socket.reopen();
    expect(ids(socket.sent)).toEqual([3]);
    client.stop(true);
  });

  it('aborts a stalled snapshot request before retrying', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        (_, init) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new Error('timeout')),
            );
          }),
      )
      .mockResolvedValue(new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { client } = await startClient([
      meta(),
      snapshot('快'.repeat(400_000)),
    ]);
    await vi.advanceTimersByTimeAsync(299_999);
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    mockState.sockets[0].reopen();
    client.stop(true);
  });

  it('finishes the first upload after stop(), then sends what waited and the close event', async () => {
    sessionStorage.clear();
    const post = deferredFetch();
    const { client, emit } = await startClient([
      meta(),
      snapshot('x'.repeat(2_500_000)),
    ]);
    emit(event(3));
    emit({ ...event(4), text: 'x'.repeat(1_000_000) });
    emit(event(5));
    await vi.advanceTimersByTimeAsync(500);
    client.stop(true);
    emit(event(6));
    expect(post.bodies()).toHaveLength(1);

    post.resolve(new Response(null, { status: 202 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(received(post.bodies())).toEqual([
      'recording-meta',
      'meta #0',
      'snapshot #1',
      '3 #2',
      '4 #3',
      '5 #4',
      'close-permanent #5',
    ]);
    // The last request is small enough to survive the page unloading.
    const keepalive = vi
      .mocked(fetch)
      .mock.calls.map(([, init]) => init?.keepalive);
    expect(keepalive).toEqual([false, true, false, true]);
    expect(mockState.sockets).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('sends the waiting large events when stop() runs between retries', async () => {
    sessionStorage.clear();
    const post = deferredFetch();
    const { client, emit, socket } = await startClient();
    socket.reopen();
    const text = 'x'.repeat(1_000_000);
    for (let id = 2; id <= 4; id++) emit({ ...event(id), text });
    post.reject(new TypeError('offline'));
    await vi.advanceTimersByTimeAsync(1000);
    client.stop(true);
    expect(post.bodies()).toHaveLength(1);
    expect(received(socket.sent)).toEqual([
      'recording-meta',
      '1 #0',
      'close-permanent #4',
    ]);

    await vi.advanceTimersByTimeAsync(4000);
    expect(received(post.bodies())).toEqual(['2 #1', '2 #1', '3 #2', '4 #3']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('numbers the close event before a new recording starts during the upload', async () => {
    sessionStorage.clear();
    const post = deferredFetch();
    const { client } = await startClient([
      meta(),
      snapshot('x'.repeat(1_000_000)),
    ]);
    client.stop(true);
    client.start({
      recordDOM: false,
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
    });
    mockState.emit!(event(1));
    mockState.emit!(event(2));
    const [next] = mockState.sockets;
    next.reopen();

    post.resolve(new Response(null, { status: 202 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(received([post.bodies()[1]])).toEqual(['close-permanent #2']);
    const [firstUrl, closeUrl] = post.urls();
    expect(closeUrl).toBe(firstUrl);
    expect(received(next.sent)).toEqual(['recording-meta', '1 #0', '2 #1']);
    client.stop(true);
  });

  it('leaves a new recording running when the first upload of a stopped one fails', async () => {
    const post = deferredFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, emit } = await startClient([
      meta(),
      snapshot('x'.repeat(1_000_000)),
    ]);
    emit(event(3));
    client.stop(true);
    client.start({
      recordDOM: false,
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
    });
    mockState.emit!(event(1));
    const [next] = mockState.sockets;
    next.reopen();

    post.resolve(new Response(null, { status: 413 }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(post.bodies()).toHaveLength(1);
    expect(mockState.stopFns[1]).not.toHaveBeenCalled();
    mockState.emit!(event(2));
    expect(ids(next.sent)).toEqual([1, 2]);
    client.stop(true);
  });

  it.each([
    [413, 1],
    [202, 1],
    [503, 3],
  ])(
    'tears down recorder, listeners, and stops advancing sequenceId after terminal initial POST failure (%i)',
    async (status, attempts) => {
      sessionStorage.clear();
      const fetchMock = vi.fn(
        async () =>
          new Response('{"quarantined_rows":1}', {
            status,
            headers: { 'Content-Type': 'application/json' },
          }),
      );
      vi.stubGlobal('fetch', fetchMock);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const removeSpy = vi.spyOn(document, 'removeEventListener');
      const configEmit = vi.fn();

      const { client, emit } = await startClient(
        [meta(), snapshot('x'.repeat(1_000_000))],
        { emit: configEmit },
      );
      await vi.advanceTimersByTimeAsync(120_000);

      expect(fetchMock).toHaveBeenCalledTimes(attempts);
      expect(mockState.stopFns).toHaveLength(1);
      expect(mockState.stopFns[0]).toHaveBeenCalledTimes(1);
      const removed = removeSpy.mock.calls.map(([type]) => type);
      expect(removed).toContain('visibilitychange');
      expect(removed).toContain('freeze');
      expect(mockState.sockets).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);

      const seqKey =
        'rrweb-browser-client-sequence-id:' +
        sessionStorage.getItem('rrweb-browser-client-recording-id');
      const seqBefore = sessionStorage.getItem(seqKey);
      const emitCountBefore = configEmit.mock.calls.length;

      emit(event(99));
      expect(sessionStorage.getItem(seqKey)).toBe(seqBefore);
      expect(configEmit).toHaveBeenCalledTimes(emitCountBefore);

      document.dispatchEvent(new Event('freeze'));
      document.dispatchEvent(new Event('visibilitychange'));
      expect(mockState.record).toHaveBeenCalledTimes(1);

      client.stop(true);
      expect(mockState.stopFns[0]).toHaveBeenCalledTimes(1);
    },
  );

  it('uploads a packed initial snapshot larger than maxPendingBytes via POST', async () => {
    sessionStorage.clear();
    vi.useFakeTimers();
    vi.resetModules();
    mockState.sockets = [];
    mockState.emit = undefined;
    mockState.stopFns = [];
    mockState.record?.mockClear();
    const post = deferredFetch();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const packFn = (e: unknown) => JSON.stringify(e);
    const packedMeta = packFn(meta());
    const packedSnapshot = packFn(snapshot('x'.repeat(10_500_000)));
    mockState.syncInitial = [packedMeta, packedSnapshot];

    const client = await import('../src/index');
    client.start({
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
      packFn: packFn as unknown as Parameters<typeof client.start>[0]['packFn'],
    });

    expect(error).not.toHaveBeenCalled();
    expect(mockState.sockets).toHaveLength(0);
    expect(post.bodies()).toHaveLength(1);
    const lines = post.bodies()[0].split('\n');
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0])).toMatchObject({
      data: { tag: 'recording-meta' },
    });
    expect(lines[1]).toBe(JSON.stringify(packedMeta));
    expect(lines[2]).toBe(JSON.stringify(packedSnapshot));

    const packedFollowUp = packFn(event(3));
    mockState.emit!(packedFollowUp);

    post.resolve(new Response(null, { status: 200 }));
    await vi.advanceTimersByTimeAsync(0);

    expect(mockState.sockets).toHaveLength(1);
    const [socket] = mockState.sockets;
    socket.reopen();
    expect(socket.sent).toEqual([JSON.stringify(packedFollowUp)]);

    client.stop(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('routes a small packed initial snapshot over the socket', async () => {
    sessionStorage.clear();
    vi.useFakeTimers();
    vi.resetModules();
    mockState.sockets = [];
    mockState.emit = undefined;
    mockState.stopFns = [];
    mockState.record?.mockClear();
    const post = deferredFetch();
    const packFn = (e: unknown) => JSON.stringify(e);
    const packedMeta = packFn(meta());
    const packedSnapshot = packFn(snapshot('hello'));
    mockState.syncInitial = [packedMeta, packedSnapshot];

    const client = await import('../src/index');
    client.start({
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
      packFn: packFn as unknown as Parameters<typeof client.start>[0]['packFn'],
    });

    expect(post.bodies()).toHaveLength(0);
    expect(mockState.sockets).toHaveLength(1);
    const [socket] = mockState.sockets;
    socket.reopen();
    expect(socket.sent).toHaveLength(3);
    expect(JSON.parse(socket.sent[0])).toMatchObject({
      data: { tag: 'recording-meta' },
    });
    expect(socket.sent[1]).toBe(JSON.stringify(packedMeta));
    expect(socket.sent[2]).toBe(JSON.stringify(packedSnapshot));

    client.stop(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('treats mixed-case Application/JSON 202 with quarantined rows as terminal', async () => {
    sessionStorage.clear();
    const fetchMock = vi.fn(
      async () =>
        new Response('{"quarantined_rows":1}', {
          status: 202,
          headers: { 'Content-Type': 'Application/JSON; charset=utf-8' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, emit } = await startClient([
      meta(),
      snapshot('x'.repeat(1_000_000)),
    ]);

    emit(event(3));
    await vi.advanceTimersByTimeAsync(120_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mockState.sockets).toHaveLength(0);
    expect(mockState.stopFns[0]).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    client.stop(true);
  });

  it.each([
    ['ws', 'http'],
    ['wss', 'https'],
  ] as const)(
    'normalizes %s:// serverUrl to %s:// for oversized POSTs',
    async (wsScheme, httpScheme) => {
      sessionStorage.clear();
      const post = deferredFetch();
      const { client } = await startClient(
        [meta(), snapshot('x'.repeat(1_000_000))],
        {
          serverUrl: `${wsScheme}://collector.example:8787/recordings/{recordingId}/events/ws`,
        },
      );

      expect(post.urls()).toHaveLength(1);
      expect(post.urls()[0]).toMatch(
        new RegExp(
          `^${httpScheme}://collector\\.example:8787/recordings/[^/]+/events$`,
        ),
      );
      post.resolve(new Response(null, { status: 202 }));
      await vi.advanceTimersByTimeAsync(0);
      client.stop(true);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('sends events live again once a dropped socket reopens', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { emit, socket } = await startClient();
    socket.reopen();

    socket.drop();
    emit(event(2));
    expect(ids(socket.sent)).toEqual([1]);

    socket.reopen();
    expect(ids(socket.sent)).toEqual([1, 2]);

    emit(event(3));
    expect(ids(socket.sent)).toEqual([1, 2, 3]);
    expect(socket.buffer.length()).toBe(0);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('POSTs buffered events while the socket stays down', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { emit, socket } = await startClient();
    socket.reopen();
    socket.drop();

    emit(event(2));
    await vi.advanceTimersByTimeAsync(5000);
    emit(event(3));
    await vi.advanceTimersByTimeAsync(5000);

    expect(
      ids(fetchMock.mock.calls.map(([, init]) => String(init?.body))),
    ).toEqual([2, 3]);
    expect(socket.buffer.length()).toBe(0);
  });

  it('keeps POSTing after the server rejects the socket, even if it reopens', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { emit, socket } = await startClient();
    socket.reopen();

    socket.dispatch('message', {
      data: JSON.stringify({ type: 'upstream-result', ok: false }),
    });
    socket.drop();
    socket.reopen();
    emit(event(2));
    expect(ids(socket.sent)).toEqual([1]);

    await vi.advanceTimersByTimeAsync(5000);
    expect(
      ids(fetchMock.mock.calls.map(([, init]) => String(init?.body))),
    ).toEqual([2]);
  });

  it('keeps events when a POST fails at the network level and retries with backoff', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { emit, socket } = await startClient();
    socket.reopen();
    socket.drop();

    emit(event(2));
    emit(event(3));
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ids(socket.buffer.items)).toEqual([2, 3]);

    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(ids([String(fetchMock.mock.calls[1][1]?.body)])).toEqual([2, 3]);
    expect(socket.buffer.length()).toBe(0);
  });

  it('delivers network-failed events over the socket when it reopens first', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { emit, socket } = await startClient();
    socket.reopen();
    socket.drop();

    emit(event(2));
    await vi.advanceTimersByTimeAsync(5000);
    socket.reopen();

    expect(ids(socket.sent)).toEqual([1, 2]);
  });

  it('sends requeued events over the socket without waiting for another reconnect', async () => {
    const post = deferredFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { emit, socket } = await startClient();
    socket.reopen();
    socket.drop();

    emit(event(2));
    await vi.advanceTimersByTimeAsync(5000);
    socket.reopen();
    emit(event(3));
    expect(ids(socket.sent)).toEqual([1, 3]);

    post.reject(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(0);
    expect(ids(socket.buffer.items)).toEqual([2]);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(ids(socket.sent)).toEqual([1, 3, 2]);
    expect(socket.buffer.length()).toBe(0);
  });

  it('does not move events between recordings when a POST settles after stop()', async () => {
    const post = deferredFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, emit, socket } = await startClient();
    socket.reopen();
    socket.drop();
    emit({ ...event(2), pad: 'x'.repeat(70_000) });
    emit(event(3));
    await vi.advanceTimersByTimeAsync(5000);
    const firstUrl = post.urls()[0];

    client.stop(true);
    await vi.advanceTimersByTimeAsync(0);
    client.start({
      recordDOM: false,
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
    });
    mockState.emit!(event(10));
    const second = mockState.sockets[1];
    const bufferedForSecond = second.buffer.length();

    post.resolve(new Response(null, { status: 202 }));
    await vi.advanceTimersByTimeAsync(0);

    expect(second.buffer.length()).toBe(bufferedForSecond);
    expect(ids(second.buffer.items)).toEqual([10]);
    expect(post.urls().every((url) => url === firstUrl)).toBe(true);
  });

  it('does not requeue a failed POST into the next recording', async () => {
    const post = deferredFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, emit, socket } = await startClient();
    socket.reopen();
    socket.drop();
    emit(event(2));
    await vi.advanceTimersByTimeAsync(5000);

    client.stop(true);
    client.start({
      recordDOM: false,
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
    });
    mockState.emit!(event(10));
    post.reject(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(0);

    const second = mockState.sockets[1];
    second.reopen();
    expect(ids(second.sent)).toEqual([10]);
  });

  it('does not move events between recordings when stop() follows a freeze', async () => {
    const post = deferredFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, emit, socket } = await startClient();
    socket.reopen();
    socket.drop();
    emit({ ...event(2), pad: 'x'.repeat(70_000) });
    emit(event(3));
    await vi.advanceTimersByTimeAsync(5000);

    document.dispatchEvent(new Event('freeze'));
    client.stop(true);
    client.start({
      recordDOM: false,
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
    });
    mockState.emit!(event(10));
    const second = mockState.sockets[mockState.sockets.length - 1];

    post.resolve(new Response(null, { status: 202 }));
    await vi.advanceTimersByTimeAsync(0);

    expect(post.urls()).toHaveLength(2);
    expect(new Set(post.urls()).size).toBe(1);
    expect(ids(second.buffer.items)).toEqual([10]);
  });

  it('recovers when an error response body is not JSON or never finishes', async () => {
    const stuckBody = new Response(null, { status: 503 });
    vi.spyOn(stuckBody, 'text').mockReturnValue(new Promise(() => {}));
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(stuckBody)
        .mockResolvedValue(new Response(null, { status: 202 })),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { emit, socket } = await startClient();
    socket.reopen();
    socket.drop();

    emit(event(2));
    await vi.advanceTimersByTimeAsync(5000);
    socket.reopen();
    emit(event(3));
    await vi.advanceTimersByTimeAsync(2000);
    emit(event(4));

    expect(ids(socket.sent)).toEqual([1, 2, 3, 4]);
  });

  it('flushes queued events and the close event when stop() runs before the socket first opens', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { client } = await startClient();

    client.stop(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = String(fetchMock.mock.calls[0][1]?.body);
    const events = body.split('\n').map((line) => JSON.parse(line));
    expect(ids([body])).toEqual([1]);
    expect(events.at(-1)).toMatchObject({
      data: { tag: 'close-permanent', payload: {} },
    });
  });

  it('flushes events buffered while the socket was down under the old recording id on stop', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { client, socket } = await startClient();
    socket.reopen();
    socket.drop();
    mockState.emit!(event(2));
    mockState.emit!(event(3));

    client.stop(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = String(fetchMock.mock.calls[0][1]?.body);
    expect(ids([body])).toEqual([2, 3]);
    expect(body).toContain('"tag":"close-permanent"');
    expect(String(fetchMock.mock.calls[0][0])).toContain('localhost:8787');
  });

  it('POSTs the close event when stop() runs while the socket is down', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { client, socket } = await startClient();
    socket.reopen();
    socket.drop();

    client.stop(false);
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][1]?.body)).toContain(
      '"tag":"close-temporary"',
    );
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not POST on stop() when the close event went over an open socket', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { client, socket } = await startClient();
    socket.reopen();

    client.stop(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(socket.sent.at(-1)).toContain('"tag":"close-permanent"');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps POSTing later events while an earlier POST never answers', async () => {
    const post = deferredFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { emit, socket } = await startClient();
    socket.reopen();
    socket.drop();

    emit(event(2));
    await vi.advanceTimersByTimeAsync(5000);
    expect(post.bodies()).toHaveLength(1);

    emit(event(3));
    // 30 s stall allowance, then the doubled 10 s delay.
    await vi.advanceTimersByTimeAsync(39_999);
    expect(post.bodies()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(post.bodies().map((body) => ids([body]))).toEqual([[2], [3]]);

    // The slow request is left running and its late answer does not start a
    // second tick loop: only the one scheduled tick is pending.
    post.resolve(new Response(null, { status: 202 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    emit(event(4));
    await vi.advanceTimersByTimeAsync(5000);
    expect(post.bodies().map((body) => ids([body]))).toEqual([[2], [3], [4]]);
    emit(event(5));
    await vi.advanceTimersByTimeAsync(5000);
    expect(post.bodies().map((body) => ids([body]))).toEqual([
      [2],
      [3],
      [4],
      [5],
    ]);
    expect(socket.buffer.length()).toBe(0);
  });

  it('requeues a stalled POST that later fails without losing newer events', async () => {
    const post = deferredFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { emit, socket } = await startClient();
    socket.reopen();
    socket.drop();

    emit(event(2));
    await vi.advanceTimersByTimeAsync(5000);
    emit(event(3));
    await vi.advanceTimersByTimeAsync(40_000);
    expect(post.bodies().map((body) => ids([body]))).toEqual([[2], [3]]);

    post.reject(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(0);
    expect(ids(socket.buffer.items)).toEqual([2]);

    socket.reopen();
    expect(ids(socket.sent)).toEqual([1, 2]);
    expect(socket.buffer.length()).toBe(0);
  });

  it('counts a stalled POST once in the backoff when it later fails', async () => {
    let rejectFirst!: (error: unknown) => void;
    const postTimes: number[] = [];
    const fetchMock = vi
      .fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((_, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockImplementation(async () => new Response(null, { status: 202 }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { emit, socket } = await startClient();
    socket.reopen();
    socket.drop();
    const startedAt = Date.now();
    vi.stubGlobal('fetch', (...args: Parameters<typeof fetch>) => {
      postTimes.push(Date.now() - startedAt);
      return fetchMock(...args);
    });

    emit(event(2));
    await vi.advanceTimersByTimeAsync(5000);
    emit(event(3));
    // Stalls at 35 s, so the next POST waits the doubled 10 s.
    await vi.advanceTimersByTimeAsync(35_000);
    // The stalled POST fails late. Its attempt was already counted.
    rejectFirst(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(0);
    // The 45 s POST fails: 10 s doubles to 20 s, so the next is at 65 s.
    await vi.advanceTimersByTimeAsync(25_000);

    expect(postTimes).toEqual([5000, 45_000, 65_000]);
    expect(
      ids(fetchMock.mock.calls.map(([, init]) => String(init?.body))),
    ).toEqual([2, 2, 3, 2, 3]);
    expect(socket.buffer.length()).toBe(0);
  });

  it('clears the stall timer of a hung POST on stop()', async () => {
    deferredFetch();
    const { client, emit, socket } = await startClient();
    socket.reopen();
    socket.drop();
    emit(event(2));
    await vi.advanceTimersByTimeAsync(5000);

    client.stop(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops the fallback POST timer on stop()', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { client, socket } = await startClient();
    socket.reopen();

    client.stop(true);
    fetchMock.mockClear();
    socket.buffer.add(JSON.stringify(event(9)));
    await vi.advanceTimersByTimeAsync(120_000);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops a running recording when start() is called again without stop()', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { client, socket } = await startClient();
    socket.reopen();

    client.start({
      recordDOM: false,
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
    });
    mockState.emit!(event(5));
    const second = mockState.sockets[1];
    second.reopen();

    expect(socket.closedByUser).toBe(true);
    expect(socket.sent.some((sent) => sent.includes('close-temporary'))).toBe(
      true,
    );
    expect(second).not.toBe(socket);
    expect(ids(second.sent)).toContain(5);
    expect(ids(second.sent)).not.toContain(1);
  });

  it('keeps the running recording when a second start() has an invalid URL', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { client, socket } = await startClient();
    socket.reopen();

    expect(() =>
      client.start({ serverUrl: 'foo', publicApiKey: 'public_key_rr_test' }),
    ).toThrow();

    mockState.emit!(event(5));
    expect(socket.closedByUser).toBe(false);
    expect(ids(socket.sent)).toContain(5);
    expect(mockState.sockets).toHaveLength(1);
  });

  it('does not upload anything on stop() when the recorder never emitted', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    mockState.sockets = [];
    mockState.emit = undefined;
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const client = await import('../src/index');
    client.start({
      recordDOM: false,
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
    });

    client.stop(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockState.sockets).toHaveLength(0);
  });

  it('removes its visibilitychange and freeze listeners on stop()', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    const { client, socket } = await startClient();
    socket.reopen();

    client.stop(true);

    const removed = removeSpy.mock.calls.map(([type]) => type);
    expect(removed).toContain('visibilitychange');
    expect(removed).toContain('freeze');
  });

  it('does not use keepalive for the periodic fallback POST', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { emit, socket } = await startClient();
    socket.reopen();
    socket.drop();

    emit(event(2));
    await vi.advanceTimersByTimeAsync(5000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.keepalive).toBe(false);
  });

  it('uses keepalive for the stop() flush so it survives unload', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { client, emit, socket } = await startClient();
    socket.reopen();
    socket.drop();

    emit(event(2));
    client.stop(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]?.keepalive).toBe(true);
  });

  it.each(['x', '„'])(
    'batches %s events by UTF-8 bytes on stop',
    async (character) => {
      const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
      vi.stubGlobal('fetch', fetchMock);
      const { client, emit, socket } = await startClient();
      socket.reopen();
      socket.drop();

      const pad = character.repeat(16000);
      for (let id = 2; id <= 6; id++) {
        emit({ ...event(id), pad });
      }
      client.stop(true);
      await vi.advanceTimersByTimeAsync(0);

      expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
      for (const [, init] of fetchMock.mock.calls) {
        expect(
          new TextEncoder().encode(String(init?.body)).byteLength,
        ).toBeLessThan(65000);
        expect(init?.keepalive).toBe(true);
      }
      expect(
        ids(fetchMock.mock.calls.map(([, init]) => String(init?.body))),
      ).toEqual([2, 3, 4, 5, 6]);
    },
  );

  it('counts newline separators when a batch would reach the limit', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { client, emit, socket } = await startClient();
    socket.reopen();
    socket.drop();

    const first = { ...event(2), pad: '' };
    first.pad = 'x'.repeat(
      64999 - JSON.stringify(first).length - JSON.stringify(event(3)).length,
    );
    emit(first);
    emit(event(3));
    client.stop(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(ids([String(fetchMock.mock.calls[0][1]?.body)])).toEqual([2]);
    expect(ids([String(fetchMock.mock.calls[1][1]?.body)])).toEqual([3]);
    expect(fetchMock.mock.calls.every(([, init]) => init?.keepalive)).toBe(
      true,
    );
  });

  it('sizes the keepalive gate in UTF-8 bytes, not string length', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { client, emit, socket } = await startClient();
    socket.reopen();
    socket.drop();

    const multibyte = '„'.repeat(23000);
    emit({ type: 3, timestamp: 2, data: { id: 2, pad: multibyte } });
    client.stop(true);
    await vi.advanceTimersByTimeAsync(0);

    const init = fetchMock.mock.calls.find(([, init]) =>
      String(init?.body).includes(multibyte),
    )?.[1];
    expect(String(init?.body).length).toBeLessThan(65000);
    expect(new Blob([String(init?.body)]).size).toBeGreaterThan(65000);
    expect(init?.keepalive).toBe(false);
  });
});

describe('@rrweb/browser-client sequence ids across reconnects', () => {
  /** Each uploaded line that has a number, as [event id or tag, sequenceId]. */
  function numbered(payloads: string[]): [number | string, number][] {
    return payloads
      .flatMap((payload) => payload.split('\n'))
      .map(
        (line) =>
          JSON.parse(line) as {
            sequenceId?: number;
            data: { id?: number; tag?: string };
          },
      )
      .filter((parsed) => parsed.sequenceId !== undefined)
      .map((parsed) => [
        parsed.data.id ?? parsed.data.tag!,
        parsed.sequenceId!,
      ]);
  }

  async function startNumbered() {
    sessionStorage.clear();
    const started = await startClient();
    started.socket.reopen();
    return started;
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('resends a failed POST with the numbers its events first had', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { emit, socket } = await startNumbered();
    socket.drop();

    emit(event(2));
    emit(event(3));
    await vi.advanceTimersByTimeAsync(5000);
    const first = numbered([String(fetchMock.mock.calls[0][1]?.body)]);
    expect(first).toEqual([
      [2, 1],
      [3, 2],
    ]);

    // An event recorded between the failure and the retry takes the next
    // number; the resent ones keep theirs.
    emit(event(4));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(numbered([String(fetchMock.mock.calls[1][1]?.body)])).toEqual([
      ...first,
      [4, 3],
    ]);
  });

  it('keeps each number when a requeued event reaches the socket after newer ones', async () => {
    const post = deferredFetch();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { emit, socket } = await startNumbered();
    socket.drop();

    emit(event(2));
    await vi.advanceTimersByTimeAsync(5000);
    const posted = numbered(post.bodies());
    expect(posted).toEqual([[2, 1]]);

    socket.reopen();
    emit(event(3));
    post.reject(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(10_000);

    // Arrival order is 1, 3, 2; the numbers still say 1, 2, 3.
    expect(numbered(socket.sent)).toEqual([
      [1, 0],
      [3, 2],
      [2, 1],
    ]);
  });

  it('counts each recording in the tab from 0, and carries on when one comes back', async () => {
    const recordingIdName = 'rrweb-browser-client-recording-id';
    const first = await startNumbered();
    first.emit(event(2));
    expect(numbered(first.socket.sent)).toEqual([
      [1, 0],
      [2, 1],
    ]);
    const firstId = sessionStorage.getItem(recordingIdName)!;

    // The recording id changes without stop(true), which would have reset
    // the count.
    sessionStorage.setItem(recordingIdName, 'another-recording');
    const second = await startClient();
    second.socket.reopen();
    expect(numbered(second.socket.sent)).toEqual([[1, 0]]);

    sessionStorage.setItem(recordingIdName, firstId);
    const back = await startClient();
    back.socket.reopen();
    expect(numbered(back.socket.sent)).toEqual([[1, 2]]);
  });

  it('numbers the close event of a replaced recording from its own count', async () => {
    const recordingIdName = 'rrweb-browser-client-recording-id';
    const { client, socket } = await startNumbered();

    sessionStorage.setItem(recordingIdName, 'another-recording');
    client.start({
      recordDOM: false,
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
    });
    mockState.emit!(event(1));
    const next = mockState.sockets[1];
    next.reopen();

    expect(numbered(socket.sent)).toEqual([
      [1, 0],
      ['close-temporary', 1],
    ]);
    expect(numbered(next.sent)).toEqual([[1, 0]]);
  });

  it("gives the caller's emit the number that is uploaded", async () => {
    const seen: unknown[] = [];
    sessionStorage.clear();
    vi.useFakeTimers();
    vi.resetModules();
    mockState.sockets = [];
    const client = await import('../src/index');
    client.start({
      recordDOM: false,
      serverUrl: 'http://localhost:8787/recordings/{recordingId}/events/ws',
      publicApiKey: 'public_key_rr_test',
      emit: (emitted) => seen.push(emitted),
    });
    mockState.emit!(event(1));
    mockState.sockets[0].reopen();

    expect(seen).toMatchObject([{ sequenceId: 0 }]);
    expect(numbered(mockState.sockets[0].sent)).toEqual([[1, 0]]);
  });

  it('uploads a packed event as the recorder emitted it', async () => {
    const { emit, socket } = await startNumbered();
    emit('packed-event' as unknown as ReturnType<typeof event>);
    expect(socket.sent.at(-1)).toBe(JSON.stringify('packed-event'));
  });

  it('numbers every event once, with no gap, across a drop, a POST and stop()', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const { client, emit, socket } = await startNumbered();

    socket.drop();
    emit(event(2));
    await vi.advanceTimersByTimeAsync(5000);
    emit(event(3));
    socket.reopen();
    emit(event(4));
    socket.drop();
    emit(event(5));
    client.stop(false);
    await vi.advanceTimersByTimeAsync(0);

    const all = numbered([
      ...socket.sent,
      ...fetchMock.mock.calls.map(([, init]) => String(init?.body)),
    ]).sort(([, a], [, b]) => a - b);
    expect(all).toEqual([
      [1, 0],
      [2, 1],
      [3, 2],
      [4, 3],
      [5, 4],
      ['close-temporary', 5],
    ]);
  });
});
