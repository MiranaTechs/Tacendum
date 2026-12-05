import { AppState, Platform } from 'react-native';
import { playMessageTone } from 'tacendum-audio';
import * as native from 'tacendum-call';
import * as calling from '../src/call';
import * as db from '../src/db';
import { CHIME_BURST_MS, chimeForArrival, resetMessageSoundForTests } from '../src/messageSound';
import { messaging } from '../src/messaging';

const SELF = '01J0000000000000000000000A';
const FIRST = {
  peer: '01J0000000000000000000000B',
  cid: '01J0000000000000000000000C',
  sid: '01J0000000000000000000000D',
};
const NEXT = {
  peer: '01J0000000000000000000000E',
  cid: '01J0000000000000000000000F',
  sid: '01J0000000000000000000000G',
};
const SDP = 'v=0\r\na=fingerprint:sha-256 AA:BB\r\nOFFER';
const nativeEvents = (native as unknown as {
  __call: { emit(event: string, payload: unknown): void };
}).__call;
const permissions = jest.mocked(native.requestPermissions);
const sent = () => jest.mocked(messaging.sendCallEnvelope);
let stop: (() => void) | undefined;
let receive: Parameters<typeof messaging.onEnvelope>[0];

function deliver(peer: string, envelope: unknown): void {
  receive(peer, envelope as Parameters<typeof receive>[1], { msgId: 'fixture', ts: Date.now() });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}

async function settle(): Promise<void> {
  // Let paced Room signalling drain on the same clock used for offer expiry.
  await jest.advanceTimersByTimeAsync(2_000);
  await calling.callController().whenIdle();
  await calling.groupCall().whenIdle();
  await flush();
}

function expectRing(call: typeof FIRST, room: boolean): void {
  if (room) {
    expect(calling.groupCallView()).toMatchObject({ sid: call.sid, phase: 'ringing' });
  } else {
    expect(calling.callController().state).toMatchObject({
      name: 'incoming_ringing', call: { cid: call.cid, peerId: call.peer },
    });
  }
}

async function ring(call: typeof FIRST, room: boolean, video = false): Promise<void> {
  const offer = { cid: call.cid, sdp: SDP, vid: video, exp: Date.now() + 60_000 };
  if (room) {
    deliver(call.peer, { tcm: 'call.ginvite', ...offer, sid: call.sid, r: [call.peer, SELF] });
  } else {
    deliver(call.peer, { tcm: 'call.offer', ...offer });
  }
  await settle();
  expectRing(call, room);
}

function holdPermission(): (mic: 'granted' | 'denied') => void {
  let resolve!: (result: Awaited<ReturnType<typeof native.requestPermissions>>) => void;
  const prompt = new Promise<Awaited<ReturnType<typeof native.requestPermissions>>>(done => {
    resolve = done;
  });
  permissions.mockReturnValueOnce(prompt);
  return mic => resolve({ mic, camera: 'denied' });
}

beforeEach(async () => {
  jest.useFakeTimers();
  calling.resetCallingForTests();
  jest.clearAllMocks();
  permissions.mockReset().mockResolvedValue({ mic: 'granted', camera: 'granted' });
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.spyOn(messaging, 'onEnvelope').mockImplementation(listener => {
    receive = listener;
    return () => undefined;
  });
  jest.spyOn(messaging, 'sendCallEnvelope').mockResolvedValue(undefined);
  jest.spyOn(messaging, 'sendGroupCallEnvelope').mockResolvedValue(undefined);
  jest.spyOn(db, 'getChat').mockImplementation(async peerId =>
    ({ peerId, lastMessageAt: Date.now() }) as db.ChatRow,
  );
  jest.spyOn(db, 'loadCallSession').mockResolvedValue(null);
  jest.spyOn(db, 'saveCallSession').mockResolvedValue(undefined);
  jest.spyOn(db, 'deleteCallSession').mockResolvedValue(undefined);
  jest.spyOn(db, 'saveCallOffer').mockResolvedValue(undefined);
  jest.spyOn(db, 'deleteCallOffer').mockResolvedValue(undefined);
  jest.spyOn(db, 'startCallLog').mockResolvedValue(undefined);
  jest.spyOn(db, 'endCallLog').mockResolvedValue(undefined);
  calling.setSelfAccountId(SELF);
  stop = await calling.startCalling();
});

afterEach(() => {
  stop?.();
  calling.resetCallingForTests();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function answer(call: typeof FIRST, room: boolean, inApp: boolean): void {
  if (inApp) {
    void calling.groupCall().answer();
  } else {
    // The notification and headset both reach the same system answer event.
    nativeEvents.emit('callKitAnswer', { cid: room ? call.sid : call.cid });
  }
}

describe.each([
  { surface: 'in-app Room answer', room: true, inApp: true },
  { surface: 'notification or headset answer to a direct call', room: false, inApp: false },
  { surface: 'notification or headset answer to a Room call', room: true, inApp: false },
])('$surface', ({ room, inApp }) => {
  it.each(['granted', 'denied'] as const)(
    'waits for the microphone decision before creating media when it is %s',
    async mic => {
      await ring(FIRST, room);
      sent().mockClear();
      const resolve = holdPermission();
      answer(FIRST, room, inApp);
      await flush();

      expect(native.createAnswer).not.toHaveBeenCalled();
      expect(native.createOffer).not.toHaveBeenCalled();
      expect(permissions).toHaveBeenCalledTimes(1);
      expect(permissions).toHaveBeenCalledWith(false);
      resolve(mic);
      await flush();
      await settle();

      if (mic === 'granted') {
        expect(native.createAnswer).toHaveBeenCalledWith(FIRST.cid, SDP, false);
        expect(sent()).toHaveBeenCalledWith(
          FIRST.peer, expect.objectContaining({ tcm: 'call.answer', cid: FIRST.cid }), expect.anything(),
        );
      } else {
        expect(native.createAnswer).not.toHaveBeenCalled();
        expect(native.createOffer).not.toHaveBeenCalled();
        expect(sent()).toHaveBeenCalledWith(
          FIRST.peer, expect.objectContaining({ tcm: 'call.end', cid: FIRST.cid, r: 'decline' }),
          expect.anything(),
        );
        expect(native.endCall).toHaveBeenCalledWith(room ? FIRST.sid : FIRST.cid, 'decline');
      }
    },
  );

  it('refuses the answer without opening media when permission is cancelled', async () => {
    await ring(FIRST, room);
    permissions.mockRejectedValueOnce(Object.assign(new Error(), { code: 'permission_cancelled' }));
    answer(FIRST, room, inApp);
    await settle();

    expect(permissions).toHaveBeenCalledWith(false);
    expect(native.createAnswer).not.toHaveBeenCalled();
    expect(native.endCall).toHaveBeenCalledWith(room ? FIRST.sid : FIRST.cid, 'decline');
  });

  it.each(['granted', 'denied'] as const)(
    'keeps the replacement ringing when the first decision is %s',
    async mic => {
      await ring(FIRST, room);
      const resolve = holdPermission();
      answer(FIRST, room, inApp);
      await flush();
      expect(permissions).toHaveBeenCalledTimes(1);

      deliver(FIRST.peer, { tcm: 'call.end', cid: FIRST.cid, r: 'cancelled' });
      await settle();
      // A new Room can even reuse the old session id.
      const replacement = room ? { ...NEXT, sid: FIRST.sid } : NEXT;
      await ring(replacement, room);
      sent().mockClear();
      jest.mocked(native.endCall).mockClear();

      resolve(mic);
      await flush();
      await settle();

      expectRing(replacement, room);
      expect(native.createAnswer).not.toHaveBeenCalled();
      expect(native.createOffer).not.toHaveBeenCalled();
      expect(sent()).not.toHaveBeenCalled();
      expect(native.endCall).not.toHaveBeenCalled();
    },
  );
});

it('answers a restored Android call only after microphone permission', async () => {
  jest.spyOn(db, 'takeCallOffer').mockResolvedValue({
    cid: FIRST.cid, peerId: FIRST.peer, sdp: SDP, video: false,
    exp: Date.now() + 60_000, serverTs: Date.now(),
  });
  jest.spyOn(db, 'isRecordedAgentForRing').mockResolvedValue(false);
  const resolve = holdPermission();
  answer(FIRST, false, false);
  await flush();

  expect(native.createAnswer).not.toHaveBeenCalled();
  expect(permissions).toHaveBeenCalledWith(false);
  resolve('granted');
  await flush();
  expect(native.createAnswer).toHaveBeenCalledWith(FIRST.cid, SDP, false);
});

it.each(['distinct', 'reused'] as const)(
  'a Room becoming busy during direct restoration preserves its %s connection',
  async id => {
    const deadline = Date.now() + 60_000;
    const take = jest.spyOn(db, 'takeCallOffer').mockResolvedValue({
      cid: FIRST.cid, peerId: FIRST.peer, sdp: SDP, video: false,
      exp: deadline, serverTs: Date.now(),
    });
    jest.spyOn(db, 'isRecordedAgentForRing').mockResolvedValue(false);
    let finish!: (value: null) => void;
    const policy = jest.spyOn(db, 'getPeerRelayPref').mockImplementation(peerId =>
      peerId === FIRST.peer ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(null),
    );
    answer(FIRST, false, false);
    await flush();
    expect(take).toHaveBeenCalledWith(FIRST.cid);
    expect(policy).toHaveBeenCalledWith(FIRST.peer);
    expect(native.createAnswer).not.toHaveBeenCalled();

    const room = id === 'reused' ? { ...NEXT, sid: FIRST.cid } : NEXT;
    await ring(room, true);
    jest.mocked(native.endCall).mockClear();
    finish(null);
    await flush();

    if (id === 'distinct') {
      expect(native.endCall).toHaveBeenCalledTimes(1);
      expect(native.endCall).toHaveBeenCalledWith(FIRST.cid, 'busy');
    }
    expect(native.endCall).not.toHaveBeenCalledWith(room.sid, expect.anything());
    expect(native.createAnswer).not.toHaveBeenCalled();
    expect(permissions).not.toHaveBeenCalled();
    expectRing(room, true);
  },
);

it('joins a video Room with audio when camera permission is denied', async () => {
  await ring(FIRST, true, true);
  permissions.mockResolvedValueOnce({ mic: 'granted', camera: 'denied' });
  const answered = calling.groupCall().answer();
  await settle();
  await answered;

  expect(permissions).toHaveBeenCalledWith(true);
  expect(native.createAnswer).toHaveBeenCalledWith(FIRST.cid, SDP, false);
  expect(calling.groupCallView()).toMatchObject({ video: true, localVideoAvailable: false });
});

describe('message sounds during a call', () => {
  const arrival = { convId: 'another-conversation', spooled: false };
  const priorAppState = AppState.currentState;

  beforeEach(() => {
    AppState.currentState = 'active';
  });

  afterEach(() => {
    AppState.currentState = priorAppState;
    resetMessageSoundForTests();
  });

  it.each([
    { kind: 'direct', room: false },
    { kind: 'Room', room: true },
  ])('stays quiet during a $kind ring and chimes again afterward', async ({ room }) => {
    expect(await chimeForArrival(arrival)).toBe('chime');
    expect(playMessageTone).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(CHIME_BURST_MS + 1);
    await ring(FIRST, room);

    expect(await chimeForArrival(arrival)).toBe('in_call');
    expect(playMessageTone).toHaveBeenCalledTimes(1);

    deliver(FIRST.peer, { tcm: 'call.end', cid: FIRST.cid, r: 'cancelled' });
    await settle();
    expect(await chimeForArrival(arrival)).toBe('chime');
    expect(playMessageTone).toHaveBeenCalledTimes(2);
  });

  it('releases the sound gate when calling stops during a ring', async () => {
    await ring(FIRST, false);
    expect(await chimeForArrival(arrival)).toBe('in_call');

    stop?.();
    stop = undefined;
    expect(await chimeForArrival(arrival)).toBe('chime');
    expect(playMessageTone).toHaveBeenCalledTimes(1);
  });
});
