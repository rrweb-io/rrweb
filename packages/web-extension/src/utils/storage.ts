import { openDB } from 'idb';
import type { eventWithTime } from '@rrweb/types';
import type { Session } from '~/types';

/**
 * Storage related functions with indexedDB.
 */

const EventStoreName = 'events';
type EventData = {
  id: string;
  events: eventWithTime[];
};

export async function getEventStore() {
  return openDB<EventData>(EventStoreName, 1, {
    upgrade(db) {
      db.createObjectStore(EventStoreName, {
        keyPath: 'id',
        autoIncrement: false,
      });
    },
  });
}

/** A session's events, or undefined if it is no longer stored. */
export async function getEvents(id: string) {
  const db = await getEventStore();
  const data = (await db.get(EventStoreName, id)) as EventData | undefined;
  return data?.events;
}

const SessionStoreName = 'sessions';
export async function getSessionStore() {
  return openDB<Session>(SessionStoreName, 1, {
    upgrade(db) {
      // Create a store of objects
      db.createObjectStore(SessionStoreName, {
        // The 'id' property of the object will be the key.
        keyPath: 'id',
        // If it isn't explicitly set, create a value by auto incrementing.
        autoIncrement: false,
      });
    },
  });
}

export async function addSession(session: Session, events: eventWithTime[]) {
  const eventStore = await getEventStore();
  await eventStore.put(EventStoreName, { id: session.id, events });
  try {
    const store = await getSessionStore();
    await store.add(SessionStoreName, session);
  } catch (error) {
    // Events without a session could be neither seen nor deleted.
    await eventStore.delete(EventStoreName, session.id);
    throw error;
  }
}

export async function updateSession(
  session: Session,
  events?: eventWithTime[],
) {
  const eventStore = await getEventStore();
  if (events) {
    await eventStore.put(EventStoreName, { id: session.id, events });
  }
  const store = await getSessionStore();
  await store.put(SessionStoreName, session);
}

/** 2.4.2 imported any file, so a stored name may be missing or not text. */
const withName = (session: Session): Session =>
  typeof session.name === 'string' ? session : { ...session, name: '' };

export async function getSession(id: string) {
  const store = await getSessionStore();
  const session = (await store.get(SessionStoreName, id)) as
    | Session
    | undefined;
  return session && withName(session);
}

export async function getAllSessions() {
  const store = await getSessionStore();
  const sessions = (await store.getAll(SessionStoreName)) as Session[];
  return sessions
    .map(withName)
    .sort((a, b) => b.createTimestamp - a.createTimestamp);
}

/**
 * The events first: the session is the only way to find them, so it stays
 * when they could not be deleted.
 */
export async function deleteSessions(ids: string[]) {
  const events = (await getEventStore()).transaction(
    EventStoreName,
    'readwrite',
  );
  await Promise.all([...ids.map((id) => events.store.delete(id)), events.done]);
  const sessions = (await getSessionStore()).transaction(
    SessionStoreName,
    'readwrite',
  );
  await Promise.all([
    ...ids.map((id) => sessions.store.delete(id)),
    sessions.done,
  ]);
}

/** Chrome drops downloads past ten a second from one page. */
export const DOWNLOAD_INTERVAL_MS = 150;

/** Save each session as a file of its own. Resolves after the last one. */
export async function downloadSessions(ids: string[]) {
  for (const sessionId of ids) {
    const events = await getEvents(sessionId);
    const session = await getSession(sessionId);
    // Gone since it was selected, as when an upload finished meanwhile.
    if (!events || !session) continue;
    const blob = new Blob([JSON.stringify({ session, events }, null, 2)], {
      type: 'application/json',
    });

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${session.name}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    await new Promise((resolve) => setTimeout(resolve, DOWNLOAD_INTERVAL_MS));
  }
}

/**
 * What a pending share still has to send, kept until Share delivers it. A
 * database of its own, so the offline stores keep version 1. The share posts
 * with the key of the organization connected at the time, never a stored one.
 * unsent: `events` are serialized events the server has not accepted yet, in
 * order.
 * delivered: every event arrived, but the session could not be stored as
 * shared; the next Share only stores it as shared and sends nothing.
 */
const UnsentStoreName = 'unsent-events';
export type StoredUnsentEvents =
  | { recordingId: string; state: 'unsent'; events: string[] }
  | { recordingId: string; state: 'delivered' };

function getUnsentStore() {
  return openDB<StoredUnsentEvents>(UnsentStoreName, 1, {
    upgrade(db) {
      db.createObjectStore(UnsentStoreName, { keyPath: 'recordingId' });
    },
  });
}

export async function putUnsentEvents(upload: StoredUnsentEvents) {
  const db = await getUnsentStore();
  await db.put(UnsentStoreName, upload);
}

export async function getUnsentEvents(recordingId: string) {
  const db = await getUnsentStore();
  return (await db.get(UnsentStoreName, recordingId)) as
    | StoredUnsentEvents
    | undefined;
}

export async function deleteUnsentEvents(recordingId: string) {
  const db = await getUnsentStore();
  await db.delete(UnsentStoreName, recordingId);
}
