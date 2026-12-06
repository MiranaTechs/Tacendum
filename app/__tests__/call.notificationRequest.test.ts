import { AppState } from 'react-native';
import * as native from 'tacendum-call';
import * as calling from '../src/call';

/**
 * The notification question and call start-up, taken apart.
 *
 * `startCalling()` runs from a mount effect, before the lock screen has an
 * answer, because everything it does is the ring path: the event
 * subscriptions, the controller start that registers for VoIP wakes, and the
 * flush that hands over whatever CallKit raised before JavaScript existed.
 * Its last step is the interactive notification question. On a device that
 * already holds an account that step stays exactly where it is, in the same
 * order, because on iOS the same call also registers for message alerts on
 * every launch. On a device with no account nothing can be delivered yet, so
 * the question waits for the create press on the set-up screen, where it is
 * explained.
 *
 * These cases drive the real `startCalling` against the native mock and read
 * the order of every native call it made, including the subscriptions.
 */

const crypto = jest.requireMock('tacendum-crypto') as { hasIdentity: jest.Mock };
const install = (
  jest.requireMock('../src/install') as { __install: { firstRun: boolean } }
).__install;
const events = (native as unknown as { events: Record<string, unknown> }).events;

/** Every native call `startCalling` made, in the order it made them. */
function nativeCallsInOrder(): string[] {
  const entries: Array<[number, string]> = [];
  const collect = (name: string, fn: unknown) => {
    if (!jest.isMockFunction(fn)) return;
    for (const order of fn.mock.invocationCallOrder) entries.push([order, name]);
  };
  for (const [name, fn] of Object.entries(native)) collect(name, fn);
  for (const [name, fn] of Object.entries(events)) collect(`events.${name}`, fn);
  collect('AppState.addEventListener', AppState.addEventListener);
  return entries.sort((a, b) => a[0] - b[0]).map(([, name]) => name);
}

/** The start-up sequence up to and including the flush of pending native
 * events: the part of call readiness that must never move. */
const RING_PATH = [
  'events.iceCandidate',
  'events.iceState',
  'events.callKitAnswer',
  'events.callKitEnd',
  'events.callKitMute',
  'events.callKitAudioActivated',
  'events.devicePressure',
  'events.voipPush',
  'events.voipTokenUpdated',
  'events.alertTokenUpdated',
  'AppState.addEventListener',
  'registerForVoipPush',
  'flushPendingEvents',
];

let teardown: (() => void) | undefined;

beforeEach(() => {
  calling.resetCallingForTests();
  jest.clearAllMocks();
  for (const name of Object.keys(events)) {
    jest.spyOn(events as Record<string, () => unknown>, name);
  }
  jest.spyOn(AppState, 'addEventListener');
});

afterEach(() => {
  teardown?.();
  teardown = undefined;
  calling.resetCallingForTests();
  jest.restoreAllMocks();
  crypto.hasIdentity.mockResolvedValue(false);
  install.firstRun = false;
});

describe('a launch on a device that holds an account', () => {
  it('makes every start-up call in the established order and asks last', async () => {
    crypto.hasIdentity.mockResolvedValue(true);
    teardown = await calling.startCalling();
    expect(nativeCallsInOrder()).toEqual([...RING_PATH, 'requestNotificationPermission']);
  });

  it('asks when the identity check cannot answer, as if an account were there', async () => {
    crypto.hasIdentity.mockRejectedValue(new Error('io'));
    teardown = await calling.startCalling();
    expect(nativeCallsInOrder()).toEqual([...RING_PATH, 'requestNotificationPermission']);
  });

  it('does not ask a second time when the create press comes later in the process', async () => {
    crypto.hasIdentity.mockResolvedValue(true);
    teardown = await calling.startCalling();
    await calling.requestNotificationPermission();
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1);
  });
});

describe('a launch on a device with no account', () => {
  it('makes every ring-path call in the same order and never asks', async () => {
    crypto.hasIdentity.mockResolvedValue(false);
    teardown = await calling.startCalling();
    expect(nativeCallsInOrder()).toEqual(RING_PATH);
    expect(native.requestNotificationPermission).not.toHaveBeenCalled();
  });

  it('leaves the question to the create press, which asks once', async () => {
    crypto.hasIdentity.mockResolvedValue(false);
    teardown = await calling.startCalling();
    expect(calling.notificationQuestionAsked()).toBe(false);

    await expect(calling.requestNotificationPermission()).resolves.toBe('granted');
    await expect(calling.requestNotificationPermission()).resolves.toBe('granted');
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1);
    expect(calling.notificationQuestionAsked()).toBe(true);
  });
});

describe('a launch on a device with App Lock set up', () => {
  // The launch tells start-up what its own read of the lock found, so the
  // key store is not asked before the lock has its answer.
  beforeEach(() => {
    crypto.hasIdentity.mockClear();
  });

  it('starts up as for any account, asking last, and never asks the key store whether an identity exists', async () => {
    crypto.hasIdentity.mockResolvedValue(false);
    teardown = await calling.startCalling(Promise.resolve({ enabled: true }));
    expect(nativeCallsInOrder()).toEqual([...RING_PATH, 'requestNotificationPermission']);
    expect(crypto.hasIdentity).not.toHaveBeenCalled();
  });

  it('a lock that could not be read counts as an account too, and the key store is still not asked', async () => {
    teardown = await calling.startCalling(Promise.resolve({ enabled: null }));
    expect(nativeCallsInOrder()).toEqual([...RING_PATH, 'requestNotificationPermission']);
    expect(crypto.hasIdentity).not.toHaveBeenCalled();
  });

  it('waits for the launch’s read of the lock before it decides, and asks after the flush', async () => {
    let tell!: (answer: calling.LaunchLock) => void;
    const read = new Promise<calling.LaunchLock>(resolve => {
      tell = resolve;
    });
    const starting = calling.startCalling(read);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(native.flushPendingEvents).toHaveBeenCalled();
    expect(native.requestNotificationPermission).not.toHaveBeenCalled();
    tell({ enabled: true });
    teardown = await starting;
    expect(nativeCallsInOrder()).toEqual([...RING_PATH, 'requestNotificationPermission']);
    expect(crypto.hasIdentity).not.toHaveBeenCalled();
  });

  // The first launch after an install asks the key store anyway, in its
  // reinstall check, and tells start-up that check's answer: start-up uses it
  // and does not ask the key store a second time.
  it('the first launch after an install takes the reinstall check’s answer, and asks nothing when there is no identity', async () => {
    install.firstRun = true;
    crypto.hasIdentity.mockResolvedValue(true);
    teardown = await calling.startCalling(
      Promise.resolve({ enabled: true, identityPresent: false }),
    );
    expect(crypto.hasIdentity).not.toHaveBeenCalled();
    expect(nativeCallsInOrder()).toEqual(RING_PATH);
  });

  it('the first launch after an install takes the reinstall check’s answer, and asks the question when the identity is there', async () => {
    install.firstRun = true;
    crypto.hasIdentity.mockResolvedValue(false);
    teardown = await calling.startCalling(
      Promise.resolve({ enabled: true, identityPresent: true }),
    );
    expect(crypto.hasIdentity).not.toHaveBeenCalled();
    expect(nativeCallsInOrder()).toEqual([...RING_PATH, 'requestNotificationPermission']);
  });
});

describe('a launch with no App Lock', () => {
  it('asks the key store, as before, and asks the question for the account it finds', async () => {
    crypto.hasIdentity.mockClear().mockResolvedValue(true);
    teardown = await calling.startCalling(Promise.resolve({ enabled: false }));
    expect(crypto.hasIdentity).toHaveBeenCalledTimes(1);
    expect(nativeCallsInOrder()).toEqual([...RING_PATH, 'requestNotificationPermission']);
  });

  it('asks nothing on a device with no identity', async () => {
    crypto.hasIdentity.mockClear().mockResolvedValue(false);
    teardown = await calling.startCalling(Promise.resolve({ enabled: false }));
    expect(crypto.hasIdentity).toHaveBeenCalledTimes(1);
    expect(nativeCallsInOrder()).toEqual(RING_PATH);
  });
});

describe('the question on its own', () => {
  it('reports a refusal as an answer', async () => {
    (native.requestNotificationPermission as jest.Mock).mockResolvedValueOnce('denied');
    await expect(calling.requestNotificationPermission()).resolves.toBe('denied');
  });

  it('reads a failed request as a refusal rather than throwing', async () => {
    (native.requestNotificationPermission as jest.Mock).mockRejectedValueOnce(
      new Error('no host'),
    );
    await expect(calling.requestNotificationPermission()).resolves.toBe('denied');
  });

  it('a request whose answer never came back can be forgotten, and the next one asks the system again', async () => {
    (native.requestNotificationPermission as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
    void calling.requestNotificationPermission();
    expect(calling.notificationQuestionUnanswered()).toBe(true);
    calling.forgetUnansweredNotificationQuestion();
    expect(calling.notificationQuestionAsked()).toBe(false);
    await expect(calling.requestNotificationPermission()).resolves.toBe('granted');
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(2);
    expect(calling.notificationQuestionUnanswered()).toBe(false);
  });

  it('a request that has had its answer is kept: nothing is asked twice', async () => {
    await calling.requestNotificationPermission();
    calling.forgetUnansweredNotificationQuestion();
    expect(calling.notificationQuestionAsked()).toBe(true);
    await calling.requestNotificationPermission();
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1);
  });

  it('shares one request between two callers that ask at the same moment', async () => {
    let answer!: (value: string) => void;
    (native.requestNotificationPermission as jest.Mock).mockReturnValueOnce(
      new Promise<string>(resolve => {
        answer = resolve;
      }),
    );
    const first = calling.requestNotificationPermission();
    const second = calling.requestNotificationPermission();
    answer('granted');
    await expect(Promise.all([first, second])).resolves.toEqual(['granted', 'granted']);
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1);
  });
});
