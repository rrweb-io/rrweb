// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChakraProvider } from '@chakra-ui/react';
import { LocalDataKey, ServiceName } from '~/types';
import type { SessionSource } from '~/types';
import { config, connectUrl } from '~/config';
import { ShareSession } from './ShareSession';

const fake = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  unreadable: 'nothing',
  listeners: new Set<(changes: Record<string, unknown>) => void>(),
  sendMessage: (() => Promise.resolve(undefined)) as (
    message: string,
  ) => Promise<unknown>,
}));
const sendMessage = vi.fn((message: string) => fake.sendMessage(message));

vi.mock('webextension-polyfill', () => ({
  default: {
    storage: {
      local: {
        get: (key: string) =>
          key === fake.unreadable
            ? Promise.reject(new Error('storage unavailable'))
            : Promise.resolve({ [key]: fake.store[key] }),
        onChanged: {
          addListener: (l: (changes: Record<string, unknown>) => void) =>
            fake.listeners.add(l),
          removeListener: (l: (changes: Record<string, unknown>) => void) =>
            fake.listeners.delete(l),
        },
      },
    },
    runtime: {
      onMessage: { addListener: () => undefined },
      sendMessage: (message: string) => sendMessage(message),
    },
  },
}));

// happy-dom reports a canceled animation as an unhandled error, where browsers
// mark it handled. Without `animate`, framer-motion animates in JS instead.
delete (Element.prototype as Partial<Element>).animate;

const ACCOUNT = {
  orgId: 'org_1',
  orgName: 'Acme',
  publicKey: 'pk_acme',
};
const WARNING =
  "This uploads the recording to Acme in rrweb. Offline recordings don't mask form fields, so everything in the forms on every recorded page will be uploaded, including fields that were already filled in. Password fields stay masked.";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  fake.store = {};
  fake.unreadable = 'nothing';
  fake.listeners.clear();
  fake.sendMessage = () => Promise.resolve(undefined);
  sendMessage.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render() {
  await act(async () => {
    root.render(
      createElement(
        ChakraProvider,
        null,
        createElement(ShareSession, {
          sessionId: 'session-1',
          look: 'primary',
          recordedAs: 'offline',
        }),
      ),
    );
  });
}

function control(label: string) {
  const found = Array.from(
    document.body.querySelectorAll<HTMLElement>('button, a'),
  ).find((el) => el.textContent?.trim() === label);
  if (!found) throw new Error(`no control "${label}"`);
  return found;
}

const dialog = () => document.body.querySelector('[role="alertdialog"]');

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
}

async function renderFor(
  sessionId: string,
  recordedAs: SessionSource = 'offline',
) {
  await act(async () => {
    root.render(
      createElement(
        ChakraProvider,
        null,
        createElement(ShareSession, { look: 'primary', sessionId, recordedAs }),
      ),
    );
  });
}

describe('ShareSession', () => {
  it('warns about unmasked form fields only for offline recordings', async () => {
    fake.store[LocalDataKey.cloudAccount] = ACCOUNT;
    await renderFor('session-1', 'offline');
    await click(control('Share'));
    expect(dialog()?.textContent).toContain("Offline recordings don't mask");

    await renderFor('session-2', 'cloud');
    await click(control('Share'));
    expect(dialog()?.textContent).toContain('Typed form input was masked');
    expect(dialog()?.textContent).not.toContain("don't mask");

    await renderFor('session-3', 'unknown');
    await click(control('Share'));
    expect(dialog()?.textContent).toContain('other tabs you had open');
  });

  it("does not carry one session's shared result over to another session", async () => {
    fake.store[LocalDataKey.cloudAccount] = ACCOUNT;
    fake.sendMessage = () =>
      Promise.resolve({ name: 'shared', recordingId: 'rec-9' });
    await renderFor('session-1');
    await click(control('Share'));
    await click(control('Upload and share'));
    expect(control('Open in rrweb').getAttribute('href')).toContain('rec-9');

    await renderFor('session-2');
    expect(container.textContent).not.toContain('Open in rrweb');
    expect(control('Share')).toBeTruthy();
  });

  it('ignores an answer that arrives after the row shows another session', async () => {
    fake.store[LocalDataKey.cloudAccount] = ACCOUNT;
    let answer: (value: unknown) => void = () => undefined;
    fake.sendMessage = () => new Promise((resolve) => (answer = resolve));
    await renderFor('session-1');
    await click(control('Share'));
    await click(control('Upload and share'));
    await renderFor('session-2');
    await act(async () => answer({ name: 'shared', recordingId: 'rec-9' }));
    expect(container.textContent).not.toContain('Open in rrweb');
    expect(control('Share')).toBeTruthy();
  });

  it('offers no upload when it cannot tell whether the session is shared', async () => {
    fake.store[LocalDataKey.cloudAccount] = ACCOUNT;
    fake.unreadable = LocalDataKey.sharedSessions;
    await render();
    expect(container.textContent).toContain(
      'Could not check whether this is shared.',
    );
    expect(() => control('Share')).toThrow();
  });

  it('finishes a pending share in the organization it started in', async () => {
    fake.store[LocalDataKey.cloudAccount] = {
      ...ACCOUNT,
      orgId: 'org_2',
      orgName: 'Beta',
    };
    fake.store[LocalDataKey.sharedSessions] = {
      'session-1': {
        state: 'pending',
        recordingId: 'rec-1',
        orgId: 'org_1',
        orgName: 'Acme',
      },
    };
    await render();
    // Beta is connected, which cannot finish it.
    expect(control('Connect Acme to finish sharing').getAttribute('href')).toBe(
      connectUrl(),
    );
    expect(() => control('Share')).toThrow();

    act(() => root.unmount());
    root = createRoot(container);
    fake.store[LocalDataKey.cloudAccount] = ACCOUNT;
    await render();
    expect(container.textContent).toContain('Not fully uploaded to Acme');
    await click(control('Share'));
    expect(dialog()?.textContent).toContain(
      'Part of the recording may already be there.',
    );
    expect(dialog()?.textContent).toContain(
      'Finish uploading this recording to Acme?',
    );
    await click(control('Upload and share'));
    expect(JSON.parse(sendMessage.mock.calls[0][0])).toMatchObject({
      params: { sessionId: 'session-1', orgId: 'org_1' },
    });
  });

  it('warns before uploading, and Cancel sends nothing', async () => {
    fake.store[LocalDataKey.cloudAccount] = ACCOUNT;
    await render();
    expect(container.textContent).not.toContain('Not fully uploaded');

    await click(control('Share'));
    expect(dialog()?.textContent).toContain('Share this recording?');
    expect(dialog()?.textContent).toContain(WARNING);
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(control('Cancel')),
    );

    await click(control('Cancel'));
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(sendMessage).not.toHaveBeenCalled();
    expect(control('Share')).toBeTruthy();

    // Confirming sends the share request for the account the dialog named.
    let answer: (value: unknown) => void = () => undefined;
    fake.sendMessage = () => new Promise((resolve) => (answer = resolve));
    await click(control('Share'));
    await click(control('Upload and share'));
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sendMessage.mock.calls[0][0])).toEqual({
      type: 'service',
      service: ServiceName.ShareSession,
      params: { sessionId: 'session-1', orgId: 'org_1' },
    });
    expect(container.textContent).toContain('Uploading');

    await act(async () => answer({ name: 'shared', recordingId: 'rec-9' }));
    expect(control('Open in rrweb').getAttribute('href')).toBe(
      `${config.dashboardUrl}/recordings/rec-9`,
    );
  });

  it('uploads only to the organization the open dialog named', async () => {
    fake.store[LocalDataKey.cloudAccount] = ACCOUNT;
    await render();
    await click(control('Share'));
    const beta = { ...ACCOUNT, orgId: 'org_2', orgName: 'Beta' };
    await act(async () =>
      fake.listeners.forEach((l) =>
        l({ [LocalDataKey.cloudAccount]: { newValue: beta } }),
      ),
    );
    expect(dialog()?.textContent).toContain(WARNING);
    await click(control('Upload and share'));
    // The background refuses this, since Acme is no longer connected.
    expect(JSON.parse(sendMessage.mock.calls[0][0])).toMatchObject({
      params: { orgId: 'org_1' },
    });
  });

  it('keeps the link once the uploaded local copy is deleted', async () => {
    fake.store[LocalDataKey.cloudAccount] = ACCOUNT;
    await render();
    const store = (newValue: object) =>
      act(async () =>
        fake.listeners.forEach((l) =>
          l({ [LocalDataKey.sharedSessions]: { newValue } }),
        ),
      );
    await store({ 'session-1': { state: 'shared', recordingId: 'rec-1' } });
    await store({});
    expect(control('Open in rrweb').getAttribute('href')).toContain('rec-1');
  });

  it('shows the failure and lets Share be pressed again', async () => {
    fake.store[LocalDataKey.cloudAccount] = ACCOUNT;
    fake.sendMessage = () =>
      Promise.resolve({ name: 'share-failed', errorMessage: 'Server down' });
    await render();
    await click(control('Share'));
    await click(control('Upload and share'));
    expect(container.textContent).toContain('Server down');
    await click(control('Share'));
    expect(dialog()?.textContent).toContain(WARNING);
  });

  it('asks to connect without an account, and links a shared session', async () => {
    await render();
    const signIn = control('Connect to share');
    expect(signIn.getAttribute('href')).toBe(connectUrl());
    expect(signIn.getAttribute('target')).toBe('_blank');
    expect(container.textContent).not.toContain('Open in rrweb');

    act(() => root.unmount());
    root = createRoot(container);
    // A share still pending offers Share again, which resumes it.
    fake.store[LocalDataKey.cloudAccount] = ACCOUNT;
    fake.store[LocalDataKey.sharedSessions] = {
      'session-1': {
        state: 'pending',
        recordingId: 'rec-1',
        orgId: 'org_1',
        orgName: 'Acme',
      },
    };
    await render();
    expect(control('Share')).toBeTruthy();
    expect(container.textContent).not.toContain('Open in rrweb');

    act(() => root.unmount());
    root = createRoot(container);
    delete fake.store[LocalDataKey.cloudAccount];
    fake.store[LocalDataKey.sharedSessions] = {
      'session-1': { state: 'shared', recordingId: 'rec-1' },
    };
    await render();
    expect(control('Open in rrweb').getAttribute('href')).toBe(
      `${config.dashboardUrl}/recordings/rec-1`,
    );
    expect(container.textContent).not.toContain('Connect to share');
  });

  it('offers Share as soon as the dashboard connects an organization', async () => {
    await render();
    expect(control('Connect to share')).toBeTruthy();

    fake.store[LocalDataKey.cloudAccount] = ACCOUNT;
    await act(async () => {
      fake.listeners.forEach((l) =>
        l({ [LocalDataKey.cloudAccount]: { newValue: ACCOUNT } }),
      );
    });
    expect(control('Share')).toBeTruthy();
    expect(container.textContent).not.toContain('Connect to share');
  });
});
