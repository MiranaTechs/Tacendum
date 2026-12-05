/**
 * The two listeners — plain `listen` (`attachInbound`) and `listen --calls`
 * (`CallSession`) — keep the same record of what they receive, and the call
 * listener holds no call with an AI agent this machine records.
 *
 * WHAT IS RECORDED. A room message an agent posts AI-marked is stored with its
 * room and its marker by both listeners, in either form the words arrive in
 * (bare text, or the marked-text kind), so the next room message this
 * account sends leaves that author out — and still does after the row's body
 * is redacted. A frame the server dates in the future is stored at this
 * clock's time and ages out on schedule, in the spool and in the quarantine
 * a failed spool write falls back to; the quarantined row keeps the room and
 * the marker too.
 *
 * WHAT IS ANSWERED. A call or a group-call invitation from a recorded agent
 * is acknowledged and goes no further: nothing rings and nothing is sent
 * back, not even a busy signal. A person's call still rings and is answered,
 * and a person's invitation that names an agent opens no leg to the agent.
 * Content still arrives from everyone, recorded agents and accounts this
 * account granted consent to included.
 *
 * Real ciphertext through the real decrypt path; the socket, the reporter and
 * `fetch` are the fakes. Every clock here is the real one.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monotonicFactory } from 'ulid';
import {
  encodeCallEnvelope,
  encodeGroupCallEnvelope,
  type ClientFrame,
  type PrekeyBundle,
  type ServerFrame,
} from '@tacendum/shared';

const { wsInstances } = vi.hoisted(() => ({
  wsInstances: [] as Array<{
    handlers: Record<string, Array<(...a: unknown[]) => void>>;
    sent: string[];
  }>,
}));

vi.mock('ws', () => {
  // Enough of `ws` for CallSession.connect(): open on the next tick, record
  // what is sent, hand frames to the REAL WsClient parse path, and answer
  // every send with the server's receipt, as the server does once it has
  // queued a frame.
  class FakeWebSocket {
    handlers: Record<string, Array<(...a: unknown[]) => void>> = {};
    sent: string[] = [];
    constructor(_url: string) {
      wsInstances.push(this);
      setTimeout(() => {
        for (const h of this.handlers.open ?? []) h();
      }, 0);
    }
    on(event: string, cb: (...a: unknown[]) => void) {
      (this.handlers[event] ??= []).push(cb);
      return this;
    }
    off(event: string, cb: (...a: unknown[]) => void) {
      this.handlers[event] = (this.handlers[event] ?? []).filter(h => h !== cb);
      return this;
    }
    removeAllListeners() {
      this.handlers = {};
      return this;
    }
    close() {}
    send(data: string) {
      this.sent.push(data);
      const frame = JSON.parse(data) as { type?: string; msgId?: string };
      if (frame.type !== 'send') return;
      setTimeout(() => {
        const receipt = JSON.stringify({ type: 'receipt', msgId: frame.msgId, state: 'sent' });
        for (const h of this.handlers.message ?? []) h(receipt);
      }, 0);
    }
  }
  return { default: FakeWebSocket };
});

// Set BEFORE the src imports: config.ts reads the environment once, at load.
const home = mkdtempSync(join(tmpdir(), 'tacendum-listeners-'));
const previous = {
  home: process.env.TACENDUM_HOME,
  api: process.env.TACENDUM_API,
  store: process.env.TACENDUM_CREDENTIAL_STORE,
};
process.env.TACENDUM_HOME = home;
process.env.TACENDUM_API = 'http://listeners.test';
process.env.TACENDUM_CREDENTIAL_STORE = 'file';

const { FileStores } = await import('../src/stores.js');
const { generateAndStoreKeys, establishSession, encryptText } = await import('../src/messaging.js');
const { attachInbound, pruneUndelivered, undeliveredPath } = await import('../src/inbound.js');
const { MessageLog, RETAIN_MS, REDACT_AFTER_MS } = await import('../src/msglog.js');
const { CallSession, readCallLog } = await import('../src/call-session.js');
const { saveProfile } = await import('../src/profile.js');
const { sendRoomMessage } = await import('../src/room-commands.js');
const { fixtureSdp } = await import('../src/call.js');
type FileStoresT = InstanceType<typeof FileStores>;
type MessageRecord = import('../src/msglog.js').MessageRecord;
type WsClient = import('../src/wsclient.js').WsClient;
type Reporter = import('../src/output.js').Reporter;
type RoomDelivery = import('../src/room-commands.js').RoomDelivery;
type FanoutLeg = import('../src/send.js').FanoutLeg;
type Upload = Awaited<ReturnType<typeof generateAndStoreKeys>>;

const ulid = monotonicFactory();

// The listeners under test.
const PLAIN = 'plain-listener';
const CALLS = 'call-listener';
const GROUP = 'group-listener';
const PLAIN_ID = '01HXKKKKKKKKKKKKKKKKKKKKK1';
const CALLS_ID = '01HXKKKKKKKKKKKKKKKKKKKKK2';
const GROUP_ID = '01HXKKKKKKKKKKKKKKKKKKKKK3';
// Two more, idle when a call from a granted account reaches them.
const CALLS_G = 'call-listener-g';
const GROUP_G = 'group-listener-g';
const CALLS_G_ID = '01HXKKKKKKKKKKKKKKKKKKKKK4';
const GROUP_G_ID = '01HXKKKKKKKKKKKKKKKKKKKKK5';
// The correspondents.
const HUMAN_ID = '01HXPPPPPPPPPPPPPPPPPPPPP1'; // a person, and the rooms' owner
const HUMAN2_ID = '01HXPPPPPPPPPPPPPPPPPPPPP2'; // a second person
const MACHINE_ID = '01HXAAAAAAAAAAAAAAAAAAAAA1'; // an agent the listeners' account adopted
const MARKED_ID = '01HXAAAAAAAAAAAAAAAAAAAAA2'; // an agent known only by its room marker
const GRANTED_ID = '01HXAAAAAAAAAAAAAAAAAAAAA3'; // an account the listeners' account granted consent to

const ROOM_BARE = '01HXRRRRRRRRRRRRRRRRRRRRR1';
const ROOM_MSG = '01HXRRRRRRRRRRRRRRRRRRRRR2';

const FUTURE = (): number => Date.now() + 10 * 365 * 24 * 60 * 60 * 1000;

/** Each test runs real ciphertext through a listener on a shared, loaded
 * machine: a budget wider than the project default, so a slow run is not a
 * red one. Nothing here waits on a timer of its own. */
const TEST_MS = 30_000;

function bundleFrom(userId: string, upload: Upload, otkIndex: number): PrekeyBundle {
  return {
    userId,
    registrationId: upload.registrationId,
    identityKey: upload.identityKey,
    signedPrekey: upload.signedPrekey,
    kyberPrekey: upload.kyberPrekey,
    oneTimePrekey: upload.oneTimePrekeys[otkIndex],
  };
}

/** The two WsClient methods the plain listener uses, capturable. */
class FakeWs {
  handlers: ((f: ServerFrame) => void)[] = [];
  sent: ClientFrame[] = [];
  onFrame(h: (f: ServerFrame) => void): void {
    this.handlers.push(h);
  }
  send(f: ClientFrame): void {
    this.sent.push(f);
  }
}

const plainNotes: string[] = [];
const plainReport = {
  json: true,
  plain: true,
  line: () => {},
  emit: () => {},
  note: (text: string) => plainNotes.push(text),
  status: () => {},
  done: () => {},
} as unknown as Reporter;

const peers: Record<string, FileStoresT> = {};
const listenerStores: Record<string, FileStoresT> = {};
const listenerIds: Record<string, string> = {
  [PLAIN]: PLAIN_ID,
  [CALLS]: CALLS_ID,
  [GROUP]: GROUP_ID,
  [CALLS_G]: CALLS_G_ID,
  [GROUP_G]: GROUP_G_ID,
};

let callSession: InstanceType<typeof CallSession>;
let groupSession: InstanceType<typeof CallSession>;
let callSessionG: InstanceType<typeof CallSession>;
let groupSessionG: InstanceType<typeof CallSession>;
/** Each call listener's fake socket, by account name. */
const sockets: Record<string, (typeof wsInstances)[number]> = {};
const stdout: string[] = [];
const stderr: string[] = [];
const realFetch = globalThis.fetch;

beforeAll(async () => {
  const uploads: Record<string, Upload> = {};
  for (const name of [PLAIN, CALLS, GROUP, CALLS_G, GROUP_G]) {
    const stores = new FileStores(name);
    listenerStores[name] = stores;
    const upload = await generateAndStoreKeys(stores);
    uploads[name] = upload;
    saveProfile({
      name,
      identityKey: upload.identityKey,
      userId: listenerIds[name]!,
      authToken: `example-token-${name}`,
      registrationId: upload.registrationId,
      deviceId: 1,
    });
    // The account this listener serves adopted MACHINE with an earlier build,
    // and granted GRANTED consent with one.
    writeFileSync(join(stores.root, 'machine-peers.json'), JSON.stringify({ [MACHINE_ID]: 1 }));
    writeFileSync(join(stores.root, 'consent-grants.json'), JSON.stringify({ [GRANTED_ID]: 1 }));
  }
  const peerIds = [HUMAN_ID, HUMAN2_ID, MACHINE_ID, MARKED_ID, GRANTED_ID];
  for (const [i, peerId] of peerIds.entries()) {
    const stores = new FileStores(`peer-${i}`);
    peers[peerId] = stores;
    await generateAndStoreKeys(stores);
    for (const name of [PLAIN, CALLS, GROUP, CALLS_G, GROUP_G]) {
      await establishSession(stores, peerId, bundleFrom(listenerIds[name]!, uploads[name]!, i));
    }
  }

  globalThis.fetch = (async (input: string | URL | Request) => {
    const path = String(input).replace('http://listeners.test', '');
    if (path === '/v1/ws-ticket') {
      return new Response(JSON.stringify({ ticket: 'example-ticket', expiresAt: 1 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error('no other request is answered here');
  }) as typeof fetch;
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    stdout.push(args.map(String).join(' '));
  });
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    stderr.push(args.map(String).join(' '));
  });

  callSession = new CallSession(CALLS, { autoAnswer: true });
  await callSession.connect();
  sockets[CALLS] = wsInstances[wsInstances.length - 1]!;
  groupSession = new CallSession(GROUP, { autoAnswer: true, group: true });
  await groupSession.connect();
  sockets[GROUP] = wsInstances[wsInstances.length - 1]!;
  callSessionG = new CallSession(CALLS_G, { autoAnswer: true });
  await callSessionG.connect();
  sockets[CALLS_G] = wsInstances[wsInstances.length - 1]!;
  groupSessionG = new CallSession(GROUP_G, { autoAnswer: true, group: true });
  await groupSessionG.connect();
  sockets[GROUP_G] = wsInstances[wsInstances.length - 1]!;
}, 60_000);

afterAll(() => {
  callSession?.close();
  groupSession?.close();
  callSessionG?.close();
  groupSessionG?.close();
  vi.restoreAllMocks();
  globalThis.fetch = realFetch;
  for (const [key, value] of [
    ['TACENDUM_HOME', previous.home],
    ['TACENDUM_API', previous.api],
    ['TACENDUM_CREDENTIAL_STORE', previous.store],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function socketFor(name: string): (typeof wsInstances)[number] {
  const socket = sockets[name];
  if (socket === undefined) throw new Error('no call listener by that name');
  return socket;
}

function socketFrames(name: string): ClientFrame[] {
  return socketFor(name).sent.map(f => JSON.parse(f) as ClientFrame);
}

/** Every frame a call listener sent to `peerId`. */
function sentTo(name: string, peerId: string): ClientFrame[] {
  return socketFrames(name).filter(f => f.type === 'send' && f.to === peerId);
}

function ackedBy(name: string, msgId: string): boolean {
  return socketFrames(name).some(f => f.type === 'ack' && f.msgId === msgId);
}

/** The call listeners handle frames one at a time, so once a trailing
 * already-seen frame is acked, everything before it has settled. */
async function settle(name: string): Promise<void> {
  const marker = ulid();
  listenerStores[name]!.markSeen(marker);
  for (const h of socketFor(name).handlers.message ?? []) {
    h(JSON.stringify({ type: 'msg', from: HUMAN_ID, msgId: marker, msgType: 'ciphertext', payload: 'AAAA', ts: 1 }));
  }
  await vi.waitFor(() => expect(ackedBy(name, marker)).toBe(true), { timeout: 10_000 });
}

/**
 * One frame from `from` to listener `name`, through that listener's real
 * receive path. Returns the wire msgId and whether it was acknowledged.
 */
async function deliver(
  name: string,
  from: string,
  body: string,
  ts = Date.now(),
): Promise<{ msgId: string; acked: boolean }> {
  const { msgType, payload } = await encryptText(peers[from]!, from, listenerIds[name]!, body);
  const msgId = ulid();
  const frame: ServerFrame = { type: 'msg', from, msgId, msgType, payload, ts };
  if (name === PLAIN) {
    const ws = new FakeWs();
    const inbound = attachInbound({
      name: PLAIN,
      userId: PLAIN_ID,
      stores: listenerStores[PLAIN]!,
      ws: ws as unknown as WsClient,
      report: plainReport,
      log: new MessageLog(PLAIN),
      consume: true,
    });
    for (const h of ws.handlers) h(frame);
    await inbound.settled();
    return { msgId, acked: ws.sent.some(f => f.type === 'ack' && f.msgId === msgId) };
  }
  for (const h of socketFor(name).handlers.message ?? []) h(JSON.stringify(frame));
  await settle(name);
  return { msgId, acked: ackedBy(name, msgId) };
}

function spoolRow(name: string, msgId: string): MessageRecord | undefined {
  return new MessageLog(name).read().find(r => r.id === msgId);
}

function quarantineRows(name: string): MessageRecord[] {
  const path = undeliveredPath(name);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l) as MessageRecord);
}

function roomNew(gid: string): string {
  return JSON.stringify({
    tcm: 'grp.new',
    g: gid,
    nm: 'Kitchen',
    ms: [HUMAN_ID, PLAIN_ID, CALLS_ID, MARKED_ID],
    n: 1,
  });
}

let sq = 0;
function roomPost(gid: string, b: string): string {
  sq += 1;
  return JSON.stringify({ tcm: 'grp.msg', g: gid, m: ulid(), sq, b, ai: true });
}

function recordingDeliver(captured: FanoutLeg[][]): RoomDelivery {
  return (async ({ legs }: { legs: FanoutLeg[] }) => {
    captured.push(legs);
    return legs.map(l => ({ to: l.to, msgId: l.msgId, state: 'delivered' as const }));
  }) as RoomDelivery;
}

async function nextRoomAudience(name: string, gid: string): Promise<string[]> {
  const captured: FanoutLeg[][] = [];
  await sendRoomMessage(name, gid, 'a person speaks', recordingDeliver(captured));
  return captured.flat().map(l => l.to).sort();
}

const LISTENERS = [
  ['plain listen', PLAIN],
  ['listen --calls', CALLS],
] as const;

describe('both listeners record an AI-marked room post first-hand', () => {
  for (const [label, name] of LISTENERS) {
    it(`${label}: bare words — kept with the room and the marker, and the author gets no leg of the next room message`, async () => {
      expect((await deliver(name, HUMAN_ID, roomNew(ROOM_BARE))).acked).toBe(true);
      const post = await deliver(name, MARKED_ID, roomPost(ROOM_BARE, 'the agent speaks'));
      expect(post.acked).toBe(true);
      expect(spoolRow(name, post.msgId)).toMatchObject({
        dir: 'in',
        peer: MARKED_ID,
        tcm: 'grp.msg',
        text: '[Kitchen] the agent speaks',
        grp: ROOM_BARE,
        ai: true,
      });
      const audience = await nextRoomAudience(name, ROOM_BARE);
      expect(audience).toContain(HUMAN_ID);
      expect(audience).not.toContain(MARKED_ID);
    }, TEST_MS);

    it(`${label}: the marked-text kind — kept the same way, and the author gets no leg either`, async () => {
      expect((await deliver(name, HUMAN_ID, roomNew(ROOM_MSG))).acked).toBe(true);
      const post = await deliver(
        name,
        MARKED_ID,
        roomPost(ROOM_MSG, JSON.stringify({ tcm: 'msg', text: 'the agent speaks again', ai: true })),
      );
      expect(post.acked).toBe(true);
      expect(spoolRow(name, post.msgId)).toMatchObject({
        peer: MARKED_ID,
        tcm: 'grp.msg',
        text: '[Kitchen] the agent speaks again',
        grp: ROOM_MSG,
        ai: true,
      });
      const audience = await nextRoomAudience(name, ROOM_MSG);
      expect(audience).toContain(HUMAN_ID);
      expect(audience).not.toContain(MARKED_ID);
    }, TEST_MS);
  }

  it('the two listeners stored the same records', () => {
    const shape = (name: string) =>
      new MessageLog(name)
        .read()
        .filter(r => r.peer === MARKED_ID)
        .map(({ id: _id, ts: _ts, ...rest }) => rest)
        .sort((a, b) => a.text.localeCompare(b.text));
    expect(shape(CALLS)).toEqual(shape(PLAIN));
    expect(shape(PLAIN)).toHaveLength(2);
  }, TEST_MS);
});

describe('both listeners date a future frame at this clock', () => {
  for (const [label, name] of LISTENERS) {
    it(`${label}: the spool row is dated no later than now`, async () => {
      const before = Date.now();
      const sent = await deliver(name, HUMAN_ID, 'from the future', FUTURE());
      expect(sent.acked).toBe(true);
      const row = spoolRow(name, sent.msgId);
      expect(row?.text).toBe('from the future');
      expect(row!.ts).toBeGreaterThanOrEqual(before);
      expect(row!.ts).toBeLessThanOrEqual(Date.now());
    }, TEST_MS);

    it(`${label}: a failed spool write quarantines the row with its room and marker, dated no later than now, and unacknowledged`, async () => {
      const spy = vi.spyOn(MessageLog.prototype, 'append').mockImplementation(() => {
        throw new Error('ENOSPC: no space left on device');
      });
      let sent: { msgId: string; acked: boolean };
      try {
        sent = await deliver(name, MARKED_ID, roomPost(ROOM_BARE, 'kept for later'), FUTURE());
      } finally {
        spy.mockRestore();
      }
      expect(sent.acked).toBe(false);
      const row = quarantineRows(name).find(r => r.id === sent.msgId);
      expect(row).toMatchObject({
        peer: MARKED_ID,
        tcm: 'grp.msg',
        text: '[Kitchen] kept for later',
        grp: ROOM_BARE,
        ai: true,
      });
      expect(row!.ts).toBeLessThanOrEqual(Date.now());
    }, TEST_MS);
  }
});

describe('a retention pass', () => {
  for (const [label, name] of LISTENERS) {
    it(`${label}: redaction keeps the marker, so the author stays out of the room's next message`, () => {
      const log = new MessageLog(name);
      const marked = log.read().filter(r => r.peer === MARKED_ID).map(r => r.id);
      expect(marked.length).toBeGreaterThan(0);
      log.markRead(marked, Date.now() - REDACT_AFTER_MS - 1000);
      expect(log.applyRetention().redacted).toBeGreaterThan(0);
      for (const r of log.read().filter(row => row.peer === MARKED_ID)) {
        expect(r.text).toBe('');
        expect(r.ai).toBe(true);
      }
    }, TEST_MS);

    it(`${label}: the room's next message still leaves the redacted author out`, async () => {
      const audience = await nextRoomAudience(name, ROOM_BARE);
      expect(audience).not.toContain(MARKED_ID);
    }, TEST_MS);

    it(`${label}: every row, the future-dated one too, ages out on schedule — spool and quarantine`, () => {
      const later = Date.now() + RETAIN_MS + 60_000;
      new MessageLog(name).applyRetention({ now: later });
      expect(new MessageLog(name).read()).toEqual([]);
      pruneUndelivered(name, later);
      expect(quarantineRows(name)).toEqual([]);
    }, TEST_MS);
  }
});

function offer(cid: string): string {
  return encodeCallEnvelope({
    tcm: 'call.offer',
    cid,
    sdp: fixtureSdp('offer', cid),
    vid: false,
    exp: Date.now() + 600_000,
  });
}

function ginvite(sid: string, cid: string, roster: string[]): string {
  return encodeGroupCallEnvelope({
    tcm: 'call.ginvite',
    sid,
    cid,
    r: roster,
    sdp: fixtureSdp('offer', cid),
    vid: false,
    exp: Date.now() + 600_000,
  });
}

describe('the call listener holds no call with an agent this machine records', () => {
  it('a 1:1 call from the agent is acknowledged, rings nothing and is answered with nothing', async () => {
    const cid = ulid();
    const sent = await deliver(CALLS, MACHINE_ID, offer(cid));
    expect(sent.acked).toBe(true);
    expect(callSession.runner.stateName).toBe('idle');
    expect(stdout.some(l => l.includes(cid))).toBe(false);
    expect(sentTo(CALLS, MACHINE_ID)).toEqual([]);
  }, TEST_MS);

  it('a 1:1 call from a person rings and is answered (the control)', async () => {
    const cid = ulid();
    const sent = await deliver(CALLS, HUMAN_ID, offer(cid));
    expect(sent.acked).toBe(true);
    await vi.waitFor(() => expect(sentTo(CALLS, HUMAN_ID).length).toBeGreaterThanOrEqual(2), {
      timeout: 10_000,
    });
    expect(callSession.runner.stateName).not.toBe('idle');
    expect(callSession.runner.cid).toBe(cid);
  }, TEST_MS);

  it('a second person calling mid-call, with a future date, gets busy and a call-log row dated no later than now', async () => {
    const cid = ulid();
    const before = sentTo(CALLS, HUMAN2_ID).length;
    expect((await deliver(CALLS, HUMAN2_ID, offer(cid), FUTURE())).acked).toBe(true);
    await vi.waitFor(() => expect(sentTo(CALLS, HUMAN2_ID).length).toBeGreaterThan(before), {
      timeout: 10_000,
    });
    const row = readCallLog(CALLS).find(r => r.cid === cid);
    expect(row).toMatchObject({ peerId: HUMAN2_ID, reason: 'busy', missed: true });
    expect(row!.startedAt).toBeLessThanOrEqual(Date.now());
  }, TEST_MS);

  it('the agent calling mid-call is not even told the line is busy', async () => {
    const cid = ulid();
    expect((await deliver(CALLS, MACHINE_ID, offer(cid))).acked).toBe(true);
    expect(sentTo(CALLS, MACHINE_ID)).toEqual([]);
    expect(readCallLog(CALLS).some(r => r.cid === cid)).toBe(false);
  }, TEST_MS);

  it('a group-call invitation from the agent is acknowledged and rings nothing', async () => {
    const sent = await deliver(GROUP, MACHINE_ID, ginvite(ulid(), ulid(), [MACHINE_ID, GROUP_ID]));
    expect(sent.acked).toBe(true);
    expect(groupSession.group?.live).toBe(false);
    expect(stdout.some(l => l.startsWith('GCALL ') && l.includes(MACHINE_ID))).toBe(false);
    expect(sentTo(GROUP, MACHINE_ID)).toEqual([]);
  }, TEST_MS);

  it("a person's group-call invitation naming the agent rings and is answered, with no leg to the agent", async () => {
    const sid = ulid();
    const sent = await deliver(GROUP, HUMAN_ID, ginvite(sid, ulid(), [HUMAN_ID, GROUP_ID, MACHINE_ID]));
    expect(sent.acked).toBe(true);
    await vi.waitFor(() => expect(sentTo(GROUP, HUMAN_ID).length).toBeGreaterThan(0), {
      timeout: 10_000,
    });
    expect(groupSession.group?.live).toBe(true);
    expect(groupSession.group?.sid).toBe(sid);
    // The agent may offer its own leg of the session: it goes no further.
    const leg = await deliver(GROUP, MACHINE_ID, ginvite(sid, ulid(), [HUMAN_ID, GROUP_ID, MACHINE_ID]));
    expect(leg.acked).toBe(true);
    await settle(GROUP);
    expect(sentTo(GROUP, MACHINE_ID)).toEqual([]);
  }, TEST_MS);
});

/**
 * A grant restricts only what this client sends, so a call from a granted
 * account still rings here. What `--auto-answer` must not do is attempt an
 * answer this client will not send: it says why, once, and leaves the call
 * ringing.
 */
describe('a call from an account this account granted consent to', () => {
  const NOT_ANSWERED =
    `!! a call from ${GRANTED_ID} was not answered: this account granted it AI-agent consent ` +
    'with an earlier build; withdraw the grant first: tacendum consent revoke <account> <agent-id>';

  it('a 1:1 call rings and is not answered, said once, and another caller cannot answer it', async () => {
    const cid = ulid();
    const before = stderr.length;
    expect((await deliver(CALLS_G, GRANTED_ID, offer(cid))).acked).toBe(true);
    expect(callSessionG.runner.stateName).toBe('incoming_ringing');
    expect(callSessionG.runner.cid).toBe(cid);
    // A person calling meanwhile is told the line is busy; the ringing call
    // stays ringing, still unanswered.
    expect((await deliver(CALLS_G, HUMAN_ID, offer(ulid()))).acked).toBe(true);
    expect(callSessionG.runner.stateName).toBe('incoming_ringing');
    expect(callSessionG.runner.cid).toBe(cid);
    const said = stderr.slice(before);
    expect(said.filter(l => l === NOT_ANSWERED)).toHaveLength(1);
    expect(said.some(l => l.includes('frame processing error'))).toBe(false);
    expect(sentTo(CALLS_G, GRANTED_ID)).toEqual([]);
  }, TEST_MS);

  it('a group-call invitation rings and is not answered, said once', async () => {
    const sid = ulid();
    const before = stderr.length;
    const beforeOut = stdout.length;
    const sent = await deliver(GROUP_G, GRANTED_ID, ginvite(sid, ulid(), [GRANTED_ID, GROUP_G_ID]));
    expect(sent.acked).toBe(true);
    expect(groupSessionG.group?.live).toBe(true);
    expect(groupSessionG.group?.sid).toBe(sid);
    expect(groupSessionG.group?.phase).toBe('ringing');
    expect(stderr.slice(before).filter(l => l === NOT_ANSWERED)).toHaveLength(1);
    expect(stdout.slice(beforeOut).some(l => l.includes('effect_failed'))).toBe(false);
    expect(sentTo(GROUP_G, GRANTED_ID)).toEqual([]);
  }, TEST_MS);
});

describe('content still arrives from everyone', () => {
  for (const [label, name] of [...LISTENERS, ['listen --calls --group', GROUP]] as const) {
    for (const [who, from] of [
      ['a recorded agent', MACHINE_ID],
      ['an account this account granted consent to', GRANTED_ID],
      ['a person', HUMAN_ID],
    ] as const) {
      it(`${label}: words from ${who} are stored and acknowledged`, async () => {
        const text = `words from ${who}`;
        const sent = await deliver(name, from, text);
        expect(sent.acked).toBe(true);
        expect(spoolRow(name, sent.msgId)).toMatchObject({ peer: from, text });
      }, TEST_MS);
    }
  }
});
