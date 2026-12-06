/**
 * A change made on the group profile lands in the workspace it began in, or
 * nowhere.
 *
 * The lock code opens the real workspace; the same code backwards opens the
 * decoy, a second database file of invented people. Every roster, timer and
 * delete-for-everyone action on this screen reserves a number, then hands
 * `messaging.fanOutMembership` a closure that loads the group's stored state
 * and persists the changed state. Both steps wait. If the phone was relocked
 * and the other workspace opened during a wait, the persist used to land in
 * whichever workspace was open by then: a real group's members, timer or end
 * written into the decoy, or the decoy's into the real one.
 *
 * Each case presses the screen's own control, holds the action at a named
 * point with a held promise, replaces the workspace the way the lock and
 * unlock do (session, messaging and database), releases it, and then reads
 * BOTH files, every table, with Node's real SQLite engine bound under the
 * recorded op-sqlite mock: neither may hold anything it did not hold when
 * the replacement finished. The same press without a replacement still
 * makes its change, so the holds are not what stops it.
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
    send: jest.fn((_frame: unknown) => true),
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
  apiCreateAttachment: jest.fn().mockRejectedValue(new Error('network in test')),
  apiGetAttachmentUrl: jest.fn().mockRejectedValue(new Error('network in test')),
  uploadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
  downloadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
  apiWsTicket: jest.fn().mockRejectedValue(new Error('network in test')),
}));

jest.mock('../src/decoy', () => ({
  syncDecoyProfile: jest.fn(async () => undefined),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { createRoom } from '../src/screens/GroupCreateScreen';
import { GroupProfileScreen, ROOM_COPY } from '../src/screens/GroupProfileScreen';
import { session } from '../src/session';

jest.setTimeout(60_000);

// --- two real engines, one per workspace file --------------------------------

type Row = Record<string, unknown>;
interface Engine {
  prepare(sql: string): { all(...args: unknown[]): Row[] };
  close(): void;
}
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (p: string) => Engine;
};

interface FakeDb {
  name: string;
  execute: jest.Mock;
  close: jest.Mock;
}
const sqlite = jest.requireMock('@op-engineering/op-sqlite') as {
  open: (o: { name: string }) => FakeDb;
  __sqlite: { instances: Map<string, FakeDb>; reset: () => void };
};
const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
  encryptText: jest.Mock;
  hasSession: jest.Mock;
  randomBytes: jest.Mock;
};
const ws = (
  jest.requireMock('../src/ws') as {
    __ws: { calls: { send: jest.Mock }; state: { open: boolean } };
  }
).__ws;

const REAL_FILE = 'tacendum.sqlite';
const DECOY_FILE = 'tacendum-decoy.sqlite';
let realEngine: Engine;
let decoyEngine: Engine;

function bind(name: string): Engine {
  const engine = new DatabaseSync(':memory:');
  sqlite.open({ name }).execute.mockImplementation(
    async (sql: unknown, params?: unknown[]) => {
      const args = (params ?? []).map(p => (p === undefined ? null : p));
      const rows = engine.prepare(String(sql)).all(...args);
      const changes = engine.prepare('SELECT changes() AS c').all()[0]!.c as number;
      return { rows, rowsAffected: changes };
    },
  );
  return engine;
}

const run = (engine: Engine, sql: string, ...args: unknown[]): Row[] =>
  engine.prepare(sql).all(...args);

/** Every row of every table, order-free: what a file holds, whole. */
function contents(engine: Engine): Record<string, string[]> {
  const tables = run(
    engine,
    `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
  ).map(r => String(r.name));
  const out: Record<string, string[]> = {};
  for (const table of tables) {
    out[table] = run(engine, `SELECT * FROM "${table}"`)
      .map(r => JSON.stringify(r))
      .sort();
  }
  return out;
}

// --- ids and sentinels ---------------------------------------------------------

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('ME');
const BEN = pad('BEN');
const CARA = pad('CARA');
const DAN = pad('DAN');
const DECOY_ME = pad('DME');
const DECOY_PEER = pad('DPEER');
const DECOY_OTHER = pad('DCARA');

const REAL_PROFILE: db.ProfileRow = {
  userId: ME,
  registrationId: 7,
  displayName: 'Real sentinel',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};
const DECOY_PROFILE: db.ProfileRow = {
  userId: DECOY_ME,
  registrationId: 9,
  displayName: 'Decoy sentinel',
  about: '',
  avatarB64: '',
  profileVersion: 3,
};

async function flush(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

/** The decoy file with its own schema and its own distinct rows. */
async function seedDecoy(): Promise<void> {
  const side = db.openDecoyConnection();
  await db.initSchema(side);
  side.close();
  for (const [key, value] of [
    ['userId', DECOY_ME],
    ['registrationId', '9'],
    ['displayName', 'Decoy sentinel'],
    ['about', ''],
    ['avatarB64', ''],
    ['profileVersion', '3'],
  ]) {
    run(decoyEngine, `INSERT OR REPLACE INTO profile (key, value) VALUES (?, ?)`, key, value);
  }
  for (const peer of [DECOY_PEER, DECOY_OTHER]) {
    run(
      decoyEngine,
      `INSERT INTO chats (peerId, createdAt, lastMessageAt, lastMessageText) VALUES (?, ?, ?, ?)`,
      peer, 1, 2, 'decoy line',
    );
  }
  run(
    decoyEngine,
    `INSERT INTO messages (msgId, peerId, direction, body, ts, status) VALUES (?, ?, 'in', ?, 2, 'received')`,
    pad('DMSG'), DECOY_PEER, 'decoy words',
  );
}

/** The real file's own rows, through the real functions. */
async function seedReal(): Promise<void> {
  await db.saveProfile(REAL_PROFILE);
  await db.upsertChat(BEN, 'Ben');
  await db.upsertChat(CARA, 'Cara');
  await db.upsertChat(DAN, 'Dan');
}

/** What the lock does to the session, messaging and the database. */
async function relock(): Promise<void> {
  session.advanceEpoch();
  messaging.stop();
  await db.close();
  db.relockWorkspace();
  session.setMode('real');
}

/** A relock, then the reversed code: the decoy opens. */
async function replaceWithDecoy(): Promise<void> {
  await relock();
  db.beginUnlock('decoy');
  session.advanceEpoch();
  session.setMode('duress');
  await db.close();
  db.setWorkspace('decoy');
  await db.initDb();
}

/** A relock, then the code itself: the real workspace opens. */
async function replaceWithReal(): Promise<void> {
  await relock();
  db.beginUnlock('real');
  session.advanceEpoch();
  session.setMode('real');
  await db.close();
  db.setWorkspace('real');
  await db.initDb();
}

/** Open the decoy as the session, the way a duress unlock leaves it. */
async function startInDecoy(): Promise<void> {
  messaging.stop();
  await db.close();
  db.relockWorkspace();
  db.beginUnlock('decoy');
  session.advanceEpoch();
  session.setMode('duress');
  db.setWorkspace('decoy');
  await db.initDb();
}

/**
 * Hold the `nth` call of a module function after it has done its own work:
 * the action that called it waits there until `release`.
 */
function holdCall<M extends object>(
  module: M,
  key: keyof M & string,
  nth = 1,
): { arrived: Promise<void>; release: () => void } {
  const original = (module as Record<string, unknown>)[key] as (
    ...args: unknown[]
  ) => Promise<unknown>;
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let arrive!: () => void;
  const arrived = new Promise<void>(resolve => {
    arrive = resolve;
  });
  let calls = 0;
  jest.spyOn(module as never, key as never).mockImplementation((async (
    ...args: unknown[]
  ) => {
    calls += 1;
    const value = await original.apply(module, args);
    if (calls === nth) {
      arrive();
      await gate;
    }
    return value;
  }) as never);
  return { arrived, release };
}

// --- the rendered screen -------------------------------------------------------

const trees: ReactTestRenderer.ReactTestRenderer[] = [];

async function renderProfile(
  groupId: string,
  me: db.ProfileRow,
  onRoomGone: () => void,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <GroupProfileScreen groupId={groupId} me={me} onBack={jest.fn()} onRoomGone={onRoomGone} />,
    );
  });
  await ReactTestRenderer.act(async () => {
    await flush();
  });
  trees.push(tree);
  return tree;
}

function control(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  const node = tree.root.findAll(
    n => n.props?.testID === testID && typeof n.props?.onPress === 'function',
  )[0];
  if (!node) throw new Error(`no control ${testID}`);
  return node;
}

async function press(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  await ReactTestRenderer.act(async () => control(tree, testID).props.onPress());
  await ReactTestRenderer.act(async () => {
    await flush();
  });
}

/** What the screen says went wrong, or null. */
function errorShown(tree: ReactTestRenderer.ReactTestRenderer): string | null {
  const node = tree.root.findAll(n => n.props?.testID === 'room-action-error')[0];
  return node ? String(node.props.message) : null;
}

/** Release a held action and let everything it could still do run. */
async function settle(release: () => void): Promise<void> {
  await ReactTestRenderer.act(async () => {
    release();
    await flush();
    await new Promise<void>(resolve => setTimeout(resolve, 50));
    await flush();
  });
}

/**
 * Each action of the screen: the controls pressed before the one that
 * writes, the control that writes, and how its change reads in the file it
 * landed in.
 */
interface Action {
  name: string;
  open: (them: string) => string[];
  confirm: (them: string) => string;
  landed: (engine: Engine, groupId: string, me: string, them: string) => boolean;
}

const slot = (engine: Engine, groupId: string, member: string, writer: string): Row[] =>
  run(
    engine,
    `SELECT state FROM group_members WHERE groupId = ? AND memberId = ? AND writerId = ?`,
    groupId, member, writer,
  );

const ACTIONS: Action[] = [
  {
    name: 'adding someone',
    open: () => ['room-add'],
    confirm: them => `room-add-${them}`,
    landed: (engine, groupId, me, them) =>
      JSON.stringify(slot(engine, groupId, them, me)) === JSON.stringify([{ state: 'in' }]),
  },
  {
    name: 'removing someone',
    open: them => [`member-remove-${them}`],
    confirm: them => `member-remove-confirm-${them}`,
    landed: (engine, groupId, me, them) =>
      JSON.stringify(slot(engine, groupId, them, me)) === JSON.stringify([{ state: 'out' }]),
  },
  {
    name: 'leaving',
    open: () => ['room-leave'],
    confirm: () => 'room-leave-confirm',
    landed: (engine, groupId, me) =>
      JSON.stringify(slot(engine, groupId, me, me)) === JSON.stringify([{ state: 'out' }]),
  },
  {
    name: 'the timer',
    open: () => [],
    confirm: () => 'room-timer-3600',
    landed: (engine, groupId, me) =>
      JSON.stringify(
        run(engine, `SELECT disappearSec FROM group_settings WHERE groupId = ? AND writerId = ?`, groupId, me),
      ) === JSON.stringify([{ disappearSec: 3600 }]),
  },
  {
    name: 'deleting for everyone',
    open: () => ['room-delete-everyone'],
    confirm: () => 'room-delete-everyone-confirm',
    landed: (engine, groupId) =>
      run(engine, `SELECT groupId FROM groups WHERE groupId = ?`, groupId).length === 0 &&
      run(engine, `SELECT groupId FROM ended_rooms WHERE groupId = ?`, groupId).length === 1,
  },
];

const byName = (name: string): Action => ACTIONS.find(a => a.name === name)!;

/** A real group of mine with Ben and Cara, Dan left to be added. */
async function realGroup(): Promise<string> {
  const { groupId } = await createRoom(ME, 'Kitchen', [BEN, CARA]);
  await flush();
  return groupId;
}

beforeEach(async () => {
  messaging.stop();
  await db.close();
  crypto.__keychain.clear();
  sqlite.__sqlite.reset();
  crypto.encryptText.mockReset();
  crypto.encryptText.mockResolvedValue({ msgType: 'ciphertext', payload: 'AAAA' });
  crypto.hasSession.mockReset();
  crypto.hasSession.mockResolvedValue(true);
  let draw = 0;
  crypto.randomBytes.mockImplementation(async (count: number) => {
    draw += 1;
    const out = new Uint8Array(count);
    for (let i = 0; i < count; i++) out[i] = (i * 37 + 11 + draw * 53) % 256;
    return out;
  });
  ws.calls.send.mockClear();
  ws.state.open = true;
  db.relockWorkspace();
  session.advanceEpoch();
  session.setMode('real');
  db.setWorkspace('real');
  realEngine = bind(REAL_FILE);
  decoyEngine = bind(DECOY_FILE);
  await seedDecoy();
  crypto.__keychain.set('authToken', 'token-1');
  await db.initDb();
  await seedReal();
  await messaging.start(ME);
  await flush();
  ws.calls.send.mockClear();
});

afterEach(async () => {
  for (const tree of trees.splice(0)) {
    ReactTestRenderer.act(() => {
      tree.unmount();
    });
  }
  jest.restoreAllMocks();
  messaging.stop();
  await db.close();
  db.relockWorkspace();
  realEngine.close();
  decoyEngine.close();
  session.setMode('real');
  db.setWorkspace('real');
});

describe('a group profile change stays in the workspace it began in', () => {
  test.each(ACTIONS.map(a => [a.name]))(
    '%s, held where the group is read for its save, writes nothing anywhere after a relock into the decoy',
    async name => {
      const action = byName(name);
      const groupId = await realGroup();
      const onRoomGone = jest.fn();
      const tree = await renderProfile(groupId, REAL_PROFILE, onRoomGone);
      const them = name === 'adding someone' ? DAN : BEN;
      for (const id of action.open(them)) await press(tree, id);
      const held = holdCall(db, 'loadGroupStore');
      await ReactTestRenderer.act(async () => {
        control(tree, action.confirm(them)).props.onPress();
        await held.arrived;
      });
      await ReactTestRenderer.act(async () => {
        await replaceWithDecoy();
      });
      const decoy = contents(decoyEngine);
      const real = contents(realEngine);
      ws.calls.send.mockClear();

      await settle(held.release);

      expect(contents(decoyEngine)).toEqual(decoy);
      expect(contents(realEngine)).toEqual(real);
      expect(JSON.stringify(contents(decoyEngine))).not.toContain(groupId);
      expect(ws.calls.send).not.toHaveBeenCalled();
      // It ends the way a failed action already does.
      expect(errorShown(tree)).toBe(ROOM_COPY.failed);
      expect(onRoomGone).not.toHaveBeenCalled();
    },
  );

  test.each([['leaving'], ['the timer']])(
    '%s, held right after its number is reserved, writes nothing into the decoy opened by then',
    async name => {
      const action = byName(name);
      const groupId = await realGroup();
      const tree = await renderProfile(groupId, REAL_PROFILE, jest.fn());
      for (const id of action.open(BEN)) await press(tree, id);
      const held = holdCall(db, 'reserveGroupSeq');
      await ReactTestRenderer.act(async () => {
        control(tree, action.confirm(BEN)).props.onPress();
        await held.arrived;
      });
      await ReactTestRenderer.act(async () => {
        await replaceWithDecoy();
      });
      const decoy = contents(decoyEngine);
      const real = contents(realEngine);

      await settle(held.release);

      expect(contents(decoyEngine)).toEqual(decoy);
      expect(contents(realEngine)).toEqual(real);
      expect(JSON.stringify(contents(decoyEngine))).not.toContain(groupId);
      expect(errorShown(tree)).toBe(ROOM_COPY.failed);
    },
  );

  test.each([['removing someone'], ['the timer']])(
    '%s on a decoy group, held where the group is read, writes nothing into the real workspace opened by then',
    async name => {
      const action = byName(name);
      await startInDecoy();
      const { groupId } = await createRoom(DECOY_ME, 'Decoy kitchen', [DECOY_PEER, DECOY_OTHER]);
      await flush();
      const tree = await renderProfile(groupId, DECOY_PROFILE, jest.fn());
      for (const id of action.open(DECOY_PEER)) await press(tree, id);
      const held = holdCall(db, 'loadGroupStore');
      await ReactTestRenderer.act(async () => {
        control(tree, action.confirm(DECOY_PEER)).props.onPress();
        await held.arrived;
      });
      await ReactTestRenderer.act(async () => {
        await replaceWithReal();
      });
      const decoy = contents(decoyEngine);
      const real = contents(realEngine);

      await settle(held.release);

      expect(contents(realEngine)).toEqual(real);
      expect(contents(decoyEngine)).toEqual(decoy);
      expect(JSON.stringify(contents(realEngine))).not.toContain(groupId);
      expect(errorShown(tree)).toBe(ROOM_COPY.failed);
    },
  );

  test('adding someone, held after the check that they may join, reserves no number in the decoy opened by then', async () => {
    const action = byName('adding someone');
    const groupId = await realGroup();
    const tree = await renderProfile(groupId, REAL_PROFILE, jest.fn());
    for (const id of action.open(DAN)) await press(tree, id);
    const held = holdCall(messaging, 'checkNewRoomMembers');
    await ReactTestRenderer.act(async () => {
      control(tree, action.confirm(DAN)).props.onPress();
      await held.arrived;
    });
    await ReactTestRenderer.act(async () => {
      await replaceWithDecoy();
    });
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    await settle(held.release);

    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
    expect(JSON.stringify(contents(decoyEngine))).not.toContain(groupId);
    expect(errorShown(tree)).toBe(ROOM_COPY.failed);
  });

  test('without a relock, adding someone held after the same check still adds them', async () => {
    const action = byName('adding someone');
    const groupId = await realGroup();
    const tree = await renderProfile(groupId, REAL_PROFILE, jest.fn());
    for (const id of action.open(DAN)) await press(tree, id);
    const held = holdCall(messaging, 'checkNewRoomMembers');
    await ReactTestRenderer.act(async () => {
      control(tree, action.confirm(DAN)).props.onPress();
      await held.arrived;
    });

    await settle(held.release);

    expect(action.landed(realEngine, groupId, ME, DAN)).toBe(true);
    expect(errorShown(tree)).toBeNull();
  });

  test.each(ACTIONS.map(a => [a.name]))(
    'without a relock, %s held at the same point still makes its change',
    async name => {
      const action = byName(name);
      const groupId = await realGroup();
      const onRoomGone = jest.fn();
      const tree = await renderProfile(groupId, REAL_PROFILE, onRoomGone);
      const them = name === 'adding someone' ? DAN : BEN;
      for (const id of action.open(them)) await press(tree, id);
      const held = holdCall(db, 'loadGroupStore');
      await ReactTestRenderer.act(async () => {
        control(tree, action.confirm(them)).props.onPress();
        await held.arrived;
      });

      await settle(held.release);

      expect(action.landed(realEngine, groupId, ME, them)).toBe(true);
      expect(errorShown(tree)).toBeNull();
      expect(onRoomGone).toHaveBeenCalledTimes(name === 'deleting for everyone' ? 1 : 0);
    },
  );
});
