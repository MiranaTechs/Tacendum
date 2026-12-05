jest.mock('../src/ws', () => {
  const handlers: { frame?: (frame: unknown) => void } = {};
  class WsClient {
    onFrame(listener: (frame: unknown) => void) { handlers.frame = listener; }
    onState() {}
    start() {}
    stop() {}
    send() { return true; }
    get isOpen() { return false; }
  }
  return { WsClient, handlers };
});

import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { AppState } from 'react-native';
import App from '../App';
import * as api from '../src/api';
import * as calling from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { focusedConversation } from '../src/messageSound';
import { CallScreen } from '../src/screens/CallScreen';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';

const ME = '01KYDBSSDJSPC9J0E5N2AWMJ5Y';
const PEER = '01HQBBBB00000000000000000A';
const SIBLING = '01HQS1B000000000000000000A';
const ROOM = '01HQ700M00000000000000000A';
const CALL = '01HQCA11000000000000000AAA';
const BEFORE = '01HQABCD00000000000000000A';
const DURING = '01HQABCD00000000000000000B';
const GROUP_WIRE = '01HQABCD00000000000000000C';
const SETTINGS_WIRE = '01HQABCD00000000000000000D';
const DURING_WIRE = '01HQABCD00000000000000000E';
const BEFORE_WIRE = '01HQABCD00000000000000000F';
const DUE = '01HQABCD00000000000000000G';
const TIMER_MS = 60_000;

interface Engine {
  prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[] };
  close(): void;
}
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (path: string) => Engine;
};
const sqlite = jest.requireMock('@op-engineering/op-sqlite') as {
  open(opts: { name: string }): { execute: jest.Mock };
  __sqlite: { reset(): void };
};
const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
  hasIdentity: jest.Mock;
  hasSession: jest.Mock;
  randomBytes: jest.Mock;
  decryptEnvelope: jest.Mock;
  encryptText: jest.Mock;
};
const ws = jest.requireMock('../src/ws').handlers as { frame?: (frame: unknown) => void };
const calls = jest.requireMock('tacendum-call').__call as {
  emit: (event: string, value: unknown) => void;
};
const fetchBefore = globalThis.fetch;
const appStateBefore = AppState.currentState;
let engine: Engine;
let tree: ReactTestRenderer.ReactTestRenderer | undefined;

beforeEach(async () => {
  jest.useFakeTimers({ now: 1_800_000_000_000 });
  AppState.currentState = 'active';
  globalThis.fetch = jest.fn(async () => ({
    ok: true, status: 200, json: async () => ({}),
  })) as unknown as typeof fetch;
  crypto.__keychain.clear();
  crypto.__keychain.set('authToken', 'local-fixture-token');
  crypto.hasIdentity.mockResolvedValue(true);
  crypto.hasSession.mockResolvedValue(true);
  let draw = 0;
  crypto.randomBytes.mockImplementation(async count => new Uint8Array(count).fill(++draw));
  crypto.encryptText.mockImplementation(async (_self, _peer, body) => ({
    msgType: 'ciphertext', payload: body,
  }));

  await db.close();
  db.setWorkspace('real');
  sqlite.__sqlite.reset();
  engine = new DatabaseSync(':memory:');
  sqlite.open({ name: 'tacendum.sqlite' }).execute.mockImplementation(async (sql, args = []) => {
    const rows = engine.prepare(sql).all(...args.map((arg: unknown) => arg ?? null));
    return { rows, rowsAffected: engine.prepare('SELECT changes() AS n').all()[0]!.n };
  });
  await db.initDb();
  await db.saveProfile({
    userId: ME, registrationId: 7, displayName: 'Me', about: '', avatarB64: '', profileVersion: 1,
  });
  jest.spyOn(messaging, 'sendCallEnvelope').mockResolvedValue(undefined);
  jest.spyOn(api, 'apiTurnCredentials').mockRejectedValue(new Error('no relay'));
  await act(async () => { tree = ReactTestRenderer.create(<App />); });
});

afterEach(async () => {
  await act(async () => { tree?.unmount(); });
  tree = undefined;
  calling.resetCallingForTests();
  messaging.stop();
  await db.close();
  engine.close();
  globalThis.fetch = fetchBefore;
  AppState.currentState = appStateBefore;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function elapse(ms: number): Promise<void> {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
}

async function deliver(msgId: string, body: string | object): Promise<void> {
  expect(ws.frame).toBeDefined();
  crypto.decryptEnvelope.mockResolvedValueOnce(typeof body === 'string' ? body : JSON.stringify(body));
  await act(async () => {
    ws.frame!({ type: 'msg', from: PEER, msgId, msgType: 'ciphertext', payload: 'AAAA', ts: Date.now() });
  });
  await elapse(100);
}

async function openThread(peerId: string): Promise<void> {
  const nav = (globalThis as Record<string, unknown>).TacendumDevNav as (route: object) => void;
  await act(async () => { nav({ name: 'thread', peerId }); });
  await elapse(100);
}

async function coverThread(): Promise<void> {
  await act(async () => {
    await calling.callController().placeCall(PEER, CALL, false);
    calls.emit('iceState', { cid: CALL, state: 'connected' });
  });
  expect(tree!.root.findAllByType(CallScreen)).toHaveLength(1);
  expect(tree!.root.findAllByType(ChatThreadScreen)).toHaveLength(1);
}

async function uncoverThread(): Promise<void> {
  const button = tree!.root.findAllByProps({ testID: 'call-minimize' })
    .find(node => typeof node.props.onPress === 'function')!;
  await act(async () => { button.props.onPress(); });
  expect(tree!.root.findAllByType(CallScreen)).toHaveLength(0);
}

async function receiptsFor(id: string): Promise<number> {
  return (await db.listOutbox()).filter(row => {
    try {
      const body = JSON.parse(row.payload);
      return body.tcm === 'read' && body.ids.includes(id);
    } catch { return false; }
  }).length;
}

async function roomReadSyncTimes(): Promise<number[]> {
  return (await db.listOutbox()).filter(row => row.peerId === SIBLING)
    .flatMap(row => {
      const body = JSON.parse(row.payload);
      return body.tcm === 'x.acct.sync' && body.k === 'read' && body.d.peerId === ROOM
        ? [body.d.ts as number] : [];
    });
}

test.each(['direct', 'room'] as const)(
  'a timed %s thread reads new arrivals only once the full-screen call is out of the way',
  async kind => {
    const room = kind === 'room';
    const peerId = room ? ROOM : PEER;
    const beforeId = room ? `${PEER}.${BEFORE}` : BEFORE;
    const duringId = room ? `${PEER}.${DURING}` : DURING;
    if (room) {
      await deliver(GROUP_WIRE, { tcm: 'grp.new', g: ROOM, nm: 'Kitchen', ms: [PEER, ME], n: 1 });
      await deliver(SETTINGS_WIRE, { tcm: 'grp.set', g: ROOM, s: TIMER_MS / 1000, n: 1 });
      await deliver(BEFORE_WIRE, { tcm: 'grp.msg', g: ROOM, m: BEFORE, sq: 1, b: 'Before the call' });
      await db.upsertLinkedDevice({
        userId: SIBLING, class: 'phone', state: 'linked', updatedAt: Date.now(), certsJson: '',
      });
    } else {
      await db.setDisappearTimer(PEER, TIMER_MS / 1000, Date.now());
      await deliver(BEFORE, 'Before the call');
    }

    const firstOpen = Date.now();
    await openThread(peerId);
    expect(focusedConversation()).toBe(peerId);
    expect(await db.getMessage(beforeId, 'in')).toMatchObject({ expiresAt: firstOpen + TIMER_MS });
    expect(await receiptsFor(beforeId)).toBe(room ? 0 : 1);
    if (room) expect(await roomReadSyncTimes()).toEqual([firstOpen]);

    await elapse(1_000);
    const coveredAt = Date.now();
    await coverThread();
    await elapse(1_000);
    const arrivedAt = Date.now();
    // This deadline arrives after the last global sweep and is earlier than
    // its scheduled wake. The mounted thread must still remove it itself.
    await db.insertMessage({
      msgId: DUE, peerId, direction: 'out', body: 'Already timed', status: 'sent',
      ts: arrivedAt, expiresAt: arrivedAt + 2_000,
    });
    if (room) {
      await deliver(DURING_WIRE, { tcm: 'grp.msg', g: ROOM, m: DURING, sq: 2, b: 'During the call' });
    } else {
      await deliver(DURING, 'During the call');
    }
    expect((await db.listMessages(peerId)).find(row => row.msgId === duringId)).toMatchObject({ arrivedAt });
    expect({
      focus: focusedConversation(),
      lastOpenedAt: (await db.getChat(peerId))?.lastOpenedAt,
      expiry: (await db.getMessage(duringId, 'in'))?.expiresAt,
      receipts: await receiptsFor(duringId),
    }).toEqual({ focus: null, lastOpenedAt: coveredAt, expiry: null, receipts: 0 });

    expect(await db.getMessage(DUE, 'out')).not.toBeNull();
    await elapse(2_000);
    expect(await db.getMessage(DUE, 'out')).toBeNull();
    expect(await db.getMessage(beforeId, 'in')).not.toBeNull();
    expect(await db.getMessage(duringId, 'in')).toMatchObject({ expiresAt: null });

    await elapse(TIMER_MS);
    expect(await db.getMessage(beforeId, 'in')).toBeNull();
    expect(await db.getMessage(duringId, 'in')).toMatchObject({ expiresAt: null });
    expect((await db.getChat(peerId))?.lastOpenedAt).toBe(coveredAt);
    expect((await db.unreadCounts())[peerId]).toBe(1);
    if (room) expect(await roomReadSyncTimes()).toEqual([firstOpen]);

    const reopenedAt = Date.now();
    await uncoverThread();
    await elapse(100);
    expect(focusedConversation()).toBe(peerId);
    expect((await db.getChat(peerId))?.lastOpenedAt).toBe(reopenedAt);
    expect(await db.getMessage(duringId, 'in')).toMatchObject({ expiresAt: reopenedAt + TIMER_MS });
    expect(await receiptsFor(duringId)).toBe(room ? 0 : 1);
    if (room) expect(await roomReadSyncTimes()).toEqual([firstOpen, reopenedAt]);
    expect(tree!.root.findAllByProps({ testID: 'unread-divider' }).length).toBeGreaterThan(0);
  },
);

test.each(['single device', 'linked devices'])(
  'a call covering a thread prevents the %s read receipt from being enqueued',
  async devices => {
    await deliver(BEFORE, 'Before the call');
    if (devices === 'linked devices') {
      for (const userId of [PEER, SIBLING]) {
        await db.upsertPeerDevice({
          userId, anchorId: PEER, class: 'phone', state: 'linked',
          identityKeyPub: '', certsJson: '', updatedAt: Date.now(),
        });
      }
    }
    const composer = messaging as unknown as {
      encryptAndEnqueue: (...args: unknown[]) => Promise<unknown>;
      enqueueDeviceFanout: (...args: unknown[]) => Promise<unknown>;
    };
    const enqueue = jest.spyOn(composer, 'encryptAndEnqueue');
    const fanout = jest.spyOn(composer, 'enqueueDeviceFanout');
    const encrypt = crypto.encryptText.getMockImplementation()!;
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const entered = jest.fn();
    crypto.encryptText.mockImplementation(async (self, peer, body) => {
      if (JSON.parse(body).tcm === 'read') {
        entered();
        await hold;
      }
      return encrypt(self, peer, body);
    });

    try {
      await openThread(PEER);
      expect(entered).toHaveBeenCalledTimes(1);
      await coverThread();
    } finally {
      await act(async () => { release(); });
    }
    expect(fanout).toHaveBeenCalledTimes(devices === 'linked devices' ? 1 : 0);
    await expect(enqueue.mock.results[0]?.value).rejects.toThrow('Thread is no longer visible');
    expect(await receiptsFor(BEFORE)).toBe(0);
    expect(await db.unreadInboundIds(PEER)).toEqual([BEFORE]);

    await uncoverThread();
    await elapse(100);
    expect(await receiptsFor(BEFORE)).toBe(devices === 'linked devices' ? 2 : 1);
  },
);
