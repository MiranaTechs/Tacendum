import type { CallEnvelope, IceServer } from '@tacendum/shared';
import {
  CallController,
  CallRefusedError,
  type CallControllerDeps,
  type CallEligibilityMoment,
  type CallNativeBridge,
  type StoredCallOffer,
} from '../src/call/controller';
import type { CallLogRow } from '../src/call/service';

/**
 * One-to-one calls recheck whether the peer is recorded as an AI agent
 * before starting, ringing, or answering. These cases cover records that
 * arrive after an earlier check passes:
 *
 *  - a call stored when it rang and restored after the app was killed, from
 *    a caller recorded since — the store is asked before anything is spent;
 *  - a record that lands while a relay credential is fetched: for an
 *    incoming offer (it must not ring), for a restored call (it must not be
 *    answered) and for an outgoing call (it must not start);
 *  - a record that lands while the call rings, then the person answers in
 *    the app or on the system screen.
 *
 * The refused cases check for no new offer or answer. If a call is already
 * ringing, the matching system call is released rather than answered.
 * The corresponding calls with a person can proceed.
 *
 * Time advances here as production wires it (`now: () => Date.now()` under
 * modern fake timers), so no deadline arithmetic is hidden by a pinned clock.
 */

const OFFER_SDP = 'v=0\r\na=fingerprint:sha-256 AA:BB\r\nOFFER';
const ANSWER_SDP = 'v=0\r\na=fingerprint:sha-256 CC:DD\r\nANSWER';
const SERVERS: IceServer[] = [{ urls: ['stun:turn.example.com:3478'] }];

/** Real 26-character Crockford ULIDs: the envelope schema validates them. */
const AGENT = '01J0AGENT00000000000000000';
const PERSON = '01J0PERS0N0000000000000000';
const CID = '01J0000000000000000000000K';
const LIVE_CID = '01J0000000000000000000000M';

const EPOCH = 1_800_000_000_000;
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(EPOCH);
});

interface Harness {
  controller: CallController;
  sent: { peerId: string; envelope: CallEnvelope }[];
  logs: CallLogRow[];
  native: jest.Mocked<CallNativeBridge>;
  deliver: (peerId: string, envelope: unknown) => void;
  /** Accounts recorded as AI agents, as the app's records would say now. */
  agents: Set<string>;
  /** Every eligibility question asked: who, and from which records. */
  asked: { peerId: string; moment: CallEligibilityMoment }[];
  turnCalls: () => number;
  dropped: string[];
}

const created: CallController[] = [];
afterEach(() => {
  for (const c of created.splice(0)) c.stop();
  jest.useRealTimers();
});

function harness(over: Partial<CallControllerDeps> & {
  /** Runs inside the relay-credential fetch, before it answers. */
  duringCredentials?: () => void;
} = {}): Harness {
  const { duringCredentials, ...deps } = over;
  const sent: Harness['sent'] = [];
  const logs: CallLogRow[] = [];
  const agents = new Set<string>();
  const asked: Harness['asked'] = [];
  const dropped: string[] = [];
  let turns = 0;
  let listener: ((p: string, e: unknown, m: { msgId: string; ts: number }) => void) | null = null;
  const native = {
    configure: jest.fn().mockResolvedValue(undefined),
    createOffer: jest.fn().mockResolvedValue(OFFER_SDP),
    createAnswer: jest.fn().mockResolvedValue(ANSWER_SDP),
    setRemoteAnswer: jest.fn().mockResolvedValue(undefined),
    addIceCandidates: jest.fn().mockResolvedValue(undefined),
    restartIce: jest.fn().mockResolvedValue(OFFER_SDP),
    close: jest.fn().mockResolvedValue(undefined),
    reportOutgoingCall: jest.fn().mockResolvedValue(undefined),
    reportOutgoingConnected: jest.fn().mockResolvedValue(undefined),
    reportIncomingCall: jest.fn().mockResolvedValue(undefined),
    updateIncomingCallDisplay: jest.fn().mockResolvedValue(undefined),
    dismissPendingIncomingCall: jest.fn().mockResolvedValue(undefined),
    endCall: jest.fn().mockResolvedValue(undefined),
    registerForVoipPush: jest.fn().mockResolvedValue(undefined),
    getVoipToken: jest.fn().mockResolvedValue('token'),
  } as unknown as jest.Mocked<CallNativeBridge>;

  const controller = new CallController({
    messaging: {
      onEnvelope: l => {
        listener = l;
        return () => {
          listener = null;
        };
      },
      sendCallEnvelope: async (peerId, envelope) => {
        sent.push({ peerId, envelope });
      },
    },
    native,
    fetchTurnCredentials: async () => {
      turns += 1;
      duringCredentials?.();
      return { iceServers: SERVERS, ttlSeconds: 12 * 3600 };
    },
    writeLog: async row => void logs.push(row),
    displayNameFor: async id => `name:${id}`,
    relayOnly: () => false,
    now: () => Date.now(),
    mintReportId: async () => 'REPORT-TEST',
    // The outgoing gate, read from the same records as the incoming one —
    // as the app wires both (`src/call/index.ts`).
    mayCall: async peerId =>
      agents.has(peerId) ? { allowed: false, reason: 'ai_agent' } : { allowed: true },
    callEligibility: async (peerId, moment) => {
      asked.push({ peerId, moment });
      return agents.has(peerId) ? 'refused' : 'allowed';
    },
    saveOffer: async () => undefined,
    dropOffer: async cid => void dropped.push(cid),
    ...deps,
  });
  created.push(controller);
  return {
    controller,
    sent,
    logs,
    native,
    deliver: (peerId, envelope) => listener?.(peerId, envelope, { msgId: 'm1', ts: Date.now() }),
    agents,
    asked,
    turnCalls: () => turns,
    dropped,
  };
}

function offer(cid: string): CallEnvelope {
  return { tcm: 'call.offer', cid, sdp: OFFER_SDP, vid: false, exp: Date.now() + 60_000 };
}

function stored(peerId: string, cid = CID): StoredCallOffer {
  return {
    cid,
    peerId,
    sdp: OFFER_SDP,
    video: false,
    exp: Date.now() + 60_000,
    serverTs: Date.now(),
  };
}

const kinds = (h: Harness, peerId: string): string[] =>
  h.sent.filter(s => s.peerId === peerId).map(s => s.envelope.tcm);

/** Nothing that carries media or announces a call reached this person. */
function expectNoMediaFor(h: Harness, peerId: string): void {
  expect(h.native.createAnswer).not.toHaveBeenCalled();
  expect(h.native.createOffer).not.toHaveBeenCalled();
  expect(h.native.reportOutgoingCall).not.toHaveBeenCalled();
  expect(kinds(h, peerId)).not.toContain('call.answer');
  expect(kinds(h, peerId)).not.toContain('call.offer');
}

describe('a call stored when it rang, restored after the app was killed', () => {
  it('from a caller recorded as an AI agent since: released before any credential, no answer, nothing sent', async () => {
    const h = harness({ takeOffer: async cid => (cid === CID ? stored(AGENT) : null) });
    h.agents.add(AGENT);
    await h.controller.start();

    await h.controller.onCallKitAnswer(CID);

    expectNoMediaFor(h, AGENT);
    expect(h.sent).toEqual([]);
    // No ring raised again and no relay credential spent on this caller.
    expect(h.native.reportIncomingCall).not.toHaveBeenCalled();
    expect(h.turnCalls()).toBe(0);
    // The press's own system call, by its cid, and nothing else.
    expect(h.native.endCall.mock.calls).toEqual([[CID, 'decline']]);
    expect(h.controller.state.name).toBe('idle');
    // Asked of the store it was restored from.
    expect(h.asked[0]).toEqual({ peerId: AGENT, moment: 'restore' });
  });

  it('releases only the pressed call, never one that is live', async () => {
    const h = harness({ takeOffer: async cid => (cid === CID ? stored(AGENT) : null) });
    h.agents.add(AGENT);
    await h.controller.start();
    h.deliver(PERSON, offer(LIVE_CID));
    await h.controller.whenIdle();
    expect(h.controller.state.name).toBe('incoming_ringing');

    await h.controller.onCallKitAnswer(CID);

    expect(h.native.endCall.mock.calls).toEqual([[CID, 'decline']]);
    expect(h.controller.state.name).toBe('incoming_ringing');
    expect(h.controller.state.call?.cid).toBe(LIVE_CID);
  });

  it('the same call from a person is answered as before', async () => {
    const h = harness({ takeOffer: async cid => (cid === CID ? stored(PERSON) : null) });
    h.agents.add(AGENT);
    await h.controller.start();

    await h.controller.onCallKitAnswer(CID);

    expect(h.native.createAnswer).toHaveBeenCalledWith(CID, OFFER_SDP, false);
    expect(kinds(h, PERSON)).toContain('call.answer');
    expect(h.native.endCall).not.toHaveBeenCalled();
  });

  it('a caller recorded while the credential is fetched is released before the answer', async () => {
    let h!: Harness;
    h = harness({
      takeOffer: async cid => (cid === CID ? stored(AGENT) : null),
      duringCredentials: () => h.agents.add(AGENT),
    });
    await h.controller.start();

    await h.controller.onCallKitAnswer(CID);

    expect(h.turnCalls()).toBe(1);
    expectNoMediaFor(h, AGENT);
    expect(h.sent).toEqual([]);
    expect(h.native.reportIncomingCall).not.toHaveBeenCalled();
    expect(h.native.endCall.mock.calls).toEqual([[CID, 'decline']]);
    expect(h.controller.state.name).toBe('idle');
  });
});

describe('an incoming offer whose caller is recorded while the credential is fetched', () => {
  it('does not ring, writes no row and sends nothing back; the placeholder and the stored offer go', async () => {
    let h!: Harness;
    h = harness({ duringCredentials: () => h.agents.add(AGENT) });
    await h.controller.start();

    h.deliver(AGENT, offer(CID));
    await h.controller.whenIdle();

    expect(h.native.reportIncomingCall).not.toHaveBeenCalled();
    expect(h.sent).toEqual([]);
    expect(h.logs).toEqual([]);
    expect(h.native.dismissPendingIncomingCall).toHaveBeenCalledWith(AGENT, 'declined', '');
    expect(h.dropped).toEqual([CID]);
    expect(h.controller.state.name).toBe('idle');
  });

  it('from a person, rings as before', async () => {
    let h!: Harness;
    h = harness({ duringCredentials: () => h.agents.add(AGENT) });
    await h.controller.start();

    h.deliver(PERSON, offer(CID));
    await h.controller.whenIdle();

    expect(h.native.reportIncomingCall).toHaveBeenCalledTimes(1);
    expect(kinds(h, PERSON)).toEqual(['call.ringing']);
    expect(h.controller.state.name).toBe('incoming_ringing');
  });
});

describe('a call that rang before its caller was recorded as an AI agent', () => {
  async function ringing(caller: string): Promise<Harness> {
    const h = harness();
    await h.controller.start();
    h.deliver(caller, offer(CID));
    await h.controller.whenIdle();
    expect(h.controller.state.name).toBe('incoming_ringing');
    // The ring's own acknowledgement went out while the caller was a person.
    expect(kinds(h, caller)).toEqual(['call.ringing']);
    return h;
  }

  it.each([
    ['in the app', (h: Harness) => h.controller.accept()],
    ['on the system screen', (h: Harness) => h.controller.onCallKitAnswer(CID)],
  ])('answered %s: no answer is built or sent; the call ends, released by its own cid', async (_where, answer) => {
    const h = await ringing(AGENT);
    h.agents.add(AGENT);

    await answer(h);
    await h.controller.whenIdle();

    expectNoMediaFor(h, AGENT);
    // Nothing new at all: no answer, and no end announced to the account.
    expect(kinds(h, AGENT)).toEqual(['call.ringing']);
    expect(h.native.endCall).toHaveBeenCalledWith(CID, 'decline');
    expect(h.native.endCall.mock.calls.every(c => c[0] === CID)).toBe(true);
    expect(h.native.close).toHaveBeenCalledWith(CID);
    expect(h.controller.state.name).toBe('idle');
    // The person can see the call happened.
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]).toMatchObject({ peerId: AGENT, direction: 'in', reason: 'decline' });
  });

  it.each([
    ['in the app', (h: Harness) => h.controller.accept()],
    ['on the system screen', (h: Harness) => h.controller.onCallKitAnswer(CID)],
  ])('the same call from a person answered %s is answered as before', async (_where, answer) => {
    const h = await ringing(PERSON);
    h.agents.add(AGENT);

    await answer(h);
    await h.controller.whenIdle();

    expect(h.native.createAnswer).toHaveBeenCalledWith(CID, OFFER_SDP, false);
    expect(kinds(h, PERSON)).toEqual(['call.ringing', 'call.answer']);
    expect(h.native.endCall).not.toHaveBeenCalled();
  });
});

describe('an outgoing call whose callee is recorded while the credential is fetched', () => {
  it('is refused before the first effect: no camera, no system call, no offer', async () => {
    let h!: Harness;
    h = harness({ duringCredentials: () => h.agents.add(AGENT) });
    await h.controller.start();

    await expect(h.controller.placeCall(AGENT, CID, true)).rejects.toEqual(
      new CallRefusedError('ai_agent'),
    );

    expect(h.turnCalls()).toBe(1);
    expectNoMediaFor(h, AGENT);
    expect(h.sent).toEqual([]);
    expect(h.controller.state.name).toBe('idle');
  });

  it('to a person, starts as before', async () => {
    let h!: Harness;
    h = harness({ duringCredentials: () => h.agents.add(AGENT) });
    await h.controller.start();

    await h.controller.placeCall(PERSON, CID, true);

    expect(h.native.createOffer).toHaveBeenCalledWith(CID, true);
    expect(h.native.reportOutgoingCall).toHaveBeenCalledTimes(1);
    expect(kinds(h, PERSON)).toEqual(['call.offer']);
  });
});
