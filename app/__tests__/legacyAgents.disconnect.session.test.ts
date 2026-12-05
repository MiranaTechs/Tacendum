/**
 * A DISCONNECT BELONGS TO THE SESSION THAT STARTED IT.
 *
 * Disconnect asks the server to retire a machine's key and records the
 * answer here. Everything between the tap and the record can outlast a
 * relock: reading this device's record of its machines, reading the sign-in
 * token, the request itself, and reading the note of contacts that are not
 * machines. Whichever of those a relock lands in, the Disconnect sends no
 * request from the closed session and writes nothing into the one that opens
 * next.
 *
 * And what it writes it writes only on the server's own word:
 *  - a record of the machines that cannot be read sends nothing, and leaves
 *    the machine to be tried again (it never becomes a "possible" machine);
 *  - only the revoke route's own refusals — 403 `not_integration_owner`, 404
 *    `not_found` — note a possible machine as not a machine; any other 403
 *    or 404 notes nothing;
 *  - two refusals that arrive together are both noted;
 *  - a Disconnect whose 204 was never recorded is finished by the next one,
 *    whose 404 `not_found` says the key is already gone.
 *
 * Against the real engine (the mocked op-sqlite connection is rebound to
 * Node's real SQLite), harness from legacyAgents.model.test.ts.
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

jest.mock('../src/api', () => {
  const actual = jest.requireActual('../src/api') as Record<string, unknown>;
  return {
    ApiRequestError: actual.ApiRequestError,
    apiUploadKeys: jest.fn().mockRejectedValue(new Error('network in test')),
    apiGetPrekeyBundle: jest.fn().mockRejectedValue(new Error('network in test')),
    apiDeleteAccount: jest.fn().mockRejectedValue(new Error('network in test')),
    apiCreateAttachment: jest.fn(),
    apiGetAttachmentUrl: jest.fn().mockRejectedValue(new Error('network in test')),
    uploadBlob: jest.fn(),
    downloadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
    apiWsTicket: jest.fn().mockRejectedValue(new Error('network in test')),
    apiConsentDelete: jest.fn(),
    apiIntegrationRevoke: jest.fn(),
  };
});

jest.mock('../src/decoy', () => ({
  syncDecoyProfile: jest.fn(async () => undefined),
}));

import { ApiRequestError } from '../src/api';
import * as db from '../src/db';
import {
  MACHINE_RECORD_UNREADABLE,
  disconnectAllMachines,
  disconnectMachine,
  loadLeftovers,
} from '../src/legacyAgents';
import { messaging } from '../src/messaging';
import * as reauth from '../src/reauth';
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
  __sqlite: { reset: () => void };
};
const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
  encryptText: jest.Mock;
  hasSession: jest.Mock;
};
const api = jest.requireMock('../src/api') as Record<string, jest.Mock>;

let engine: Engine;
const q = (sql: string, ...args: unknown[]): Row[] =>
  engine.prepare(sql).all(...args);

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('01ME');
const MACHINE = pad('01MACH1NE');
const SECOND_MACHINE = pad('01MACH1NETW0');
const NOTED = pad('01N0TED');
const OTHER_NOTED = pad('01N0TEDTW0');

/** A machine this device recorded, seeded straight into the store. */
const recordMachine = (id: string): void => {
  q(`INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, 1)`, id);
};
/** Contacts noted when the old agent records were cleared: possible machines. */
const noteAgentIds = (ids: string[]): void => {
  q(
    `INSERT OR REPLACE INTO profile (key, value) VALUES ('legacy.agentPeerIds', ?)`,
    JSON.stringify(ids),
  );
};
const revokedRows = (): Row[] => q(`SELECT peerId FROM revoked_machine_peers ORDER BY peerId`);
const notMachines = (): unknown =>
  q(`SELECT value FROM profile WHERE key = 'legacy.notMachines'`)[0]?.value;

/** A promise the test resolves or rejects when it chooses. */
function held<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

/** The workspace locks, and a new session opens on the same store. */
async function relockAndReopen(): Promise<void> {
  messaging.stop();
  await messaging.start(ME);
  await flush();
}

beforeEach(async () => {
  messaging.stop();
  await db.close();
  crypto.__keychain.clear();
  sqlite.__sqlite.reset();
  crypto.encryptText
    .mockReset()
    .mockResolvedValue({ msgType: 'ciphertext', payload: 'AAAA' });
  crypto.hasSession.mockReset().mockResolvedValue(true);
  api.apiIntegrationRevoke!.mockReset().mockResolvedValue(undefined);
  session.setMode('real');
  db.setWorkspace('real');
  engine = new DatabaseSync(':memory:');
  sqlite
    .open({ name: 'tacendum.sqlite' })
    .execute.mockImplementation(async (sql: unknown, params?: unknown[]) => {
      const args = (params ?? []).map(p => (p === undefined ? null : p));
      const rows = engine.prepare(String(sql)).all(...args);
      const changes = engine.prepare('SELECT changes() AS c').all()[0]!
        .c as number;
      return { rows, rowsAffected: changes };
    });
  crypto.__keychain.set('authToken', 'token-1');
  await db.initDb();
  await db.saveProfile({
    userId: ME,
    registrationId: 1,
    displayName: 'Me',
    about: '',
    avatarB64: '',
    profileVersion: 1,
  });
  await messaging.start(ME);
  await flush();
});

afterEach(async () => {
  jest.restoreAllMocks();
  messaging.stop();
  session.setMode('real');
  await db.close();
  engine.close();
});

describe('a relock stops further disconnect requests and writes from that session', () => {
  test('while this device’s record of its machines is read', async () => {
    recordMachine(MACHINE);
    const ledger = held<string[]>();
    jest.spyOn(db, 'listMachinePeers').mockReturnValueOnce(ledger.promise);

    const pending = disconnectMachine(MACHINE);
    await flush();
    await relockAndReopen();
    ledger.resolve([MACHINE]);

    expect((await pending).ok).toBe(false);
    expect(api.apiIntegrationRevoke).not.toHaveBeenCalled();
    expect(revokedRows()).toEqual([]);
  });

  test('while the sign-in token is read', async () => {
    recordMachine(MACHINE);
    const token = held<string | null>();
    jest.spyOn(reauth, 'currentToken').mockReturnValueOnce(token.promise);

    const pending = disconnectMachine(MACHINE);
    await flush();
    await relockAndReopen();
    token.resolve('token-1');

    expect((await pending).ok).toBe(false);
    expect(api.apiIntegrationRevoke).not.toHaveBeenCalled();
    expect(revokedRows()).toEqual([]);
  });

  test('while the request is out, answered 204: nothing is recorded in the next session', async () => {
    recordMachine(MACHINE);
    const answer = held<void>();
    api.apiIntegrationRevoke!.mockReturnValueOnce(answer.promise);

    const pending = disconnectMachine(MACHINE);
    await flush();
    await relockAndReopen();
    answer.resolve();

    expect((await pending).ok).toBe(false);
    expect(revokedRows()).toEqual([]);
    expect(messaging.recognisedAgentSource(MACHINE)).toBe('machine');
  });

  test('while the request is out, answered with the route’s own refusal: nothing is noted in the next session', async () => {
    noteAgentIds([NOTED]);
    const answer = held<void>();
    api.apiIntegrationRevoke!.mockReturnValueOnce(answer.promise);

    const pending = disconnectMachine(NOTED);
    await flush();
    await relockAndReopen();
    answer.reject(new ApiRequestError('x', 403, 'not_integration_owner'));

    expect((await pending).ok).toBe(false);
    expect(notMachines()).toBeUndefined();
  });

  test('while the note of contacts that are not machines is read: nothing is written', async () => {
    noteAgentIds([NOTED]);
    api.apiIntegrationRevoke!.mockRejectedValueOnce(
      new ApiRequestError('x', 403, 'not_integration_owner'),
    );
    const read = held<void>();
    let holding = false;
    const execute = sqlite.open({ name: 'tacendum.sqlite' }).execute;
    const run = execute.getMockImplementation()!;
    execute.mockImplementation(async (sql: unknown, params?: unknown[]) => {
      if (
        !holding &&
        String(sql).includes('SELECT value FROM profile WHERE key = ?') &&
        params?.[0] === 'legacy.notMachines'
      ) {
        holding = true;
        await read.promise;
      }
      return run(sql, params);
    });

    const pending = disconnectMachine(NOTED);
    for (let i = 0; i < 20 && !holding; i++) await flush();
    expect(holding).toBe(true);
    // The relock lands while the note is read; the next session opens after.
    messaging.stop();
    read.resolve();
    expect((await pending).ok).toBe(false);
    await messaging.start(ME);
    await flush();

    expect(notMachines()).toBeUndefined();
  });

  test('“Disconnect all”, while the machines to go through are read: no request at all', async () => {
    recordMachine(MACHINE);
    recordMachine(SECOND_MACHINE);
    const records = held<{ peerId: string; revoked: boolean }[]>();
    jest.spyOn(db, 'listMachineRecords').mockReturnValueOnce(records.promise);

    const pending = disconnectAllMachines(() => undefined);
    await flush();
    await relockAndReopen();
    records.resolve([
      { peerId: MACHINE, revoked: false },
      { peerId: SECOND_MACHINE, revoked: false },
    ]);

    expect(await pending).toEqual({
      disconnected: [],
      remaining: [MACHINE, SECOND_MACHINE],
    });
    expect(api.apiIntegrationRevoke).not.toHaveBeenCalled();
    expect(revokedRows()).toEqual([]);
  });
});

describe('a record of the machines that cannot be read', () => {
  test('sends nothing, says so, and leaves the machine to try again', async () => {
    recordMachine(MACHINE);
    jest.spyOn(db, 'listMachinePeers').mockRejectedValueOnce(new Error('database is busy'));

    expect(await disconnectMachine(MACHINE)).toEqual({
      ok: false,
      message: MACHINE_RECORD_UNREADABLE,
    });
    expect(api.apiIntegrationRevoke).not.toHaveBeenCalled();
    expect((await loadLeftovers()).machines).toEqual([
      expect.objectContaining({ id: MACHINE, state: 'connected' }),
    ]);

    expect(await disconnectMachine(MACHINE)).toEqual({ ok: true });
    expect(revokedRows()).toEqual([{ peerId: MACHINE }]);
  });

  test('never turns a recorded machine into "not a machine", whatever the server would answer', async () => {
    recordMachine(MACHINE);
    jest.spyOn(db, 'listMachinePeers').mockRejectedValueOnce(new Error('database is busy'));
    api.apiIntegrationRevoke!.mockRejectedValue(new ApiRequestError('gone', 404, 'not_found'));

    expect((await disconnectMachine(MACHINE)).ok).toBe(false);
    expect(notMachines()).toBeUndefined();
  });
});

describe('only the route’s own refusals say a contact is not a machine', () => {
  test.each([
    ['a 403 with no code', () => new ApiRequestError('forbidden', 403)],
    ['a 403 with another code', () => new ApiRequestError('forbidden', 403, 'forbidden')],
    ['a 404 with no code', () => new ApiRequestError('Not Found', 404)],
    ['a 404 with another code', () => new ApiRequestError('no such account', 404, 'unknown_owner')],
  ])('%s notes nothing, and the contact is still offered', async (_label, refusal) => {
    noteAgentIds([NOTED]);
    api.apiIntegrationRevoke!.mockRejectedValue(refusal());

    expect((await disconnectMachine(NOTED)).ok).toBe(false);
    expect(notMachines()).toBeUndefined();
    expect((await loadLeftovers()).machines).toEqual([
      expect.objectContaining({ id: NOTED, state: 'possible' }),
    ]);
  });

  test.each([
    [403, 'not_integration_owner'],
    [404, 'not_found'],
  ])('%s %s notes the contact as not a machine', async (status, code) => {
    noteAgentIds([NOTED]);
    api.apiIntegrationRevoke!.mockRejectedValue(new ApiRequestError('x', status, code));

    expect((await disconnectMachine(NOTED)).ok).toBe(false);
    expect(JSON.parse(String(notMachines()))).toEqual([NOTED]);
  });

  test('two refusals that arrive together are both noted', async () => {
    noteAgentIds([NOTED, OTHER_NOTED]);
    const answers = held<void>();
    api.apiIntegrationRevoke!.mockImplementation(async () => {
      await answers.promise;
      throw new ApiRequestError('x', 403, 'not_integration_owner');
    });

    const both = Promise.all([disconnectMachine(NOTED), disconnectMachine(OTHER_NOTED)]);
    await flush();
    answers.resolve();
    await both;

    expect(JSON.parse(String(notMachines()))).toEqual([NOTED, OTHER_NOTED].sort());
  });
});

describe('a Disconnect whose answer was never recorded', () => {
  test('is finished by the next one: the route’s not_found says the key is already gone', async () => {
    recordMachine(MACHINE);
    const answer = held<void>();
    api.apiIntegrationRevoke!.mockReturnValueOnce(answer.promise);
    const first = disconnectMachine(MACHINE);
    await flush();
    await relockAndReopen();
    // The server retired the key; the relock kept this device from saying so.
    answer.resolve();
    expect((await first).ok).toBe(false);
    expect(revokedRows()).toEqual([]);

    api.apiIntegrationRevoke!.mockRejectedValueOnce(new ApiRequestError('gone', 404, 'not_found'));
    expect(await disconnectMachine(MACHINE)).toEqual({ ok: true });
    expect(revokedRows()).toEqual([{ peerId: MACHINE }]);
    expect(notMachines()).toBeUndefined();
  });
});
