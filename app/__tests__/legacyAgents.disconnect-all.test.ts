/**
 * "Disconnect all", the account-deletion panel's way through this device's
 * machines (legacyAgents.disconnectAllMachines).
 *
 *  - It takes the machines this device recorded and has not retired, one at
 *    a time, and never a possible machine (each of those is tried on its
 *    own) or one a linked device recorded.
 *  - Machine disconnects and account deletion share one allowance on the
 *    server (a few changes a minute). A 429 is waited out for exactly the
 *    Retry-After the server gave (60 s when it gave none) and then that
 *    machine is tried once more.
 *  - A 404 counts as disconnected only with the route's own not_found for a
 *    machine this device recorded; every other refusal leaves it connected.
 *  - Stopping (the panel going away) ends the run, waits included.
 *
 * Timing runs on modern fake timers, which move the clock with them. Against
 * the real engine (the mocked op-sqlite connection is rebound to Node's real
 * SQLite), harness from legacyAgents.model.test.ts.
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
  disconnectAllMachines,
  machineFailureCopy,
  type MachineProgress,
} from '../src/legacyAgents';
import { messaging } from '../src/messaging';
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

/** A machine this device recorded, as an earlier build wrote it. */
const recordMachine = (id: string): void => {
  q('INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, 1)', id);
};

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('01ME');
const FIRST = pad('01MACH1NEA');
const SECOND = pad('01MACH1NEB');
const RETIRED = pad('01RET1RED');
const POSSIBLE = pad('01P0SS1BLE');
const MY_DEVICE = pad('01MYPAD');
const ELSEWHERE = pad('01S1B');

/** The server's answers on `DELETE /v1/integrations/{id}`, as the API layer
 * hands them over (handlers/integrations.ts and handlers/http.ts):
 *  - 429 `rate_limited`, with the `retry-after` header in whole seconds
 *    (`rateLimitedResult`; the allowance is `acct-delete:{userId}`, shared
 *    with account deletion);
 *  - 404 `not_found` "no such integration" — also what a repeat of a
 *    finished revoke answers;
 *  - 403 `not_integration_owner` "not an integration you own". */
const rateLimited = (retryAfter: number | null) =>
  new ApiRequestError('too many requests; slow down', 429, 'rate_limited', retryAfter);
const notFound = () => new ApiRequestError('no such integration', 404, 'not_found');
const notOwner = () =>
  new ApiRequestError('not an integration you own', 403, 'not_integration_owner');

async function flush(): Promise<void> {
  for (let i = 0; i < 80; i++) await Promise.resolve();
}

const revoked = (id: string): boolean =>
  q(`SELECT peerId FROM revoked_machine_peers WHERE peerId = ?`, id).length === 1;

/** Every progress report, in order, as `id:state`. */
function recorder() {
  const seen: string[] = [];
  const onProgress = (id: string, progress: MachineProgress): void => {
    seen.push(
      progress.state === 'waiting'
        ? `${id}:waiting ${progress.seconds}`
        : progress.state === 'failed'
          ? `${id}:failed ${progress.message}`
          : `${id}:${progress.state}`,
    );
  };
  return { seen, onProgress };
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
  recordMachine(FIRST);
  recordMachine(SECOND);
  // Retired already; a contact that may be a machine; a linked device's.
  await db.recordMachineRevoked(RETIRED, 1);
  q(
    `INSERT OR REPLACE INTO profile (key, value) VALUES ('legacy.agentPeerIds', ?)`,
    JSON.stringify([POSSIBLE]),
  );
  await db.upsertLinkedDevice({
    userId: MY_DEVICE,
    class: 'tablet',
    state: 'linked',
    updatedAt: 1,
    certsJson: '',
  });
  await db.replaceSiblingMachinePeers(MY_DEVICE, [ELSEWHERE], 1);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
});

afterEach(async () => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  messaging.stop();
  session.setMode('real');
  await db.close();
  engine.close();
});

const requested = (): string[] =>
  api.apiIntegrationRevoke!.mock.calls.map(call => call[1] as string);

test('it disconnects the recorded machines one after another, and only those', async () => {
  const { seen, onProgress } = recorder();
  const result = await disconnectAllMachines(onProgress);
  expect(requested()).toEqual([FIRST, SECOND]);
  expect(seen).toEqual([
    `${FIRST}:disconnecting`,
    `${FIRST}:disconnected`,
    `${SECOND}:disconnecting`,
    `${SECOND}:disconnected`,
  ]);
  expect(result).toEqual({ disconnected: [FIRST, SECOND], remaining: [] });
  expect(revoked(FIRST) && revoked(SECOND)).toBe(true);
  // A possible machine is never inside it, nor a linked device's.
  expect(requested()).not.toContain(POSSIBLE);
  expect(requested()).not.toContain(ELSEWHERE);
  expect(requested()).not.toContain(RETIRED);
});

test('a 429 is waited out for exactly its Retry-After, then that machine is tried once more', async () => {
  api.apiIntegrationRevoke!
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(rateLimited(30))
    .mockResolvedValueOnce(undefined);
  const { seen, onProgress } = recorder();
  const run = disconnectAllMachines(onProgress);
  await flush();
  expect(requested()).toEqual([FIRST, SECOND]);
  expect(seen.at(-1)).toBe(`${SECOND}:waiting 30`);

  jest.advanceTimersByTime(29_999);
  await flush();
  expect(requested()).toEqual([FIRST, SECOND]);
  expect(revoked(SECOND)).toBe(false);

  jest.advanceTimersByTime(1);
  await flush();
  expect(requested()).toEqual([FIRST, SECOND, SECOND]);
  expect(await run).toEqual({ disconnected: [FIRST, SECOND], remaining: [] });
  expect(seen.slice(-3)).toEqual([
    `${SECOND}:waiting 30`,
    `${SECOND}:disconnecting`,
    `${SECOND}:disconnected`,
  ]);
  expect(revoked(SECOND)).toBe(true);
});

test('a 429 that gives no Retry-After waits a minute', async () => {
  api.apiIntegrationRevoke!
    .mockRejectedValueOnce(rateLimited(null))
    .mockResolvedValue(undefined);
  const { seen, onProgress } = recorder();
  const run = disconnectAllMachines(onProgress);
  await flush();
  expect(seen).toEqual([`${FIRST}:disconnecting`, `${FIRST}:waiting 60`]);
  jest.advanceTimersByTime(59_999);
  await flush();
  expect(requested()).toEqual([FIRST]);
  jest.advanceTimersByTime(1);
  await flush();
  expect(await run).toEqual({ disconnected: [FIRST, SECOND], remaining: [] });
  expect(requested()).toEqual([FIRST, FIRST, SECOND]);
});

test("a 404 with the route's own not_found retires a recorded machine; a bare 404 and a 403 leave it connected, and the run goes on", async () => {
  api.apiIntegrationRevoke!.mockRejectedValueOnce(notFound()).mockRejectedValueOnce(notOwner());
  const { seen, onProgress } = recorder();
  expect(await disconnectAllMachines(onProgress)).toEqual({
    disconnected: [FIRST],
    remaining: [SECOND],
  });
  expect(revoked(FIRST)).toBe(true);
  expect(revoked(SECOND)).toBe(false);
  expect(seen.at(-1)).toBe(
    `${SECOND}:failed ${machineFailureCopy(notOwner())}`,
  );
  expect(machineFailureCopy(notOwner())).toBe('Not a machine you paired — nothing changed.');

  api.apiIntegrationRevoke!.mockReset().mockRejectedValueOnce(new ApiRequestError('404', 404));
  expect(await disconnectAllMachines(() => undefined)).toEqual({
    disconnected: [],
    remaining: [SECOND],
  });
  expect(revoked(SECOND)).toBe(false);
});

test('stopping during a wait ends the run: nothing more is asked or reported', async () => {
  api.apiIntegrationRevoke!.mockRejectedValueOnce(rateLimited(30));
  const controller = new AbortController();
  const { seen, onProgress } = recorder();
  const run = disconnectAllMachines(onProgress, controller.signal);
  await flush();
  expect(seen.at(-1)).toBe(`${FIRST}:waiting 30`);
  controller.abort();
  expect(await run).toEqual({ disconnected: [], remaining: [FIRST, SECOND] });
  jest.advanceTimersByTime(120_000);
  await flush();
  expect(requested()).toEqual([FIRST]);
  expect(seen.at(-1)).toBe(`${FIRST}:waiting 30`);
});

test('in a duress session nothing is asked of the server', async () => {
  session.setMode('duress');
  const result = await disconnectAllMachines(() => undefined);
  expect(api.apiIntegrationRevoke).not.toHaveBeenCalled();
  expect(result.disconnected).toEqual([]);
});
