import * as native from 'tacendum-call';
import * as calling from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';

/**
 * A call answered from the lock screen after the app was killed, BEFORE
 * anybody has unlocked it, from an account a record on this device names as
 * an AI agent, is not answered.
 *
 * That press is serviced from the store through the pre-verdict door — the
 * stored offer, or the stored session and its offers — while every other
 * read stays shut until an unlock. The same door answers one more question
 * about the one account the ring is from: whether a machine record, a linked
 * device's machine list or a live sharing grant here names it as an agent.
 * Such a call is released, by its own id and nothing else, before anything
 * is spent on it: no answer is built, nothing is sent. A person's call
 * answered the same way still connects, and a read that fails names nobody.
 *
 * Driven through the app's own wiring (`startCalling`) over the fake SQLite,
 * with the database latched exactly as a process launched by the press finds
 * it.
 */

/** Real 26-character Crockford ULIDs: the envelope schemas validate ids. */
const SELF = '01HQ5E1F00000000000000000A';
const AGENT = '01HQAGENT00000000000000000';
const PERSON = '01HQPERS0N0000000000000000';
const SID = '01HQ5E55N0000000000000AAAA';
const OFFER_CID = '01HQ0FFERC1D00000000000000';
const SDP = 'v=0\r\na=fingerprint:sha-256 AA:BB\r\nOFFER';

const sqlite = (
  jest.requireMock('@op-engineering/op-sqlite') as {
    __sqlite: { instances: Map<string, { execute: jest.Mock }>; reset: () => void };
  }
).__sqlite;

const callEvents = (
  native as unknown as { __call: { emit: (n: string, p: unknown) => void } }
).__call;

/** Answer one query shape, leaving every other query to the file's default. */
function answerWith(
  match: RegExp,
  answer: (params: unknown[]) => unknown[] | Error,
): void {
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: unknown, params: unknown) => {
    if (match.test(String(sql))) {
      const rows = answer(Array.isArray(params) ? params : []);
      if (rows instanceof Error) throw rows;
      return { rows };
    }
    return base(sql, params);
  });
}

const RECORDED_AGENT = /AS found FROM machine_peers WHERE peerId = \?/;

/** A record here names `id` as an AI agent — one of the three kinds the door
 * reads; which kind is the store's own concern. */
function withRecordedAgent(id: string): void {
  answerWith(RECORDED_AGENT, params => (params[0] === id ? [{ found: 1 }] : []));
}

function withProfile(): void {
  answerWith(/SELECT value FROM profile WHERE key = 'userId'/, () => [{ value: SELF }]);
}

/** The offer a ringing 1:1 call stored before the app was killed. */
function withStoredOffer(from: string): void {
  answerWith(/FROM call_offers WHERE cid = \?/, () => [
    {
      cid: OFFER_CID,
      peerId: from,
      sdp: SDP,
      video: 0,
      exp: Date.now() + 60_000,
      serverTs: Date.now(),
    },
  ]);
}

/** A small-group session and its starter's offer, as a killed process leaves them. */
function withStoredSession(starter: string): void {
  answerWith(/FROM call_sessions ORDER BY startedAt DESC/, () => [
    {
      sid: SID,
      roomId: null,
      starterId: starter,
      roster: JSON.stringify([starter, SELF]),
      se: 0,
      video: 0,
      startedAt: Date.now(),
    },
  ]);
  answerWith(/FROM call_offers\s*\n?\s*WHERE sid = \?/, () => [
    {
      cid: OFFER_CID,
      peerId: starter,
      sdp: SDP,
      video: 0,
      exp: Date.now() + 60_000,
      serverTs: Date.now(),
      sid: SID,
    },
  ]);
}

async function settle(): Promise<void> {
  for (let i = 0; i < 200; i++) await Promise.resolve();
  await calling.groupCall().whenIdle();
  for (let i = 0; i < 200; i++) await Promise.resolve();
}

const sentKinds = (): string[] => [
  ...(messaging.sendCallEnvelope as jest.Mock).mock.calls.map(c => c[1]?.tcm as string),
  ...(messaging.sendGroupCallEnvelope as jest.Mock).mock.calls.map(c => c[1]?.tcm as string),
];

let teardown: (() => void) | undefined;

beforeEach(async () => {
  calling.resetCallingForTests();
  jest.clearAllMocks();
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  // The file on disk has its schema; the process the press launched has run
  // no unlock, so the database is latched again before calling starts.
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

async function coldStartBehindTheLockScreen(): Promise<void> {
  await db.close();
  teardown = await calling.startCalling();
}

describe('a 1:1 call answered from the lock screen before any unlock', () => {
  it('from an account recorded here as an AI agent is released, unanswered, with nothing sent', async () => {
    withProfile();
    withStoredOffer(AGENT);
    withRecordedAgent(AGENT);
    await coldStartBehindTheLockScreen();

    callEvents.emit('callKitAnswer', { cid: OFFER_CID });
    await settle();

    expect(native.createAnswer).not.toHaveBeenCalled();
    expect(native.createOffer).not.toHaveBeenCalled();
    expect(native.reportIncomingCall).not.toHaveBeenCalled();
    expect(sentKinds()).toEqual([]);
    // The pressed call, by its own cid, and nothing else.
    expect((native.endCall as jest.Mock).mock.calls).toEqual([[OFFER_CID, 'decline']]);
    // Asking opened nothing else: the workspace is still shut.
    await expect(db.loadProfile()).rejects.toThrow('database is closed');
  });

  it("from a person still connects: the answer is built and sent", async () => {
    withProfile();
    withStoredOffer(PERSON);
    withRecordedAgent(AGENT);
    await coldStartBehindTheLockScreen();

    callEvents.emit('callKitAnswer', { cid: OFFER_CID });
    await settle();

    expect(native.createAnswer).toHaveBeenCalledWith(OFFER_CID, SDP, false);
    expect(sentKinds()).toContain('call.answer');
    expect((native.endCall as jest.Mock).mock.calls.filter(c => c[1] === 'decline')).toEqual([]);
  });

  it('whose records cannot be read names nobody: the call connects as before', async () => {
    withProfile();
    withStoredOffer(PERSON);
    answerWith(RECORDED_AGENT, () => new Error('disk I/O error'));
    await coldStartBehindTheLockScreen();

    callEvents.emit('callKitAnswer', { cid: OFFER_CID });
    await settle();

    expect(native.createAnswer).toHaveBeenCalledWith(OFFER_CID, SDP, false);
    expect((native.endCall as jest.Mock).mock.calls.filter(c => c[1] === 'decline')).toEqual([]);
  });
});

describe('a small-group call answered from the lock screen before any unlock', () => {
  it('whose starter is recorded here as an AI agent is released, unanswered, with nothing sent', async () => {
    withProfile();
    withStoredSession(AGENT);
    withRecordedAgent(AGENT);
    await coldStartBehindTheLockScreen();

    callEvents.emit('callKitAnswer', { cid: SID });
    await settle();

    expect(native.createAnswer).not.toHaveBeenCalled();
    expect(native.createOffer).not.toHaveBeenCalled();
    expect(sentKinds()).toEqual([]);
    // The session's own system call, by its sid, and nothing else.
    expect((native.endCall as jest.Mock).mock.calls).toEqual([[SID, 'decline']]);
    expect(calling.groupCallView()).toBeNull();
    await expect(db.loadProfile()).rejects.toThrow('database is closed');
  });

  it('whose starter is a person still connects', async () => {
    withProfile();
    withStoredSession(PERSON);
    withRecordedAgent(AGENT);
    await coldStartBehindTheLockScreen();

    callEvents.emit('callKitAnswer', { cid: SID });
    await settle();

    expect(native.createAnswer).toHaveBeenCalledWith(OFFER_CID, SDP, false);
    expect(sentKinds()).toEqual(expect.arrayContaining(['call.answer', 'call.gjoin']));
    expect((native.endCall as jest.Mock).mock.calls.filter(c => c[1] === 'decline')).toEqual([]);
    expect(calling.groupCallView()?.sid).toBe(SID);
  });
});
