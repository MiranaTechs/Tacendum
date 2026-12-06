/**
 * Removing a line never removes work that is still owed.
 *
 * A line the app writes for an outgoing change (a vault save or removal, a
 * group being made or its members changing, a timer, a screenshot notice) is
 * also the row its delivery hangs off while it is queued: a one-to-one
 * envelope by its `msgId`, a group's legs by their `localMsgId`. Removing the
 * line from this phone used to delete those queued rows with it, so the
 * change this phone had already made never reached anyone, and nothing on
 * screen said so.
 *
 * The removal now refuses inside its own transaction while any of the line's
 * outgoing rows is still live, and says it removed nothing. Once the change
 * is delivered, or has failed for good, the line can be removed as before.
 * An ordinary message is not a line the app wrote: removing it while it is
 * still sending keeps cancelling it, as it always has.
 *
 * Real messaging and the real database functions over Node's real SQLite
 * engine bound under the recorded op-sqlite mock, with the socket closed so
 * delivery is held.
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

import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { createRoom } from '../src/screens/GroupCreateScreen';
import { session } from '../src/session';

jest.setTimeout(60_000);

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

let engine: Engine;

function bindRealEngine(): void {
  engine = new DatabaseSync(':memory:');
  sqlite.open({ name: 'tacendum.sqlite' }).execute.mockImplementation(
    async (sql: unknown, params?: unknown[]) => {
      const args = (params ?? []).map(p => (p === undefined ? null : p));
      const rows = engine.prepare(String(sql)).all(...args);
      const changes = engine.prepare('SELECT changes() AS c').all()[0]!.c as number;
      return { rows, rowsAffected: changes };
    },
  );
}

const q = (sql: string, ...args: unknown[]): Row[] => engine.prepare(sql).all(...args);

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('ME');
const BEN = pad('BEN');
const ITEM = '01WFXZ3NDEKTSV4RRFFQ69G5AB';

async function flush(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

/** My newest outgoing line in a conversation, by what it announces. */
function myLine(peerId: string, kind: string): string {
  const row = q(
    `SELECT msgId FROM messages WHERE peerId = ? AND direction = 'out' AND body LIKE ? ORDER BY ts DESC`,
    peerId,
    `{"tcm":"${kind}"%`,
  )[0];
  expect(row).toBeDefined();
  return String(row!.msgId);
}

const liveRows = (msgId: string): Row[] =>
  q(
    `SELECT msgId FROM outbox WHERE (msgId = ? OR localMsgId = ?) AND attempts >= 0`,
    msgId,
    msgId,
  );
const lineExists = (msgId: string): boolean =>
  q(`SELECT 1 FROM messages WHERE msgId = ? AND direction = 'out'`, msgId).length > 0;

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
  session.setMode('real');
  db.setWorkspace('real');
  bindRealEngine();
  crypto.__keychain.set('authToken', 'token-1');
  await db.initDb();
  await db.upsertChat(BEN, 'Ben');
  await messaging.start(ME);
  await flush();
  // Delivery held: nothing queued from here on leaves the outbox.
  ws.state.open = false;
  ws.calls.send.mockClear();
});

afterEach(async () => {
  messaging.stop();
  await db.close();
  engine.close();
  session.setMode('real');
  db.setWorkspace('real');
});

describe('a line whose change is still queued', () => {
  test('removing a queued vault removal line keeps the removal queued and the line in place', async () => {
    await messaging.deleteVaultItem(BEN, ITEM);
    const line = myLine(BEN, 'vault');
    const queued = liveRows(line);
    expect(queued.length).toBe(1);

    await messaging.deleteForMe(line, 'out');

    expect(liveRows(line)).toEqual(queued);
    expect(lineExists(line)).toBe(true);
  });

  test('removing a queued group membership line keeps every leg queued and the line in place', async () => {
    const { groupId } = await createRoom(ME, 'Kitchen', [BEN]);
    await flush();
    const line = myLine(groupId, 'grp.new');
    const queued = liveRows(line);
    expect(queued.length).toBe(1);

    await messaging.deleteForMe(line, 'out');

    expect(liveRows(line)).toEqual(queued);
    expect(lineExists(line)).toBe(true);
  });

  test('removing a queued timer line keeps the timer change queued', async () => {
    await messaging.setDisappearTimer(BEN, 3600);
    const line = myLine(BEN, 'timer');
    const queued = liveRows(line);
    expect(queued.length).toBe(1);

    await messaging.deleteForMe(line, 'out');

    expect(liveRows(line)).toEqual(queued);
    expect(lineExists(line)).toBe(true);
  });

  test('the store says it removed nothing', async () => {
    await messaging.deleteVaultItem(BEN, ITEM);
    const line = myLine(BEN, 'vault');
    await expect(db.deleteMessage(line, 'out')).resolves.toBe(false);
  });
});

describe('a line whose change is no longer owed', () => {
  test('a delivered vault line is removed, as before', async () => {
    await messaging.deleteVaultItem(BEN, ITEM);
    const line = myLine(BEN, 'vault');
    await db.applyReceipt(line, 'sent');
    await db.deleteOutboxEnvelope(line);

    await expect(db.deleteMessage(line, 'out')).resolves.toBe(true);
    expect(lineExists(line)).toBe(false);
  });

  test('a vault line that failed for good is removed, as before', async () => {
    await messaging.deleteVaultItem(BEN, ITEM);
    const line = myLine(BEN, 'vault');
    await db.markOutgoingError(line);
    await db.deleteOutboxEnvelope(line);

    await messaging.deleteForMe(line, 'out');
    expect(lineExists(line)).toBe(false);
  });

  test('a group line whose every leg has settled is removed with its ledger, as before', async () => {
    const { groupId } = await createRoom(ME, 'Kitchen', [BEN]);
    await flush();
    const line = myLine(groupId, 'grp.new');
    for (const leg of q(`SELECT msgId FROM outbox WHERE localMsgId = ?`, line)) {
      await db.markLegFailed(String(leg.msgId));
    }

    await messaging.deleteForMe(line, 'out');
    expect(lineExists(line)).toBe(false);
    expect(q(`SELECT msgId FROM outbox WHERE localMsgId = ?`, line)).toEqual([]);
  });

  test('an ordinary message still sending is removed and its send cancelled, as before', async () => {
    await messaging.sendText(BEN, 'never mind');
    const row = q(
      `SELECT msgId FROM messages WHERE peerId = ? AND direction = 'out' AND body = 'never mind'`,
      BEN,
    )[0]!;
    const msgId = String(row.msgId);
    expect(liveRows(msgId).length).toBe(1);

    await messaging.deleteForMe(msgId, 'out');
    expect(lineExists(msgId)).toBe(false);
    expect(liveRows(msgId)).toEqual([]);
  });
});
