import type { GroupCallEnvelope } from '@tacendum/shared';
import {
  GroupCallCoordinator,
  GroupCallRefusedError,
  type GroupCallDeps,
  type GroupCallNative,
  type GroupCallStore,
} from '../src/call/group';
import type { CallEligibilityMoment } from '../src/call/controller';
import type { CallLogRow } from '../src/call/service';
import * as nativeModule from 'tacendum-call';
import * as calling from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';

/**
 * Small-group call setup checks whether an account is recognized as an
 * AI agent at these points:
 *
 *  - a Start or Add in a room checks the room's current membership and agent
 *    records before dialing, and a room that cannot be read refuses the
 *    action; a call with no room checks each person's agent record instead,
 *    and an Add checks the added person's record in either case;
 *  - a session stored when it rang and restored after the app was killed is
 *    not answered when its starter has been recorded as an agent since;
 *  - an invite whose inviter is recorded while a credential is fetched does
 *    not ring, and a session whose starter is recorded while it rings is not
 *    answered.
 *
 * A refusal prevents new call setup on the affected leg. A session already
 * ringing is released without answering or announcing a join. The
 * corresponding cases with a person proceed. Other members of a remote
 * roster are not screened by the starter check.
 *
 * Two harnesses: the coordinator with its four edges faked (time is real —
 * `Date.now()` — and nothing here waits on a timer), and the app's own wiring
 * (`src/call/index.ts`) over the fake SQLite, for the room read itself.
 */

const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** A real 26-character Crockford ULID: the envelope schema validates ids. */
function ulid(seed: string): string {
  let out = `01HQ${seed}`.toUpperCase().replace(/[^0-9A-HJKMNP-TV-Z]/g, '0');
  while (out.length < 26) out += B32[(out.length * 7) % 32];
  return out.slice(0, 26);
}

const SELF = ulid('SELF');
const STARTER = ulid('START');
const AGENT = ulid('AGENT');
const B = ulid('BBBB');
const C = ulid('CCCC');
const ROOM = ulid('R00M');
const SID = ulid('SESS');
const OFFER_CID = ulid('0FFER');
const SDP = 'v=0\r\na=fingerprint:sha-256 AA:BB\r\nOFFER';
const ANSWER_SDP = 'v=0\r\na=fingerprint:sha-256 CC:DD\r\nANSWER';

interface Sent {
  peerId: string;
  tcm: string;
}

interface Harness {
  co: GroupCallCoordinator;
  sent: Sent[];
  trace: string[];
  logs: CallLogRow[];
  native: jest.Mocked<GroupCallNative>;
  sessions: Map<string, unknown>;
  offers: Map<string, unknown>;
  /** Accounts recorded as AI agents, as the app's records would say now. */
  agents: Set<string>;
  asked: { peerId: string; moment: CallEligibilityMoment }[];
  deliver: (from: string, envelope: unknown) => Promise<void>;
}

interface Options {
  /** The room as `roomMembers` answers it, AFTER the recorded agents leave:
   * its members less every agent it holds, or null for a room that cannot be
   * read. The recorded agents are taken out as the app's wiring does. */
  rooms?: Map<string, readonly string[] | null>;
  duringCredentials?: (h: Harness) => void;
  /** Runs inside each id mint once armed (`armMint`). */
  duringMint?: (h: Harness) => void;
  seedSession?: {
    sid: string;
    roomId: string | null;
    starterId: string;
    roster: string[];
  };
}

const created: GroupCallCoordinator[] = [];
afterEach(() => {
  for (const c of created.splice(0)) c.dispose();
});

let mintArmed = false;

function harness(opts: Options = {}): Harness {
  const sent: Sent[] = [];
  const trace: string[] = [];
  const logs: CallLogRow[] = [];
  const agents = new Set<string>();
  const asked: Harness['asked'] = [];
  const sessions = new Map<string, any>();
  const offers = new Map<string, any>();
  let minted = 0;
  if (opts.seedSession) {
    sessions.set(opts.seedSession.sid, {
      ...opts.seedSession,
      se: 0,
      video: false,
      startedAt: Date.now(),
    });
    offers.set(OFFER_CID, {
      cid: OFFER_CID,
      peerId: opts.seedSession.starterId,
      sdp: SDP,
      video: false,
      exp: Date.now() + 60_000,
      serverTs: Date.now(),
      sid: opts.seedSession.sid,
    });
  }
  const fn = (name: string, result?: unknown) =>
    jest.fn(async (...args: unknown[]) => {
      trace.push(`${name}(${args.map(a => JSON.stringify(a)).join(',')})`);
      return result;
    });
  const native = {
    configure: fn('configure'),
    createOffer: fn('createOffer', SDP),
    createAnswer: fn('createAnswer', ANSWER_SDP),
    setRemoteAnswer: fn('setRemoteAnswer'),
    addIceCandidates: fn('addIceCandidates'),
    restartIce: fn('restartIce', SDP),
    close: fn('close'),
    reportOutgoingCall: fn('reportOutgoingCall'),
    reportOutgoingConnected: fn('reportOutgoingConnected'),
    reportIncomingCall: fn('reportIncomingCall'),
    endCall: fn('endCall'),
    dismissPendingIncomingCall: fn('dismissPendingIncomingCall'),
    answerReportedCall: fn('answerReportedCall'),
    setAudioEnabled: jest.fn(async () => true),
    setVideoEnabled: jest.fn(async () => true),
    setSpeaker: jest.fn(async () => undefined),
  } as unknown as jest.Mocked<GroupCallNative>;

  const store: GroupCallStore = {
    saveSession: async row => void sessions.set(row.sid, { ...row }),
    loadSession: async () => [...sessions.values()][0] ?? null,
    deleteSession: async sid => void sessions.delete(sid),
    saveOffer: async offer => void offers.set(offer.cid, { ...offer }),
    takeOffersForSession: async sid => {
      const taken = [...offers.values()].filter(o => o.sid === sid);
      for (const o of taken) offers.delete(o.cid);
      return taken;
    },
    deleteOffersForSession: async sid => {
      for (const o of [...offers.values()]) if (o.sid === sid) offers.delete(o.cid);
    },
    writeLog: async row => void logs.push(row),
  };

  const send = async (peerId: string, envelope: { tcm: string }): Promise<void> => {
    sent.push({ peerId, tcm: envelope.tcm });
  };
  // Assigned once the coordinator exists; the hooks below read it later.
  let h: Harness;
  const deps: GroupCallDeps = {
    selfId: () => SELF,
    native,
    transport: { sendCallEnvelope: send, sendGroupCallEnvelope: send },
    store,
    displayNameFor: async id => `name:${id}`,
    mayCall: async () => ({ allowed: true }),
    isBlockedLocally: () => false,
    roomMembers: async roomId => {
      trace.push(`roomMembers(${roomId})`);
      const members = opts.rooms?.get(roomId);
      if (!members) return null;
      return members.filter(id => !agents.has(id));
    },
    callEligibility: async (peerId, moment) => {
      asked.push({ peerId, moment });
      return agents.has(peerId) ? 'refused' : 'allowed';
    },
    inDuress: () => false,
    oneToOneBusy: () => false,
    ensureCredentials: async () => {
      trace.push('ensureCredentials()');
      opts.duringCredentials?.(h);
    },
    mintId: async () => {
      if (mintArmed) {
        mintArmed = false;
        opts.duringMint?.(h);
      }
      minted += 1;
      return ulid(`M${minted}`);
    },
    mintReportId: async () => `REPORT-${minted}`,
    now: () => Date.now(),
    delay: async () => undefined,
  };
  const co = new GroupCallCoordinator(deps);
  created.push(co);
  h = {
    co,
    sent,
    trace,
    logs,
    native,
    sessions,
    offers,
    agents,
    asked,
    deliver: async (from, envelope) => {
      expect(co.handles(from, envelope)).toBe(true);
      await co.handle(from, envelope, { msgId: 'm', ts: Date.now() });
      await co.whenIdle();
    },
  };
  return h;
}

function ginvite(from: string, roster: string[] = [from, SELF]): GroupCallEnvelope {
  return {
    tcm: 'call.ginvite',
    sid: SID,
    cid: OFFER_CID,
    r: roster,
    sdp: SDP,
    vid: false,
    exp: Date.now() + 60_000,
  };
}

const to = (h: Harness, peerId: string): string[] =>
  h.sent.filter(s => s.peerId === peerId).map(s => s.tcm);

/** No media built, no system call put on screen as outgoing, no dial. */
function expectNothingDialled(h: Harness): void {
  expect(h.native.createOffer).not.toHaveBeenCalled();
  expect(h.native.createAnswer).not.toHaveBeenCalled();
  expect(h.native.reportOutgoingCall).not.toHaveBeenCalled();
  expect(h.sent.filter(s => s.tcm === 'call.ginvite')).toEqual([]);
  expect(h.sent.filter(s => s.tcm === 'call.answer')).toEqual([]);
  expect(h.sent.filter(s => s.tcm === 'call.gjoin')).toEqual([]);
}

describe('a Start this device makes', () => {
  it('to a room is refused when it names a member the room holds as an AI agent: nothing is spent or dialled', async () => {
    // C is in the room and the room classes C as an agent: `roomMembers`
    // answers without C, as the app's room read does. The list the picker
    // drew still offered C — a lookup that failed there, or a record that
    // landed after it was drawn.
    const h = harness({ rooms: new Map([[ROOM, [SELF, B]]]) });

    await expect(h.co.startGroupCall([B, C], false, ROOM)).rejects.toEqual(
      new GroupCallRefusedError('not_member'),
    );

    expectNothingDialled(h);
    expect(h.sent).toEqual([]);
    expect(h.trace).not.toContain('ensureCredentials()');
    expect(h.co.view).toBeNull();
  });

  it('to a room is refused when the room cannot be read', async () => {
    const h = harness({ rooms: new Map([[ROOM, null]]) });

    await expect(h.co.startGroupCall([B], false, ROOM)).rejects.toEqual(
      new GroupCallRefusedError('not_member'),
    );

    expectNothingDialled(h);
    expect(h.sent).toEqual([]);
  });

  it('to a room is refused when a callee is recorded as an AI agent while the credential is fetched', async () => {
    const h = harness({
      rooms: new Map([[ROOM, [SELF, B, C]]]),
      duringCredentials: harnessed => harnessed.agents.add(C),
    });

    await expect(h.co.startGroupCall([B, C], false, ROOM)).rejects.toEqual(
      new GroupCallRefusedError('not_member'),
    );

    // Judged once before the credential and once immediately before the
    // first dial.
    expect(h.trace.filter(t => t === `roomMembers(${ROOM})`)).toHaveLength(2);
    expectNothingDialled(h);
    expect(h.sent).toEqual([]);
    expect(h.co.view).toBeNull();
  });

  it('to the same room with only people in it dials them as before', async () => {
    const h = harness({
      rooms: new Map([[ROOM, [SELF, B, C]]]),
      duringCredentials: harnessed => harnessed.agents.add(AGENT),
    });

    await h.co.startGroupCall([B, C], false, ROOM);
    await h.co.whenIdle();

    expect(to(h, B)).toEqual(['call.ginvite']);
    expect(to(h, C)).toEqual(['call.ginvite']);
    expect(h.native.createOffer).toHaveBeenCalledTimes(2);
    expect(h.native.reportOutgoingCall).toHaveBeenCalledTimes(1);
  });

  it('with no room is refused for an account recorded as an AI agent, and dials a person', async () => {
    const h = harness();
    h.agents.add(AGENT);

    await expect(h.co.startGroupCall([B, AGENT], false)).rejects.toEqual(
      new GroupCallRefusedError('ai_agent'),
    );
    expectNothingDialled(h);
    expect(h.sent).toEqual([]);

    await h.co.startGroupCall([B], false);
    await h.co.whenIdle();
    expect(to(h, B)).toEqual(['call.ginvite']);
  });
});

describe('an Add this device makes', () => {
  async function roomCallWithB(opts: Options): Promise<Harness> {
    const h = harness(opts);
    await h.co.startGroupCall([B], false, ROOM);
    await h.co.whenIdle();
    return h;
  }

  it('is refused when the person is recorded as an AI agent after the room was read', async () => {
    const h = await roomCallWithB({
      rooms: new Map([[ROOM, [SELF, B, C]]]),
      duringMint: harnessed => harnessed.agents.add(C),
    });
    const before = h.sent.length;
    const offersBefore = h.native.createOffer.mock.calls.length;

    mintArmed = true;
    await expect(h.co.addParticipant(C)).rejects.toEqual(
      new GroupCallRefusedError('not_member'),
    );
    await h.co.whenIdle();

    expect(h.sent).toHaveLength(before);
    expect(to(h, C)).toEqual([]);
    expect(h.native.createOffer.mock.calls.length).toBe(offersBefore);
    expect(h.co.view!.roster).toEqual([SELF, B]);
  });

  it('of a person dials them as before', async () => {
    const h = await roomCallWithB({ rooms: new Map([[ROOM, [SELF, B, C]]]) });

    await h.co.addParticipant(C);
    await h.co.whenIdle();

    expect(to(h, C)).toEqual(['call.ginvite']);
    expect(h.co.view!.roster).toEqual([SELF, B, C]);
  });
});

describe('a session stored when it rang, answered after the app was killed', () => {
  it('whose starter was recorded as an AI agent since is released, unanswered, with nothing spent or sent', async () => {
    const h = harness({
      seedSession: { sid: SID, roomId: null, starterId: AGENT, roster: [AGENT, SELF] },
    });
    h.agents.add(AGENT);

    const press = h.co.captureCallKitPress();
    const result = await h.co.onCallKitAnswer(SID, press, 'persisted');
    await h.co.whenIdle();

    expect(result).toBe('claimed');
    expectNothingDialled(h);
    expect(h.sent).toEqual([]);
    expect(h.trace).not.toContain('ensureCredentials()');
    // The session's own system call, by its sid, and nothing else.
    expect(h.native.endCall.mock.calls).toEqual([[SID, 'decline']]);
    expect(h.sessions.size).toBe(0);
    expect(h.offers.size).toBe(0);
    expect(h.co.view).toBeNull();
    expect(h.asked[0]).toEqual({ peerId: AGENT, moment: 'restore' });
  });

  it('whose starter is a person is answered as before', async () => {
    const h = harness({
      seedSession: { sid: SID, roomId: null, starterId: STARTER, roster: [STARTER, SELF] },
    });
    h.agents.add(AGENT);

    const press = h.co.captureCallKitPress();
    const result = await h.co.onCallKitAnswer(SID, press, 'persisted');
    await h.co.whenIdle();

    expect(result).toBe('claimed');
    expect(h.native.createAnswer).toHaveBeenCalledWith(OFFER_CID, SDP, false);
    expect(to(h, STARTER)).toEqual(['call.ringing', 'call.answer', 'call.gjoin']);
    expect(h.native.endCall).not.toHaveBeenCalled();
  });
});

describe('an invite whose inviter is recorded as an AI agent while the credential is fetched', () => {
  it('does not ring, writes no row and sends nothing back; the placeholder is dismissed', async () => {
    const h = harness({ duringCredentials: harnessed => harnessed.agents.add(STARTER) });

    await h.deliver(STARTER, ginvite(STARTER));

    expect(h.native.reportIncomingCall).not.toHaveBeenCalled();
    expect(h.native.dismissPendingIncomingCall).toHaveBeenCalledWith(STARTER, 'declined', '');
    expect(h.sent).toEqual([]);
    expect(h.logs).toEqual([]);
    expect(h.offers.size).toBe(0);
    expect(h.co.view).toBeNull();
  });

  it('from a person, rings as before', async () => {
    const h = harness({ duringCredentials: harnessed => harnessed.agents.add(AGENT) });

    await h.deliver(STARTER, ginvite(STARTER));

    expect(h.native.reportIncomingCall).toHaveBeenCalledTimes(1);
    expect(h.co.view!.phase).toBe('ringing');
  });
});

describe('a session whose starter is recorded as an AI agent while it rings', () => {
  async function ringing(h: Harness): Promise<void> {
    await h.deliver(STARTER, ginvite(STARTER));
    expect(h.co.view!.phase).toBe('ringing');
    // The ring's own acknowledgement went out while the starter was a person.
    expect(to(h, STARTER)).toEqual(['call.ringing']);
  }

  it.each([
    ['in the app', async (h: Harness) => h.co.answer()],
    [
      'on the system screen',
      async (h: Harness) => {
        expect(await h.co.onCallKitAnswer(SID, h.co.captureCallKitPress(), 'live')).toBe('claimed');
      },
    ],
  ])('answered %s: nothing is answered or announced; the session ends and its system call is released', async (_where, answer) => {
    const h = harness();
    await ringing(h);
    h.agents.add(STARTER);

    await answer(h);
    await h.co.whenIdle();

    expectNothingDialled(h);
    // Nothing new to the starter at all — not even a decline.
    expect(to(h, STARTER)).toEqual(['call.ringing']);
    expect(h.native.endCall.mock.calls).toEqual([[SID, 'decline']]);
    expect(h.co.view).toBeNull();
    // The person can see the call happened.
    expect(h.logs.map(row => [row.peerId, row.reason])).toEqual([[STARTER, 'decline']]);
  });

  it.each([
    ['in the app', async (h: Harness) => h.co.answer()],
    [
      'on the system screen',
      async (h: Harness) => {
        expect(await h.co.onCallKitAnswer(SID, h.co.captureCallKitPress(), 'live')).toBe('claimed');
      },
    ],
  ])('the same session from a person answered %s is answered as before', async (_where, answer) => {
    const h = harness();
    await ringing(h);
    h.agents.add(AGENT);

    await answer(h);
    await h.co.whenIdle();

    expect(h.native.createAnswer).toHaveBeenCalledWith(OFFER_CID, SDP, false);
    expect(to(h, STARTER)).toEqual(['call.ringing', 'call.answer', 'call.gjoin']);
    expect(h.native.endCall).not.toHaveBeenCalled();
  });

  it('leaves the other members of the asserted roster alone: their held offers are told, not dialled', async () => {
    // A person (B) whose offer was held behind the ring hears the session end
    // the way they would if the starter had hung up.
    const h = harness();
    await h.deliver(STARTER, ginvite(STARTER, [STARTER, B, SELF]));
    await h.deliver(B, {
      tcm: 'call.ginvite',
      sid: SID,
      cid: ulid('B0FFER'),
      r: [STARTER, B, SELF],
      sdp: SDP,
      vid: false,
      exp: Date.now() + 60_000,
    });
    h.agents.add(STARTER);

    await h.co.answer();
    await h.co.whenIdle();

    expectNothingDialled(h);
    expect(to(h, STARTER)).toEqual(['call.ringing']);
    expect(to(h, B)).toEqual(['call.end']);
    expect(h.co.view).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The app's own wiring: the room read behind a Start and an Add.
// ---------------------------------------------------------------------------

describe('the room read the app judges a Start and an Add by', () => {
  const OWNER = ulid('0WNER');
  const sqlite = (
    jest.requireMock('@op-engineering/op-sqlite') as {
      __sqlite: {
        instances: Map<string, { execute: jest.Mock }>;
        reset: () => void;
      };
    }
  ).__sqlite;

  function answerWith(match: RegExp, rows: unknown[] | Error): void {
    const instance = sqlite.instances.get('tacendum.sqlite')!;
    const base = instance.execute.getMockImplementation()!;
    instance.execute.mockImplementation(async (sql: unknown, params: unknown) => {
      if (match.test(String(sql))) {
        if (rows instanceof Error) throw rows;
        return { rows };
      }
      return base(sql, params);
    });
  }

  /** A room OWNER runs with this phone, B and AGENT in it; the owner's roster
   * classes AGENT as an agent, and nothing else says so. */
  function withRoom(): void {
    answerWith(/SELECT key, value FROM profile/, [
      { key: 'userId', value: SELF },
      { key: 'registrationId', value: '42' },
    ]);
    answerWith(/SELECT groupId, ownerId, name FROM groups/, [
      { groupId: ROOM, ownerId: OWNER, name: 'Kitchen' },
    ]);
    answerWith(/FROM group_members/, [
      { memberId: OWNER, writerId: OWNER, seq: 1, state: 'in' },
      { memberId: SELF, writerId: OWNER, seq: 1, state: 'in' },
      { memberId: B, writerId: OWNER, seq: 2, state: 'in' },
      { memberId: AGENT, writerId: OWNER, seq: 3, state: 'in', class: 'integration' },
    ]);
  }

  let teardown: (() => void) | undefined;

  beforeEach(async () => {
    calling.resetCallingForTests();
    jest.clearAllMocks();
    await db.close();
    sqlite.reset();
    db.setWorkspace('real');
    await db.initDb();
    jest.spyOn(messaging, 'sendCallEnvelope').mockResolvedValue(undefined);
    jest.spyOn(messaging, 'sendGroupCallEnvelope').mockResolvedValue(undefined);
    jest.spyOn(messaging, 'isBlockedLocally').mockReturnValue(false);
    jest.spyOn(messaging, 'isPeerBlocked').mockReturnValue(false);
  });

  afterEach(async () => {
    teardown?.();
    teardown = undefined;
    calling.resetCallingForTests();
    jest.restoreAllMocks();
    await db.close();
  });

  async function unlocked(): Promise<void> {
    teardown = await calling.startCalling();
    await calling.adoptWorkspaceForCalling();
  }

  const invited = (): string[] =>
    (messaging.sendGroupCallEnvelope as jest.Mock).mock.calls
      .filter(c => c[1]?.tcm === 'call.ginvite')
      .map(c => c[0] as string);

  it('refuses a Start naming a member only the roster classes as an agent, and dials nobody', async () => {
    withRoom();
    await unlocked();

    await expect(calling.startGroupCall([OWNER, AGENT], false, ROOM)).rejects.toMatchObject({
      name: 'GroupCallRefusedError',
      reason: 'not_member',
    });
    await calling.groupCall().whenIdle();

    expect(invited()).toEqual([]);
    expect(nativeModule.createOffer).not.toHaveBeenCalled();
    expect(nativeModule.reportOutgoingCall).not.toHaveBeenCalled();
  });

  it('dials the people of the same room', async () => {
    withRoom();
    await unlocked();

    await calling.startGroupCall([OWNER, B], false, ROOM);
    await calling.groupCall().whenIdle();

    expect(invited().sort()).toEqual([OWNER, B].sort());
  });

  it.each([
    ['the AI-marked authors', /SELECT DISTINCT authorId FROM messages/],
    ["this user's recorded agents", /FROM machine_peers/],
    ['the roster', /FROM group_members/],
  ])('refuses a Start when %s cannot be read, and dials nobody', async (_what, statement) => {
    withRoom();
    answerWith(statement, new Error('disk I/O error'));
    await unlocked();

    await expect(calling.startGroupCall([OWNER, B], false, ROOM)).rejects.toMatchObject({
      name: 'GroupCallRefusedError',
      reason: 'not_member',
    });
    await calling.groupCall().whenIdle();

    expect(invited()).toEqual([]);
    expect(nativeModule.createOffer).not.toHaveBeenCalled();
  });

  it('refuses an Add when the records stop answering after the call began', async () => {
    withRoom();
    await unlocked();
    await calling.startGroupCall([OWNER], false, ROOM);
    await calling.groupCall().whenIdle();
    (messaging.sendGroupCallEnvelope as jest.Mock).mockClear();

    answerWith(/SELECT DISTINCT authorId FROM messages/, new Error('disk I/O error'));
    await expect(calling.groupCall().addParticipant(B)).rejects.toMatchObject({
      name: 'GroupCallRefusedError',
      reason: 'not_member',
    });
    await calling.groupCall().whenIdle();

    expect(invited()).toEqual([]);
  });

  it('narrows a call exactly as the room narrows what is written in it', async () => {
    // The call's room read is its own single read, so it cannot drift from
    // the agent set room messages are narrowed by without this failing: each
    // kind of agent a room can hold, and a person, judged both ways.
    const MARKED = ulid('MARKED');
    const MACHINE = ulid('MACH1NE');
    withRoom();
    answerWith(/FROM group_members/, [
      { memberId: OWNER, writerId: OWNER, seq: 1, state: 'in' },
      { memberId: SELF, writerId: OWNER, seq: 1, state: 'in' },
      { memberId: B, writerId: OWNER, seq: 2, state: 'in' },
      { memberId: AGENT, writerId: OWNER, seq: 3, state: 'in', class: 'integration' },
      { memberId: MARKED, writerId: OWNER, seq: 4, state: 'in' },
      { memberId: MACHINE, writerId: OWNER, seq: 5, state: 'in' },
    ]);
    answerWith(/SELECT DISTINCT authorId FROM messages/, [{ authorId: MARKED }]);
    answerWith(/SELECT peerId FROM machine_peers/, [{ peerId: MACHINE }]);
    await unlocked();

    const roomAgents = await messaging.roomAgentIdsFor(ROOM);
    expect([...roomAgents].sort()).toEqual([AGENT, MARKED, MACHINE].sort());
    for (const candidate of [OWNER, B, AGENT, MARKED, MACHINE]) {
      const started = await calling
        .startGroupCall([candidate], false, ROOM)
        .then(() => true, () => false);
      expect([candidate, started]).toEqual([candidate, !roomAgents.has(candidate)]);
      if (started) {
        await calling.groupCall().hangup();
        await calling.groupCall().whenIdle();
      }
    }
    expect(invited().sort()).toEqual([OWNER, B].sort());
  });

  it('refuses a member that a record in the store names as an agent, even before messaging has loaded it', async () => {
    withRoom();
    answerWith(/FROM machine_peers/, [{ peerId: B }]);
    await unlocked();

    await expect(calling.startGroupCall([OWNER, B], false, ROOM)).rejects.toMatchObject({
      name: 'GroupCallRefusedError',
      reason: 'not_member',
    });
    expect(invited()).toEqual([]);
  });
});
