/**
 * No reserved control becomes a message on any incoming message path; a
 * linked device's account controls are still applied (below).
 * The shared vectors cover forms with JSON whitespace after the
 * discriminator's colon, truncated kinds, and wrapped controls.
 * Each reserved vector is delivered on every path that receives a body:
 *   - top level: a durable frame straight off the socket;
 *   - room: inside a `grp.msg` from a member of an anchored room;
 *   - device: inside a `dev.msg` from another device of a contact;
 *   - history: a relayed `grp.hist` entry from the room's owner;
 *   - sibling: an `x.acct.sync` transcript from this account's own device.
 * Each must leave no message row, no change to any chat's line or unread
 * count, nothing in the tables earlier versions kept for AI agents, no banner
 * and no chime — and be acknowledged, so it is not delivered again.
 *
 * And the other half: text that merely looks like structure (`{"TCM":…`)
 * still arrives as a message with its words, and a linked device's account
 * controls written with the same spacing are still applied.
 *
 * The real messaging engine against Node's real SQLite, harness from
 * legacy-agent-frames.test.ts.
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

jest.mock('../src/background', () => ({
  ...jest.requireActual('../src/background'),
  announceIncoming: jest.fn(async () => 'skipped'),
}));
jest.mock('../src/messageSound', () => ({
  ...jest.requireActual('../src/messageSound'),
  chimeForArrival: jest.fn(async () => 'skipped'),
}));

import * as db from '../src/db';
import { messaging } from '../src/messaging';
import * as peerDevices from '../src/peerDevices';
import { session } from '../src/session';

const VECTORS = (
  require('./fixtures/reserved-carrier-vectors.json') as {
    vectors: Array<{ name: string; body: string; reserved: boolean }>;
  }
).vectors;
const RESERVED = VECTORS.filter(v => v.reserved).map(v => [v.name, v.body] as const);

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
  decryptEnvelope: jest.Mock;
  encryptText: jest.Mock;
  hasSession: jest.Mock;
};
const ws = (
  jest.requireMock('../src/ws') as {
    __ws: {
      handlers: { frame?: (f: unknown) => void };
      calls: { send: jest.Mock };
    };
  }
).__ws;
const banner = (
  jest.requireMock('../src/background') as { announceIncoming: jest.Mock }
).announceIncoming;
const chime = (
  jest.requireMock('../src/messageSound') as { chimeForArrival: jest.Mock }
).chimeForArrival;

let engine: Engine;
const q = (sql: string, ...args: unknown[]): Row[] =>
  engine.prepare(sql).all(...args);

// The vectors' room is this room: a wrapped vector names it.
const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('01ME');
const ANA = pad('01ANA'); // a person; owner of the room
const PEER = pad('01PEER'); // a member of the room and a one-to-one contact
const ROOM = pad('01R00M');
const BEN = pad('01BEN'); // a person with two devices
const BEN_DEVICE = pad('01BENPAD');
const MY_DEVICE = pad('01MYPAD'); // this account's own linked device
const STRANGER = pad('01STRANGER');

let wireN = 0;
let idN = 0;
const freshId = (): string => pad(`01M${String(++idN).padStart(5, '0')}`);

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

/** Decrypts to `text` and runs the full durable inbound path. */
async function deliver(text: string, from: string): Promise<string> {
  const msgId = `01WIRE${String(++wireN).padStart(20, '0')}`;
  crypto.decryptEnvelope.mockResolvedValue(text);
  ws.handlers.frame?.({
    type: 'msg',
    from,
    msgId,
    msgType: 'ciphertext',
    payload: 'AAAA',
    ts: 9_000 + wireN,
  });
  await flush();
  return msgId;
}

const gNew = (ms: string[]): string =>
  JSON.stringify({ tcm: 'grp.new', g: ROOM, nm: 'Project room', ms, n: 1 });
const gMsg = (m: string, b: string): string =>
  JSON.stringify({ tcm: 'grp.msg', g: ROOM, m, rd: 'AAAAAAAAAAA', sq: 1, b });
const devMsg = (m: string, b: string): string => JSON.stringify({ tcm: 'dev.msg', m, b });
const hist = (m: string, b: string): string =>
  JSON.stringify({ tcm: 'grp.hist', g: ROOM, n: 2, to: ME, c: 1, e: { m, a: PEER, t: 8_000, b } });
const transcript = (msgId: string, body: string): string =>
  JSON.stringify({
    tcm: 'x.acct.sync',
    k: 'transcript',
    d: { peerId: PEER, msgId, body, ts: 8_500 },
  });

/** The five lanes, each with the conversation its body would land in. */
const LANES: Array<[string, (body: string) => Promise<string>, string]> = [
  ['top level', body => deliver(body, PEER), PEER],
  ['room', body => deliver(gMsg(freshId(), body), PEER), ROOM],
  ['device', body => deliver(devMsg(freshId(), body), BEN_DEVICE), BEN],
  ['history', body => deliver(hist(freshId(), body), ANA), ROOM],
  ['sibling', body => deliver(transcript(freshId(), body), MY_DEVICE), PEER],
];

/** Everything a stored message, a moved chat line or an earlier version's
 * agent record would change. */
function observable(): Record<string, unknown> {
  return {
    messages: q(`SELECT msgId, peerId, direction, body FROM messages ORDER BY msgId`),
    chats: q(
      `SELECT peerId, lastMessageText, lastMessageAt FROM chats ORDER BY peerId`,
    ),
    retired: {
      approvals: q(`SELECT COUNT(*) AS n FROM approvals`)[0]!.n,
      ai_work_events: q(`SELECT COUNT(*) AS n FROM ai_work_events`)[0]!.n,
      ai_agent_state: q(`SELECT COUNT(*) AS n FROM ai_agent_state`)[0]!.n,
      ai_notify_preferences: q(`SELECT COUNT(*) AS n FROM ai_notify_preferences`)[0]!.n,
      pending_revisions: q(`SELECT COUNT(*) AS n FROM pending_revisions`)[0]!.n,
    },
  };
}
const acksFor = (wire: string): unknown[] =>
  ws.calls.send.mock.calls
    .map(c => c[0] as Record<string, unknown>)
    .filter(f => f.type === 'ack' && f.msgId === wire);

beforeEach(async () => {
  messaging.stop();
  await db.close();
  crypto.__keychain.clear();
  sqlite.__sqlite.reset();
  crypto.encryptText.mockClear();
  crypto.decryptEnvelope.mockReset();
  crypto.hasSession.mockReset();
  crypto.hasSession.mockResolvedValue(true);
  banner.mockClear();
  chime.mockClear();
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
  await messaging.start(ME);
  await flush();
  // The room ANA owns, with this phone and PEER in it.
  await deliver(gNew([ANA, ME, PEER]), ANA);
  // Ben's second device, grouped under Ben.
  await db.upsertPeerDevice({
    userId: BEN_DEVICE,
    anchorId: BEN,
    class: 'tablet',
    state: 'linked',
    identityKeyPub: '',
    certsJson: '',
    updatedAt: 1,
  });
  // One of this account's own devices.
  await db.upsertLinkedDevice({
    userId: MY_DEVICE,
    class: 'tablet',
    state: 'linked',
    updatedAt: 1,
    certsJson: '',
  });
  // Each conversation has a line a control must not move. Ben's arrives as
  // a device leg, the way his other device's messages reach his thread.
  await deliver('the last real words', PEER);
  await deliver(devMsg(freshId(), 'the last real words'), BEN_DEVICE);
  for (const peer of [PEER, BEN]) {
    expect(q(`SELECT lastMessageText FROM chats WHERE peerId = ?`, peer)).toEqual([
      { lastMessageText: 'the last real words' },
    ]);
  }
  await deliver(gMsg(freshId(), 'the last words in the room'), PEER);
  ws.calls.send.mockClear();
  banner.mockClear();
  chime.mockClear();
});

afterEach(async () => {
  messaging.stop();
  await db.close();
  engine.close();
  session.setMode('real');
  db.setWorkspace('real');
});

describe.each(LANES)('on the %s lane', (_lane, receive, conversation) => {
  it.each(RESERVED)('%s: no row, no line moved, no record, no banner, and acknowledged', async (_name, body) => {
    const before = observable();
    const unread = (await db.unreadCounts())[conversation] ?? 0;
    const wire = await receive(body);
    expect(observable()).toEqual(before);
    expect((await db.unreadCounts())[conversation] ?? 0).toBe(unread);
    expect(acksFor(wire)).toHaveLength(1);
    expect(banner).not.toHaveBeenCalled();
    expect(chime).not.toHaveBeenCalled();
  });
});

describe('a wrapper inside a wrapper is never a message, even around ordinary words', () => {
  const roomAround = (b: string): string =>
    JSON.stringify({ tcm: 'grp.msg', g: ROOM, m: pad('01MSG'), b }).replace('{"tcm":', '{"tcm": ');
  const deviceAround = (b: string): string =>
    JSON.stringify({ tcm: 'dev.msg', m: pad('01SHAREDM'), b }).replace('{"tcm":', '{"tcm": ');

  it.each([
    ['room', (b: string) => deliver(gMsg(freshId(), b), PEER)],
    ['device', (b: string) => deliver(devMsg(freshId(), b), BEN_DEVICE)],
    ['history', (b: string) => deliver(hist(freshId(), b), ANA)],
    ['sibling', (b: string) => deliver(transcript(freshId(), b), MY_DEVICE)],
  ] as const)('on the %s lane', async (_lane, receive) => {
    for (const body of [roomAround('hello'), deviceAround('hello')]) {
      const before = observable();
      const wire = await receive(body);
      expect(observable()).toEqual(before);
      expect(acksFor(wire)).toHaveLength(1);
    }
  });

  it('while one wrapper around ordinary words is a message, on the top-level lane', async () => {
    const m = freshId();
    await deliver(gMsg(m, 'hello'), PEER);
    expect(
      q(`SELECT body FROM messages WHERE msgId = ? AND direction = 'in'`, `${PEER}.${m}`),
    ).toEqual([{ body: 'hello' }]);
  });
});

describe('text that only looks like structure is still a message, with its words', () => {
  const TEXTS = [
    '{"TCM":"X.note","id":"01REQ000000000000000000000"}',
    '{"tcm":"X.note"}',
    'it said {"tcm":"x.approval"} and stopped',
  ];

  it.each(TEXTS)('one to one: %s', async text => {
    const wire = await deliver(text, PEER);
    expect(q(`SELECT body FROM messages WHERE msgId = ? AND direction = 'in'`, wire)).toEqual([
      { body: text },
    ]);
    expect(q(`SELECT lastMessageText FROM chats WHERE peerId = ?`, PEER)).toEqual([
      { lastMessageText: text },
    ]);
  });

  it.each(TEXTS)('in a room: %s', async text => {
    const m = freshId();
    await deliver(gMsg(m, text), PEER);
    expect(
      q(`SELECT body FROM messages WHERE msgId = ? AND direction = 'in'`, `${PEER}.${m}`),
    ).toEqual([{ body: text }]);
  });

  it.each(TEXTS)('relayed as history: %s', async text => {
    const m = freshId();
    await deliver(hist(m, text), ANA);
    expect(
      q(`SELECT body, sharedBy FROM messages WHERE msgId = ?`, `${PEER}.${m}`),
    ).toEqual([{ body: text, sharedBy: ANA }]);
  });

  it.each(TEXTS)('from a linked device: %s', async text => {
    const id = freshId();
    await deliver(transcript(id, text), MY_DEVICE);
    expect(q(`SELECT body, direction FROM messages WHERE msgId = ?`, id)).toEqual([
      { body: text, direction: 'out' },
    ]);
  });
});

describe('a linked device’s account controls, written with the same spacing', () => {
  const nameSync = (peerId: string, name: string): string =>
    JSON.stringify({ tcm: 'x.acct.sync', k: 'name', d: { peerId, name, ts: 5 } }).replace(
      '{"tcm":',
      '{"tcm": ',
    );

  it('are still applied when they come from this account’s own device', async () => {
    const wire = await deliver(nameSync(PEER, 'Pat'), MY_DEVICE);
    expect(q(`SELECT localName FROM chats WHERE peerId = ?`, PEER)).toEqual([
      { localName: 'Pat' },
    ]);
    expect(acksFor(wire)).toHaveLength(1);
    expect(q(`SELECT COUNT(*) AS n FROM messages WHERE msgId = ?`, wire)).toEqual([{ n: 0 }]);
  });

  it('a signed account notice written with a space after the colon still reaches the signature check', async () => {
    const check = jest.spyOn(peerDevices, 'applyPeerMutationNotice');
    const notice = JSON.stringify({
      tcm: 'x.acct.notice',
      op: 'revoke',
      groupId: pad('01GR0VP'),
      offererUserId: STRANGER,
      acceptorUserId: pad('01STRANGERTW0'),
      subjectIdentityPubKey: 'AAAA',
      class: 'phone',
      rosterEpoch: 1,
      offerNonce: 'nonce',
      expiresAt: 1,
      sig: 'AAAA',
    }).replace('{"tcm":', '{"tcm": ');
    const wire = await deliver(notice, STRANGER);
    expect(check).toHaveBeenCalledTimes(1);
    expect(check.mock.calls[0]![0]).toMatchObject({ senderDeviceId: STRANGER, op: 'revoke' });
    expect(acksFor(wire)).toHaveLength(1);
    expect(q(`SELECT COUNT(*) AS n FROM messages WHERE msgId = ?`, wire)).toEqual([{ n: 0 }]);
    check.mockRestore();
  });

  it('change nothing when anyone else sends them', async () => {
    const wire = await deliver(nameSync(PEER, 'Pat'), STRANGER);
    expect(q(`SELECT localName FROM chats WHERE peerId = ?`, PEER)).toEqual([
      { localName: null },
    ]);
    expect(acksFor(wire)).toHaveLength(1);
    expect(q(`SELECT COUNT(*) AS n FROM messages WHERE msgId = ?`, wire)).toEqual([{ n: 0 }]);
  });
});
