/**
 * FRAMES THAT OLDER PHONES AND AGENT COMMAND-LINE CLIENTS STILL SEND.
 *
 * Phones on build 34 and earlier, and agent command-line clients of the same
 * era, stay in the field. `fixtures/legacy-agent-frames.json` holds the exact
 * plaintext of every agent-related frame they can emit, each naming the
 * composer it reproduces. This file proves two things about them:
 *
 *  1. The fixtures are genuine: each one parses under the shared schema its
 *     composer uses, and the two deliberately malformed ones do not.
 *  2. What this app does with each one on every inbound lane, pinned against
 *     the real messaging engine (the messaging.ai-origin.receive harness: the
 *     mocked op-sqlite connection is rebound to Node's real SQLite, so the
 *     real db.ts SQL runs under the real messaging.ts). The lanes:
 *       - top level: a durable frame straight off the socket;
 *       - typing: the relay-only typing frame;
 *       - room: inside a `grp.msg` from a member of an anchored room;
 *       - device: inside a `dev.msg` from another device of a contact;
 *       - history: a relayed `grp.hist` entry from the room's owner;
 *       - sibling: an `x.acct.sync` transcript from one of this account's
 *         own linked devices.
 *
 * Each assertion reads the store (rows, previews, unread counts, the four
 * AI-era tables), the socket (acks) and the app's listeners (banner, chime,
 * typing, call envelopes, frame verdicts), so a change in behaviour for any
 * of these frames shows up here as a named failure.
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
  apiCreateAttachment: jest
    .fn()
    .mockRejectedValue(new Error('network in test')),
  apiGetAttachmentUrl: jest
    .fn()
    .mockRejectedValue(new Error('network in test')),
  uploadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
  downloadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
  apiWsTicket: jest.fn().mockRejectedValue(new Error('network in test')),
}));

jest.mock('../src/decoy', () => ({
  syncDecoyProfile: jest.fn(async () => undefined),
}));

// The banner and the chime are observed, not suppressed: both are the
// fire-and-forget calls the one content switch makes after a row is stored.
jest.mock('../src/background', () => ({
  ...jest.requireActual('../src/background'),
  announceIncoming: jest.fn(async () => 'skipped'),
}));
jest.mock('../src/messageSound', () => ({
  ...jest.requireActual('../src/messageSound'),
  chimeForArrival: jest.fn(async () => 'skipped'),
}));

import {
  AgentTextEnvelope,
  AiNotifyPreferenceSchema,
  AiWorkMetadataSchema,
  ApprovalAnswerEnvelope,
  ApprovalRequestEnvelope,
  CallOfferEnvelope,
  GroupCallInviteEnvelope,
  MAX_AGENT_TEXT,
  StreamEditEnvelope,
} from '@tacendum/shared';
import {
  GroupConsentEnvelope,
  GroupMessageEnvelope,
  GroupNewEnvelope,
  GroupRosterEnvelope,
} from '@tacendum/shared/group-envelope';
import { roundDetailStrict } from '@tacendum/shared/rounds';
import * as db from '../src/db';
import {
  RETIRED_TEXT,
  UNSUPPORTED_TEXT,
  aiOriginOf,
  detailText,
  displayText,
  isCarrierEnvelope,
  parseEnvelope,
  previewFor,
} from '../src/envelope';
import { messaging } from '../src/messaging';
import { session } from '../src/session';
import { SyncMachinePeers } from '../src/sync';
import { roomEventSentence } from '../src/thread/roomEvents';

const FRAMES = require('./fixtures/legacy-agent-frames.json') as Array<{
  id: string;
  kind: string;
  body: string;
  source: string;
}>;

function fixture(id: string): string {
  const found = FRAMES.find(f => f.id === id);
  if (!found) throw new Error(`no fixture ${id}`);
  return found.body;
}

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

function bindRealEngine(): void {
  engine = new DatabaseSync(':memory:');
  const instance = sqlite.open({ name: 'tacendum.sqlite' });
  instance.execute.mockImplementation(
    async (sql: unknown, params?: unknown[]) => {
      const args = (params ?? []).map(p => (p === undefined ? null : p));
      const rows = engine.prepare(String(sql)).all(...args);
      const changes = engine.prepare('SELECT changes() AS c').all()[0]!
        .c as number;
      return { rows, rowsAffected: changes };
    },
  );
}

const q = (sql: string, ...args: unknown[]): Row[] =>
  engine.prepare(sql).all(...args);
/** A machine this device recorded (the `machine_peers` row an earlier
 * build wrote when the server confirmed it), seeded straight into the store:
 * this build writes that table only when a Disconnect is confirmed. */
const recordMachine = (id: string, at: number): void => {
  q(
    'INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, ?) ON CONFLICT(peerId) DO NOTHING',
    id,
    at,
  );
};

// The ids the fixtures carry. Synthetic, ULID-shaped, built from padded words.
const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('01ME');
const AGENT = pad('01AGENT');
const ANA = pad('01ANA'); // a person; owner of the room
const ROOM = pad('01R00M');
const ANCHOR = pad('01ANCH0R'); // the wire id the fixtures' edits, replies and retractions name
const BEN = pad('01BEN'); // a person with two devices
const BEN_DEVICE = pad('01BENPAD'); // Ben's second device, grouped under Ben
const MY_DEVICE = pad('01MYPAD'); // this account's own linked device
const STRANGER = pad('01STRANGER');

let wireN = 0;
let idN = 0;
const freshId = (): string => pad(`01M${String(++idN).padStart(5, '0')}`);

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

/** Decrypts to `text` and runs the full durable inbound path. */
async function deliver(
  text: string,
  from: string,
  wireId?: string,
): Promise<string> {
  const msgId = wireId ?? `01WIRE${String(++wireN).padStart(20, '0')}`;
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

/** Decrypts to `text` and runs the relay-only typing lane. */
async function deliverTyping(text: string, from: string): Promise<void> {
  crypto.decryptEnvelope.mockResolvedValue(text);
  ws.handlers.frame?.({
    type: 'typing',
    from,
    msgType: 'ciphertext',
    payload: 'AAAA',
    ts: 9_500 + ++wireN,
  });
  await flush();
}

const gNew = (ms: string[]): string =>
  JSON.stringify({ tcm: 'grp.new', g: ROOM, nm: 'Project room', ms, n: 1 });
const gMsg = (m: string, b: string): string =>
  JSON.stringify({ tcm: 'grp.msg', g: ROOM, m, rd: 'AAAAAAAAAAA', sq: 1, b });
const devMsg = (m: string, b: string): string =>
  JSON.stringify({ tcm: 'dev.msg', m, b });
const hist = (m: string, b: string): string =>
  JSON.stringify({
    tcm: 'grp.hist',
    g: ROOM,
    n: 2,
    to: ME,
    c: 1,
    e: { m, a: AGENT, t: 8_000, b },
  });
const transcript = (msgId: string, body: string): string =>
  JSON.stringify({
    tcm: 'x.acct.sync',
    k: 'transcript',
    d: { peerId: AGENT, msgId, body, ts: 8_500 },
  });
/** The same frame naming a different target, for the lanes whose ids differ
 * from the one-to-one wire id (a room ref is `${author}.${m}`). */
const withRef = (body: string, ref: string): string =>
  JSON.stringify({ ...(JSON.parse(body) as Record<string, unknown>), ref });

// --- the lanes ---------------------------------------------------------------

async function topLevel(
  body: string,
  wireId?: string,
): Promise<{ wire: string; rowId: string }> {
  const wire = await deliver(body, AGENT, wireId);
  return { wire, rowId: wire };
}
async function inRoom(
  body: string,
  m = freshId(),
): Promise<{ wire: string; rowId: string }> {
  const wire = await deliver(gMsg(m, body), AGENT);
  return { wire, rowId: `${AGENT}.${m}` };
}
async function onDevice(
  body: string,
  m = freshId(),
): Promise<{ wire: string; rowId: string }> {
  const wire = await deliver(devMsg(m, body), BEN_DEVICE);
  return { wire, rowId: m };
}
async function asHistory(
  body: string,
  m = freshId(),
): Promise<{ wire: string; rowId: string }> {
  const wire = await deliver(hist(m, body), ANA);
  return { wire, rowId: `${AGENT}.${m}` };
}
async function fromSibling(
  body: string,
  id = freshId(),
): Promise<{ wire: string; rowId: string }> {
  const wire = await deliver(transcript(id, body), MY_DEVICE);
  return { wire, rowId: id };
}

// --- what is observed ----------------------------------------------------------

const rowOf = (
  peerId: string,
  msgId: string,
  direction = 'in',
): Row | undefined =>
  q(
    `SELECT body, ai, authorId, sharedBy, editedAt, deletedAt, status
     FROM messages WHERE peerId = ? AND msgId = ? AND direction = ?`,
    peerId,
    msgId,
    direction,
  )[0];
const messageCount = (): number =>
  q(`SELECT COUNT(*) AS n FROM messages`)[0]!.n as number;
const previewOf = (peerId: string): unknown =>
  q(`SELECT lastMessageText FROM chats WHERE peerId = ?`, peerId)[0]
    ?.lastMessageText;
const unreadOf = async (peerId: string): Promise<number> =>
  (await db.unreadCounts())[peerId] ?? 0;
const acksFor = (wire: string): unknown[] =>
  ws.calls.send.mock.calls
    .map(c => c[0] as Record<string, unknown>)
    .filter(f => f.type === 'ack' && f.msgId === wire);
const aiTables = (): Record<string, number> => ({
  approvals: q(`SELECT COUNT(*) AS n FROM approvals`)[0]!.n as number,
  ai_work_events: q(`SELECT COUNT(*) AS n FROM ai_work_events`)[0]!.n as number,
  ai_agent_state: q(`SELECT COUNT(*) AS n FROM ai_agent_state`)[0]!.n as number,
  ai_notify_preferences: q(
    `SELECT COUNT(*) AS n FROM ai_notify_preferences`,
  )[0]!.n as number,
});
const NO_AI_ROWS = {
  approvals: 0,
  ai_work_events: 0,
  ai_agent_state: 0,
  ai_notify_preferences: 0,
};

let notified = 0;
let unsubscribe: (() => void) | null = null;
const envelopes: Array<{ from: string; tcm: string }> = [];
const verdicts: Array<{ from: string; verdict: string }> = [];
const typings: Array<{ from: string; ai: unknown }> = [];

beforeEach(async () => {
  messaging.stop();
  await db.close();
  crypto.__keychain.clear();
  sqlite.__sqlite.reset();
  crypto.encryptText.mockClear();
  crypto.decryptEnvelope.mockReset();
  crypto.hasSession.mockReset();
  crypto.hasSession.mockResolvedValue(true);
  ws.calls.send.mockClear();
  banner.mockClear();
  chime.mockClear();
  session.setMode('real');
  db.setWorkspace('real');
  bindRealEngine();
  crypto.__keychain.set('authToken', 'token-1');
  await db.initDb();
  await messaging.start(ME);
  await flush();
  ws.calls.send.mockClear();
  envelopes.length = 0;
  verdicts.length = 0;
  typings.length = 0;
  notified = 0;
  const offs = [
    messaging.subscribe(() => {
      notified++;
    }),
    messaging.onEnvelope((from, envelope) => {
      envelopes.push({ from, tcm: envelope.tcm });
    }),
    messaging.onFrameVerdict((from, verdict) => {
      verdicts.push({ from, verdict });
    }),
    messaging.onTyping((from, envelope) => {
      typings.push({ from, ai: envelope.ai });
    }),
  ];
  unsubscribe = () => offs.forEach(off => off());
});

afterEach(async () => {
  unsubscribe?.();
  unsubscribe = null;
  messaging.stop();
  await db.close();
  engine.close();
  session.setMode('real');
  db.setWorkspace('real');
});

/** A room ANA owns with this phone and the agent folded in. */
async function anchorRoom(): Promise<void> {
  await deliver(gNew([ANA, ME, AGENT]), ANA);
  banner.mockClear();
  chime.mockClear();
}
/** Ben's second device, grouped under Ben, so its legs land in Ben's thread. */
async function groupBensDevice(): Promise<void> {
  await db.upsertPeerDevice({
    userId: BEN_DEVICE,
    anchorId: BEN,
    class: 'tablet',
    state: 'linked',
    identityKeyPub: '',
    certsJson: '',
    updatedAt: 1,
  });
}
/** One of this account's own devices, linked. */
async function linkMyDevice(): Promise<void> {
  await db.upsertLinkedDevice({
    userId: MY_DEVICE,
    class: 'tablet',
    state: 'linked',
    updatedAt: 1,
    certsJson: '',
  });
}

// =============================================================================

describe('the fixtures are genuine', () => {
  const body = (id: string): Record<string, unknown> =>
    JSON.parse(fixture(id)) as Record<string, unknown>;

  it('every fixture names its composer in the published source and has a unique id', () => {
    const ids = FRAMES.map(f => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(25);
    for (const f of FRAMES) {
      expect(f.source).toMatch(/published source at tag v1\.1\.1-b34$/);
      expect(f.body.startsWith(`{"tcm":"${f.kind}"`)).toBe(true);
    }
  });

  it('agent text, with work and with a detail, parses under the shared agent-text schema', () => {
    for (const id of [
      'agent-text',
      'agent-text-with-work',
      'agent-text-with-detail',
    ]) {
      expect(AgentTextEnvelope.safeParse(body(id)).success).toBe(true);
    }
    expect(
      AiWorkMetadataSchema.safeParse(body('agent-text-with-work').work).success,
    ).toBe(true);
    expect(
      roundDetailStrict.safeParse(body('agent-text-with-detail').d).success,
    ).toBe(true);
  });

  it('the oversized agent text fails the shared schema, one character over its cap', () => {
    expect((body('agent-text-oversized').text as string).length).toBe(
      MAX_AGENT_TEXT + 1,
    );
    expect(
      AgentTextEnvelope.safeParse(body('agent-text-oversized')).success,
    ).toBe(false);
  });

  it('both approval requests parse; the malformed one does not', () => {
    expect(
      ApprovalRequestEnvelope.safeParse(body('approval-request-command'))
        .success,
    ).toBe(true);
    expect(
      ApprovalRequestEnvelope.safeParse(body('approval-request-file')).success,
    ).toBe(true);
    expect(
      AiWorkMetadataSchema.safeParse(body('approval-request-command').work)
        .success,
    ).toBe(true);
    expect(
      ApprovalRequestEnvelope.safeParse(body('approval-request-malformed'))
        .success,
    ).toBe(false);
  });

  it('the approval answer and the stream edit parse under their shared schemas', () => {
    expect(
      ApprovalAnswerEnvelope.safeParse(body('approval-answer')).success,
    ).toBe(true);
    expect(StreamEditEnvelope.safeParse(body('stream-edit')).success).toBe(
      true,
    );
  });

  it('the profile cards carry well-formed work and notification-preference metadata', () => {
    expect(parseEnvelope(fixture('profile-with-work'))?.tcm).toBe('profile');
    expect(
      AiWorkMetadataSchema.safeParse(body('profile-with-work').work).success,
    ).toBe(true);
    expect(parseEnvelope(fixture('profile-notify-ack'))?.tcm).toBe('profile');
    expect(
      AiNotifyPreferenceSchema.safeParse(
        body('profile-notify-ack').notifyPrefAck,
      ).success,
    ).toBe(true);
  });

  it('edits, the reply, the typing signal and the retraction parse as this app reads them', () => {
    const edit = parseEnvelope(fixture('edit-marked'));
    expect(edit?.tcm).toBe('edit');
    expect(aiOriginOf(edit)).toBe(true);
    expect(parseEnvelope(fixture('edit-marked-with-work'))?.tcm).toBe('edit');
    expect(
      AiWorkMetadataSchema.safeParse(body('edit-marked-with-work').work)
        .success,
    ).toBe(true);
    expect(parseEnvelope(fixture('reply-with-detail-and-work'))?.tcm).toBe(
      'reply',
    );
    expect(
      roundDetailStrict.safeParse(body('reply-with-detail-and-work').d).success,
    ).toBe(true);
    expect(
      AiWorkMetadataSchema.safeParse(body('reply-with-detail-and-work').work)
        .success,
    ).toBe(true);
    const typing = parseEnvelope(fixture('typing-marked'));
    expect(typing?.tcm).toBe('x.typing');
    expect(aiOriginOf(typing)).toBe(true);
    expect(parseEnvelope(fixture('retraction-by-agent'))?.tcm).toBe('del');
  });

  it('the room frames parse under the shared room schemas', () => {
    expect(
      GroupConsentEnvelope.safeParse(body('room-sharing-share')).success,
    ).toBe(true);
    expect(
      GroupConsentEnvelope.safeParse(body('room-sharing-hold')).success,
    ).toBe(true);
    const created = GroupNewEnvelope.safeParse(body('room-new-with-classes'));
    expect(created.success && created.data.ic).toEqual([AGENT]);
    const roster = GroupRosterEnvelope.safeParse(body('room-roster-classed'));
    expect(roster.success && roster.data.c).toBe('integration');
    const marked = GroupMessageEnvelope.safeParse(body('room-message-marked'));
    expect(marked.success && marked.data.ai).toBe(true);
  });

  it('the device wrapper and the sibling machine list parse as this app reads them', () => {
    const wrapped = parseEnvelope(fixture('device-message-marked'));
    expect(wrapped?.tcm).toBe('dev.msg');
    expect(aiOriginOf(wrapped)).toBe(true);
    const sync = parseEnvelope(fixture('sibling-machines-sync'));
    expect(sync?.tcm).toBe('x.acct.sync');
    expect(
      SyncMachinePeers.safeParse(body('sibling-machines-sync').d).success,
    ).toBe(true);
  });

  it('the call offer and the group call invitation parse under the shared call schemas', () => {
    expect(CallOfferEnvelope.safeParse(body('call-offer')).success).toBe(true);
    const invite = GroupCallInviteEnvelope.safeParse(body('group-call-invite'));
    expect(invite.success && invite.data.r).toEqual([AGENT, ANA, ME]);
  });
});

// =============================================================================

describe("an agent's text message", () => {
  const TEXT = 'The tests pass on the main branch.';

  it('top level: a marked row whose preview is its words, counted unread, announced and chimed', async () => {
    const { wire, rowId } = await topLevel(fixture('agent-text'));
    expect(rowOf(AGENT, rowId)).toMatchObject({
      body: fixture('agent-text'),
      ai: 1,
      authorId: null,
      sharedBy: null,
    });
    expect(previewOf(AGENT)).toBe(TEXT);
    expect(await unreadOf(AGENT)).toBe(1);
    expect(acksFor(wire)).toHaveLength(1);
    expect(banner).toHaveBeenCalledWith(
      expect.objectContaining({ from: AGENT, msgId: wire, roomId: null }),
    );
    expect(chime).toHaveBeenCalledTimes(1);
    expect(displayText(fixture('agent-text'))).toBe(TEXT);
  });

  it('in a room: a marked row attributed to the agent, previewed, unread, announced', async () => {
    await anchorRoom();
    const { wire, rowId } = await inRoom(fixture('agent-text'));
    expect(rowOf(ROOM, rowId)).toMatchObject({
      body: fixture('agent-text'),
      ai: 1,
      authorId: AGENT,
      sharedBy: null,
    });
    expect(previewOf(ROOM)).toBe(TEXT);
    expect(await unreadOf(ROOM)).toBe(1);
    expect(acksFor(wire)).toHaveLength(1);
    expect(banner).toHaveBeenCalledWith(
      expect.objectContaining({ from: AGENT, roomId: ROOM }),
    );
    expect(chime).toHaveBeenCalledTimes(1);
  });

  it("inside a device wrapper: a marked row in the contact's thread, unread, announced", async () => {
    await groupBensDevice();
    const { wire, rowId } = await onDevice(fixture('agent-text'));
    expect(rowOf(BEN, rowId)).toMatchObject({
      body: fixture('agent-text'),
      ai: 1,
    });
    expect(previewOf(BEN)).toBe(TEXT);
    expect(await unreadOf(BEN)).toBe(1);
    expect(acksFor(wire)).toHaveLength(1);
    expect(banner).toHaveBeenCalledWith(
      expect.objectContaining({ from: BEN_DEVICE }),
    );
  });

  it('as relayed history: a marked row shared by the owner, no preview change, not unread, not announced', async () => {
    await anchorRoom();
    const before = previewOf(ROOM);
    const { wire, rowId } = await asHistory(fixture('agent-text'));
    expect(rowOf(ROOM, rowId)).toMatchObject({
      body: fixture('agent-text'),
      ai: 1,
      authorId: AGENT,
      sharedBy: ANA,
    });
    expect(previewOf(ROOM)).toBe(before);
    expect(await unreadOf(ROOM)).toBe(0);
    expect(acksFor(wire)).toHaveLength(1);
    expect(banner).not.toHaveBeenCalled();
  });

  it("in a sibling's transcript: this account's own sent row, unmarked, previewed as its words", async () => {
    await linkMyDevice();
    const { wire, rowId } = await fromSibling(fixture('agent-text'));
    expect(rowOf(AGENT, rowId, 'out')).toMatchObject({
      body: fixture('agent-text'),
      ai: null,
      status: 'sent',
    });
    expect(previewOf(AGENT)).toBe(TEXT);
    expect(acksFor(wire)).toHaveLength(1);
  });
});

describe('an agent text message carrying work metadata', () => {
  it('top level: lands like any agent text, and its work metadata is ignored', async () => {
    const { wire, rowId } = await topLevel(fixture('agent-text-with-work'));
    expect(rowOf(AGENT, rowId)).toMatchObject({
      body: fixture('agent-text-with-work'),
      ai: 1,
    });
    expect(previewOf(AGENT)).toBe('The turn finished.');
    expect(aiTables()).toEqual(NO_AI_ROWS);
    expect(acksFor(wire)).toHaveLength(1);
  });
});

describe('an agent text message carrying a detail', () => {
  const BRIEF = 'Short answer: yes.';
  const DETAIL = 'The longer answer, with the reasoning behind it.';

  it('top level: a row whose words are the brief and whose detail is readable', async () => {
    const { rowId } = await topLevel(fixture('agent-text-with-detail'));
    const row = rowOf(AGENT, rowId)!;
    expect(row.ai).toBe(1);
    expect(displayText(row.body as string)).toBe(BRIEF);
    expect(detailText(row.body as string)).toBe(DETAIL);
    expect(previewOf(AGENT)).toBe(BRIEF);
  });

  it('in a room: the same row, attributed to the agent', async () => {
    await anchorRoom();
    const { rowId } = await inRoom(fixture('agent-text-with-detail'));
    const row = rowOf(ROOM, rowId)!;
    expect(row.authorId).toBe(AGENT);
    expect(detailText(row.body as string)).toBe(DETAIL);
    expect(previewOf(ROOM)).toBe(BRIEF);
  });

  it("inside a device wrapper: the same row in the contact's thread", async () => {
    await groupBensDevice();
    const { rowId } = await onDevice(fixture('agent-text-with-detail'));
    expect(detailText(rowOf(BEN, rowId)!.body as string)).toBe(DETAIL);
    expect(previewOf(BEN)).toBe(BRIEF);
  });
});

describe('an oversized agent text message', () => {
  it('top level: stored as it arrived, unmarked, and shown and previewed as a retired message', async () => {
    const { wire, rowId } = await topLevel(fixture('agent-text-oversized'));
    const row = rowOf(AGENT, rowId)!;
    expect(row.body).toBe(fixture('agent-text-oversized'));
    expect(row.ai).toBeNull();
    expect(displayText(row.body as string)).toBe(RETIRED_TEXT);
    expect(previewOf(AGENT)).toBe(RETIRED_TEXT);
    expect(await unreadOf(AGENT)).toBe(1);
    expect(acksFor(wire)).toHaveLength(1);
  });
});

describe("an agent's marked edit of its own message", () => {
  const EDITED = 'The tests pass on every branch.';

  it('top level: rewrites the words, raises the marker and marks the row edited', async () => {
    await topLevel('The tests pass.', ANCHOR);
    expect(rowOf(AGENT, ANCHOR)!.ai).toBeNull();
    const { wire } = await topLevel(fixture('edit-marked'));
    expect(rowOf(AGENT, ANCHOR)).toMatchObject({
      body: EDITED,
      ai: 1,
      editedAt: expect.any(Number) as number,
    });
    expect(messageCount()).toBe(1);
    expect(acksFor(wire)).toHaveLength(1);
  });

  it('top level, arriving before the message it edits: held, then applied when that message lands', async () => {
    await topLevel(fixture('edit-marked'));
    expect(rowOf(AGENT, ANCHOR)).toBeUndefined();
    await topLevel('The tests pass.', ANCHOR);
    expect(rowOf(AGENT, ANCHOR)).toMatchObject({
      body: EDITED,
      editedAt: expect.any(Number) as number,
    });
  });

  it('in a room: rewrites the agent’s own room row and raises its marker', async () => {
    await anchorRoom();
    const { rowId } = await inRoom('The tests pass.');
    await inRoom(withRef(fixture('edit-marked'), rowId));
    expect(rowOf(ROOM, rowId)).toMatchObject({ body: EDITED, ai: 1 });
  });

  it('inside a device wrapper: rewrites the row the shared id names', async () => {
    await groupBensDevice();
    const { rowId } = await onDevice('The tests pass.');
    await onDevice(withRef(fixture('edit-marked'), rowId));
    expect(rowOf(BEN, rowId)).toMatchObject({ body: EDITED, ai: 1 });
  });

  it('the final edit lands on a row the typing lane was painting, and that row reads the final words', async () => {
    await topLevel('Working.', ANCHOR);
    await deliverTyping(fixture('stream-edit'), AGENT);
    await topLevel(fixture('edit-marked'));
    expect(rowOf(AGENT, ANCHOR)).toMatchObject({
      body: EDITED,
      editedAt: expect.any(Number) as number,
    });
  });
});

describe("an agent's marked edit carrying work metadata", () => {
  it('top level: rewrites the row, and its work metadata is ignored', async () => {
    await topLevel('Thinking.', ANCHOR);
    const { wire } = await topLevel(fixture('edit-marked-with-work'));
    expect(rowOf(AGENT, ANCHOR)).toMatchObject({
      body: 'The final answer.',
      ai: 1,
    });
    expect(aiTables()).toEqual(NO_AI_ROWS);
    expect(acksFor(wire)).toHaveLength(1);
  });
});

describe("an agent's retraction of its own message", () => {
  it('top level: the row is tombstoned', async () => {
    await topLevel('Words to take back.', ANCHOR);
    const { wire } = await topLevel(fixture('retraction-by-agent'));
    expect(rowOf(AGENT, ANCHOR)!.deletedAt).toEqual(expect.any(Number));
    expect(acksFor(wire)).toHaveLength(1);
  });

  it('in a room: the agent’s own room row is tombstoned', async () => {
    await anchorRoom();
    const { rowId } = await inRoom('Words to take back.');
    await inRoom(withRef(fixture('retraction-by-agent'), rowId));
    expect(rowOf(ROOM, rowId)!.deletedAt).toEqual(expect.any(Number));
  });

  it('inside a device wrapper: the row the shared id names is tombstoned', async () => {
    await groupBensDevice();
    const { rowId } = await onDevice('Words to take back.');
    await onDevice(withRef(fixture('retraction-by-agent'), rowId));
    expect(rowOf(BEN, rowId)!.deletedAt).toEqual(expect.any(Number));
  });
});

describe("an agent's reply carrying a detail and work metadata", () => {
  it('top level: a row with its brief and detail, unmarked, and its work metadata ignored', async () => {
    await topLevel('Approve the change?', ANCHOR);
    const { wire, rowId } = await topLevel(
      fixture('reply-with-detail-and-work'),
    );
    const row = rowOf(AGENT, rowId)!;
    expect(row.body).toBe(fixture('reply-with-detail-and-work'));
    expect(row.ai).toBeNull();
    expect(detailText(row.body as string)).toBe(
      'The full answer behind the brief.',
    );
    expect(previewOf(AGENT)).toBe('Brief: approved.');
    expect(aiTables()).toEqual(NO_AI_ROWS);
    expect(acksFor(wire)).toHaveLength(1);
  });

  it('in a room: a row, and nothing recorded in the work tables', async () => {
    await anchorRoom();
    const { rowId: anchor } = await inRoom('Approve the change?');
    const { rowId } = await inRoom(
      withRef(fixture('reply-with-detail-and-work'), anchor),
    );
    expect(rowOf(ROOM, rowId)!.authorId).toBe(AGENT);
    expect(aiTables()).toEqual(NO_AI_ROWS);
  });

  it('inside a device wrapper: a row, and nothing recorded in the work tables', async () => {
    await groupBensDevice();
    const { rowId: anchor } = await onDevice('Approve the change?');
    const { rowId } = await onDevice(
      withRef(fixture('reply-with-detail-and-work'), anchor),
    );
    expect(rowOf(BEN, rowId)).toBeDefined();
    expect(aiTables()).toEqual(NO_AI_ROWS);
  });
});

// --- the agent control kinds ---------------------------------------------------

describe('an approval request from an old agent', () => {
  for (const id of [
    'approval-request-command',
    'approval-request-file',
    'approval-request-malformed',
  ]) {
    it(`top level (${id}): acknowledged and dropped, with no row, no card, no state and nothing announced`, async () => {
      const { wire } = await topLevel(fixture(id));
      expect(aiTables()).toEqual(NO_AI_ROWS);
      expect(messageCount()).toBe(0);
      expect(previewOf(AGENT)).toBeUndefined();
      expect(await unreadOf(AGENT)).toBe(0);
      expect(acksFor(wire)).toHaveLength(1);
      expect(notified).toBe(0);
      expect(banner).not.toHaveBeenCalled();
    });
  }

  it('in a room: acknowledged and dropped; the chat line, the unread count and the banner are untouched', async () => {
    await anchorRoom();
    const before = previewOf(ROOM);
    const { wire, rowId } = await inRoom(fixture('approval-request-command'));
    expect(rowOf(ROOM, rowId)).toBeUndefined();
    expect(previewOf(ROOM)).toBe(before);
    expect(await unreadOf(ROOM)).toBe(0);
    expect(banner).not.toHaveBeenCalled();
    expect(aiTables()).toEqual(NO_AI_ROWS);
    expect(acksFor(wire)).toHaveLength(1);
  });

  it('inside a device wrapper: acknowledged and dropped, no row, the chat untouched', async () => {
    await groupBensDevice();
    const { wire, rowId } = await onDevice(fixture('approval-request-command'));
    expect(rowOf(BEN, rowId)).toBeUndefined();
    expect(previewOf(BEN)).toBeUndefined();
    expect(await unreadOf(BEN)).toBe(0);
    expect(aiTables()).toEqual(NO_AI_ROWS);
    expect(acksFor(wire)).toHaveLength(1);
  });

  it('as relayed history: acknowledged and dropped, no row', async () => {
    await anchorRoom();
    const { wire, rowId } = await asHistory(
      fixture('approval-request-command'),
    );
    expect(rowOf(ROOM, rowId)).toBeUndefined();
    expect(aiTables()).toEqual(NO_AI_ROWS);
    expect(acksFor(wire)).toHaveLength(1);
  });

  it("in a sibling's transcript: no sent row and no chat line", async () => {
    await linkMyDevice();
    const { wire, rowId } = await fromSibling(
      fixture('approval-request-command'),
    );
    expect(rowOf(AGENT, rowId, 'out')).toBeUndefined();
    expect(previewOf(AGENT)).toBeUndefined();
    expect(aiTables()).toEqual(NO_AI_ROWS);
    expect(acksFor(wire)).toHaveLength(1);
  });
});

describe('an approval answer', () => {
  it('top level: acked with no row', async () => {
    const { wire } = await topLevel(fixture('approval-answer'));
    expect(messageCount()).toBe(0);
    expect(aiTables()).toEqual(NO_AI_ROWS);
    expect(acksFor(wire)).toHaveLength(1);
  });

  it('in a room, inside a device wrapper, as history and in a sibling transcript: acked with no row on any', async () => {
    await anchorRoom();
    await groupBensDevice();
    await linkMyDevice();
    const count = messageCount();
    const legs = [
      await inRoom(fixture('approval-answer')),
      await onDevice(fixture('approval-answer')),
      await asHistory(fixture('approval-answer')),
      await fromSibling(fixture('approval-answer')),
    ];
    expect(messageCount()).toBe(count);
    for (const leg of legs) expect(acksFor(leg.wire)).toHaveLength(1);
  });
});

describe('a streamed edit', () => {
  it('on the typing lane: dropped without a trace — nothing durable changes, nothing is acked or emitted', async () => {
    await topLevel('Working.', ANCHOR);
    ws.calls.send.mockClear();
    const before = q(`SELECT * FROM messages ORDER BY msgId`);
    await deliverTyping(fixture('stream-edit'), AGENT);
    expect(q(`SELECT * FROM messages ORDER BY msgId`)).toEqual(before);
    expect(rowOf(AGENT, ANCHOR)!.body).toBe('Working.');
    expect(ws.calls.send).not.toHaveBeenCalled();
    expect(typings).toEqual([]);
  });

  it('top level: acked with no row', async () => {
    await topLevel('Working.', ANCHOR);
    const { wire } = await topLevel(fixture('stream-edit'));
    expect(messageCount()).toBe(1);
    expect(rowOf(AGENT, ANCHOR)!.body).toBe('Working.');
    expect(acksFor(wire)).toHaveLength(1);
  });

  it('in a room and inside a device wrapper: acked with no row', async () => {
    await anchorRoom();
    await groupBensDevice();
    const count = messageCount();
    const room = await inRoom(fixture('stream-edit'));
    const device = await onDevice(fixture('stream-edit'));
    expect(messageCount()).toBe(count);
    expect(acksFor(room.wire)).toHaveLength(1);
    expect(acksFor(device.wire)).toHaveLength(1);
  });

  it('as history and in a sibling transcript: acked with no row', async () => {
    await anchorRoom();
    await linkMyDevice();
    const count = messageCount();
    const history = await asHistory(fixture('stream-edit'));
    const sibling = await fromSibling(fixture('stream-edit'));
    expect(messageCount()).toBe(count);
    expect(acksFor(history.wire)).toHaveLength(1);
    expect(acksFor(sibling.wire)).toHaveLength(1);
  });
});

describe('a marked typing signal', () => {
  it('on the typing lane: reaches the typing listeners with its marker', async () => {
    await deliverTyping(fixture('typing-marked'), AGENT);
    expect(typings).toEqual([{ from: AGENT, ai: true }]);
    expect(messageCount()).toBe(0);
  });

  it("a person's unmarked typing signal on the typing lane reaches the typing listeners too", async () => {
    await deliverTyping(
      JSON.stringify({ tcm: 'x.typing', state: 'start' }),
      BEN,
    );
    expect(typings).toEqual([{ from: BEN, ai: undefined }]);
  });

  it('in a room, inside a device wrapper, as history and in a sibling transcript: acked with no row on any', async () => {
    await anchorRoom();
    await groupBensDevice();
    await linkMyDevice();
    const count = messageCount();
    const legs = [
      await inRoom(fixture('typing-marked')),
      await onDevice(fixture('typing-marked')),
      await asHistory(fixture('typing-marked')),
      await fromSibling(fixture('typing-marked')),
    ];
    expect(messageCount()).toBe(count);
    for (const leg of legs) expect(acksFor(leg.wire)).toHaveLength(1);
    expect(typings).toEqual([]);
  });
});

describe("a linked device's machine list", () => {
  it('top level from this account’s own linked device: replaces that device’s machine list', async () => {
    await linkMyDevice();
    const wire = await deliver(fixture('sibling-machines-sync'), MY_DEVICE);
    expect(
      q(`SELECT agentId, deviceUserId FROM sibling_machine_peers`),
    ).toEqual([{ agentId: AGENT, deviceUserId: MY_DEVICE }]);
    expect(messageCount()).toBe(0);
    expect(acksFor(wire)).toHaveLength(1);
  });

  it('top level from anyone else: acked and applied nowhere', async () => {
    const wire = await deliver(fixture('sibling-machines-sync'), STRANGER);
    expect(q(`SELECT agentId FROM sibling_machine_peers`)).toEqual([]);
    expect(messageCount()).toBe(0);
    expect(acksFor(wire)).toHaveLength(1);
  });

  it('wrapped in a room, a device wrapper, history or a sibling transcript: acked with no row, applied nowhere', async () => {
    await anchorRoom();
    await groupBensDevice();
    await linkMyDevice();
    const count = messageCount();
    const legs = [
      await inRoom(fixture('sibling-machines-sync')),
      await onDevice(fixture('sibling-machines-sync')),
      await asHistory(fixture('sibling-machines-sync')),
      await fromSibling(fixture('sibling-machines-sync')),
    ];
    expect(messageCount()).toBe(count);
    for (const leg of legs) expect(acksFor(leg.wire)).toHaveLength(1);
    expect(q(`SELECT agentId FROM sibling_machine_peers`)).toEqual([]);
  });
});

describe('a signed device notice', () => {
  it('top level with a signature nobody here can verify: acked, applies nothing, no row', async () => {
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
    });
    expect(parseEnvelope(notice)?.tcm).toBe('x.acct.notice');
    const wire = await deliver(notice, STRANGER);
    expect(messageCount()).toBe(0);
    expect(acksFor(wire)).toHaveLength(1);
  });
});

describe('a profile card carrying work metadata', () => {
  it('top level: the card applies, and its work metadata is ignored', async () => {
    const { wire } = await topLevel(fixture('profile-with-work'));
    expect(q(`SELECT displayName FROM chats WHERE peerId = ?`, AGENT)).toEqual([
      { displayName: 'Example Agent' },
    ]);
    expect(aiTables()).toEqual(NO_AI_ROWS);
    expect(q(`SELECT peerId FROM ai_agent_state WHERE peerId = ?`, AGENT)).toEqual([]);
    expect(messageCount()).toBe(0);
    expect(acksFor(wire)).toHaveLength(1);
  });
});

describe('a notification-preference acknowledgement card', () => {
  const PREF = pad('01PREF');

  it('top level, matching a pending request: the stored preference is not touched', async () => {
    await db.upsertChat(AGENT);
    // A pending request as an earlier build stored it; nothing in this build
    // writes the table.
    q(
      `INSERT INTO ai_notify_preferences
         (peerId, effectiveRoutine, pendingQ, requestedRoutine, requestedAt)
       VALUES (?, 'all', ?, 'quiet', 1)`,
      AGENT,
      PREF,
    );
    const before = q(
      `SELECT * FROM ai_notify_preferences WHERE peerId = ?`,
      AGENT,
    );
    expect(before).toEqual([
      expect.objectContaining({ effectiveRoutine: 'all', pendingQ: PREF }),
    ]);
    const { wire } = await topLevel(fixture('profile-notify-ack'));
    expect(
      q(`SELECT * FROM ai_notify_preferences WHERE peerId = ?`, AGENT),
    ).toEqual(before);
    expect(acksFor(wire)).toHaveLength(1);
  });

  it('top level, to a peer with no card yet: version 0 applies an empty name and about line', async () => {
    await topLevel(fixture('profile-notify-ack'));
    expect(
      q(
        `SELECT displayName, about, profileVersion FROM chats WHERE peerId = ?`,
        AGENT,
      ),
    ).toEqual([{ displayName: '', about: '', profileVersion: 0 }]);
    expect(aiTables()).toEqual(NO_AI_ROWS);
  });

  it('top level, to a peer with a newer card: the card changes nothing', async () => {
    await topLevel(fixture('profile-with-work'));
    await topLevel(fixture('profile-notify-ack'));
    expect(q(`SELECT displayName FROM chats WHERE peerId = ?`, AGENT)).toEqual([
      { displayName: 'Example Agent' },
    ]);
  });
});

// --- rooms ---------------------------------------------------------------------

describe("a room's agent labels", () => {
  const classOf = (member: string): unknown[] =>
    q(
      `SELECT class FROM group_members WHERE groupId = ? AND memberId = ?`,
      ROOM,
      member,
    ).map(r => r.class);

  it('a new room carrying classes: the agent is stored as an agent member', async () => {
    const wire = await deliver(fixture('room-new-with-classes'), ANA);
    expect(classOf(AGENT)).toContain('integration');
    expect(classOf(ANA)).not.toContain('integration');
    expect(previewOf(ROOM)).toBe('New group');
    expect(acksFor(wire)).toHaveLength(1);
  });

  it("the owner adding a member as an agent: the member's class is stored", async () => {
    await deliver(gNew([ANA, ME]), ANA);
    await deliver(fixture('room-roster-classed'), ANA);
    expect(classOf(AGENT)).toContain('integration');
    expect(previewOf(ROOM)).toBe('Members changed');
  });
});

describe("a member's room sharing announcement", () => {
  beforeEach(async () => {
    await deliver(fixture('room-new-with-classes'), ANA);
  });

  for (const id of ['room-sharing-share', 'room-sharing-hold']) {
    it(`${id}, from a member about an agent of the room: acked with no row; the chat line and unread count are untouched`, async () => {
      const before = previewOf(ROOM);
      const wire = await deliver(fixture(id), ANA);
      expect(rowOf(ROOM, wire)).toBeUndefined();
      expect(previewOf(ROOM)).toBe(before);
      expect(await unreadOf(ROOM)).toBe(0);
      expect(acksFor(wire)).toHaveLength(1);
    });
  }

  it('about an account the room does not hold as an agent: acked with no row', async () => {
    const aboutMe = JSON.stringify({
      ...(JSON.parse(fixture('room-sharing-share')) as Record<string, unknown>),
      a: ME,
    });
    const wire = await deliver(aboutMe, ANA);
    expect(rowOf(ROOM, wire)).toBeUndefined();
    expect(acksFor(wire)).toHaveLength(1);
  });

  it('from someone outside the room: acked with no row', async () => {
    const wire = await deliver(fixture('room-sharing-share'), STRANGER);
    expect(rowOf(ROOM, wire)).toBeUndefined();
    expect(acksFor(wire)).toHaveLength(1);
  });
});

describe('marked wrappers', () => {
  it('a room message whose wrapper is marked: a marked row', async () => {
    await anchorRoom();
    const wire = await deliver(fixture('room-message-marked'), AGENT);
    expect(rowOf(ROOM, `${AGENT}.${pad('01MSG1')}`)).toMatchObject({
      body: 'Here is the summary you asked for.',
      ai: 1,
      authorId: AGENT,
    });
    expect(acksFor(wire)).toHaveLength(1);
  });

  it('a device message whose wrapper is marked: a marked row in the contact’s thread', async () => {
    await groupBensDevice();
    const wire = await deliver(fixture('device-message-marked'), BEN_DEVICE);
    expect(rowOf(BEN, pad('01MSG2'))).toMatchObject({
      body: 'Forwarded words.',
      ai: 1,
    });
    expect(acksFor(wire)).toHaveLength(1);
  });
});

// --- calls ---------------------------------------------------------------------

describe('calls from an account this phone holds a record of as an agent', () => {
  const recordAs: Record<string, () => Promise<void>> = {
    'a machine this phone recorded': async () => {
      recordMachine(AGENT, 1);
    },
    "a machine on this account's linked device": async () => {
      await linkMyDevice();
      await db.replaceSiblingMachinePeers(MY_DEVICE, [AGENT], 1);
    },
    'an agent the user agreed to share with': async () => {
      await db.setAgentConsent(AGENT, 'consented', 1);
    },
  };

  for (const [source, record] of Object.entries(recordAs)) {
    it(`${source}: a call offer is declined without ringing — not_call, acked, no envelope, no row`, async () => {
      await record();
      await messaging.refreshRecognisedAgents();
      const { wire } = await topLevel(fixture('call-offer'));
      expect(envelopes).toEqual([]);
      expect(verdicts.filter(v => v.from === AGENT)).toEqual([
        { from: AGENT, verdict: 'not_call' },
      ]);
      expect(messageCount()).toBe(0);
      expect(acksFor(wire)).toHaveLength(1);
    });

    it(`${source}: a group call invitation is declined without ringing — not_call, acked, no envelope, no row`, async () => {
      await record();
      await messaging.refreshRecognisedAgents();
      const { wire } = await topLevel(fixture('group-call-invite'));
      expect(envelopes).toEqual([]);
      expect(verdicts.filter(v => v.from === AGENT)).toEqual([
        { from: AGENT, verdict: 'not_call' },
      ]);
      expect(messageCount()).toBe(0);
      expect(acksFor(wire)).toHaveLength(1);
    });
  }

  it('from an account with no such record: a call offer and an invitation both reach the call controller', async () => {
    await topLevel(fixture('call-offer'));
    await topLevel(fixture('group-call-invite'));
    expect(envelopes).toEqual([
      { from: AGENT, tcm: 'call.offer' },
      { from: AGENT, tcm: 'call.ginvite' },
    ]);
    expect(verdicts.filter(v => v.from === AGENT)).toEqual([]);
  });
});

// --- across every fixture ---------------------------------------------------

describe('every control signal an older agent sends, on every lane', () => {
  const CONTROL = FRAMES.filter(f => f.kind.startsWith('x.')).map(f => f.id);

  it('the control fixtures are the approval, stream, typing and machine-list kinds', () => {
    expect(CONTROL).toEqual([
      'approval-request-command',
      'approval-request-file',
      'approval-request-malformed',
      'approval-answer',
      'stream-edit',
      'typing-marked',
      'sibling-machines-sync',
    ]);
  });

  it.each(CONTROL)(
    '%s wrapped in a room message or a device leg leaves no row and is acked',
    async id => {
      await anchorRoom();
      await groupBensDevice();
      const count = messageCount();
      const room = await inRoom(fixture(id));
      const device = await onDevice(fixture(id));
      expect(messageCount()).toBe(count);
      expect(acksFor(room.wire)).toHaveLength(1);
      expect(acksFor(device.wire)).toHaveLength(1);
    },
  );

  it('no fixture, on any lane, writes the approval, work, agent-state or notification-preference tables', async () => {
    await anchorRoom();
    await groupBensDevice();
    await linkMyDevice();
    for (const f of FRAMES) {
      await topLevel(f.body);
      await deliverTyping(f.body, AGENT);
      if (f.kind.startsWith('grp.')) continue; // a room frame never rides inside another
      await inRoom(f.body);
      if (f.kind !== 'dev.msg') await onDevice(f.body);
      await asHistory(f.body);
      await fromSibling(f.body);
    }
    expect(aiTables()).toEqual(NO_AI_ROWS);
  });

  it('no fixture reads or previews as raw JSON or as the update-needed line', () => {
    for (const f of FRAMES) {
      for (const shown of [displayText(f.body), previewFor(f.body)]) {
        expect(shown.startsWith('{')).toBe(false);
        expect(shown).not.toBe(UNSUPPORTED_TEXT);
      }
    }
    expect(displayText(fixture('agent-text-oversized'))).toBe(RETIRED_TEXT);
  });
});

// --- what the store already holds ----------------------------------------------

describe('rows an earlier build stored', () => {
  it('an agent text row reads and previews as its words', () => {
    expect(displayText(fixture('agent-text'))).toBe(
      'The tests pass on the main branch.',
    );
    expect(previewFor(fixture('agent-text'))).toBe(
      'The tests pass on the main branch.',
    );
  });

  it('a sharing row reads as a sentence naming the member and the agent, and previews as a fixed line', () => {
    const envelope = parseEnvelope(fixture('room-sharing-share'))!;
    const names: Record<string, string> = {
      [ANA]: 'Ana',
      [AGENT]: 'Example Agent',
    };
    expect(
      roomEventSentence({
        envelope,
        out: false,
        authorId: ANA,
        ownerId: ANA,
        selfId: ME,
        nameFor: id => names[id] ?? id,
      }),
    ).toBe('Ana shared with Example Agent.');
    const hold = parseEnvelope(fixture('room-sharing-hold'))!;
    expect(
      roomEventSentence({
        envelope: hold,
        out: false,
        authorId: ANA,
        ownerId: ANA,
        selfId: ME,
        nameFor: id => names[id] ?? id,
      }),
    ).toBe('Ana stopped sharing with Example Agent.');
    expect(previewFor(fixture('room-sharing-share'))).toBe('Sharing changed');
  });

  it('an invisible control row renders nothing and previews as nothing', () => {
    for (const id of [
      'approval-request-command',
      'approval-answer',
      'stream-edit',
      'typing-marked',
      'sibling-machines-sync',
    ]) {
      expect(isCarrierEnvelope(fixture(id))).toBe(true);
      expect(displayText(fixture(id))).toBe('');
      expect(previewFor(fixture(id))).toBe('');
    }
  });
});

// --- unknown fields are stripped, and marked text reads as its words -----------

describe('parser tolerance these frames depend on', () => {
  const ULID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
  const MSG = '{"tcm":"msg","text":"the build is green","ai":true}';

  it('a known kind carrying an unknown field parses, and the field is stripped', () => {
    const reply = parseEnvelope(
      JSON.stringify({
        tcm: 'reply',
        ref: ULID,
        ofs: false,
        text: 'yes',
        zz: 'stowaway',
      }),
    );
    expect(reply?.tcm).toBe('reply');
    expect(reply).not.toHaveProperty('zz');
  });

  it('marked text parses with its marker, and its words are the display text and the preview', () => {
    const env = parseEnvelope(MSG);
    expect(env?.tcm).toBe('msg');
    expect(aiOriginOf(env)).toBe(true);
    expect(displayText(MSG)).toBe('the build is green');
    expect(previewFor(MSG)).toBe('the build is green');
    expect(isCarrierEnvelope(MSG)).toBe(false);
  });

  it('marked text parses unmarked too, and a malformed marker costs the marker, never the words', () => {
    const unmarked = parseEnvelope('{"tcm":"msg","text":"plain"}');
    expect(unmarked?.tcm).toBe('msg');
    expect(aiOriginOf(unmarked)).toBe(false);
    const malformed = parseEnvelope(
      '{"tcm":"msg","text":"still here","ai":"yes"}',
    );
    expect(malformed?.tcm).toBe('msg');
    expect(aiOriginOf(malformed)).toBe(false);
    expect(displayText('{"tcm":"msg","text":"still here","ai":"yes"}')).toBe(
      'still here',
    );
  });

  it('marked text inside a room wrapper reads and previews as its words', () => {
    const wrapped = JSON.stringify({
      tcm: 'grp.msg',
      g: ULID,
      m: ULID,
      rd: 'AAAAAAAAAAA',
      sq: 1,
      b: MSG,
    });
    expect(displayText(wrapped)).toBe('the build is green');
    expect(previewFor(wrapped)).toBe('the build is green');
  });
});
