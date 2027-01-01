// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChakraProvider } from '@chakra-ui/react';
import { sessionPage } from '~/config';
import { ServiceName, type Session } from '~/types';
import { SessionList } from './SessionList';

const fake = vi.hoisted(() => ({
  sessions: [] as Session[],
  /** Sends the page a message from the background. */
  emit: undefined as unknown as (change: unknown) => void,
  downloadSessions: undefined as unknown as (ids: string[]) => Promise<void>,
  addSession: undefined as unknown as (
    session: Session,
    events: unknown[],
  ) => Promise<void>,
  updateSession: undefined as unknown as (session: Session) => Promise<void>,
  request: undefined as unknown as (
    service: string,
    params: unknown,
  ) => Promise<unknown>,
}));

vi.mock('~/utils/storage', () => ({
  getAllSessions: () => Promise.resolve(fake.sessions),
  downloadSessions: (ids: string[]) => fake.downloadSessions(ids),
  addSession: (session: Session, events: unknown[]) =>
    fake.addSession(session, events),
  updateSession: (session: Session) => fake.updateSession(session),
}));
vi.mock('~/utils/channel', () => ({
  default: class {
    on(_event: string, listener: (change: unknown) => void) {
      fake.emit = listener;
      return () => undefined;
    }
    emit() {
      return undefined;
    }
    request(service: string, params: unknown) {
      return fake.request(service, params);
    }
  },
}));
vi.mock('./ShareAction', () => ({ ShareAction: () => null }));

const updateSession = vi.fn((_session: Session) => Promise.resolve());
const addSession = vi.fn((_session: Session, _events: unknown[]) =>
  Promise.resolve(),
);
const downloadSessions = vi.fn((_ids: string[]) => Promise.resolve());
const request = vi.fn((_service: string, _params: unknown) =>
  Promise.resolve(undefined),
);

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  // Sixty sessions, newest first: fifty show at once, ten after Show more.
  fake.sessions = Array.from({ length: 60 }, (_, i) => ({
    id: `s${i}`,
    name: `Session ${i}`,
    tags: [],
    createTimestamp: 1000 - i,
    modifyTimestamp: 1000 - i,
    recorderVersion: '2.2.2',
  }));
  fake.downloadSessions = downloadSessions;
  fake.request = request;
  fake.updateSession = updateSession;
  fake.addSession = addSession;
  addSession.mockClear();
  updateSession.mockClear();
  downloadSessions.mockClear();
  request.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const byLabel = (label: string) => {
  const found = document.body.querySelector<HTMLElement>(
    `[aria-label="${label}"]`,
  );
  if (!found) throw new Error(`no control "${label}"`);
  return found;
};
const button = (text: string) => {
  const found = Array.from(
    document.body.querySelectorAll<HTMLElement>('button'),
  ).find((el) => el.textContent?.trim() === text);
  if (!found) throw new Error(`no button "${text}"`);
  return found;
};
async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
}

async function render() {
  await act(async () => {
    root.render(
      createElement(ChakraProvider, null, createElement(SessionList)),
    );
  });
}

async function selectBeforeAndAfterShowMore() {
  await render();
  await click(byLabel('Select Session 0'));
  await click(button('Show more'));
  await click(byLabel('Select Session 55'));
}

const links = () =>
  Array.from(container.querySelectorAll<HTMLAnchorElement>('li a'));
const checkbox = (text: string) => {
  const found = Array.from(container.querySelectorAll('label')).find(
    (el) => el.textContent?.trim() === text,
  );
  if (!found) throw new Error(`no checkbox "${text}"`);
  return found;
};

/** Rename the first session: type `name`, then press `key`. */
async function renameFirst(name: string, key: string) {
  await click(byLabel('Rename Session 0'));
  const input = byLabel('Session name') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set?.call(input, name);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
}

describe('SessionList', () => {
  it('lists fifty sessions, newest first, and the rest after Show more', async () => {
    await render();
    expect(links()).toHaveLength(50);
    expect(links()[0].textContent).toBe('Session 0');
    expect(links()[0].getAttribute('href')).toBe(sessionPage('s0'));

    await click(button('Show more'));
    expect(links()).toHaveLength(60);
    expect(() => button('Show more')).toThrow();
  });

  it('links a session with a blank name', async () => {
    fake.sessions[0].name = ' ';
    await render();
    expect(links()[0].textContent).toBe('Untitled session');
  });

  it('says there are no sessions only once the list has loaded', async () => {
    let load: (sessions: Session[]) => void = () => undefined;
    fake.sessions = new Promise<Session[]>(
      (resolve) => (load = resolve),
    ) as unknown as Session[];
    await render();
    expect(container.textContent).not.toContain('No sessions yet');
    await act(async () => load([]));
    expect(container.textContent).toContain('No sessions yet');
  });

  it('renames with Enter, and keeps the name on Escape or an empty name', async () => {
    await render();
    await renameFirst('Other', 'Escape');
    expect(links()[0].textContent).toBe('Session 0');
    await renameFirst('  ', 'Enter');
    expect(links()[0].textContent).toBe('Session 0');
    expect(updateSession).not.toHaveBeenCalled();

    await renameFirst('Checkout bug', 'Enter');
    expect(links()[0].textContent).toBe('Checkout bug');
    expect(updateSession).toHaveBeenCalledTimes(1);
    expect(updateSession).toHaveBeenCalledWith({
      ...fake.sessions[0],
      name: 'Checkout bug',
    });
  });

  it('says so when the sessions cannot be read', async () => {
    const read = Promise.reject(new Error('the database is blocked'));
    fake.sessions = read as unknown as Session[];
    await render();
    expect(container.textContent).toContain('Your sessions could not be read.');
    expect(container.textContent).not.toContain('No sessions yet');
  });

  it('keeps the list on screen when reading it again fails', async () => {
    await render();
    const read = Promise.reject(new Error('the database is blocked'));
    fake.sessions = read as unknown as Session[];
    await act(async () => fake.emit({ name: 'removed' }));
    expect(container.textContent).toContain('Session 0');
    expect(container.textContent).not.toContain('could not be read');
  });
});

describe('SessionList import', () => {
  const importFile = async (content: unknown) => {
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [new File([JSON.stringify(content)], 'session.json')],
    });
    // A browser reports no change when a file input gets the file it has.
    const cleared = vi.fn();
    Object.defineProperty(input, 'value', { configurable: true, set: cleared });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(cleared).toHaveBeenCalledWith('');
  };

  it('stores an exported session, and refuses one the list cannot show', async () => {
    await render();
    const valid = { session: fake.sessions[0], events: [] };
    for (const broken of [{ name: {} }, { createTimestamp: 'yesterday' }])
      await importFile({ ...valid, session: { ...valid.session, ...broken } });
    await importFile({ ...valid, events: undefined });
    expect(addSession).not.toHaveBeenCalled();

    await importFile({
      session: { ...fake.sessions[0], recordedAs: 'cloud' },
      events: [{ timestamp: 1 }, { timestamp: 2 }],
    });
    expect(addSession).toHaveBeenCalledTimes(1);
    expect(addSession.mock.calls[0][0]).toMatchObject({
      name: 'Session 0',
      recordedAs: 'unknown',
    });
    expect(addSession.mock.calls[0][1]).toEqual([
      { timestamp: 1 },
      { timestamp: 2 },
    ]);
  });
});

describe('SessionList bulk actions', () => {
  it('selects only the sessions on screen with Select all', async () => {
    await render();
    await click(checkbox('Select all'));
    expect(container.textContent).toContain('50 selected');
    await click(checkbox('50 selected'));
    expect(container.textContent).toContain('Select all');
  });

  it('counts, downloads and deletes the selected sessions, also those after Show more', async () => {
    await selectBeforeAndAfterShowMore();
    expect(container.textContent).toContain('2 selected');

    let saved = () => undefined as void;
    downloadSessions.mockReturnValueOnce(new Promise<void>((r) => (saved = r)));
    await click(button('Download'));
    expect(downloadSessions).toHaveBeenCalledWith(['s0', 's55']);
    // Deleting a session before its file is saved would lose it.
    expect(button('Delete').hasAttribute('disabled')).toBe(true);
    await act(async () => saved());
    expect(button('Delete').hasAttribute('disabled')).toBe(false);

    await click(button('Delete'));
    expect(request).toHaveBeenCalledWith(ServiceName.DeleteSessions, {
      sessionIds: ['s0', 's55'],
    });
  });

  it('keeps the selection when the delete fails, and says so', async () => {
    request.mockRejectedValueOnce(new Error('storage unavailable'));
    await selectBeforeAndAfterShowMore();
    await click(button('Delete'));
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('storage unavailable'),
    );
    expect(container.textContent).toContain('2 selected');
  });
});
