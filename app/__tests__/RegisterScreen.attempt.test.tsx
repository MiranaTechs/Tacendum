/**
 * One create press, from the press to the account, through the REAL
 * registration module: what can and cannot change the outcome while the
 * press is on its way.
 *
 * From the press until the attempt ends the form is frozen: the consent box,
 * the name, the photo controls and both Backs do nothing, and a photo pick
 * still on its way is dropped. Immediately before the identity is made the
 * attempt checks again that this visit of the screen, the session, the
 * consent box and the app being in front all still hold; any one of them
 * failing makes nothing and thaws the form.
 *
 * Each case holds one step open (the system's notification answer, or the
 * read of whether an identity exists), does something to the screen, then
 * lets the step finish, and reads what was made: no key, no sign-in request,
 * no profile write. The network is the only thing replaced, at the api
 * module; the key store is the native mock, whose reads the cases hold.
 */

jest.mock('../src/ws', () => {
  class WsClient {
    onFrame() {}
    onState() {}
    start() {}
    stop() {}
    suspend() {}
    resume() {}
    send() {
      return true;
    }
    get isOpen() {
      return false;
    }
  }
  return { WsClient };
});

import React from 'react';
import { AppState, BackHandler, Platform } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as native from 'tacendum-call';
import * as network from '../src/api';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import * as media from '../src/media';
import { messaging } from '../src/messaging';
import { RegisterScreen } from '../src/screens/RegisterScreen';
import { session } from '../src/session';

interface FakeDb {
  name: string;
  execute: jest.Mock;
  close: jest.Mock;
}
const sqlite = (
  jest.requireMock('@op-engineering/op-sqlite') as {
    __sqlite: { instances: Map<string, FakeDb>; reset: () => void };
  }
).__sqlite;
const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
  hasIdentity: jest.Mock;
  generateAndStoreKeys: jest.Mock;
  existingKeysForUpload: jest.Mock;
};

const USER_ID = '01KYDBSSDJSPC9J0E5N2AWMJ5Y';
const KEYS = { identityKey: 'aWRlbnRpdHk=', registrationId: 7 };
const PHOTO_A = 'QUFBQQ==';
const PHOTO_B = 'QkJCQg==';

/** Answer the `profile` kv table from a map so registration's own reads see
 * its own writes. A transaction's writes land only at its COMMIT, and a
 * ROLLBACK drops them, as SQLite's do; its own reads see them before that. */
function fakeProfileKv(name: string): Map<string, string> {
  const kv = new Map<string, string>();
  const file = sqlite.instances.get(name)!;
  const base = file.execute.getMockImplementation()!;
  let open: Map<string, string> | null = null;
  const visible = () => (open ? new Map([...kv, ...open]) : kv);
  file.execute.mockImplementation((sql: unknown, params?: unknown[]) => {
    const s = String(sql);
    const p = (params ?? []) as string[];
    if (s === 'BEGIN IMMEDIATE') {
      open = new Map();
      return { rows: [] };
    }
    if (s === 'COMMIT') {
      for (const [key, value] of open ?? []) kv.set(key, value);
      open = null;
      return { rows: [] };
    }
    if (s === 'ROLLBACK') {
      open = null;
      return { rows: [] };
    }
    if (s.includes('INSERT OR REPLACE INTO profile')) {
      (open ?? kv).set(p[0]!, p[1]!);
      return { rows: [] };
    }
    if (s.includes('SELECT key, value FROM profile')) {
      return { rows: [...visible()].map(([key, value]) => ({ key, value })) };
    }
    if (s.includes('SELECT value FROM profile WHERE key = ?')) {
      const value = visible().get(p[0]!);
      return { rows: value === undefined ? [] : [{ value }] };
    }
    return base(sql, params);
  });
  return kv;
}

let profileKv: Map<string, string>;
const APP_STATE_BEFORE = AppState.currentState;
let appStateHandlers: Array<(next: string) => void>;
let backHandlers: Array<() => boolean>;
let trees: ReactTestRenderer.ReactTestRenderer[];

async function flush(): Promise<void> {
  for (let i = 0; i < 200; i++) await Promise.resolve();
}

async function mount(
  onBack = jest.fn(),
  checkForUpdate?: () => Promise<boolean>,
  onRegistered: jest.Mock = jest.fn(),
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <RegisterScreen
        onBack={onBack}
        onRegistered={onRegistered}
        checkForUpdate={checkForUpdate}
      />,
    );
  });
  trees.push(tree);
  return tree;
}

const nodes = (tree: ReactTestRenderer.ReactTestRenderer, id: string) =>
  tree.root.findAllByProps({ testID: id });
const propOf = (tree: ReactTestRenderer.ReactTestRenderer, id: string, prop: string) => {
  const node = nodes(tree, id).find(n => n.props[prop] !== undefined);
  if (!node) throw new Error(`no node with testID ${id} carries ${prop}`);
  return node.props[prop];
};
async function press(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  await ReactTestRenderer.act(async () => {
    propOf(tree, id, 'onPress')();
    await flush();
  });
}
async function unmount(tree: ReactTestRenderer.ReactTestRenderer) {
  await ReactTestRenderer.act(async () => {
    tree.unmount();
  });
}
/** The app's state changes: React Native updates `currentState` first, then
 * tells the listeners. */
async function appGoes(next: string) {
  await ReactTestRenderer.act(async () => {
    AppState.currentState = next as typeof AppState.currentState;
    for (const handler of appStateHandlers) handler(next);
    await flush();
  });
}
const busy = (tree: ReactTestRenderer.ReactTestRenderer) =>
  (propOf(tree, 'create-identity', 'accessibilityState') as { busy: boolean }).busy;

/** Steps still held when a case ends, let go after it: registrations run
 * one at a time, so a step left held would hold the next case's too. */
let stillHeld: Array<() => void> = [];

/** A step held open until the test lets it finish. */
function held<T>(atEnd?: T): { promise: Promise<T>; release: (value: T) => void } {
  let release!: (value: T) => void;
  const promise = new Promise<T>(resolve => {
    release = resolve;
  });
  if (atEnd !== undefined) stillHeld.push(() => release(atEnd));
  return { promise, release };
}

/** Hold the system's notification answer. */
function holdTheQuestion() {
  const step = held<string>('granted');
  (native.requestNotificationPermission as jest.Mock).mockReturnValueOnce(step.promise);
  return step;
}

/** Hold registration's read of whether this device already has an identity. */
function holdTheIdentityRead() {
  const step = held<boolean>(false);
  crypto.hasIdentity.mockReturnValueOnce(step.promise);
  return step;
}

/** Nothing was made: no key, no sign-in, no profile row. */
function expectNothingMade() {
  expect(crypto.generateAndStoreKeys).not.toHaveBeenCalled();
  expect(crypto.existingKeysForUpload).not.toHaveBeenCalled();
  expect(network.apiAuthChallenge).not.toHaveBeenCalled();
  expect(network.apiAuth).not.toHaveBeenCalled();
  expect(network.apiUploadKeys).not.toHaveBeenCalled();
  expect(profileKv.has('userId')).toBe(false);
}

/** Every profile value written, and every argument sent, as one string. */
function everythingWrittenOrSent(): string {
  const writes = [...sqlite.instances.values()].flatMap(file =>
    file.execute.mock.calls.map(call => JSON.stringify(call)),
  );
  const sent = Object.values(network)
    .filter(fn => jest.isMockFunction(fn))
    .flatMap(fn => (fn as jest.Mock).mock.calls.map(call => JSON.stringify(call)));
  return [...writes, ...sent].join('\n');
}

beforeEach(async () => {
  trees = [];
  messaging.stop();
  resetCallingForTests();
  await db.close();
  sqlite.reset();
  session.setMode('real');
  db.setWorkspace('real');
  await db.initDb();
  profileKv = fakeProfileKv('tacendum.sqlite');
  crypto.__keychain.clear();
  crypto.hasIdentity.mockReset().mockResolvedValue(false);
  crypto.generateAndStoreKeys.mockReset().mockResolvedValue(KEYS);
  crypto.existingKeysForUpload.mockReset().mockResolvedValue(KEYS);
  jest.spyOn(network, 'apiAuthChallenge').mockResolvedValue({ challenge: 'Y2hhbGxlbmdl' });
  jest.spyOn(network, 'apiAuth').mockResolvedValue({ userId: USER_ID, authToken: 'token' });
  jest.spyOn(network, 'apiUploadKeys').mockResolvedValue(undefined);
  // The person is pressing, so the app is in front.
  AppState.currentState = 'active';
  appStateHandlers = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _type: string,
    handler: (next: string) => void,
  ) => {
    appStateHandlers.push(handler);
    return { remove: jest.fn() };
  }) as unknown as typeof AppState.addEventListener);
  backHandlers = [];
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation(((
    _type: string,
    handler: () => boolean,
  ) => {
    backHandlers.push(handler);
    return { remove: jest.fn() };
  }) as unknown as typeof BackHandler.addEventListener);
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    for (const tree of trees) {
      try {
        tree.unmount();
      } catch {
        // Already unmounted by the case.
      }
    }
  });
  for (const release of stillHeld) release();
  stillHeld = [];
  await flush();
  messaging.stop();
  await db.close();
  jest.restoreAllMocks();
  crypto.hasIdentity.mockReset().mockResolvedValue(false);
  resetCallingForTests();
  AppState.currentState = APP_STATE_BEFORE;
});

describe('a press that ends before the identity is made makes nothing', () => {
  it('leaving the screen while the system question is open makes nothing', async () => {
    const question = holdTheQuestion();
    const tree = await mount();
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await unmount(tree);
    await ReactTestRenderer.act(async () => {
      question.release('granted');
      await flush();
    });
    expectNothingMade();
  });

  it('leaving the screen while the identity read is held makes nothing', async () => {
    const read = holdTheIdentityRead();
    const tree = await mount();
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    expect(crypto.hasIdentity).toHaveBeenCalled();
    await unmount(tree);
    await ReactTestRenderer.act(async () => {
      read.release(false);
      await flush();
    });
    expectNothingMade();
  });

  it('a session that ends while the identity read is held makes nothing', async () => {
    const read = holdTheIdentityRead();
    const tree = await mount();
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    session.advanceEpoch();
    await ReactTestRenderer.act(async () => {
      read.release(false);
      await flush();
    });
    expectNothingMade();
  });

  it('the app going to the background while the identity read is held makes nothing, and the form thaws', async () => {
    const read = holdTheIdentityRead();
    const tree = await mount();
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await appGoes('background');
    await appGoes('active');
    await ReactTestRenderer.act(async () => {
      read.release(false);
      await flush();
    });
    expectNothingMade();
    expect(busy(tree)).toBe(false);
    expect(nodes(tree, 'register-error')).toHaveLength(0);
  });

  it('an update check that turns this build away at the moment of creation makes nothing', async () => {
    const checkForUpdate = jest.fn(async () => false);
    const tree = await mount(jest.fn(), checkForUpdate);
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    expect(checkForUpdate).toHaveBeenCalledTimes(1);
    // Asked after the identity read, as the last thing before the key.
    expect(crypto.hasIdentity.mock.invocationCallOrder[0]!).toBeLessThan(
      checkForUpdate.mock.invocationCallOrder[0]!,
    );
    expectNothingMade();
  });

  it('the system question making the app inactive is not leaving it', async () => {
    const question = holdTheQuestion();
    const tree = await mount();
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await appGoes('inactive');
    await appGoes('active');
    await ReactTestRenderer.act(async () => {
      question.release('granted');
      await flush();
    });
    expect(crypto.generateAndStoreKeys).toHaveBeenCalledTimes(1);
    expect(profileKv.get('userId')).toBe(USER_ID);
  });

  it('the app going to the background while the answer is still out ends the press at once', async () => {
    // The answer never comes: a lost callback must not hold the form.
    holdTheQuestion();
    const tree = await mount();
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    expect(busy(tree)).toBe(true);
    await appGoes('background');
    expect(busy(tree)).toBe(false);
    expectNothingMade();
  });

  it('a screen opened again while the earlier visit is still reading makes exactly one identity, for the visit on screen', async () => {
    const read = holdTheIdentityRead();
    const first = await mount();
    await press(first, 'register-consent');
    await press(first, 'create-identity');
    await unmount(first);

    const second = await mount();
    await press(second, 'register-consent');
    await press(second, 'create-identity');
    await ReactTestRenderer.act(async () => {
      read.release(false);
      await flush();
    });
    await ReactTestRenderer.act(flush);
    expect(crypto.generateAndStoreKeys).toHaveBeenCalledTimes(1);
    expect(network.apiAuth).toHaveBeenCalledTimes(1);
    expect(profileKv.get('userId')).toBe(USER_ID);
  });
});

describe('the form is frozen from the press until the attempt ends', () => {
  it('a second press while the identity read is held starts nothing', async () => {
    const read = holdTheIdentityRead();
    const tree = await mount();
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await press(tree, 'create-identity');
    await ReactTestRenderer.act(async () => {
      read.release(false);
      await flush();
    });
    expect(crypto.hasIdentity).toHaveBeenCalledTimes(1);
    expect(crypto.generateAndStoreKeys).toHaveBeenCalledTimes(1);
  });

  it('the consent box cannot be unticked while the press is out', async () => {
    const read = holdTheIdentityRead();
    const tree = await mount();
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await press(tree, 'register-consent');
    const state = propOf(tree, 'register-consent', 'accessibilityState') as {
      checked: boolean;
      disabled: boolean;
    };
    expect(state).toEqual({ checked: true, disabled: true });
    await ReactTestRenderer.act(async () => {
      read.release(false);
      await flush();
    });
    // The account that is made is made with the consent that stood.
    expect(crypto.generateAndStoreKeys).toHaveBeenCalledTimes(1);
  });

  it('both Backs do nothing while the press is out', async () => {
    const onBack = jest.fn();
    holdTheIdentityRead();
    const tree = await mount(onBack);
    const hardwareBack = backHandlers[backHandlers.length - 1]!;
    expect(hardwareBack()).toBe(false);
    expect(nodes(tree, 'register-name').length).toBeGreaterThan(0);
    const chevronsBefore = tree.root.findAll(
      n => n.props.accessibilityLabel === 'Back' && typeof n.props.onPress === 'function',
    );
    expect(chevronsBefore.length).toBeGreaterThan(0);

    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    expect(hardwareBack()).toBe(true);
    const chevronsDuring = tree.root.findAll(
      n => n.props.accessibilityLabel === 'Back' && typeof n.props.onPress === 'function',
    );
    expect(chevronsDuring).toHaveLength(0);
    expect(onBack).not.toHaveBeenCalled();
    expect(propOf(tree, 'register-name', 'editable')).toBe(false);
  });

  it('a photo removed while the press is out stays, so the photo saved is the one on screen', async () => {
    jest.spyOn(media, 'pickImage').mockResolvedValue({ base64: PHOTO_A, width: 1, height: 1 });
    const read = holdTheIdentityRead();
    const tree = await mount();
    await press(tree, 'register-add-photo');
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    expect(propOf(tree, 'register-remove-photo', 'disabled')).toBe(true);
    await press(tree, 'register-remove-photo');
    expect(propOf(tree, 'register-add-photo', 'accessibilityLabel')).toBe('Change photo');
    await ReactTestRenderer.act(async () => {
      read.release(false);
      await flush();
    });
    // What is on screen is what was stored: the photo was never removed.
    expect(profileKv.get('avatarB64')).toBe(PHOTO_A);
  });

  it('a photo replaced while the press is out is not picked, so nothing but the photo on screen is saved or sent', async () => {
    const pick = jest
      .spyOn(media, 'pickImage')
      .mockResolvedValueOnce({ base64: PHOTO_A, width: 1, height: 1 })
      .mockResolvedValueOnce({ base64: PHOTO_B, width: 1, height: 1 });
    const read = holdTheIdentityRead();
    const tree = await mount();
    await press(tree, 'register-add-photo');
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await press(tree, 'register-add-photo');
    expect(pick).toHaveBeenCalledTimes(1);
    await ReactTestRenderer.act(async () => {
      read.release(false);
      await flush();
    });
    expect(profileKv.get('avatarB64')).toBe(PHOTO_A);
    expect(everythingWrittenOrSent()).not.toContain(PHOTO_B);
  });

  it('a photo pick that answers after the press is dropped: not shown, not saved, not sent', async () => {
    const picked = held<{ base64: string; width: number; height: number }>();
    jest.spyOn(media, 'pickImage').mockReturnValueOnce(picked.promise);
    const tree = await mount();
    await press(tree, 'register-consent');
    await press(tree, 'register-add-photo');
    await press(tree, 'create-identity');
    await ReactTestRenderer.act(async () => {
      picked.release({ base64: PHOTO_B, width: 1, height: 1 });
      await flush();
    });
    await ReactTestRenderer.act(flush);
    expect(propOf(tree, 'register-add-photo', 'accessibilityLabel')).toBe('Add photo');
    expect(profileKv.get('userId')).toBe(USER_ID);
    expect(everythingWrittenOrSent()).not.toContain(PHOTO_B);
    expect(tree.root.findAll(n => n.props.photoB64 === PHOTO_B)).toHaveLength(0);
  });
});

describe('the identity is made only while the app is active', () => {
  it('an app made inactive while the last check is held makes nothing until it is active again, then exactly one identity', async () => {
    const check = held<boolean>(true);
    const checkForUpdate = jest.fn(() => check.promise);
    const tree = await mount(jest.fn(), checkForUpdate);
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    expect(checkForUpdate).toHaveBeenCalledTimes(1);
    await appGoes('inactive');
    await ReactTestRenderer.act(async () => {
      check.release(true);
      await flush();
    });
    expectNothingMade();
    expect(busy(tree)).toBe(true);
    await appGoes('active');
    expect(crypto.generateAndStoreKeys).toHaveBeenCalledTimes(1);
    expect(network.apiAuth).toHaveBeenCalledTimes(1);
    expect(profileKv.get('userId')).toBe(USER_ID);
  });

  it('on Android, a notification answer that comes back while the app is in the background makes nothing until the visit is active again, then exactly one identity', async () => {
    const os = Platform.OS;
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    try {
      const question = holdTheQuestion();
      const tree = await mount();
      await press(tree, 'register-consent');
      await press(tree, 'create-identity');
      // The question pauses the activity, which React Native reports as the
      // background, so this move does not end the press.
      await appGoes('background');
      await ReactTestRenderer.act(async () => {
        question.release('granted');
        await flush();
      });
      expectNothingMade();
      expect(busy(tree)).toBe(true);
      await appGoes('active');
      expect(crypto.generateAndStoreKeys).toHaveBeenCalledTimes(1);
      expect(network.apiAuth).toHaveBeenCalledTimes(1);
      expect(profileKv.get('userId')).toBe(USER_ID);
    } finally {
      Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
    }
  });

  it('the update check is asked again once the app is back, so a floor raised while it was away makes nothing', async () => {
    const checkForUpdate = jest.fn(async () => true);
    const read = holdTheIdentityRead();
    const tree = await mount(jest.fn(), checkForUpdate);
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await appGoes('inactive');
    await ReactTestRenderer.act(async () => {
      read.release(false);
      await flush();
    });
    expect(checkForUpdate).toHaveBeenCalledTimes(1);
    checkForUpdate.mockResolvedValueOnce(false);
    await appGoes('active');
    expect(checkForUpdate).toHaveBeenCalledTimes(2);
    expectNothingMade();
    expect(busy(tree)).toBe(false);
  });

  it('a visit that ends while the app is away makes nothing, even when the app comes back', async () => {
    const read = holdTheIdentityRead();
    const tree = await mount();
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await appGoes('inactive');
    await ReactTestRenderer.act(async () => {
      read.release(false);
      await flush();
    });
    await unmount(tree);
    await appGoes('active');
    expectNothingMade();
  });

  it('leaving for the background while the app is away ends the press: nothing is made, and the form thaws with nothing to report', async () => {
    const read = holdTheIdentityRead();
    const tree = await mount();
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await appGoes('inactive');
    await ReactTestRenderer.act(async () => {
      read.release(false);
      await flush();
    });
    await appGoes('background');
    await appGoes('active');
    expectNothingMade();
    expect(busy(tree)).toBe(false);
    expect(nodes(tree, 'register-error')).toHaveLength(0);
  });
});

describe('what the screen says about the name and photo is what was stored', () => {
  /** Fail the first read of the profile that follows the set-up card's
   * writes. */
  function failTheReadAfterTheWrites() {
    const file = sqlite.instances.get('tacendum.sqlite')!;
    const run = file.execute.getMockImplementation()!;
    let written = false;
    let failed = false;
    file.execute.mockImplementation((sql: unknown, params?: unknown[]) => {
      const s = String(sql);
      if (s.includes('INSERT OR REPLACE INTO profile') && (params as string[])[0] === 'namingSettled') {
        written = true;
      } else if (written && !failed && s.includes('SELECT key, value FROM profile')) {
        failed = true;
        throw new Error('read failed');
      }
      return run(sql, params);
    });
  }

  async function createWithNameAndPhoto(onRegistered: jest.Mock) {
    jest.spyOn(media, 'pickImage').mockResolvedValue({ base64: PHOTO_A, width: 1, height: 1 });
    const tree = await mount(jest.fn(), undefined, onRegistered);
    await press(tree, 'register-add-photo');
    await ReactTestRenderer.act(async () => {
      propOf(tree, 'register-name', 'onChangeText')('Ada');
    });
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    return tree;
  }

  it('a read that fails after the card is written: the screen says they were not saved, and none of the name, the photo or the reminder answer is stored', async () => {
    failTheReadAfterTheWrites();
    const tree = await createWithNameAndPhoto(jest.fn());
    expect(profileKv.get('userId')).toBe(USER_ID);
    expect(nodes(tree, 'register-profile-error').length).toBeGreaterThan(0);
    expect(profileKv.get('displayName')).toBe('');
    expect(profileKv.get('avatarB64')).toBe('');
    expect(profileKv.get('profileVersion')).toBe('0');
    expect(profileKv.has('namingSettled')).toBe(false);
  });

  it('Try again then saves them, and Chats opens with the profile as stored', async () => {
    failTheReadAfterTheWrites();
    const onRegistered = jest.fn();
    const tree = await createWithNameAndPhoto(onRegistered);
    await press(tree, 'register-profile-retry');
    expect(profileKv.get('displayName')).toBe('Ada');
    expect(profileKv.get('avatarB64')).toBe(PHOTO_A);
    expect(profileKv.get('namingSettled')).toBe('1');
    const settled = await onRegistered.mock.calls[0][1];
    expect(settled).toMatchObject({ userId: USER_ID, displayName: 'Ada', avatarB64: PHOTO_A });
    expect(String(settled.profileVersion)).toBe(profileKv.get('profileVersion'));
  });

  it('Not now opens Chats with the account as it was stored: no name, no photo, and the reminder still owed', async () => {
    failTheReadAfterTheWrites();
    const onRegistered = jest.fn();
    const tree = await createWithNameAndPhoto(onRegistered);
    await press(tree, 'register-profile-skip');
    const settled = await onRegistered.mock.calls[0][1];
    expect(settled).toMatchObject({ userId: USER_ID, displayName: '', avatarB64: '', profileVersion: 0 });
    expect(profileKv.get('displayName')).toBe('');
    expect(profileKv.get('avatarB64')).toBe('');
    expect(profileKv.has('namingSettled')).toBe(false);
  });
});

describe('a key the first press made, and a second press', () => {
  it('a first press that makes the key and fails at the server, then a second: the name and photo are saved once and the reminder is settled, as for a new account', async () => {
    jest.spyOn(media, 'pickImage').mockResolvedValue({ base64: PHOTO_A, width: 1, height: 1 });
    crypto.generateAndStoreKeys.mockImplementation(async () => {
      crypto.hasIdentity.mockResolvedValue(true);
      return KEYS;
    });
    (network.apiAuthChallenge as jest.Mock).mockRejectedValueOnce(new Error('offline'));
    const saveCard = jest.spyOn(db, 'saveSetUpProfileCard');
    const onRegistered = jest.fn();
    const tree = await mount(jest.fn(), undefined, onRegistered);
    await press(tree, 'register-add-photo');
    await ReactTestRenderer.act(async () => {
      propOf(tree, 'register-name', 'onChangeText')('Ada');
    });
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    expect(nodes(tree, 'register-error').length).toBeGreaterThan(0);
    expect(profileKv.has('userId')).toBe(false);

    await press(tree, 'create-identity');
    expect(crypto.generateAndStoreKeys).toHaveBeenCalledTimes(1);
    expect(crypto.existingKeysForUpload).toHaveBeenCalledTimes(1);
    const settled = await onRegistered.mock.calls[0][1];
    expect(settled).toMatchObject({ userId: USER_ID, displayName: 'Ada', avatarB64: PHOTO_A });
    expect(saveCard).toHaveBeenCalledTimes(1);
    expect(profileKv.get('displayName')).toBe('Ada');
    expect(profileKv.get('avatarB64')).toBe(PHOTO_A);
    expect(Number(profileKv.get('profileVersion'))).toBeGreaterThan(0);
    expect(profileKv.get('namingSettled')).toBe('1');
  });
});
