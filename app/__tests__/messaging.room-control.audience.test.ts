/**
 * WHO HEARS A ROOM'S CONTROL MESSAGES — exact recipients, in a room that
 * mixes people with AI agents.
 *
 * New words never go to an AI agent: room content and typing reach people
 * only. A room's CONTROL messages are the exception, and deliberately so,
 * because phones and machines on earlier builds act on them:
 *
 *  - a roster change (someone added, someone removed), the room's timer, the
 *    room's deletion and the announcement that history was shared reach EVERY
 *    member, agents included — a removed agent still learns it was removed,
 *    and an agent still learns the room it sits in was deleted;
 *  - the shared history's own entries — the words people wrote — reach the
 *    one newcomer they were shared with, and nobody else;
 *  - a signed notice about this account's own devices reaches every device of
 *    every one-to-one contact that is not blocked, agents included, and never
 *    a room.
 *
 * The room below holds two people besides this phone and one agent from each
 * record this app knows agents by: a machine this phone recorded, the
 * owner's roster class, a member whose own message here carried the AI
 * marker, a machine on a linked device's list, and a live sharing grant. Each
 * test reads the exact set of legs one action produced, so a control that
 * started leaving agents out — or a transcript entry sent to the whole room —
 * fails here by name.
 *
 * Against the real engine: the mocked op-sqlite connection is rebound to
 * Node's real SQLite (the harness of messaging.groups.send.test.ts), and the
 * room is written straight into the store so that no picker or creation check
 * decides who is in it.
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

import {
  applyGroupDel,
  applyGroupNew,
  applyRosterWrite,
  applySettingsWrite,
  ownerOnlyPolicy,
  unconditionalPolicy,
} from '@tacendum/shared/group-fold';
import * as db from '../src/db';
import type { PeerRosterNotice } from '../src/linking';
import { messaging } from '../src/messaging';
import { session } from '../src/session';

// The fan-outs below commit their legs at compose time; nothing here waits
// on the paced drain. This ceiling is only the backstop against a hang on a
// loaded machine.
jest.setTimeout(60_000);

// --- the real engine, bound under the recorded mock -------------------------

type Row = Record<string, unknown>;
interface Engine {
  prepare(sql: string): { all(...args: unknown[]): Row[] };
  close(): void;
}
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (p: string) => Engine;
};
const nodeCrypto = require('crypto') as {
  randomFillSync: (buf: Uint8Array) => Uint8Array;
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

// --- ids --------------------------------------------------------------------

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('ME');
const ANA = pad('ANA');
const BEN = pad('BEN');
const BEN_TABLET = pad('BENTAB');
const CARA = pad('CARA');
const EVE = pad('EVE');
/** A machine this phone recorded. */
const MACHINE = pad('MACH1NE');
/** A member the owner's roster classes as an agent. */
const CLASSED = pad('C1ASSED');
/** A member whose own message in this room carried the AI marker. */
const MARKED = pad('MARKED');
/** A machine on this account's linked device's list. */
const LISTED = pad('T4BMACH1NE');
/** An agent this user granted sharing to and has not withdrawn. */
const GRANTED = pad('GRANTED');
/** This account's other, linked device. */
const MY_TABLET = pad('MYTAB');
const ROOM = pad('7R00M');

const PEOPLE = [ANA, BEN];
const AGENTS = [MACHINE, CLASSED, MARKED, LISTED, GRANTED];
const sorted = (ids: readonly string[]): string[] => [...ids].sort();

async function flush(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

/**
 * The room, as its owner (this phone) holds it: anchor, roster and presence,
 * written through the same pure apply the receive path uses — with the
 * owner's class on one member — then one agent known from each record.
 */
async function seedMixedRoom(): Promise<void> {
  const seq = await db.reserveGroupSeq(ROOM, 'writer');
  const store = await db.loadGroupStore(ROOM);
  store.anchorName = 'Kitchen';
  applyGroupNew(
    store,
    ME,
    {
      writerId: ME,
      members: [ME, ...PEOPLE, ...AGENTS],
      seq,
      integrations: [CLASSED],
    },
    ownerOnlyPolicy,
  );
  await store.persist();

  const at = 1_000;
  q('INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, ?)', MACHINE, at);
  q(
    'INSERT INTO sibling_machine_peers (agentId, deviceUserId, updatedAt) VALUES (?, ?, ?)',
    LISTED,
    MY_TABLET,
    at,
  );
  q(
    "INSERT INTO agent_consent (peerId, state, decidedAt) VALUES (?, 'consented', ?)",
    GRANTED,
    at,
  );
  await db.insertMessage({
    msgId: `${MARKED}.${pad('A1M')}`,
    peerId: ROOM,
    direction: 'in',
    body: 'from the agent',
    ts: at,
    status: 'received',
    authorId: MARKED,
    ai: 1,
  });
  // What the people in the room said, for the history tests.
  for (const [i, author] of [ANA, BEN, ANA].entries()) {
    await db.insertMessage({
      msgId: `${author}.${pad(`W0RD${i}`)}`,
      peerId: ROOM,
      direction: 'in',
      body: `private words ${i}`,
      ts: at + 10 + i,
      status: 'received',
      authorId: author,
    });
  }
  // The three records this phone recognises agents by, read the way a
  // running session reads them.
  await messaging.refreshRecognisedAgents();
}

/** The members a leg of this one fan-out went to, read from the durable
 * outbox by the fan-out's own row. */
function legsOf(localMsgId: string | null | undefined): string[] {
  expect(localMsgId).toEqual(expect.any(String));
  return sorted(
    q(`SELECT peerId FROM outbox WHERE localMsgId = ?`, localMsgId).map(
      r => r.peerId as string,
    ),
  );
}

/** Every durable `grp.hist` leg, with the envelope its fan-out row carries:
 * the announcement (no entry) parents to the room's own row, each transcript
 * entry to a row of its own. */
function historyLegs(): { to: string; entry: boolean }[] {
  return q(
    `SELECT o.peerId AS peerId, m.body AS body
     FROM outbox o JOIN messages m ON m.msgId = o.localMsgId
     WHERE m.body LIKE '{"tcm":"grp.hist"%'`,
  ).map(r => {
    const env = JSON.parse(String(r.body)) as Row;
    return { to: r.peerId as string, entry: env.e !== undefined };
  });
}

/** Every plaintext the ratchet was asked to encrypt, with its addressee. */
function composed(): { to: string; text: string; env: Row | null }[] {
  return crypto.encryptText.mock.calls.map(call => {
    const [, to, text] = call as [string, string, string];
    let env: Row | null = null;
    try {
      env = JSON.parse(text) as Row;
    } catch {
      env = null;
    }
    return { to, text, env };
  });
}

async function ownerRosterWrite(memberId: string, state: 'in' | 'out') {
  const seq = await db.reserveGroupSeq(ROOM, 'writer');
  return messaging.fanOutMembership(
    ROOM,
    { tcm: 'grp.roster', g: ROOM, m: memberId, s: state, n: seq },
    {
      apply: async () => {
        const store = await db.loadGroupStore(ROOM);
        const applied = applyRosterWrite(
          store,
          ME,
          { writerId: ME, memberId, seq, state },
          ownerOnlyPolicy,
        );
        await store.persist();
        return applied.outcome === 'applied';
      },
    },
  );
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
  crypto.randomBytes.mockImplementation(async (count: number) =>
    nodeCrypto.randomFillSync(new Uint8Array(count)),
  );
  ws.calls.send.mockClear();
  ws.state.open = true;
  session.setMode('real');
  db.setWorkspace('real');
  bindRealEngine();
  crypto.__keychain.set('authToken', 'token-1');
  await db.initDb();
  await messaging.start(ME);
  await flush();
  await seedMixedRoom();
  crypto.encryptText.mockClear();
  ws.calls.send.mockClear();
});

afterEach(async () => {
  messaging.stop();
  await db.close();
  engine.close();
  session.setMode('real');
  db.setWorkspace('real');
});

// ---------------------------------------------------------------------------

describe('the room under test', () => {
  test('every agent in it is known as one, from its own record, and new words reach the people only', async () => {
    // Without this, "agents receive the control" below could pass simply
    // because this phone did not know who the agents were.
    expect(messaging.recognisedAgentSource(MACHINE)).toBe('machine');
    expect(messaging.recognisedAgentSource(LISTED)).toBe('sibling');
    expect(messaging.recognisedAgentSource(GRANTED)).toBe('grant');
    expect(sorted([...(await messaging.roomAgentIdsFor(ROOM))])).toEqual(
      sorted(AGENTS),
    );

    // The contrast the controls below are measured against: a message is
    // new words, and it reaches the two people and no agent.
    await messaging.fanOut(ROOM, 'hello everyone');
    expect(sorted(composed().map(c => c.to))).toEqual(sorted(PEOPLE));
  });
});

describe('room control messages reach every member, agents included', () => {
  test('adding a person: every member hears it, and the newcomer gets the room itself', async () => {
    const result = await ownerRosterWrite(CARA, 'in');

    expect(legsOf(result?.localMsgId)).toEqual(sorted([...PEOPLE, ...AGENTS, CARA]));
    // The newcomer has never seen this room, so their leg carries it whole;
    // everyone else's carries the roster change.
    const byTo = new Map(composed().map(c => [c.to, c.env?.tcm]));
    expect(byTo.get(CARA)).toBe('grp.new');
    for (const id of [...PEOPLE, ...AGENTS]) expect(byTo.get(id)).toBe('grp.roster');
  });

  test('removing a person: every member hears it, the removed person included', async () => {
    const result = await ownerRosterWrite(BEN, 'out');

    expect(legsOf(result?.localMsgId)).toEqual(sorted([...PEOPLE, ...AGENTS]));
  });

  test('removing an agent: the agent learns it was removed, and so does every other member', async () => {
    const result = await ownerRosterWrite(MACHINE, 'out');

    expect(legsOf(result?.localMsgId)).toEqual(sorted([...PEOPLE, ...AGENTS]));
    expect(composed().find(c => c.to === MACHINE)?.env).toMatchObject({
      tcm: 'grp.roster',
      m: MACHINE,
      s: 'out',
    });
  });

  test("the room's timer: every member hears it", async () => {
    const seq = await db.reserveGroupSeq(ROOM, 'writer');
    const result = await messaging.fanOutMembership(
      ROOM,
      { tcm: 'grp.set', g: ROOM, s: 3600, n: seq },
      {
        apply: async () => {
          const store = await db.loadGroupStore(ROOM);
          const applied = applySettingsWrite(
            store,
            { writerId: ME, seq, disappearSec: 3600 },
            unconditionalPolicy,
          );
          await store.persist();
          return applied === 'applied';
        },
      },
    );

    expect(legsOf(result?.localMsgId)).toEqual(sorted([...PEOPLE, ...AGENTS]));
  });

  test("the room's deletion: every member hears it", async () => {
    const seq = await db.reserveGroupSeq(ROOM, 'writer');
    const result = await messaging.fanOutMembership(
      ROOM,
      { tcm: 'grp.del', g: ROOM, n: seq },
      {
        apply: async () => {
          const store = await db.loadGroupStore(ROOM);
          if (applyGroupDel(store, { writerId: ME, seq }) !== 'purged') return false;
          await store.persist();
          return true;
        },
      },
    );

    expect(legsOf(result?.localMsgId)).toEqual(sorted([...PEOPLE, ...AGENTS]));
    expect(composed().every(c => c.env?.tcm === 'grp.del')).toBe(true);
  });
});

describe('sharing history: the room is told, the words go to the newcomer alone', () => {
  async function shareWithCara(): Promise<{ shared: number; announced: boolean }> {
    await ownerRosterWrite(CARA, 'in');
    crypto.encryptText.mockClear();
    return messaging.shareHistory(ROOM, CARA, 50);
  }

  test('the announcement reaches every member, agents included', async () => {
    const result = await shareWithCara();
    expect(result.announced).toBe(true);

    const announcement = historyLegs().filter(leg => !leg.entry);
    expect(sorted(announcement.map(leg => leg.to))).toEqual(
      sorted([...PEOPLE, ...AGENTS, CARA]),
    );
    // It names whom the history went to, and carries none of it.
    const told = composed().filter(c => c.env?.tcm === 'grp.hist' && c.env.e === undefined);
    expect(told.every(c => c.env?.to === CARA)).toBe(true);
  });

  test('every transcript entry reaches the newcomer and nobody else', async () => {
    const result = await shareWithCara();

    // Something really moved — at least the three things the people said —
    // so "nobody else" is a claim about real entries.
    const entries = historyLegs().filter(leg => leg.entry);
    expect(result.shared).toBeGreaterThanOrEqual(3);
    expect(entries).toHaveLength(result.shared);
    expect(new Set(entries.map(leg => leg.to))).toEqual(new Set([CARA]));
    // And no leg to anyone, in any envelope, carried anybody's words except
    // the newcomer's.
    for (const i of [0, 1, 2]) {
      expect(composed().filter(c => c.text.includes(`private words ${i}`)).map(c => c.to)).toEqual([
        CARA,
      ]);
    }
    const words = composed().filter(c => /private words|from the agent/.test(c.text));
    expect(new Set(words.map(c => c.to))).toEqual(new Set([CARA]));
  });

  test('history is never shared with an agent, and nothing is composed for one', async () => {
    for (const agent of AGENTS) {
      crypto.encryptText.mockClear();
      await expect(messaging.shareHistory(ROOM, agent, 50)).rejects.toThrow(
        'history is not shared with an AI agent',
      );
      expect(composed()).toEqual([]);
    }
  });
});

describe('a signed notice about this account’s own devices', () => {
  const notice: PeerRosterNotice = {
    op: 'revoke',
    tuple: {
      groupId: pad('ACCTGR0VP'),
      offererUserId: ME,
      acceptorUserId: MY_TABLET,
      subjectIdentityPubKey: 'AAAA',
      class: 'phone',
      rosterEpoch: 2,
      offerNonce: 'nonce',
      expiresAt: 5_000_000_000_000,
    },
    signature: 'AAAA',
  };

  test('reaches every device of every contact that is not blocked — an agent contact too — and never a room or a blocked contact', async () => {
    await db.upsertChat(ANA, 'Ana');
    await db.upsertChat(BEN, 'Ben');
    await db.upsertChat(MACHINE, 'Machine');
    await db.upsertChat(EVE, 'Eve');
    // Ben uses two devices; the notice reaches both.
    for (const userId of [BEN, BEN_TABLET]) {
      q(
        `INSERT INTO peer_devices (userId, anchorId, class, state, identityKeyPub, certsJson, updatedAt)
         VALUES (?, ?, 'phone', 'linked', '', '', 1)`,
        userId,
        BEN,
      );
    }
    await messaging.blockPeer(EVE);
    crypto.encryptText.mockClear();

    // The producer messaging subscribes at start (`onPeerRosterNotice`),
    // called exactly as that subscription calls it.
    await (
      messaging as unknown as {
        fanPeerRosterNotice(n: PeerRosterNotice): Promise<void>;
      }
    ).fanPeerRosterNotice(notice);

    const notices = composed().filter(c => c.env?.tcm === 'x.acct.notice');
    expect(sorted(notices.map(c => c.to))).toEqual(
      sorted([ANA, BEN, BEN_TABLET, MACHINE]),
    );
    // The room has a conversation row too, and is not a contact.
    expect(notices.some(c => c.to === ROOM)).toBe(false);
    expect(notices.every(c => c.env?.op === 'revoke' && c.env.sig === 'AAAA')).toBe(true);
  });
});
