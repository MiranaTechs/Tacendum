/**
 * A BLOCK OR AN UNBLOCK MADE IN THE DECOY STAYS IN THE DECOY.
 *
 * The notification extension and the call ring read one file in the shared
 * container: the people blocked in the real workspace. A Block or an Unblock
 * made in the decoy changes the decoy's own database and what the decoy's
 * screens show, and nothing else:
 *  - the shared file keeps its bytes, so a person blocked in the real
 *    workspace stays unable to ring or raise a notification;
 *  - the marker that says the shared file needs republishing is neither
 *    written in the decoy nor read into it from the real session;
 *  - the pass that runs after an unblock in the real workspace does not run;
 *  - work begun in one workspace and still running when the phone locks does
 *    nothing to the workspace that opens next.
 * In the real workspace, a blocked list that cannot be read is not an empty
 * list: nothing is published from it, so the last list a good read published
 * stays in place. Block and Unblock in the real workspace publish as before.
 *
 * Against the real engine: each workspace's file is bound to its own
 * in-memory Node SQLite database under the recording op-sqlite mock, and each
 * holds its own blocked people, so a write that reaches the wrong file shows.
 */

jest.mock('../src/ws', () => {
  const handlers: {
    frame?: (f: unknown) => void;
    state?: (s: string) => void;
  } = {};
  const state = { open: true };
  const calls = {
    start: jest.fn(),
    stop: jest.fn(),
    send: jest.fn((_f: unknown) => true),
  };
  class WsClient {
    onFrame(cb: (f: unknown) => void) {
      handlers.frame = cb;
    }
    onState(cb: (s: string) => void) {
      handlers.state = cb;
    }
    start(token: string) {
      calls.start(token);
    }
    stop() {
      calls.stop();
    }
    send(frame: unknown) {
      return calls.send(frame) as boolean;
    }
    get isOpen() {
      return state.open;
    }
  }
  return { WsClient, __ws: { handlers, calls, state } };
});

jest.mock('../src/api', () => ({
  apiUploadKeys: jest.fn().mockRejectedValue(new Error('network in test')),
  apiGetPrekeyBundle: jest.fn().mockRejectedValue(new Error('network in test')),
  apiDeleteAccount: jest.fn().mockRejectedValue(new Error('network in test')),
  apiCreateAttachment: jest.fn(),
  apiGetAttachmentUrl: jest.fn().mockRejectedValue(new Error('network in test')),
  uploadBlob: jest.fn(),
  downloadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
  apiWsTicket: jest.fn().mockRejectedValue(new Error('network in test')),
  apiConsentDelete: jest.fn(),
}));

// The decoy's copy of the owner's profile is not what this file is about, and
// keeping it out keeps every statement below one this file asked for.
jest.mock('../src/decoy', () => ({
  syncDecoyProfile: jest.fn(async () => undefined),
}));

import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { BLOCKED_FILE } from '../src/nse';
import { session } from '../src/session';

type Row = Record<string, unknown>;
interface Engine {
  prepare(sql: string): { all(...args: unknown[]): Row[] };
  close(): void;
}
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (p: string) => Engine;
};
interface FakeDb {
  execute: jest.Mock;
}
const sqlite = jest.requireMock('@op-engineering/op-sqlite') as {
  open: (o: { name: string }) => FakeDb;
  __sqlite: { reset: () => void; instances: Map<string, FakeDb> };
};
const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
  __sharedState: Map<string, string>;
  writeSharedState: jest.Mock;
};

const REAL_FILE = 'tacendum.sqlite';
const DECOY_FILE = 'tacendum-decoy.sqlite';

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('01ME');
/** Blocked in the real workspace. */
const REAL_BLOCKED_A = pad('01REA1B10CKEDA');
const REAL_BLOCKED_B = pad('01REA1B10CKEDB');
/** Blocked in the decoy before this session: the decoy's own sentinel. */
const DECOY_BLOCKED = pad('01DEC0YB10CKED');
/** One of the decoy's invented people, blocked and unblocked in the decoy. */
const INVENTED = pad('01INVENTED');
/** A person the owner blocks in the real workspace. */
const NEWLY = pad('01NEWB10CKED');

const engines = new Map<string, Engine>();
const q = (file: string, sql: string, ...args: unknown[]): Row[] =>
  engines.get(file)!.prepare(sql).all(...args);

function bind(file: string): void {
  const engine = new DatabaseSync(':memory:');
  engines.set(file, engine);
  sqlite.open({ name: file }).execute.mockImplementation(async (sql: unknown, params?: unknown[]) => {
    const args = (params ?? []).map(p => (p === undefined ? null : p));
    const rows = engine.prepare(String(sql)).all(...args);
    const changes = engine.prepare('SELECT changes() AS c').all()[0]!.c as number;
    return { rows, rowsAffected: changes };
  });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

/** The shared file the extension and the ring read, as bytes. */
const published = (): string | undefined => crypto.__sharedState.get(BLOCKED_FILE);
/** How many times anything wrote the shared file. */
const publishes = (): number =>
  crypto.writeSharedState.mock.calls.filter(c => c[0] === BLOCKED_FILE).length;
const blockedIn = (file: string): string[] =>
  q(file, 'SELECT peerId FROM blocked_peers ORDER BY peerId').map(r => r.peerId as string);
const markerIn = (file: string): string[] =>
  q(file, `SELECT value FROM profile WHERE key = 'blockedMirrorDirty'`).map(r => r.value as string);
const sorted = (ids: string[]): string[] => [...ids].sort();

/** The phone locks: the session ends and the database is put back where a
 * launched process finds it, as the app's relock does. */
async function relock(): Promise<void> {
  messaging.stop();
  await db.close();
  db.relockWorkspace();
  session.setMode('real');
}

/** The real code: the real workspace opens and messaging starts in it. */
async function unlockReal(): Promise<void> {
  db.beginUnlock('real');
  db.setWorkspace('real');
  await db.initDb();
  await messaging.start(ME);
  await flush();
}

/** The duress code: the decoy opens. Messaging never starts in it. */
async function unlockDecoy(): Promise<void> {
  db.beginUnlock('decoy');
  session.setMode('duress');
  db.setWorkspace('decoy');
  await db.initDb();
}

/** A shared container that refuses the blocked file, as a full or faulted
 * App Group container does. */
function refuseSharedFile(): void {
  crypto.writeSharedState.mockImplementation(async (name: string, value: string) => {
    if (name === BLOCKED_FILE) throw new Error('shared container full');
    crypto.__sharedState.set(name, value);
  });
}

let goodList = '';

beforeEach(async () => {
  messaging.stop();
  await db.close();
  db.relockWorkspace();
  session.setMode('real');
  sqlite.__sqlite.reset();
  crypto.__keychain.clear();
  crypto.__sharedState.clear();
  crypto.writeSharedState.mockClear();
  bind(REAL_FILE);
  bind(DECOY_FILE);
  crypto.__keychain.set('authToken', 'token-1');

  // The decoy file, as an earlier decoy session left it.
  db.setWorkspace('decoy');
  await db.initDb();
  q(DECOY_FILE, 'INSERT INTO blocked_peers (peerId, blockedAt) VALUES (?, 1)', DECOY_BLOCKED);
  await db.close();
  db.relockWorkspace();

  // The real file, with two people blocked in it.
  db.setWorkspace('real');
  await db.initDb();
  await db.saveProfile({
    userId: ME,
    registrationId: 1,
    displayName: 'Me',
    about: '',
    avatarB64: '',
    profileVersion: 0,
  });
  await db.blockPeer(REAL_BLOCKED_A, 1);
  await db.blockPeer(REAL_BLOCKED_B, 2);
  await db.close();
  db.relockWorkspace();

  // A real session publishes them for the extension and the ring.
  await unlockReal();
  goodList = published()!;
  expect(sorted(goodList.split('\n'))).toEqual(sorted([REAL_BLOCKED_A, REAL_BLOCKED_B]));
  expect(messaging.isBlockNotificationMirrorStale()).toBe(false);
});

afterEach(async () => {
  jest.restoreAllMocks();
  crypto.writeSharedState.mockReset().mockImplementation(async (name: string, value: string) => {
    crypto.__sharedState.set(name, value);
  });
  messaging.stop();
  await db.close();
  db.relockWorkspace();
  session.setMode('real');
  for (const engine of engines.values()) engine.close();
  engines.clear();
});

describe('a Block and an Unblock made in the decoy', () => {
  test('leave the published list byte for byte as it was at every step, and change only the decoy’s own list', async () => {
    await relock();
    expect(published()).toBe(goodList);
    await unlockDecoy();
    expect(published()).toBe(goodList);
    const before = publishes();

    await messaging.blockPeer(INVENTED);
    expect(published()).toBe(goodList);
    // The decoy shows the block: its own table, its own read, its own gate.
    expect(blockedIn(DECOY_FILE)).toEqual(sorted([DECOY_BLOCKED, INVENTED]));
    expect(await db.getBlockedAt(INVENTED)).not.toBeNull();
    expect(messaging.isBlockedLocally(INVENTED)).toBe(true);
    expect(messaging.isBlockNotificationMirrorStale()).toBe(false);

    await expect(messaging.unblockPeer(INVENTED)).resolves.toBe(true);
    await flush();
    expect(published()).toBe(goodList);
    expect(blockedIn(DECOY_FILE)).toEqual([DECOY_BLOCKED]);
    expect(await db.getBlockedAt(INVENTED)).toBeNull();
    expect(messaging.isBlockedLocally(INVENTED)).toBe(false);
    expect(messaging.isBlockNotificationMirrorStale()).toBe(false);

    await relock();
    expect(published()).toBe(goodList);
    // Not rewritten with the same bytes either: nothing in the decoy wrote it.
    expect(publishes()).toBe(before);
    // The real file never saw any of it.
    expect(blockedIn(REAL_FILE)).toEqual(sorted([REAL_BLOCKED_A, REAL_BLOCKED_B]));

    // The next real session finds the same list and keeps it.
    await unlockReal();
    expect(published()).toBe(goodList);
    expect(messaging.isBlockedLocally(REAL_BLOCKED_A)).toBe(true);
    expect(messaging.isBlockedLocally(REAL_BLOCKED_B)).toBe(true);
    expect(messaging.isBlockedLocally(INVENTED)).toBe(false);
  });

  test('write no republish marker in either file, even when the shared container refuses writes', async () => {
    await relock();
    await unlockDecoy();
    refuseSharedFile();

    await messaging.blockPeer(INVENTED);
    expect(markerIn(DECOY_FILE)).toEqual([]);
    expect(messaging.isBlockNotificationMirrorStale()).toBe(false);
    await messaging.unblockPeer(INVENTED);
    expect(markerIn(DECOY_FILE)).toEqual([]);
    expect(messaging.isBlockNotificationMirrorStale()).toBe(false);

    expect(markerIn(REAL_FILE)).toEqual([]);
    expect(published()).toBe(goodList);
  });

  test('do not show the decoy a republish the real session still owes', async () => {
    // A real session whose shared container refused the list: the real
    // workspace records that its list still has to reach the extension.
    await relock();
    refuseSharedFile();
    await unlockReal();
    expect(messaging.isBlockNotificationMirrorStale()).toBe(true);
    expect(markerIn(REAL_FILE)).toEqual(['1']);

    await relock();
    await unlockDecoy();
    expect(messaging.isBlockNotificationMirrorStale()).toBe(false);
    await messaging.blockPeer(INVENTED);
    expect(messaging.isBlockNotificationMirrorStale()).toBe(false);
    await messaging.unblockPeer(INVENTED);
    expect(messaging.isBlockNotificationMirrorStale()).toBe(false);

    // The real workspace's own record is untouched, and still owed.
    expect(markerIn(REAL_FILE)).toEqual(['1']);
    expect(markerIn(DECOY_FILE)).toEqual([]);
    expect(published()).toBe(goodList);
  });

  test('do not run the pass that a real Unblock runs after it', async () => {
    await relock();
    await unlockDecoy();
    await messaging.blockPeer(INVENTED);
    const pass = jest.spyOn(db, 'listChats');

    await messaging.unblockPeer(INVENTED);
    await flush();

    expect(pass).not.toHaveBeenCalled();
  });

  test('a decoy Block still being written when the phone locks reaches nothing of the real session that follows', async () => {
    await relock();
    await unlockDecoy();
    const write = db.blockPeer;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    jest.spyOn(db, 'blockPeer').mockImplementationOnce(async (peerId, at) => {
      await write(peerId, at);
      await held;
    });

    const pending = messaging.blockPeer(INVENTED);
    await flush();
    await relock();
    await unlockReal();
    release();
    await pending;
    await flush();

    expect(messaging.isBlockedLocally(INVENTED)).toBe(false);
    expect(published()).toBe(goodList);
    // And the next real Block publishes the real list, with no one invented in it.
    await messaging.blockPeer(NEWLY);
    expect(sorted(published()!.split('\n'))).toEqual(sorted([REAL_BLOCKED_A, REAL_BLOCKED_B, NEWLY]));
  });

  test('a real Block still being written when the phone locks into the decoy publishes nothing from the decoy', async () => {
    const write = db.blockPeer;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    jest.spyOn(db, 'blockPeer').mockImplementationOnce(async (peerId, at) => {
      await write(peerId, at);
      await held;
    });

    const pending = messaging.blockPeer(NEWLY);
    await flush();
    await relock();
    await unlockDecoy();
    release();
    await pending;
    await flush();

    // No shorter list was published from the decoy's side.
    expect(published()).toBe(goodList);
    expect(messaging.isBlockedLocally(NEWLY)).toBe(false);

    // The block itself is in the real file, and the next real session
    // publishes it.
    await relock();
    await unlockReal();
    expect(sorted(published()!.split('\n'))).toEqual(sorted([REAL_BLOCKED_A, REAL_BLOCKED_B, NEWLY]));
  });
});

describe('in the real workspace', () => {
  test('a blocked list that cannot be read publishes nothing, and the last good list stays', async () => {
    await relock();
    jest.spyOn(db, 'listBlockedPeers').mockRejectedValueOnce(new Error('database is busy'));
    await unlockReal();
    expect(published()).toBe(goodList);
    // The app cannot vouch for the extension's list, and says so.
    expect(messaging.isBlockNotificationMirrorStale()).toBe(true);

    // A Block in that session is kept in the app, and does not replace the
    // list with a shorter one.
    await messaging.blockPeer(NEWLY);
    expect(published()).toBe(goodList);
    expect(messaging.isBlockedLocally(NEWLY)).toBe(true);
    expect(messaging.isBlockNotificationMirrorStale()).toBe(true);
    expect(blockedIn(REAL_FILE)).toEqual(sorted([REAL_BLOCKED_A, REAL_BLOCKED_B, NEWLY]));

    // The next session that can read the list publishes all of it.
    await relock();
    await unlockReal();
    expect(sorted(published()!.split('\n'))).toEqual(sorted([REAL_BLOCKED_A, REAL_BLOCKED_B, NEWLY]));
    expect(messaging.isBlockNotificationMirrorStale()).toBe(false);
    expect(markerIn(REAL_FILE)).toEqual([]);
  });

  test('Block and Unblock publish the whole list, and the unblock is followed by its pass', async () => {
    const before = publishes();
    await messaging.blockPeer(NEWLY);
    expect(sorted(published()!.split('\n'))).toEqual(sorted([REAL_BLOCKED_A, REAL_BLOCKED_B, NEWLY]));
    expect(publishes()).toBe(before + 1);
    expect(messaging.isBlockNotificationMirrorStale()).toBe(false);

    const pass = jest.spyOn(db, 'listChats');
    await expect(messaging.unblockPeer(NEWLY)).resolves.toBe(true);
    await flush();
    expect(published()).toBe(goodList);
    expect(publishes()).toBe(before + 2);
    expect(pass).toHaveBeenCalled();
    expect(markerIn(REAL_FILE)).toEqual([]);
  });

  test('a Block whose shared write fails is still reported as not reaching the extension', async () => {
    refuseSharedFile();
    await messaging.blockPeer(NEWLY);
    expect(messaging.isBlockNotificationMirrorStale()).toBe(true);
    expect(markerIn(REAL_FILE)).toEqual(['1']);
    expect(published()).toBe(goodList);
  });
});
