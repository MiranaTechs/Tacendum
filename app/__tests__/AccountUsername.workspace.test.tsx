/**
 * What the username screen writes after a read lands in the workspace that
 * read began in, or nowhere.
 *
 * The lock code opens the real workspace; the same code backwards opens the
 * decoy, a second database file of invented people. The screen reads the
 * account's state from the server and this device's username row and change
 * window from the database. Once they have answered it may clear a row the
 * account no longer holds, give the row the server's stamp, and record or
 * clear the window the server holds. If the phone was relocked and the decoy
 * opened while one of those reads was still on its way, those writes used to
 * land in whichever workspace was open by then: the decoy's own username row
 * or window deleted, or the real name written into the decoy, on the
 * strength of the real account's answer.
 *
 * Each case renders the real screen over two real SQLite engines bound under
 * the recorded op-sqlite mock, holds a local read after it has read, replaces
 * the workspace the way the lock and unlock do, releases it, and then reads
 * BOTH files, every table: neither may hold anything it did not hold when the
 * replacement finished. The same read without a replacement still makes its
 * write, so the hold is not what stops it.
 */

jest.mock('../src/registration', () => ({
  createOrRestoreAccount: jest.fn(),
}));
jest.mock('../src/usernameUi', () => ({
  USERNAME_UI_ENABLED: true,
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import * as accountsUsername from '../src/accountsUsername';
import * as relay from '../src/api';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import * as reauth from '../src/reauth';
import { AccountUsernameScreen } from '../src/screens/AccountUsernameScreen';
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

const usernames = (engine: Engine): Row[] =>
  run(engine, `SELECT value FROM account_identifier WHERE kind = 'username'`);

// --- ids and sentinels ---------------------------------------------------------

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('ME');
const DECOY_ME = pad('DME');
/** When the real row was claimed, in ms, and the server's stamp for it. */
const CLAIMED_AT = 1_700_000_000_000;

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
  await db.saveUsernameIdentifier({ username: 'alice_7', claimedAt: CLAIMED_AT, discoverable: true });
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

/**
 * Hold the `nth` call of a module function after it has done its own work:
 * whatever waits on it waits there until `release`.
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

/** The state route's answer about the real account, as the server sends it. */
function answer(
  facts: Partial<{
    holdsUsername: boolean;
    usernameCooldownUntil: number | null;
    usernameSince: number | null;
    usernameFindable: boolean | null;
  }>,
): relay.IdentifierStateRead {
  return {
    kind: 'state',
    value: {
      hasVerifiedIdentifier: true,
      emailLinked: true,
      phoneLinked: false,
      holdsUsername: true,
      usernameCooldownUntil: null,
      usernameSince: null,
      emailSince: null,
      usernameFindable: true,
      emailFindable: false,
      ...facts,
    },
  };
}

// --- the rendered screen -------------------------------------------------------

const trees: ReactTestRenderer.ReactTestRenderer[] = [];

async function renderScreen(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<AccountUsernameScreen onBack={jest.fn()} />);
    await flush();
  });
  trees.push(tree);
  return tree;
}

/** Release a held read and let everything the screen does with it run. */
async function settle(release: () => void): Promise<void> {
  await ReactTestRenderer.act(async () => {
    release();
    await flush();
    await new Promise<void>(resolve => setTimeout(resolve, 50));
    await flush();
  });
}

beforeEach(async () => {
  messaging.stop();
  await db.close();
  sqlite.__sqlite.reset();
  accountsUsername.clearIdentifierRoutePacing();
  accountsUsername.invalidateIdentifierState();
  db.relockWorkspace();
  session.advanceEpoch();
  session.setMode('real');
  db.setWorkspace('real');
  realEngine = bind(REAL_FILE);
  decoyEngine = bind(DECOY_FILE);
  await seedDecoy();
  await db.initDb();
  await seedReal();
  jest.spyOn(reauth, 'currentToken').mockResolvedValue('token-1');
});

afterEach(async () => {
  for (const tree of trees.splice(0)) {
    ReactTestRenderer.act(() => {
      tree.unmount();
    });
  }
  jest.restoreAllMocks();
  await db.close();
  db.relockWorkspace();
  realEngine.close();
  decoyEngine.close();
  session.setMode('real');
  db.setWorkspace('real');
});

describe('what the username screen writes after its reads stays in the workspace they began in', () => {
  test('a name removed elsewhere, its row read before a relock into the decoy, clears nothing there', async () => {
    jest.spyOn(relay, 'apiIdentifierState').mockResolvedValue(answer({ holdsUsername: false }));
    const held = holdCall(db, 'loadUsernameIdentifier');
    await renderScreen();
    await held.arrived;
    await ReactTestRenderer.act(async () => {
      await replaceWithDecoy();
    });
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    await settle(held.release);

    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
    expect(usernames(decoyEngine)).toEqual([{ value: 'decoy_name' }]);
  });

  test('a name the account still holds, its row read before a relock into the decoy, writes the real name nowhere', async () => {
    // The server's stamp matches the row: the screen adopts it as the row's own.
    jest.spyOn(relay, 'apiIdentifierState').mockResolvedValue(
      answer({ holdsUsername: true, usernameSince: CLAIMED_AT / 1000 }),
    );
    const held = holdCall(db, 'loadUsernameIdentifier');
    await renderScreen();
    await held.arrived;
    await ReactTestRenderer.act(async () => {
      await replaceWithDecoy();
    });
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    await settle(held.release);

    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
    expect(JSON.stringify(contents(decoyEngine))).not.toContain('alice_7');
  });

  test('a window the server no longer holds, the local one read before a relock into the decoy, clears nothing there', async () => {
    await db.saveUsernameCooldown({ until: Date.now() + 86_400_000 });
    jest.spyOn(relay, 'apiIdentifierState').mockResolvedValue(
      answer({ holdsUsername: true, usernameCooldownUntil: null }),
    );
    const held = holdCall(db, 'loadUsernameCooldown');
    await renderScreen();
    await held.arrived;
    await ReactTestRenderer.act(async () => {
      await replaceWithDecoy();
    });
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    await settle(held.release);

    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
    expect(run(decoyEngine, `SELECT until FROM username_cooldown`)).toEqual([{ until: 7 }]);
  });

  test('a window the server holds, the local one read before a relock into the decoy, is recorded nowhere there', async () => {
    const serverEnd = Math.floor(Date.now() / 1000) + 10 * 86_400;
    jest.spyOn(relay, 'apiIdentifierState').mockResolvedValue(
      answer({ holdsUsername: true, usernameCooldownUntil: serverEnd }),
    );
    const held = holdCall(db, 'loadUsernameCooldown');
    await renderScreen();
    await held.arrived;
    await ReactTestRenderer.act(async () => {
      await replaceWithDecoy();
    });
    const decoy = contents(decoyEngine);
    const real = contents(realEngine);

    await settle(held.release);

    expect(contents(decoyEngine)).toEqual(decoy);
    expect(contents(realEngine)).toEqual(real);
    expect(run(decoyEngine, `SELECT until FROM username_cooldown`)).toEqual([{ until: 7 }]);
  });

  test('without a relock a stamp the server holds is adopted by the row', async () => {
    jest.spyOn(relay, 'apiIdentifierState').mockResolvedValue(
      answer({ holdsUsername: true, usernameSince: CLAIMED_AT / 1000 }),
    );
    const held = holdCall(db, 'loadUsernameIdentifier');
    await renderScreen();
    await held.arrived;

    await settle(held.release);

    expect(await db.loadUsernameIdentifier()).toEqual({
      username: 'alice_7',
      claimedAt: CLAIMED_AT,
      discoverable: true,
      since: CLAIMED_AT,
    });
  });

  test('without a relock a window the server no longer holds is cleared', async () => {
    await db.saveUsernameCooldown({ until: Date.now() + 86_400_000 });
    jest.spyOn(relay, 'apiIdentifierState').mockResolvedValue(
      answer({ holdsUsername: true, usernameCooldownUntil: null }),
    );
    const held = holdCall(db, 'loadUsernameCooldown');
    await renderScreen();
    await held.arrived;

    await settle(held.release);

    expect(run(realEngine, `SELECT until FROM username_cooldown`)).toEqual([]);
  });

  test('without a relock the same answer clears the row it is about', async () => {
    jest.spyOn(relay, 'apiIdentifierState').mockResolvedValue(answer({ holdsUsername: false }));
    const held = holdCall(db, 'loadUsernameIdentifier');
    await renderScreen();
    await held.arrived;
    const decoy = contents(decoyEngine);

    await settle(held.release);

    expect(usernames(realEngine)).toEqual([]);
    expect(contents(decoyEngine)).toEqual(decoy);
  });
});
