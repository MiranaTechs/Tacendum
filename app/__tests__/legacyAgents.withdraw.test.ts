/**
 * WITHDRAWING A SHARING GRANT THIS DEVICE NEVER RECORDED.
 *
 * Earlier versions wrote a sharing grant on the server first and went on when
 * they could not record it on the device. The server answers no question about
 * which grants exist, so a person could know the room and the agent and still
 * have nothing here that withdraws it. legacyAgents now offers:
 *  - the candidates: every account a room here names as an AI agent (the
 *    roster class or the AI marker on its messages), less this user, the
 *    machines this device recorded and the grants it recorded;
 *  - a withdrawal-only action on the route earlier versions used, which
 *    records nothing, announces nothing and marks nobody as anything;
 *  - the same for a Tacendum ID the person supplies.
 *
 * The server side is the real one: the frozen consent handler from the server
 * package answers every request, so "the grant is gone" is read from the
 * edge set that handler deletes from, and "a uniform 204" is its own answer.
 * The device side runs against the real engine (the mocked op-sqlite
 * connection is rebound to Node's real SQLite), harness from
 * messaging.stop-sharing.test.ts.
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

// Everything but the consent withdrawal is cut off from the network. The
// withdrawal is the REAL api function, so the route and its encoding are the
// ones the phone sends.
jest.mock('../src/api', () => {
  const actual = jest.requireActual('../src/api') as Record<string, unknown>;
  return {
    ...actual,
    apiUploadKeys: jest.fn().mockRejectedValue(new Error('network in test')),
    apiGetPrekeyBundle: jest.fn().mockRejectedValue(new Error('network in test')),
    apiDeleteAccount: jest.fn().mockRejectedValue(new Error('network in test')),
    apiCreateAttachment: jest.fn(),
    apiGetAttachmentUrl: jest.fn().mockRejectedValue(new Error('network in test')),
    uploadBlob: jest.fn(),
    downloadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
    apiWsTicket: jest.fn().mockRejectedValue(new Error('network in test')),
    apiIntegrationRevoke: jest.fn().mockRejectedValue(new Error('network in test')),
  };
});

jest.mock('../src/decoy', () => ({
  syncDecoyProfile: jest.fn(async () => undefined),
}));

import * as db from '../src/db';
import {
  loadWithdrawalCandidates,
  STOP_SHARING_COPY,
  WITHDRAW_COPY,
  withdrawSharing,
  withdrawSharingById,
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

/** The server's own consent withdrawal handler, loaded at run time (the app's
 * type environment does not cover the server package's sources). */
interface HandlerResult {
  statusCode: number;
  headers?: Record<string, string>;
  body?: string;
}
const { consentDeleteHandler } = require('../../packages/server/src/handlers/consent') as {
  consentDeleteHandler: (
    event: {
      method: string;
      path: string;
      headers: Record<string, string | undefined>;
      pathParameters?: Record<string, string | undefined>;
    },
    deps: unknown,
    auth: { userId: string },
  ) => Promise<HandlerResult>;
};

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('01ME');
const AGENT = pad('01AGENT');
const MARKED = pad('01MARKED');
const OWN_MACHINE = pad('01MACH1NE');
const GRANTED = pad('01GRANTED');
const PERSON = pad('01PERS0N');
const OTHER_PERSON = pad('01FR1END');
const ROOM = pad('01R00M');
const SECOND_ROOM = pad('01R00MTW0');

// --- the server: the frozen consent handler over an in-memory edge set -----

/** The consent edges the server holds, `${owner}>${agent}`. */
let edges: Set<string>;
/** The quota answer the next request gets (0 = allowed). */
let quotaRetry: number;
/** What the server answered, in order. */
let answers: number[];
/** When set, the transport fails before reaching the server. */
let offline: boolean;
/** When set, the next request is held until the test lets it through. */
let gate: Promise<void> | null;

const handlerDeps = {
  rateLimit: { take: async () => quotaRetry },
  db: {
    // The caller is a person's account; the handler never reads the target.
    getUserById: async (id: string) =>
      id === ME ? { userId: ME, accountClass: 'human' } : null,
    deleteConsentEdge: async (owner: string, agent: string) => {
      edges.delete(`${owner}>${agent}`);
    },
  },
  log: () => undefined,
};

function serveConsentDeletes(): jest.Mock {
  const fetchMock = jest.fn(async (url: string, init: { method?: string; headers?: Record<string, string> }) => {
    if (gate) await gate;
    if (offline) throw new TypeError('Network request failed');
    const path = url.replace(/^[a-z]+:\/\/[^/]+/i, '');
    const route = /^\/v1\/consent\/([^/?]+)$/.exec(path);
    if (init.method !== 'DELETE' || !route) {
      throw new TypeError('Network request failed');
    }
    expect(init.headers?.authorization).toBe('Bearer token-1');
    const result = await consentDeleteHandler(
      {
        method: 'DELETE',
        path,
        headers: { authorization: init.headers?.authorization },
        pathParameters: { agentId: decodeURIComponent(route[1]!) },
      },
      handlerDeps,
      { userId: ME },
    );
    answers.push(result.statusCode);
    const body = result.body === undefined ? undefined : JSON.parse(result.body);
    return {
      ok: result.statusCode >= 200 && result.statusCode < 300,
      status: result.statusCode,
      headers: {
        get: (name: string) => result.headers?.[name.toLowerCase()] ?? null,
      },
      json: async () => {
        if (body === undefined) throw new SyntaxError('Unexpected end of JSON input');
        return body;
      },
    };
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

const realFetch = globalThis.fetch;

/** A room I own, every member written in by me; `classed` members carry the
 * roster's AI agent class on my slot for them. */
function seedRoom(groupId: string, name: string, members: string[], classed: string[] = []): void {
  q(`INSERT INTO groups (groupId, ownerId, name) VALUES (?, ?, ?)`, groupId, ME, name);
  q(`INSERT INTO chats (peerId, displayName) VALUES (?, ?)`, groupId, name);
  let seq = 1;
  for (const memberId of [ME, ...members]) {
    q(
      `INSERT INTO group_members (groupId, memberId, writerId, seq, state, updatedAt, class)
       VALUES (?, ?, ?, ?, 'in', 1, ?)`,
      groupId,
      memberId,
      ME,
      seq++,
      classed.includes(memberId) ? 'integration' : null,
    );
  }
}

/** An AI-marked message by `author` in a room. */
function markedMessage(groupId: string, author: string): void {
  q(
    `INSERT INTO messages (msgId, peerId, direction, body, ts, status, authorId, ai)
     VALUES (?, ?, 'in', 'hello', 5, 'received', ?, 1)`,
    `${author}.01MSG${groupId.slice(-4)}`,
    groupId,
    author,
  );
}

/** Every row of the tables an account could be recorded in as an agent, a
 * machine, a grant or "not a machine" — the whole record, for before/after
 * comparison. */
function records(): Record<string, Row[]> {
  return {
    machines: q(`SELECT * FROM machine_peers ORDER BY peerId`),
    retired: q(`SELECT * FROM revoked_machine_peers ORDER BY peerId`),
    siblings: q(`SELECT * FROM sibling_machine_peers ORDER BY agentId`),
    consent: q(`SELECT * FROM agent_consent ORDER BY peerId`),
    notes: q(`SELECT * FROM profile WHERE key LIKE 'legacy.%' ORDER BY key`),
    outbox: q(`SELECT msgId FROM outbox`),
    rows: q(`SELECT msgId FROM messages ORDER BY msgId`),
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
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
    // No profile card yet, so starting sends none: every frame and row these
    // tests count is one the action under test made.
    profileVersion: 0,
  });
  for (const id of [AGENT, MARKED, OWN_MACHINE, GRANTED, PERSON, OTHER_PERSON]) {
    await db.upsertChat(id);
  }
  edges = new Set();
  quotaRetry = 0;
  answers = [];
  offline = false;
  gate = null;
  const fetchMock = serveConsentDeletes();
  messaging.stop();
  await messaging.start(ME);
  await flush();
  // Whatever starting asked of the network is not what these tests count.
  fetchMock.mockClear();
  answers = [];
  ws.calls.send.mockClear();
  crypto.encryptText.mockClear();
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  jest.restoreAllMocks();
  messaging.stop();
  session.setMode('real');
  await db.close();
  engine.close();
});

describe('what can be withdrawn', () => {
  it('lists each account a room names as an AI agent once, with its rooms, and leaves out this user, this account’s machines and recorded grants', async () => {
    seedRoom(ROOM, 'Planning', [PERSON, AGENT, OWN_MACHINE, GRANTED], [AGENT, OWN_MACHINE, GRANTED, ME]);
    seedRoom(SECOND_ROOM, 'Garden', [PERSON, AGENT, MARKED]);
    markedMessage(SECOND_ROOM, MARKED);
    markedMessage(SECOND_ROOM, AGENT);
    q(`INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, 1)`, OWN_MACHINE);
    q(`INSERT INTO agent_consent (peerId, state, decidedAt) VALUES (?, 'consented', 1)`, GRANTED);
    await db.setLocalName(AGENT, 'Notes agent');

    expect(await loadWithdrawalCandidates()).toEqual(
      [
        {
          id: AGENT,
          name: 'Notes agent',
          rooms: [
            { groupId: SECOND_ROOM, name: 'Garden' },
            { groupId: ROOM, name: 'Planning' },
          ],
        },
        {
          id: MARKED,
          name: expect.any(String),
          rooms: [{ groupId: SECOND_ROOM, name: 'Garden' }],
        },
      ].sort((a, b) => (a.id < b.id ? -1 : 1)),
    );
  });

  it('a grant recorded as withdrawn here is still offered: the server may hold one this device failed to record', async () => {
    seedRoom(ROOM, 'Planning', [PERSON, AGENT], [AGENT]);
    q(`INSERT INTO agent_consent (peerId, state, decidedAt) VALUES (?, 'refused', 1)`, AGENT);
    expect((await loadWithdrawalCandidates()).map(c => c.id)).toEqual([AGENT]);
  });

  it('a failed read throws rather than answering "nothing to withdraw"', async () => {
    seedRoom(ROOM, 'Planning', [PERSON, AGENT], [AGENT]);
    jest.spyOn(db, 'listRoomAgentAuthorIds').mockRejectedValueOnce(new Error('database is busy'));
    await expect(loadWithdrawalCandidates()).rejects.toThrow('database is busy');
  });

  it('there is nothing to withdraw in a duress session', async () => {
    seedRoom(ROOM, 'Planning', [PERSON, AGENT], [AGENT]);
    session.setMode('duress');
    expect(await loadWithdrawalCandidates()).toEqual([]);
  });
});

describe('withdrawing a grant this device has no record of', () => {
  beforeEach(() => {
    seedRoom(ROOM, 'Planning', [PERSON, AGENT], [AGENT]);
    // The grant an earlier version wrote on the server and could not record.
    edges.add(`${ME}>${AGENT}`);
  });

  it('removes the server’s grant, and records, announces and marks nothing here', async () => {
    const before = records();
    expect(await withdrawSharing(AGENT)).toEqual({ ok: true });
    expect(edges.has(`${ME}>${AGENT}`)).toBe(false);
    expect(answers).toEqual([204]);
    await flush();
    expect(records()).toEqual(before);
    expect(messaging.recognisedAgentSource(AGENT)).toBeUndefined();
    expect(crypto.encryptText).not.toHaveBeenCalled();
    expect(ws.calls.send).not.toHaveBeenCalled();
  });

  it('trying again is safe: the server answers 204 whether or not a grant is there', async () => {
    expect(await withdrawSharing(AGENT)).toEqual({ ok: true });
    expect(await withdrawSharing(AGENT)).toEqual({ ok: true });
    expect(answers).toEqual([204, 204]);
    expect(edges.size).toBe(0);
  });

  it('the account stays an ordinary conversation, and a message to it is composed as before', async () => {
    await withdrawSharing(AGENT);
    expect(messaging.recognisedAgentSource(AGENT)).toBeUndefined();
    await messaging.sendText(AGENT, 'still talking');
    expect(q(`SELECT peerId FROM outbox WHERE peerId = ?`, AGENT)).toHaveLength(1);
  });

  it('an account with a grant recorded here goes through Stop sharing, which records the withdrawal', async () => {
    q(`INSERT INTO agent_consent (peerId, state, decidedAt) VALUES (?, 'consented', 1)`, AGENT);
    await messaging.refreshRecognisedAgents();
    expect(messaging.recognisedAgentSource(AGENT)).toBe('grant');
    expect(await withdrawSharing(AGENT)).toEqual({ ok: true });
    expect(edges.size).toBe(0);
    expect(q(`SELECT state FROM agent_consent WHERE peerId = ?`, AGENT)).toEqual([
      { state: 'refused' },
    ]);
    expect(messaging.recognisedAgentSource(AGENT)).toBeUndefined();
  });

  it('a quota refusal says nothing changed, and nothing did', async () => {
    quotaRetry = 30;
    expect(await withdrawSharing(AGENT)).toEqual({
      ok: false,
      message: STOP_SHARING_COPY.refused,
    });
    expect(answers).toEqual([429]);
    expect(edges.has(`${ME}>${AGENT}`)).toBe(true);
  });

  it('an unreached server says the withdrawal may not have gone through', async () => {
    offline = true;
    expect(await withdrawSharing(AGENT)).toEqual({
      ok: false,
      message: STOP_SHARING_COPY.offline,
    });
    expect(edges.has(`${ME}>${AGENT}`)).toBe(true);
  });

  it('a server failure leaves the outcome open', async () => {
    const fetchMock = globalThis.fetch as unknown as jest.Mock;
    fetchMock.mockImplementationOnce(async () => ({
      ok: false,
      status: 503,
      headers: { get: () => null },
      json: async () => ({ message: 'Service Unavailable' }),
    }));
    expect(await withdrawSharing(AGENT)).toEqual({
      ok: false,
      message:
        'The server hit a problem mid-change — it may or may not have taken. Trying again is safe.',
    });
  });

  it('a relock while the record is read sends nothing from the closed session', async () => {
    let release!: () => void;
    const held = new Promise<string[]>(resolve => {
      release = () => resolve([]);
    });
    jest.spyOn(db, 'listConsentedAgents').mockReturnValueOnce(held);
    const fetchMock = globalThis.fetch as unknown as jest.Mock;
    const pending = withdrawSharing(AGENT);
    await flush();
    messaging.stop();
    release();
    expect((await pending).ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(edges.has(`${ME}>${AGENT}`)).toBe(true);
  });

  it('a duress session requests nothing and writes nothing', async () => {
    const before = records();
    session.setMode('duress');
    expect(await withdrawSharing(AGENT)).toEqual({ ok: true });
    expect(globalThis.fetch as unknown as jest.Mock).not.toHaveBeenCalled();
    session.setMode('real');
    expect(records()).toEqual(before);
    expect(edges.has(`${ME}>${AGENT}`)).toBe(true);
  });
});

describe('the Tacendum ID form in a duress session', () => {
  /** What the form shows for each input, in the session that is open. */
  async function answersFor(inputs: string[]) {
    const out = [];
    for (const input of inputs) out.push(await withdrawSharingById(input));
    return out;
  }
  const INPUTS = [AGENT, 'my notes agent', `${AGENT} ${MARKED}`, ME, PERSON.toLowerCase()];

  it('matches real-session results for these inputs when withdrawal succeeds, without requests or writes in duress', async () => {
    seedRoom(ROOM, 'Planning', [PERSON, AGENT], [AGENT]);
    edges.add(`${ME}>${AGENT}`);
    const before = records();
    session.setMode('duress');
    const inDuress = await answersFor(INPUTS);
    expect(globalThis.fetch as unknown as jest.Mock).not.toHaveBeenCalled();
    expect(edges.has(`${ME}>${AGENT}`)).toBe(true);
    expect(records()).toEqual(before);

    session.setMode('real');
    const inReal = await answersFor(INPUTS);
    expect(inDuress).toEqual(inReal);
    expect(inReal.map(r => r.ok)).toEqual([true, false, false, false, true]);
  });

  it('lists no candidates and reads nothing to list them', async () => {
    seedRoom(ROOM, 'Planning', [PERSON, AGENT], [AGENT]);
    session.setMode('duress');
    const read = jest.spyOn(db, 'listGroups');
    expect(await loadWithdrawalCandidates()).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('the Tacendum ID a person supplies', () => {
  it.each([
    ['in lower case inside a sentence', `the agent was ${AGENT.toLowerCase()}, I think`],
    ['spaced into groups', AGENT.replace(/(.{4})/g, '$1 ').trim()],
    ['with a dash and a line break', `${AGENT.slice(0, 13)}-\n${AGENT.slice(13)}`],
  ])('reads an ID written %s, and withdraws it', async (_label, text) => {
    edges.add(`${ME}>${AGENT}`);
    expect(await withdrawSharingById(text)).toEqual({ ok: true, id: AGENT });
    expect(edges.size).toBe(0);
  });

  it.each([
    ['no ID at all', 'my notes agent'],
    ['an ID with a character missing', AGENT.slice(0, 25)],
    ['two IDs', `${AGENT} ${MARKED}`],
  ])('refuses %s before anything is sent', async (_label, text) => {
    expect(await withdrawSharingById(text)).toMatchObject({
      ok: false,
      message: WITHDRAW_COPY.notAnId,
    });
    expect(globalThis.fetch as unknown as jest.Mock).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown letter-led address', 'Z' + AGENT.slice(1)],
    ['a leading eight', '8' + AGENT.slice(1)],
    ['a leading nine', '9' + AGENT.slice(1)],
    ['a long token', AGENT + 'X'],
    ['a stray character', `${AGENT.slice(0, 8)}!${AGENT.slice(8)}`],
    ['a second, grouped ID', `${AGENT} ${MARKED.replace(/(.{4})/g, '$1 ').trim()}`],
  ])('does not withdraw a grant for %s', async (_label, input) => {
    const before = new Set([`${ME}>${AGENT}`, `${ME}>${MARKED}`, `${ME}>${input}`]);
    edges = new Set(before);
    expect(await withdrawSharingById(input)).toEqual({
      ok: false, id: null, message: WITHDRAW_COPY.notAnId,
    });
    expect(globalThis.fetch as unknown as jest.Mock).not.toHaveBeenCalled();
    expect(edges).toEqual(before);
  });

  it('reads a grouped, letter-led ID held by the open workspace', async () => {
    const id = 'Z' + AGENT.slice(1);
    await db.upsertChat(id);
    edges.add(`${ME}>${id}`);
    expect(await withdrawSharingById(id.replace(/(.{4})/g, '$1 ').trim()))
      .toEqual({ ok: true, id });
    expect(edges.size).toBe(0);
  });

  it('does not withdraw when it cannot read this user’s ID', async () => {
    edges.add(`${ME}>${AGENT}`);
    jest.spyOn(db, 'loadProfile').mockRejectedValueOnce(new Error());
    expect(await withdrawSharingById(AGENT)).toEqual({
      ok: false, id: null, message: STOP_SHARING_COPY.refused,
    });
    expect(globalThis.fetch as unknown as jest.Mock).not.toHaveBeenCalled();
    expect(edges.has(`${ME}>${AGENT}`)).toBe(true);
  });

  it('refuses this user’s own ID', async () => {
    expect(await withdrawSharingById(ME)).toEqual({
      ok: false,
      id: ME,
      message: WITHDRAW_COPY.ownId,
    });
    expect(globalThis.fetch as unknown as jest.Mock).not.toHaveBeenCalled();
  });

  it('an ID that belongs to a person changes nothing about them or anyone else: no record, and messages to both still go out', async () => {
    const before = records();
    expect(await withdrawSharingById(PERSON)).toEqual({ ok: true, id: PERSON });
    expect(answers).toEqual([204]);
    expect(records()).toEqual(before);
    expect(messaging.recognisedAgentSource(PERSON)).toBeUndefined();
    await messaging.sendText(PERSON, 'hello');
    await messaging.sendText(OTHER_PERSON, 'hello');
    expect(q(`SELECT peerId FROM outbox ORDER BY peerId`).map(r => r.peerId)).toEqual(
      [PERSON, OTHER_PERSON].sort(),
    );
  });
});
