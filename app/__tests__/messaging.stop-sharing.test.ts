/**
 * STOP SHARING WITH AN AGENT, WITHOUT A ROOM TO START FROM.
 *
 * Settings and the agent's own conversation withdraw a sharing grant through
 * messaging.stopSharingWithAgent: the server's DELETE first (a refusal
 * changes nothing here and sends nothing), then this device's record, then
 * the recognised agents are re-read, then — best-effort — every room this
 * user and the agent are both in hears a hold, sent to the people only.
 *
 * Success is reported only once the record here is written, because whether
 * this device treats the account as an agent depends on it. A record that
 * could not be written is a failure the caller can tell apart, and trying
 * again completes it.
 *
 * Against the real engine (the mocked op-sqlite connection is rebound to
 * Node's real SQLite), harness from messaging.machine-peer.outbound.test.ts.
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
  };
});

jest.mock('../src/decoy', () => ({
  syncDecoyProfile: jest.fn(async () => undefined),
}));

import { ApiRequestError } from '../src/api';
import * as db from '../src/db';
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
const ws = (
  jest.requireMock('../src/ws') as {
    __ws: { calls: { send: jest.Mock }; state: { open: boolean } };
  }
).__ws;

let engine: Engine;
const q = (sql: string, ...args: unknown[]): Row[] =>
  engine.prepare(sql).all(...args);

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('01ME');
const AGENT = pad('01AGENT');
const OTHER_AGENT = pad('01SECQNDAGENT');
const PERSON = pad('01PERS0N');
const SHARED_ROOM = pad('01R00MSHARED');
const OTHER_ROOM = pad('01R00M0THER');

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

/** A room the owner (me) wrote every member of, all in. */
function seedRoom(groupId: string, members: string[]): void {
  q(`INSERT INTO groups (groupId, ownerId, name) VALUES (?, ?, 'Room')`, groupId, ME);
  let seq = 1;
  for (const memberId of [ME, ...members]) {
    q(
      `INSERT INTO group_members (groupId, memberId, writerId, seq, state, updatedAt)
       VALUES (?, ?, ?, ?, 'in', 1)`,
      groupId,
      memberId,
      ME,
      seq++,
    );
  }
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
  api.apiConsentDelete!.mockReset().mockResolvedValue(undefined);
  ws.state.open = true;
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
  await db.setAgentConsent(AGENT, 'consented', 1);
  seedRoom(SHARED_ROOM, [PERSON, AGENT, OTHER_AGENT]);
  seedRoom(OTHER_ROOM, [PERSON]);
  await db.setAgentConsent(OTHER_AGENT, 'consented', 1);
});

afterEach(async () => {
  jest.restoreAllMocks();
  messaging.stop();
  session.setMode('real');
  await db.close();
  engine.close();
});

async function startMessaging(): Promise<void> {
  messaging.stop();
  await messaging.start(ME);
  await flush();
  ws.calls.send.mockClear();
  crypto.encryptText.mockClear();
}

const consentOf = (id: string): Row[] =>
  q(`SELECT state FROM agent_consent WHERE peerId = ?`, id);

/** Who a hold about `agent` was sealed for, per room. */
function holdsFor(agent: string): Array<{ room: string; to: string }> {
  const out: Array<{ room: string; to: string }> = [];
  for (const [, to, plaintext] of crypto.encryptText.mock.calls as Array<
    [string, string, string]
  >) {
    try {
      const env = JSON.parse(plaintext) as { tcm?: string; s?: string; a?: string; g?: string };
      if (env.tcm === 'grp.consent' && env.s === 'hold' && env.a === agent) {
        out.push({ room: env.g!, to });
      }
    } catch {
      /* not an envelope */
    }
  }
  return out;
}

test('the server is asked first: the DELETE precedes every local write', async () => {
  await startMessaging();
  const order: string[] = [];
  api.apiConsentDelete!.mockImplementation(async () => {
    order.push('delete');
  });
  const write = jest.spyOn(db, 'setAgentConsent').mockImplementation(async () => {
    order.push('record');
  });

  await messaging.stopSharingWithAgent(AGENT);

  expect(api.apiConsentDelete).toHaveBeenCalledWith('token-1', AGENT);
  expect(order).toEqual(['delete', 'record']);
  expect(write).toHaveBeenCalledWith(AGENT, 'refused', expect.any(Number));
});

test('the grant is recorded as withdrawn, and the account is an ordinary contact again', async () => {
  await startMessaging();
  expect(messaging.recognisedAgentSource(AGENT)).toBe('grant');

  await messaging.stopSharingWithAgent(AGENT);

  expect(consentOf(AGENT)).toEqual([{ state: 'refused' }]);
  expect(messaging.recognisedAgentSource(AGENT)).toBeUndefined();
  await messaging.sendText(AGENT, 'hello again');
  await flush();
  expect(
    crypto.encryptText.mock.calls.filter(c => c[1] === AGENT && c[2] === 'hello again'),
  ).toHaveLength(1);
});

test('every room this user shares with the agent hears a hold, sent to the people only', async () => {
  await startMessaging();

  await messaging.stopSharingWithAgent(AGENT);

  const holds = holdsFor(AGENT);
  // The shared room only: the other room does not hold the agent.
  expect(new Set(holds.map(h => h.room))).toEqual(new Set([SHARED_ROOM]));
  // To the person, never to the agent, and never to another agent this
  // device recognises.
  expect(holds.map(h => h.to)).toEqual([PERSON]);
});

test('a refused DELETE changes nothing here and sends nothing', async () => {
  api.apiConsentDelete!.mockRejectedValue(
    new ApiRequestError('forbidden', 403, 'forbidden'),
  );
  await startMessaging();

  await expect(messaging.stopSharingWithAgent(AGENT)).rejects.toMatchObject({
    name: 'ApiRequestError',
  });

  expect(consentOf(AGENT)).toEqual([{ state: 'consented' }]);
  expect(messaging.recognisedAgentSource(AGENT)).toBe('grant');
  expect(crypto.encryptText).not.toHaveBeenCalled();
});

test('a record this device could not write is not success: still an agent here, nothing announced, and a second try completes', async () => {
  await startMessaging();
  const write = jest
    .spyOn(db, 'setAgentConsent')
    .mockRejectedValueOnce(new Error('disk full'));

  await expect(messaging.stopSharingWithAgent(AGENT)).rejects.toMatchObject({
    name: 'SharingNotRecordedError',
  });
  expect(consentOf(AGENT)).toEqual([{ state: 'consented' }]);
  expect(messaging.recognisedAgentSource(AGENT)).toBe('grant');
  expect(holdsFor(AGENT)).toEqual([]);

  write.mockRestore();
  await messaging.stopSharingWithAgent(AGENT);

  expect(api.apiConsentDelete).toHaveBeenCalledTimes(2);
  expect(consentOf(AGENT)).toEqual([{ state: 'refused' }]);
  expect(messaging.recognisedAgentSource(AGENT)).toBeUndefined();
  expect(holdsFor(AGENT).map(h => h.to)).toEqual([PERSON]);
});

test('a re-read of the records that fails after the record was written still leaves the account unrecognised', async () => {
  await startMessaging();
  const read = jest
    .spyOn(db, 'listRecognisedAgents')
    .mockRejectedValueOnce(new Error('busy'));

  await messaging.stopSharingWithAgent(AGENT);
  const reads = read.mock.calls.length;
  read.mockRestore();

  expect(reads).toBeGreaterThan(0);
  expect(messaging.recognisedAgentSource(AGENT)).toBeUndefined();
  // The other grant is untouched.
  expect(messaging.recognisedAgentSource(OTHER_AGENT)).toBe('grant');
});

test('in a duress session the decoy records the withdrawal; nothing is asked of the server and nothing is sent', async () => {
  await startMessaging();
  session.setMode('duress');
  const write = jest.spyOn(db, 'setAgentConsent').mockResolvedValue(undefined);

  await messaging.stopSharingWithAgent(AGENT);

  expect(write).toHaveBeenCalledWith(AGENT, 'refused', expect.any(Number));
  expect(api.apiConsentDelete).not.toHaveBeenCalled();
  expect(crypto.encryptText).not.toHaveBeenCalled();
});
