/**
 * An operation finishes in the workspace it began in, or not at all.
 *
 * The lock code opens the real workspace; the same code backwards opens the
 * decoy, a second database file of invented people. Several operations start
 * in one, wait on something (a native call, a request, a read), and then
 * reach the database again for a later step. If the phone was relocked and
 * the other workspace opened during that wait, the later step used to land
 * in whichever workspace was open by then: the real person's name, a real
 * group or a real username written into the decoy, or the decoy's into the
 * real one.
 *
 * Each case pauses one operation at a named point with a held promise,
 * replaces the workspace the way the lock and unlock do (session, messaging
 * and database), releases it, and then reads BOTH files, every table, with
 * Node's real SQLite engine bound under the recorded op-sqlite mock: neither
 * may hold anything it did not hold when the replacement finished.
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

import * as accountsUsername from '../src/accountsUsername';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import * as msgid from '../src/msgid';
import { createRoom } from '../src/screens/GroupCreateScreen';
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
const DECOY_ME = pad('DME');
const DECOY_PEER = pad('DPEER');
const NOW = 1_800_000_000_000;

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
  run(
    decoyEngine,
    `INSERT INTO chats (peerId, createdAt, lastMessageAt, lastMessageText) VALUES (?, ?, ?, ?)`,
    DECOY_PEER, 1, 2, 'decoy line',
  );
  run(
    decoyEngine,
    `INSERT INTO messages (msgId, peerId, direction, body, ts, status) VALUES (?, ?, 'in', ?, 2, 'received')`,
    pad('DMSG'), DECOY_PEER, 'decoy words',
  );
  run(
    decoyEngine,
    `INSERT INTO account_identifier (kind, value, verifiedAt, discoverable) VALUES ('username', 'decoy_name', 5, 0)`,
  );
  run(decoyEngine, `INSERT INTO username_unlink (key, username, unlinkedAt) VALUES ('unlink', 'decoy_old', 6)`);
  run(decoyEngine, `INSERT INTO username_cooldown (key, until) VALUES ('cooldown', 7)`);
}

/** The real file's own rows, through the real functions. */
async function seedReal(): Promise<void> {
  await db.saveProfile({
    userId: ME,
    registrationId: 7,
    displayName: 'Real sentinel',
    about: '',
    avatarB64: '',
    profileVersion: 1,
  });
  await db.upsertChat(BEN, 'Ben');
  await db.saveUsernameIdentifier({ username: 'alice_7', claimedAt: 4, discoverable: true });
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
 * the operation that called it waits there until `release`.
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
    const value = await original(...args);
    if (calls === nth) {
      arrive();
      await gate;
    }
    return value;
  }) as never);
  return { arrived, release };
}

/** A held promise standing in for a request still on the network. */
function heldRequest<T>(value: T): {
  request: jest.Mock;
  arrived: Promise<void>;
  release: () => void;
} {
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let arrive!: () => void;
  const arrived = new Promise<void>(resolve => {
    arrive = resolve;
  });
  const request = jest.fn(async () => {
    arrive();
    await gate;
    return value;
  });
  return { request, arrived, release };
}

function usernameDeps(api: Partial<accountsUsername.AccountsUsernameDeps['api']>) {
  return {
    api: {
      usernameClaim: jest.fn(async () => undefined),
      usernameRename: jest.fn(async () => undefined),
      usernameUnlink: jest.fn(async () => undefined),
      setUsernameDiscoverable: jest.fn(async () => undefined),
      discoveryLookupUsername: jest.fn(),
      ...api,
    },
    db,
    token: async () => 'token-1',
    now: () => NOW,
  } as accountsUsername.AccountsUsernameDeps;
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
  jest.restoreAllMocks();
  messaging.stop();
  await db.close();
  db.relockWorkspace();
  realEngine.close();
  decoyEngine.close();
  session.setMode('real');
  db.setWorkspace('real');
});

/** Release a held operation and let everything it could still do run. */
async function settle(operation: Promise<unknown>, release: () => void): Promise<unknown> {
  release();
  const outcome = await operation.then(
    value => ({ value }),
    error => ({ error }),
  );
  await flush();
  await new Promise<void>(resolve => setTimeout(resolve, 50));
  await flush();
  return outcome;
}

describe('group creation stays in the workspace it began in', () => {
  test('a relock into the decoy while the group id is being made writes nothing anywhere', async () => {
    const held = holdCall(msgid, 'nextMsgId');
    const creating = createRoom(ME, 'Kitchen', [BEN]);
    await held.arrived;
    await replaceWithDecoy();
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    const outcome = await settle(creating, held.release);

    expect(outcome).toHaveProperty('error');
    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
    expect(ws.calls.send).not.toHaveBeenCalled();
  });

  test('a relock into the decoy after the group counter is saved writes nothing more anywhere', async () => {
    const held = holdCall(db, 'reserveGroupSeq');
    const creating = createRoom(ME, 'Kitchen', [BEN]);
    await held.arrived;
    await replaceWithDecoy();
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    const outcome = await settle(creating, held.release);

    expect(outcome).toHaveProperty('error');
    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
    expect(ws.calls.send).not.toHaveBeenCalled();
  });

  test('a relock into the decoy while the group is read for its save writes nothing more anywhere', async () => {
    const held = holdCall(db, 'loadGroupStore');
    const creating = createRoom(ME, 'Kitchen', [BEN]);
    await held.arrived;
    await replaceWithDecoy();
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    const outcome = await settle(creating, held.release);

    expect(outcome).toHaveProperty('error');
    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
    expect(ws.calls.send).not.toHaveBeenCalled();
  });

  test('a relock into the decoy while the invitations are being queued puts nothing in the decoy outbox and sends nothing', async () => {
    // The group id is the first id made, the invitations' shared row id the
    // second: the pause is after the encryption and before the outbox write.
    const held = holdCall(msgid, 'nextMsgId', 2);
    const creating = createRoom(ME, 'Kitchen', [BEN]);
    await held.arrived;
    await replaceWithDecoy();
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    const outcome = await settle(creating, held.release);

    expect(outcome).toHaveProperty('error');
    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
    expect(ws.calls.send).not.toHaveBeenCalled();
  });

  test('a group begun in the decoy and paused in its save never announces itself in the real workspace', async () => {
    await startInDecoy();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let arrive!: () => void;
    const arrived = new Promise<void>(resolve => {
      arrive = resolve;
    });
    const groupId = pad('DGRP');
    const announcing = messaging.fanOutMembership(
      groupId,
      { tcm: 'grp.new', g: groupId, nm: 'Decoy group', ms: [DECOY_ME, DECOY_PEER], n: 1 },
      {
        apply: async () => {
          arrive();
          await gate;
          return true;
        },
      },
    );
    await arrived;
    await replaceWithReal();
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    const outcome = await settle(announcing, release);

    expect(outcome).toHaveProperty('error');
    expect(contents(realEngine)).toEqual(real);
    expect(contents(decoyEngine)).toEqual(decoy);
  });

  test('without a relock the same creation completes, so the pauses above are not what stops it', async () => {
    const held = holdCall(msgid, 'nextMsgId');
    const creating = createRoom(ME, 'Kitchen', [BEN]);
    await held.arrived;
    const outcome = (await settle(creating, held.release)) as { value?: { groupId: string } };
    expect(outcome.value?.groupId).toBeDefined();
    expect(
      run(realEngine, `SELECT ownerId, name FROM groups WHERE groupId = ?`, outcome.value!.groupId),
    ).toEqual([{ ownerId: ME, name: 'Kitchen' }]);
  });
});

describe('a profile save stays in the workspace it began in', () => {
  test('a name typed in the real workspace never reaches the decoy profile', async () => {
    const held = holdCall(db, 'loadProfile');
    const saving = messaging.saveProfile({
      displayName: 'Typed in real',
      about: '',
      avatarB64: '',
    });
    await held.arrived;
    await replaceWithDecoy();
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    const outcome = await settle(saving, held.release);

    expect(outcome).toHaveProperty('error');
    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
    expect(
      run(decoyEngine, `SELECT value FROM profile WHERE key = 'displayName'`),
    ).toEqual([{ value: 'Decoy sentinel' }]);
  });

  test('a name typed in the decoy never reaches the real profile', async () => {
    await startInDecoy();
    const held = holdCall(db, 'loadProfile');
    const saving = messaging.saveProfile({
      displayName: 'Typed in decoy',
      about: '',
      avatarB64: '',
    });
    await held.arrived;
    await replaceWithReal();
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    const outcome = await settle(saving, held.release);

    expect(outcome).toHaveProperty('error');
    expect(contents(realEngine)).toEqual(real);
    expect(contents(decoyEngine)).toEqual(decoy);
    expect(
      run(realEngine, `SELECT value FROM profile WHERE key = 'displayName'`),
    ).toEqual([{ value: 'Real sentinel' }]);
  });

  test('without a relock the same save lands, so the pause is not what stops it', async () => {
    const held = holdCall(db, 'loadProfile');
    const saving = messaging.saveProfile({ displayName: 'Typed in real', about: '', avatarB64: '' });
    await held.arrived;
    const outcome = await settle(saving, held.release);
    expect(outcome).toHaveProperty('value');
    expect(
      run(realEngine, `SELECT value FROM profile WHERE key = 'displayName'`),
    ).toEqual([{ value: 'Typed in real' }]);
  });
});

describe('a vault save stays in the workspace it began in', () => {
  test('a credential typed in the real workspace never reaches the decoy vault or thread', async () => {
    const held = holdCall(msgid, 'nextMsgId');
    const saving = messaging.saveVaultItem(BEN, { title: 'Door', body: 'REAL-SECRET-4417' });
    await held.arrived;
    await replaceWithDecoy();
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    const outcome = await settle(saving, held.release);

    expect(outcome).toHaveProperty('error');
    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
    expect(JSON.stringify(contents(decoyEngine))).not.toContain('REAL-SECRET-4417');
  });
});

describe('what is said in a group stays in the workspace it began in', () => {
  let groupId: string;
  let target: string;

  beforeEach(async () => {
    groupId = (await createRoom(ME, 'Kitchen', [BEN])).groupId;
    await flush();
    target = String(
      run(realEngine, `SELECT msgId FROM messages WHERE peerId = ?`, groupId)[0]!.msgId,
    );
  });

  test.each([
    ['a reply', () => messaging.sendReply(groupId, target, 'out', 'real words')],
    ['a reaction', () => messaging.sendReaction(groupId, target, 'out', '👍')],
    ['an edit', () => messaging.sendEdit(groupId, target, 'real words')],
    ['a retraction', () => messaging.sendDelete(groupId, target)],
    ['a screenshot notice', () => messaging.sendScreenshotNotice(groupId)],
  ])('%s whose group read returns after a relock into the decoy writes nothing there', async (_name, act) => {
    const held = holdCall(db, 'getGroup');
    const acting = act();
    await held.arrived;
    await replaceWithDecoy();
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);
    ws.calls.send.mockClear();

    await settle(acting, held.release);

    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
    expect(ws.calls.send).not.toHaveBeenCalled();
  });

  test('a history share whose read returns after a relock into the decoy announces nothing there', async () => {
    await messaging.fanOut(groupId, 'real history');
    await flush();
    const held = holdCall(db, 'selectHistoryForShare');
    const sharing = messaging.shareHistory(groupId, BEN, 10);
    await held.arrived;
    await replaceWithDecoy();
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);
    ws.calls.send.mockClear();

    const outcome = await settle(sharing, held.release);

    expect(outcome).toHaveProperty('error');
    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
    expect(ws.calls.send).not.toHaveBeenCalled();
  });
});

describe('pruning the in-flight map stays in the session it began in', () => {
  const inflight = (): Map<string, number> =>
    (messaging as unknown as { inflight: Map<string, number> }).inflight;

  test('a prune whose outbox read was of the previous session deletes nothing from the next one', async () => {
    // One message in flight, so the prune reads the outbox at all.
    await messaging.sendText(BEN, 'before the lock');
    await flush();
    expect(inflight().size).toBeGreaterThan(0);
    const held = holdCall(db, 'listOutbox');
    const pruning = messaging.pruneInflight();
    await held.arrived;
    const seenByThePrune = run(realEngine, `SELECT msgId FROM outbox`).map(r => r.msgId);
    // The next session starts and sends: its map holds an entry the read
    // above never saw.
    await replaceWithReal();
    await messaging.start(ME);
    await flush();
    await messaging.sendText(BEN, 'after the unlock');
    await flush();
    const before = [...inflight().keys()].sort();
    expect(before.some(id => !seenByThePrune.includes(id))).toBe(true);
    const outbox = run(realEngine, `SELECT msgId FROM outbox ORDER BY msgId`);

    await settle(pruning, held.release);

    expect([...inflight().keys()].sort()).toEqual(before);
    expect(run(realEngine, `SELECT msgId FROM outbox ORDER BY msgId`)).toEqual(outbox);
  });
});

describe('a username verb stays in the workspace it began in', () => {
  test('a removal answered after a relock into the decoy changes nothing there', async () => {
    const unlink = heldRequest(undefined);
    const removing = accountsUsername.unlinkUsername(
      usernameDeps({ usernameUnlink: unlink.request }),
    );
    await unlink.arrived;
    await replaceWithDecoy();
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    const outcome = await settle(removing, unlink.release);

    expect(outcome).toEqual({ value: 'failed' });
    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
  });

  test('a relock into the decoy after the local clear and before the reclaim note writes the real name nowhere', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let arrive!: () => void;
    const arrived = new Promise<void>(resolve => {
      arrive = resolve;
    });
    const deps = usernameDeps({});
    deps.db = {
      ...db,
      clearUsernameIdentifier: async () => {
        await db.clearUsernameIdentifier();
        arrive();
        await gate;
      },
    };
    const removing = accountsUsername.unlinkUsername(deps);
    await arrived;
    await replaceWithDecoy();
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    const outcome = await settle(removing, release);

    expect(outcome).toEqual({ value: 'failed' });
    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
    expect(JSON.stringify(contents(decoyEngine))).not.toContain('alice_7');
  });

  test('a claim answered after a relock into the decoy changes nothing there', async () => {
    const claim = heldRequest(undefined);
    const renaming = accountsUsername.claimUsername(
      'bob_new',
      true,
      usernameDeps({ usernameRename: claim.request }),
    );
    await claim.arrived;
    await replaceWithDecoy();
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    const outcome = await settle(renaming, claim.release);

    expect(outcome).toEqual({ value: 'failed' });
    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
  });

  test('a findability change answered after a relock into the decoy changes nothing there', async () => {
    const toggle = heldRequest(undefined);
    const changing = accountsUsername.setUsernameDiscoverable(
      true,
      usernameDeps({ setUsernameDiscoverable: toggle.request }),
    );
    await toggle.arrived;
    await replaceWithDecoy();
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    const outcome = await settle(changing, toggle.release);

    expect(outcome).toEqual({ value: 'failed' });
    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
  });

  test('without a relock the removal completes, so the pause is not what stops it', async () => {
    const unlink = heldRequest(undefined);
    const removing = accountsUsername.unlinkUsername(
      usernameDeps({ usernameUnlink: unlink.request }),
    );
    await unlink.arrived;
    const outcome = await settle(removing, unlink.release);
    expect(outcome).toEqual({ value: 'ok' });
    expect(run(realEngine, `SELECT username FROM username_unlink`)).toEqual([
      { username: 'alice_7' },
    ]);
  });
});
