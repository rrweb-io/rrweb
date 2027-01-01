import { beforeEach, expect, it, vi } from 'vitest';
import { INTERRUPTED_ERROR } from './recorder';
import { LocalDataKey, type SharedSessions } from '~/types';

const fake = vi.hoisted(() => ({
  local: {} as Record<string, unknown>,
  deletedUnsent: [] as string[],
  failDelete: false,
}));

vi.mock('webextension-polyfill', () => {
  const event = { addListener: () => undefined };
  return {
    default: {
      runtime: {
        getManifest: () => ({ version: '0.0.0' }),
        setUninstallURL: () => Promise.resolve(),
        onMessage: event,
        onConnect: event,
      },
      storage: {
        local: {
          get: () => Promise.resolve({ ...fake.local }),
          set: (data: object) =>
            Promise.resolve(void Object.assign(fake.local, data)),
        },
      },
      tabs: {
        onUpdated: event,
        onRemoved: event,
        query: () => Promise.resolve([]),
      },
      action: {},
    },
  };
});
vi.mock('~/utils/storage', async (actual) => ({
  ...(await actual<typeof import('~/utils/storage')>()),
  getSession: (id: string) =>
    Promise.resolve(id === 'kept' ? { id } : undefined),
  deleteUnsentEvents: (id: string) =>
    fake.failDelete
      ? Promise.reject(new Error('the database is blocked'))
      : Promise.resolve(void fake.deletedUnsent.push(id)),
}));

const pending = (recordingId: string) =>
  ({
    state: 'pending',
    recordingId,
    orgId: 'org_1',
    orgName: 'Acme',
  } as const);

beforeEach(() => {
  vi.resetModules();
  fake.local = {};
  fake.deletedUnsent = [];
  fake.failDelete = false;
  vi.stubGlobal('chrome', {
    runtime: { onMessageExternal: { addListener: () => undefined } },
  });
});

it('starts, drops what a deleted session left behind and reports the unfinished upload', async () => {
  const shared: SharedSessions = {
    deleted: pending('rec-1'),
    kept: pending('rec-2'),
  };
  fake.local[LocalDataKey.sharedSessions] = shared;
  await import('./index');
  await vi.waitFor(() =>
    expect(fake.local[LocalDataKey.recorderStatus]).toMatchObject({
      state: 'idle',
      lastError: { name: 'upload-failed', sessionId: 'kept' },
    }),
  );
  expect(fake.local[LocalDataKey.sharedSessions]).toEqual({
    kept: shared.kept,
  });
  expect(fake.deletedUnsent).toEqual(['rec-1']);
});

it('starts when the cleanup fails, and reports the recording the last worker lost', async () => {
  fake.failDelete = true;
  fake.local[LocalDataKey.sharedSessions] = { deleted: pending('rec-1') };
  fake.local[LocalDataKey.recorderStatus] = {
    state: 'recording',
    tabId: 1,
    startTimestamp: 1,
    destination: { name: 'stored-only' },
  };
  await import('./index');
  await vi.waitFor(() =>
    expect(fake.local[LocalDataKey.recorderStatus]).toMatchObject({
      state: 'idle',
      lastError: { name: 'failed', message: INTERRUPTED_ERROR },
    }),
  );
});
