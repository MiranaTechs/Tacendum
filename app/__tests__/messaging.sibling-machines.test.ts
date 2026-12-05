/**
 * A LINKED DEVICE'S MACHINE LIST: APPLIED WHOLE, IN ORDER, AND USED AT ONCE.
 *
 * One of this account's linked devices tells this one which machines it
 * recorded. Every account on that list is an AI agent here: nothing new is
 * sent to it one-to-one and its calls are declined. What this file holds:
 *  - an account a list names is refused from the moment the list is
 *    committed, before it is acknowledged, even when the re-read of every
 *    record that follows fails;
 *  - a list is applied in one transaction, so a failure part-way leaves the
 *    earlier list whole, across a restart too;
 *  - lists are ordered by their own time: an older list arriving after a
 *    newer one is ignored, a newer empty list is a real answer, and two lists
 *    claiming the same moment only ever add;
 *  - of re-reads that overlap, an older one never overwrites a newer answer
 *    or a merged list;
 *  - a relock while the sender is being looked up writes nothing and
 *    acknowledges nothing.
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

jest.mock('../src/decoy', () => ({
  syncDecoyProfile: jest.fn(async () => undefined),
}));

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
  __sqlite: { reset: () => void; instances: Map<string, FakeDb> };
};
const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
  encryptText: jest.Mock;
  hasSession: jest.Mock;
  decryptEnvelope: jest.Mock;
};
const ws = (
  jest.requireMock('../src/ws') as {
    __ws: {
      handlers: { frame?: (f: unknown) => void };
      calls: { send: jest.Mock };
      state: { open: boolean };
    };
  }
).__ws;

let engine: Engine;
const q = (sql: string, ...args: unknown[]): Row[] =>
  engine.prepare(sql).all(...args);

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('01ME');
const MY_DEVICE = pad('01MYPAD');
const FIRST = pad('01AGENTA');
const SECOND = pad('01AGENTB');
const THIRD = pad('01AGENTC');
const FOURTH = pad('01AGENTD');
const FIFTH = pad('01AGENTE');

let wireN = 0;

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

/** A machine list from this account's linked device, as the wire delivers
 * it; resolves with the frame's wire id once it has run. */
async function machineList(agentIds: string[], ts: number): Promise<string> {
  const msgId = `01SYNC${String(++wireN).padStart(20, '0')}`;
  crypto.decryptEnvelope.mockResolvedValue(
    JSON.stringify({ tcm: 'x.acct.sync', k: 'machines', d: { agentIds, ts } }),
  );
  ws.handlers.frame?.({
    type: 'msg',
    from: MY_DEVICE,
    msgId,
    msgType: 'ciphertext',
    payload: 'AAAA',
    ts,
  });
  await flush();
  return msgId;
}

const listed = (): string[] =>
  q(`SELECT agentId FROM sibling_machine_peers WHERE deviceUserId = ? ORDER BY agentId`, MY_DEVICE).map(
    r => r.agentId as string,
  );
const acksFor = (wire: string): unknown[] =>
  ws.calls.send.mock.calls
    .map(c => c[0] as Record<string, unknown>)
    .filter(f => f.type === 'ack' && f.msgId === wire);

/** A call offer from `from`; whether it rang. */
async function offerRang(from: string): Promise<boolean> {
  const rang: string[] = [];
  const off = messaging.onEnvelope((sender, envelope) => {
    if (sender === from) rang.push(envelope.tcm);
  });
  crypto.decryptEnvelope.mockResolvedValue(
    JSON.stringify({ tcm: 'call.offer', cid: pad('01CA11'), sdp: 'v=0\r\n', vid: false, exp: 4102444800000 }),
  );
  ws.handlers.frame?.({
    type: 'msg',
    from,
    msgId: `01OFFER${String(++wireN).padStart(19, '0')}`,
    msgType: 'ciphertext',
    payload: 'AAAA',
    ts: 7,
  });
  await flush();
  off();
  return rang.length > 0;
}

async function startMessaging(): Promise<void> {
  messaging.stop();
  await messaging.start(ME);
  await flush();
  ws.calls.send.mockClear();
  crypto.encryptText.mockClear();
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
  crypto.decryptEnvelope.mockReset();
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
    profileVersion: 0,
  });
  await db.upsertLinkedDevice({
    userId: MY_DEVICE,
    class: 'tablet',
    state: 'linked',
    updatedAt: 1,
    certsJson: '',
  });
  for (const id of [FIRST, SECOND, THIRD, FOURTH, FIFTH]) await db.upsertChat(id);
  await startMessaging();
});

afterEach(async () => {
  jest.restoreAllMocks();
  messaging.stop();
  await db.close();
  engine.close();
});

describe('an account a list names is refused at once', () => {
  it('its text and its call, even when the re-read of every record after the list fails', async () => {
    jest.spyOn(db, 'listRecognisedAgents').mockRejectedValueOnce(new Error('database is busy'));
    const wire = await machineList([FIRST, SECOND], 5);
    expect(acksFor(wire)).toHaveLength(1);

    for (const id of [FIRST, SECOND]) {
      expect(messaging.recognisedAgentSource(id)).toBe('sibling');
      await expect(messaging.sendText(id, 'hello')).rejects.toMatchObject({
        name: 'MachinePeerError',
      });
      expect(await offerRang(id)).toBe(false);
    }
  });

  it('a machine this device recorded itself stays its own', async () => {
    q(`INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, 1)`, FIRST);
    await startMessaging();
    jest.spyOn(db, 'listRecognisedAgents').mockRejectedValueOnce(new Error('database is busy'));
    await machineList([FIRST, SECOND], 5);
    expect(messaging.recognisedAgentSource(FIRST)).toBe('machine');
    expect(messaging.recognisedAgentSource(SECOND)).toBe('sibling');
  });
});

describe('lists are ordered by their own time', () => {
  it('an older list arriving after a newer one changes nothing, before or after a restart', async () => {
    await machineList([FIRST, SECOND], 10);
    const wire = await machineList([], 5);
    expect(acksFor(wire)).toHaveLength(1);
    expect(listed()).toEqual([FIRST, SECOND]);
    await startMessaging();
    expect(messaging.recognisedAgentSource(FIRST)).toBe('sibling');
    expect(messaging.recognisedAgentSource(SECOND)).toBe('sibling');
  });

  it('a newer empty list is an answer: it empties the list, and an older one cannot bring a machine back', async () => {
    await machineList([FIRST], 10);
    await machineList([], 20);
    expect(listed()).toEqual([]);
    expect(messaging.recognisedAgentSource(FIRST)).toBeUndefined();

    await startMessaging();
    await machineList([FIRST], 15);
    expect(listed()).toEqual([]);
    expect(messaging.recognisedAgentSource(FIRST)).toBeUndefined();
  });

  it('two lists claiming the same moment only ever add', async () => {
    await machineList([FIRST, SECOND], 10);
    await machineList([SECOND, THIRD], 10);
    expect(listed()).toEqual([FIRST, SECOND, THIRD]);
  });
});

describe('a list is applied whole or not at all', () => {
  it('a write that fails part-way leaves the earlier list whole, across a restart, and the list applies when it comes again', async () => {
    await machineList([FIRST, SECOND], 10);
    const execute = sqlite.open({ name: 'tacendum.sqlite' }).execute;
    const run = execute.getMockImplementation()!;
    let failed = false;
    execute.mockImplementation(async (sql: unknown, params?: unknown[]) => {
      if (
        !failed &&
        String(sql).includes('INSERT OR REPLACE INTO sibling_machine_peers') &&
        params?.[0] === FOURTH
      ) {
        failed = true;
        throw new Error('disk I/O error');
      }
      return run(sql, params);
    });

    await machineList([THIRD, FOURTH, FIFTH], 20);
    expect(failed).toBe(true);
    expect(listed()).toEqual([FIRST, SECOND]);

    await startMessaging();
    expect(messaging.recognisedAgentSource(FIRST)).toBe('sibling');
    expect(messaging.recognisedAgentSource(SECOND)).toBe('sibling');

    await machineList([THIRD, FOURTH, FIFTH], 20);
    expect(listed()).toEqual([THIRD, FOURTH, FIFTH]);
  });
});

describe('re-reads that overlap', () => {
  it('a re-read that began before a list was merged cannot take the merged accounts back out', async () => {
    let releaseOld!: (rows: Awaited<ReturnType<typeof db.listRecognisedAgents>>) => void;
    const realRead = db.listRecognisedAgents;
    const read = jest.spyOn(db, 'listRecognisedAgents');
    // The first re-read is held; its answer is from before the list.
    read.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          releaseOld = resolve;
        }),
    );
    // The list's own re-read fails.
    read.mockRejectedValueOnce(new Error('database is busy'));
    const oldRefresh = messaging.refreshRecognisedAgents();
    await flush();
    await machineList([FIRST], 10);
    expect(messaging.recognisedAgentSource(FIRST)).toBe('sibling');

    releaseOld([]);
    expect(await oldRefresh).toBe(false);
    expect(messaging.recognisedAgentSource(FIRST)).toBe('sibling');
    read.mockImplementation(realRead);
  });

  it('of two re-reads, the older answer never overwrites the newer one', async () => {
    await machineList([FIRST], 10);
    let releaseOld!: (rows: Awaited<ReturnType<typeof db.listRecognisedAgents>>) => void;
    const read = jest.spyOn(db, 'listRecognisedAgents');
    read.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          releaseOld = resolve;
        }),
    );
    const older = messaging.refreshRecognisedAgents();
    await flush();
    read.mockResolvedValueOnce([
      { peerId: FIRST, source: 'sibling' },
      { peerId: SECOND, source: 'grant' },
    ]);
    expect(await messaging.refreshRecognisedAgents()).toBe(true);
    releaseOld([]);
    expect(await older).toBe(false);
    expect(messaging.recognisedAgentSource(FIRST)).toBe('sibling');
    expect(messaging.recognisedAgentSource(SECOND)).toBe('grant');
  });
});

describe('a relock while the sender is looked up', () => {
  it('writes nothing, merges nothing and acknowledges nothing', async () => {
    let release!: () => void;
    const realLookup = db.listLinkedDevices;
    jest.spyOn(db, 'listLinkedDevices').mockImplementationOnce(async () => {
      await new Promise<void>(resolve => {
        release = resolve;
      });
      return realLookup();
    });

    const wire = await machineList([FIRST], 10);
    // The workspace locks and the next session opens before the lookup
    // answers.
    messaging.stop();
    await messaging.start(ME);
    await flush();
    release();
    await flush();

    expect(listed()).toEqual([]);
    expect(q(`SELECT deviceUserId FROM sibling_machine_syncs`)).toEqual([]);
    expect(messaging.recognisedAgentSource(FIRST)).toBeUndefined();
    expect(acksFor(wire)).toEqual([]);
  });

  it('and when the workspace that opens next is the decoy, nothing of the list reaches it', async () => {
    let release!: () => void;
    jest.spyOn(db, 'listLinkedDevices').mockImplementationOnce(async () => {
      await new Promise<void>(resolve => {
        release = resolve;
      });
      // What the lookup found in the workspace it began in.
      return [{ userId: MY_DEVICE, state: 'linked' } as Awaited<ReturnType<typeof db.listLinkedDevices>>[number]];
    });

    const wire = await machineList([FIRST], 10);
    // The workspace locks, and a duress unlock opens the decoy.
    messaging.stop();
    await db.close();
    db.setWorkspace('decoy');
    session.setMode('duress');
    await db.initDb();
    release();
    await flush();

    const decoy = sqlite.__sqlite.instances.get('tacendum-decoy.sqlite')!;
    const written = decoy.execute.mock.calls
      .map(c => String(c[0]))
      .filter(sql => /INTO sibling_machine_|FROM sibling_machine_peers WHERE/.test(sql) && !sql.startsWith('SELECT'));
    expect(written).toEqual([]);
    expect(acksFor(wire)).toEqual([]);
    await db.close();
    db.setWorkspace('real');
    session.setMode('real');
  });
});
