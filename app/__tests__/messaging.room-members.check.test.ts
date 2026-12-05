/**
 * WHO MAY JOIN A ROOM, DECIDED WHEN THE CHANGE IS MADE.
 *
 * A picker draws its list once. Between that moment and the tap that creates
 * the room or adds the person, a linked device's machine list, a Disconnect,
 * a sharing record or a message in the room can make that person an account
 * this app treats as an AI agent. An addition sent to phones on earlier
 * builds would then carry an AI agent into the room with no class at all.
 *
 * messaging.checkNewRoomMembers decides it again from records read at the
 * moment of the change, before anything is reserved or applied, and
 * fanOutMembership asks once more immediately before its apply:
 *  - an account any of the three records names (this device's machine
 *    record, a linked device's machine list, a live sharing grant) is
 *    refused, by name;
 *  - in an existing room, so are the room's own agents (the roster class and
 *    the AI-marked authors);
 *  - a record that cannot be read refuses everyone ("unchecked"): a failed
 *    read never passes for "no agents";
 *  - removing someone, leaving and rejoining bring nobody in and are never
 *    stopped by any of this.
 *
 * Against the real engine (the mocked op-sqlite connection is rebound to
 * Node's real SQLite), harness from messaging.stop-sharing.test.ts.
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

import {
  applyGroupNew,
  applyRosterWrite,
  ownerOnlyPolicy,
} from '@tacendum/shared/group-fold';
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
  randomBytes: jest.Mock;
};
const nodeCrypto = require('crypto') as {
  randomFillSync: (buf: Uint8Array) => Uint8Array;
};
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
const PERSON = pad('01PERS0N');
const FRIEND = pad('01FR1END');
const PICKED = pad('01P1CKED');
const SIBLING_DEVICE = pad('01MYPAD');
const ROOM = pad('01R00M');

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

/** A room I own, every member written in by me. `classed` members carry the
 * roster's AI agent class on my slot for them. */
function seedRoom(members: string[], classed: string[] = []): void {
  q(`INSERT INTO groups (groupId, ownerId, name) VALUES (?, ?, 'Room')`, ROOM, ME);
  q(`INSERT INTO chats (peerId, displayName) VALUES (?, 'Room')`, ROOM);
  let seq = 1;
  for (const memberId of [ME, ...members]) {
    q(
      `INSERT INTO group_members (groupId, memberId, writerId, seq, state, updatedAt, class)
       VALUES (?, ?, ?, ?, 'in', 1, ?)`,
      ROOM,
      memberId,
      ME,
      seq++,
      classed.includes(memberId) ? 'integration' : null,
    );
  }
  q(
    `INSERT INTO group_counters (groupId, scope, seq) VALUES (?, 'writer', ?)`,
    ROOM,
    seq,
  );
}

/** The three records that make an account an AI agent on this device. */
const RECORDS: Array<[string, (id: string) => void]> = [
  [
    'this device’s machine record',
    id => {
      q(`INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, 1)`, id);
    },
  ],
  [
    'a linked device’s machine list',
    id => {
      q(
        `INSERT INTO sibling_machine_peers (agentId, deviceUserId, updatedAt) VALUES (?, ?, 1)`,
        id,
        SIBLING_DEVICE,
      );
    },
  ],
  [
    'a live sharing grant',
    id => {
      q(
        `INSERT INTO agent_consent (peerId, state, decidedAt) VALUES (?, 'consented', 1)`,
        id,
      );
    },
  ],
];

beforeEach(async () => {
  messaging.stop();
  await db.close();
  crypto.__keychain.clear();
  sqlite.__sqlite.reset();
  crypto.encryptText
    .mockReset()
    .mockResolvedValue({ msgType: 'ciphertext', payload: 'AAAA' });
  crypto.hasSession.mockReset().mockResolvedValue(true);
  // Real randomness for the wire ids, so two legs never share one.
  crypto.randomBytes.mockImplementation(async (count: number) =>
    nodeCrypto.randomFillSync(new Uint8Array(count)),
  );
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
  for (const id of [PERSON, FRIEND, PICKED]) await db.upsertChat(id);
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

/** What a refusal carried, or null when the check let everyone in. */
async function verdict(
  groupId: string | null,
  ids: string[],
): Promise<{ name: string; reason: string; agentIds: readonly string[] } | null> {
  try {
    await messaging.checkNewRoomMembers(groupId, ids);
    return null;
  } catch (err) {
    const e = err as { name: string; reason: string; agentIds: readonly string[] };
    return { name: e.name, reason: e.reason, agentIds: e.agentIds };
  }
}

/** The members of a NEW room sent through the membership fan-out, with the
 * apply createRoom runs (anchor, roster and presence through the receiver's
 * own apply path). */
async function createThroughFanOut(groupId: string, members: string[]) {
  const roster = [ME, ...members];
  const seq = await db.reserveGroupSeq(groupId, 'writer');
  return messaging.fanOutMembership(
    groupId,
    { tcm: 'grp.new', g: groupId, nm: 'New room', ms: roster, n: seq },
    {
      apply: async () => {
        const store = await db.loadGroupStore(groupId);
        store.anchorName = 'New room';
        applyGroupNew(
          store,
          ME,
          { writerId: ME, members: roster, seq },
          ownerOnlyPolicy,
        );
        await store.persist();
        return true;
      },
    },
  );
}

/** An owner's roster write through the membership fan-out, with the apply
 * GroupProfile's writeRoster runs. */
async function rosterWrite(memberId: string, state: 'in' | 'out') {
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

/** How many room envelopes were sealed for one account, and one member’s roster slots. */
const sealedFor = (id: string): number =>
  (crypto.encryptText.mock.calls as Array<[string, string, string]>).filter(
    ([, to, plaintext]) => to === id && plaintext.startsWith('{"tcm":"grp.'),
  ).length;
const slotsOf = (groupId: string, id: string): Row[] =>
  q(
    `SELECT state FROM group_members WHERE groupId = ? AND memberId = ?`,
    groupId,
    id,
  );

describe('a new room', () => {
  it('lets people in', async () => {
    await startMessaging();
    expect(await verdict(null, [PERSON, FRIEND])).toBeNull();
  });

  it('never checks this user', async () => {
    q(`INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, 1)`, ME);
    await startMessaging();
    expect(await verdict(null, [ME, PERSON])).toBeNull();
  });

  it.each(RECORDS)(
    'refuses someone picked as a person and recorded since as an AI agent (%s)',
    async (_label, record) => {
      await startMessaging();
      // Picked while still a person; the record lands before the tap.
      record(PICKED);
      expect(await verdict(null, [PERSON, PICKED])).toEqual({
        name: 'RoomMemberRefusedError',
        reason: 'ai_agent',
        agentIds: [PICKED],
      });
    },
  );

  it('refuses everyone when the records cannot be read, and an unreadable store never passes for "no agents"', async () => {
    await startMessaging();
    jest
      .spyOn(db, 'listRecognisedAgents')
      .mockRejectedValueOnce(new Error('database is busy'));
    expect(await verdict(null, [PERSON])).toEqual({
      name: 'RoomMemberRefusedError',
      reason: 'unchecked',
      agentIds: [],
    });
  });

  it('a room whose member became an AI agent after the picker is never created: no anchor, no roster, nothing sealed', async () => {
    await startMessaging();
    q(`INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, 1)`, PICKED);
    const NEW_ROOM = pad('01NEWR00M');
    await expect(createThroughFanOut(NEW_ROOM, [PERSON, PICKED])).rejects.toMatchObject({
      name: 'RoomMemberRefusedError',
      agentIds: [PICKED],
    });
    expect(q(`SELECT groupId FROM groups WHERE groupId = ?`, NEW_ROOM)).toEqual([]);
    expect(q(`SELECT memberId FROM group_members WHERE groupId = ?`, NEW_ROOM)).toEqual([]);
    expect(q(`SELECT msgId FROM messages WHERE peerId = ?`, NEW_ROOM)).toEqual([]);
    expect(sealedFor(PERSON)).toBe(0);
    expect(sealedFor(PICKED)).toBe(0);
  });

  it('a room of people is still created and reaches every one of them', async () => {
    await startMessaging();
    const NEW_ROOM = pad('01NEWR00M');
    const result = await createThroughFanOut(NEW_ROOM, [PERSON, FRIEND]);
    expect(result).not.toBeNull();
    expect(q(`SELECT ownerId FROM groups WHERE groupId = ?`, NEW_ROOM)).toEqual([
      { ownerId: ME },
    ]);
    expect(sealedFor(PERSON)).toBe(1);
    expect(sealedFor(FRIEND)).toBe(1);
  });
});

describe('adding to an existing room', () => {
  it('lets a person in', async () => {
    seedRoom([PERSON]);
    await startMessaging();
    expect(await verdict(ROOM, [FRIEND])).toBeNull();
  });

  it.each(RECORDS)(
    'refuses someone picked as a person and recorded since as an AI agent (%s)',
    async (_label, record) => {
      seedRoom([PERSON]);
      await startMessaging();
      record(PICKED);
      expect(await verdict(ROOM, [PICKED])).toEqual({
        name: 'RoomMemberRefusedError',
        reason: 'ai_agent',
        agentIds: [PICKED],
      });
    },
  );

  it('refuses an agent the room’s roster classes as one, and no other record names', async () => {
    seedRoom([PERSON, PICKED], [PICKED]);
    await startMessaging();
    expect(await verdict(ROOM, [PICKED])).toMatchObject({
      reason: 'ai_agent',
      agentIds: [PICKED],
    });
  });

  it('refuses an agent known here only from the AI marker on its messages in the room', async () => {
    seedRoom([PERSON]);
    q(
      `INSERT INTO messages (msgId, peerId, direction, body, ts, status, authorId, ai)
       VALUES (?, ?, 'in', 'hello', 5, 'received', ?, 1)`,
      `${PICKED}.01MSG`,
      ROOM,
      PICKED,
    );
    await startMessaging();
    expect(await verdict(ROOM, [PICKED])).toMatchObject({
      reason: 'ai_agent',
      agentIds: [PICKED],
    });
  });

  it.each([
    ['the room', 'getGroup'],
    ['its roster', 'listGroupMemberSlots'],
    ['the AI marker', 'listRoomAgentAuthorIds'],
    ['the machine records', 'listMachinePeers'],
    ['the agent records', 'listRecognisedAgents'],
  ] as const)(
    'refuses everyone when %s cannot be read, even an agent known only from the roster class or the marker',
    async (_label, read) => {
      seedRoom([PERSON, PICKED], [PICKED]);
      q(
        `INSERT INTO messages (msgId, peerId, direction, body, ts, status, authorId, ai)
         VALUES (?, ?, 'in', 'hello', 5, 'received', ?, 1)`,
        `${FRIEND}.01MSG`,
        ROOM,
        FRIEND,
      );
      await startMessaging();
      jest
        .spyOn(db, read)
        .mockRejectedValue(new Error('database is busy'));
      for (const id of [PICKED, FRIEND, PERSON]) {
        expect(await verdict(ROOM, [id])).toEqual({
          name: 'RoomMemberRefusedError',
          reason: 'unchecked',
          agentIds: [],
        });
      }
    },
  );

  it('an Add of someone recorded as an AI agent since the picker writes no slot, applies nothing and seals nothing', async () => {
    seedRoom([PERSON]);
    await startMessaging();
    q(`INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, 1)`, PICKED);
    await expect(rosterWrite(PICKED, 'in')).rejects.toMatchObject({
      name: 'RoomMemberRefusedError',
      agentIds: [PICKED],
    });
    expect(slotsOf(ROOM, PICKED)).toEqual([]);
    expect(sealedFor(PERSON)).toBe(0);
    expect(sealedFor(PICKED)).toBe(0);
    expect(q(`SELECT msgId FROM messages WHERE peerId = ?`, ROOM)).toEqual([]);
  });

  it('an Add of a person still goes to the room and to them', async () => {
    seedRoom([PERSON]);
    await startMessaging();
    const result = await rosterWrite(FRIEND, 'in');
    expect(result).not.toBeNull();
    expect(slotsOf(ROOM, FRIEND)).toEqual([{ state: 'in' }]);
    expect(sealedFor(PERSON)).toBe(1);
    expect(sealedFor(FRIEND)).toBe(1);
  });

  it('removing an AI agent and leaving keep working even when no record can be read', async () => {
    seedRoom([PERSON, PICKED], [PICKED]);
    q(`INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, 1)`, PICKED);
    await startMessaging();
    jest
      .spyOn(db, 'listRecognisedAgents')
      .mockRejectedValue(new Error('database is busy'));
    jest
      .spyOn(db, 'listRoomAgentAuthorIds')
      .mockRejectedValue(new Error('database is busy'));

    expect(await rosterWrite(PICKED, 'out')).not.toBeNull();
    expect(slotsOf(ROOM, PICKED)).toContainEqual({ state: 'out' });

    expect(await rosterWrite(ME, 'out')).not.toBeNull();
    expect(slotsOf(ROOM, ME)).toContainEqual({ state: 'out' });
  });
});

describe('a room’s agents, read strictly', () => {
  it('answers with the agents when every record reads', async () => {
    seedRoom([PERSON, PICKED], [PICKED]);
    await startMessaging();
    expect(await messaging.roomAgentIdsFor(ROOM)).toEqual(new Set([PICKED]));
  });

  it('throws when the room cannot be read, instead of answering "no agents"', async () => {
    seedRoom([PERSON, PICKED], [PICKED]);
    await startMessaging();
    jest.spyOn(db, 'getGroup').mockRejectedValueOnce(new Error('database is busy'));
    await expect(messaging.roomAgentIdsFor(ROOM)).rejects.toThrow('database is busy');
  });

  it('answers "no agents" for an id that is not a room', async () => {
    await startMessaging();
    expect(await messaging.roomAgentIdsFor(PERSON)).toEqual(new Set());
  });
});
