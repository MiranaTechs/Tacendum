/**
 * The foreground lock check fails CLOSED (the lock design meets the
 * fail-closed rule).
 *
 * On every background→active edge the app asks `lock.status()` whether an
 * autolock is owed. That read is the verdict the whole branch turns on, and
 * an earlier revision caught a rejection into `{enabled: false}` — so ANY
 * secret-storage error (an iOS Keychain hiccup, the Android Keystore store
 * throwing on a present-but-unreadable value) resumed the workspace and the
 * transport, bypassing an elapsed autolock. A Keychain error must not
 * unlock, on either platform: a rejection now RELOCKS — workspace closed,
 * socket down — and the cost is one lock-screen tap once the store answers
 * again.
 *
 * This file runs the branch under the default (iOS) platform on purpose:
 * the branch is shared, and the fail-closed rule is platform-blind.
 */

jest.mock('../src/ws', () => {
  const calls = {
    start: jest.fn(),
    stop: jest.fn(),
    send: jest.fn((_frame: unknown) => true),
    running: false,
  };
  class WsClient {
    onFrame(_cb: (f: unknown) => void) {}
    onState(_cb: (s: string) => void) {}
    start(token: string) {
      calls.running = true;
      calls.start(token);
    }
    stop() {
      calls.running = false;
      calls.stop();
    }
    suspend() {
      calls.running = false;
      calls.stop();
    }
    send(frame: unknown) {
      return calls.send(frame) as boolean;
    }
    get isOpen() {
      return false;
    }
  }
  return { WsClient, __ws: { calls } };
});

jest.mock('../src/registration', () => ({
  hasPendingAccountDeletion: jest.fn(async () => false),
  clearStaleInstallationCredentials: jest.fn(async () => undefined),
  createOrRestoreAccount: jest.fn(),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { AppState } from 'react-native';
import App from '../App';
import { readInbox } from 'tacendum-crypto';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import { downloadBlob } from '../src/api';
import { messaging } from '../src/messaging';
import { createOrRestoreAccount } from '../src/registration';
import { session } from '../src/session';
import * as calling from '../src/call';
import { SettingsScreen } from '../src/screens/SettingsScreen';

interface FakeDb {
  name: string;
  execute: jest.Mock;
  close: jest.Mock;
}
const sqlite = (
  jest.requireMock('@op-engineering/op-sqlite') as {
    __sqlite: {
      opened: string[];
      instances: Map<string, FakeDb>;
      reset: () => void;
    };
  }
).__sqlite;
const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
  getSecret: jest.Mock;
  hasIdentity: jest.Mock;
  identityPublicKey: jest.Mock;
};
const ws = jest.requireMock('../src/ws') as {
  __ws: {
    calls: { start: jest.Mock; stop: jest.Mock; send: jest.Mock; running: boolean };
  };
};
const createOrRestoreAccountMock =
  createOrRestoreAccount as jest.MockedFunction<typeof createOrRestoreAccount>;

const USER_ID = '01KYDBSSDJSPC9J0E5N2AWMJ5Y';
const PROFILE: db.ProfileRow = {
  userId: USER_ID,
  registrationId: 7,
  displayName: 'Me',
  about: '',
  avatarB64: '',
  profileVersion: 3,
};

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

function seedWorkspaceWithProfile(
  name = 'tacendum.sqlite',
  profile = PROFILE,
): FakeDb {
  const instance: FakeDb = {
    name,
    execute: jest.fn(async (sql: string) => {
      const s = String(sql);
      if (s.includes('FROM profile')) {
        return {
          rows: Object.entries(profile).map(([key, value]) => ({
            key,
            value: String(value),
          })),
        };
      }
      if (s.includes('PRAGMA table_info(attachments')) {
        return { rows: [{ name: 'direction' }] };
      }
      if (s.includes('PRAGMA table_info(reactions')) {
        return { rows: [{ name: 'targetDirection' }, { name: 'reactorId' }] };
      }
      if (s.includes('PRAGMA table_info(pending_revisions')) {
        return { rows: [{ name: 'writerId' }] };
      }
      return { rows: [] };
    }),
    close: jest.fn(),
  };
  sqlite.instances.set(name, instance);
  return instance;
}

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
/** Every AppState subscriber the app registered, so the test can be the OS. */
let appStateListeners: ((next: string) => void)[] = [];

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

async function renderApp(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  mounted.push(tree);
  return tree;
}

async function press(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    tree.root.findByProps({ testID }).props.onPress();
  });
}

async function transition(state: 'background' | 'active'): Promise<void> {
  await ReactTestRenderer.act(async () => {
    AppState.currentState = state;
    for (const listener of [...appStateListeners]) listener(state);
    await flush();
  });
}

function currentRoute(): string {
  return (globalThis as Record<string, unknown>).TacendumDevRoute as string;
}

async function unlockWorkspace() {
  const tree = await renderApp();
  for (const key of ['1', '2', '3', '4', '5', '6']) await press(tree, `pin-key-${key}`);
  await press(tree, 'pin-submit');
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('chats');
  return tree;
}


test('a relock prevents an inbox drain from reopening the transport during call teardown', async () => {
  const tree = await unlockWorkspace();
  await ReactTestRenderer.act(async () => {
    const nav = (globalThis as unknown as { TacendumDevNav: (route: { name: string }) => void }).TacendumDevNav;
    nav({ name: 'settings' });
  });
  const drain = deferred<Awaited<ReturnType<typeof readInbox>>>();
  const inbox = jest.mocked(readInbox).mockImplementationOnce(() => drain.promise);
  await transition('background');
  const waking = messaging.resume();
  expect(inbox).toHaveBeenCalled();

  const gate = deferred<void>();
  const quiesce = jest.spyOn(calling, 'endCallOnQuiesce').mockImplementation(() => gate.promise);
  const stop = jest.spyOn(messaging, 'stop');
  ws.__ws.calls.start.mockClear();
  try {
    await ReactTestRenderer.act(async () => {
      tree.root.findByType(SettingsScreen).props.onLockNow();
      await flush();
    });
    expect(quiesce).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();

    await ReactTestRenderer.act(async () => {
      drain.resolve([]);
      await waking;
    });
    expect(ws.__ws.calls.start).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  } finally {
    await ReactTestRenderer.act(async () => {
      gate.resolve();
      await flush();
    });
  }
  expect(currentRoute()).toBe('locked');
});


test('Lock now aborts an outstanding blob transfer', async () => {
  const tree = await unlockWorkspace();
  await ReactTestRenderer.act(async () => {
    const nav = (globalThis as unknown as { TacendumDevNav: (route: { name: string }) => void }).TacendumDevNav;
    nav({ name: 'settings' });
  });
  const observed = deferred<AbortSignal>();
  const response = deferred<Response>();
  const fetch = jest.spyOn(globalThis, 'fetch').mockImplementationOnce((_input, init) => {
    const signal = init!.signal!;
    observed.resolve(signal);
    signal.addEventListener('abort', () => response.resolve({
      ok: false, status: 499,
    } as Response));
    return response.promise;
  });
  const transfer = downloadBlob('https://blobs.invalid/attachment').catch(() => undefined);
  const signal = await observed.promise;
  try {
    await ReactTestRenderer.act(async () => {
      tree.root.findByType(SettingsScreen).props.onLockNow();
      await flush();
    });
    expect(currentRoute()).toBe('locked');
    expect(signal.aborted).toBe(true);
  } finally {
    response.resolve({ ok: false, status: 499 } as Response);
    await transfer;
    fetch.mockRestore();
  }
});

test('Lock now waits for call teardown before it shows the lock screen', async () => {
  const tree = await unlockWorkspace();
  await ReactTestRenderer.act(async () => {
    const nav = (globalThis as unknown as { TacendumDevNav: (route: { name: string }) => void }).TacendumDevNav;
    nav({ name: 'settings' });
  });
  const gate = deferred<void>();
  const quiesce = jest.spyOn(calling, 'endCallOnQuiesce').mockImplementation(() => gate.promise);
  let pending!: Promise<void>;
  await ReactTestRenderer.act(async () => {
    pending = tree.root.findByType(SettingsScreen).props.onLockNow();
    await flush();
  });
  expect(quiesce).toHaveBeenCalled();
  // AppState is still active, and Settings is still mounted behind the await.
  expect(AppState.currentState).toBe('active');
  expect(currentRoute()).toBe('settings');
  await ReactTestRenderer.act(async () => {
    gate.resolve();
    await pending;
    await flush();
  });
  expect(currentRoute()).toBe('locked');
});

test('a stale Settings deletion completion cannot replace a newer lock or unlock', async () => {
  const tree = await unlockWorkspace();
  const nav = (globalThis as unknown as {
    TacendumDevNav: (route: { name: string; from?: string; section?: string }) => void;
  }).TacendumDevNav;
  await ReactTestRenderer.act(async () => nav({ name: 'settings', section: 'account' }));
  const oldSettings = tree.root.findByType(SettingsScreen).props;
  await ReactTestRenderer.act(async () => {
    await oldSettings.onLockNow();
    await flush();
  });
  expect(currentRoute()).toBe('locked');
  await ReactTestRenderer.act(async () => {
    oldSettings.onSignedOut();
    oldSettings.onDeletionPending();
    await flush();
  });
  expect(currentRoute()).toBe('locked');
  for (const key of ['1', '2', '3', '4', '5', '6']) await press(tree, `pin-key-${key}`);
  await press(tree, 'pin-submit');
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('chats');
  // Back on Settings in the NEW opening, the old opening's completion is
  // still refused: the generation, not only the route, belongs to it.
  await ReactTestRenderer.act(async () => nav({ name: 'settings', section: 'account' }));
  await ReactTestRenderer.act(async () => {
    oldSettings.onSignedOut();
    oldSettings.onDeletionPending();
    await flush();
  });
  expect(currentRoute()).toBe('settings');
  await ReactTestRenderer.act(async () => nav({ name: 'chats' }));
  await ReactTestRenderer.act(async () => {
    oldSettings.onSignedOut();
    oldSettings.onDeletionPending();
    await flush();
  });
  expect(currentRoute()).toBe('chats');
  expect(tree.root.findAllByProps({ testID: 'account-deletion-pending' })).toHaveLength(0);
});

/** The jest.setup factory's own read, restorable after the failure leg. */
const healthyGetSecret = async (key: string): Promise<string | null> =>
  crypto.__keychain.get(key) ?? null;

const realFetch = globalThis.fetch;
const fetchMock = jest.fn(async () => ({
  ok: true,
  status: 200,
  json: async () => ({}),
  text: async () => '',
}));

beforeEach(async () => {
  AppState.currentState = 'active';
  messaging.stop();
  resetCallingForTests();
  await db.close();
  db.setWorkspace('real');
  session.setMode('real');
  crypto.getSecret.mockImplementation(healthyGetSecret);
  crypto.__keychain.clear();
  crypto.__keychain.set('authToken', 'token-for-this-test');
  // A lock whose autolock is an hour: a quick round trip owes NO relock, so
  // any relock the failure leg observes is the fail-closed branch itself.
  crypto.__keychain.set('lock.enabled', '1');
  crypto.__keychain.set('lock.passcode', '123456');
  crypto.__keychain.set('lock.autolockSec', '3600');
  crypto.hasIdentity.mockResolvedValue(true);
  crypto.identityPublicKey.mockResolvedValue('BQ0IDENTITYKEYBASE64');
  createOrRestoreAccountMock.mockReset().mockRejectedValue(new Error('unused'));
  sqlite.reset();
  seedWorkspaceWithProfile();
  ws.__ws.calls.start.mockClear();
  ws.__ws.calls.stop.mockClear();
  ws.__ws.calls.send.mockClear();
  ws.__ws.calls.running = false;
  fetchMock.mockClear();
  globalThis.fetch = fetchMock as unknown as typeof fetch;

  appStateListeners = [];
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation(((_type: string, fn: (next: string) => void) => {
      appStateListeners.push(fn);
      return { remove: jest.fn() };
    }) as unknown as typeof AppState.addEventListener);
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    while (mounted.length) mounted.pop()!.unmount();
  });
  jest.restoreAllMocks();
  crypto.getSecret.mockImplementation(healthyGetSecret);
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
  await db.close();
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

test('a lock.status() rejection on foreground relocks instead of resuming the workspace', async () => {
  const stopSpy = jest.spyOn(messaging, 'stop');
  const resumeSpy = jest.spyOn(messaging, 'resume');

  const tree = await renderApp();
  expect(currentRoute()).toBe('locked');
  for (const key of ['1', '2', '3', '4', '5', '6']) {
    await press(tree, `pin-key-${key}`);
  }
  await press(tree, 'pin-submit');
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('chats');

  // CONTROL LEG: with the Keychain healthy and an hour of autolock, a quick
  // round trip resumes the workspace — no relock owed, transport back up.
  stopSpy.mockClear();
  resumeSpy.mockClear();
  await transition('background');
  await transition('active');
  expect(currentRoute()).toBe('chats');
  expect(resumeSpy).toHaveBeenCalled();
  expect(stopSpy).not.toHaveBeenCalled();

  // FAILURE LEG: the same round trip, but the status read rejects (the
  // enabled flag is unreadable — the Android store now throws on a present-
  // but-unreadable value, and the iOS Keychain has always been able to
  // error). Unknown must read as LOCKED: the app relocks and nothing
  // resumes.
  stopSpy.mockClear();
  resumeSpy.mockClear();
  crypto.getSecret.mockImplementation(async (key: string) => {
    if (key === 'lock.enabled') throw new Error('keychain sealed');
    return crypto.__keychain.get(key) ?? null;
  });
  await transition('background');
  await transition('active');
  await ReactTestRenderer.act(flush);

  expect(currentRoute()).toBe('locked');
  expect(
    tree.root.findAllByProps({ testID: 'lock-screen' }).length,
  ).toBeGreaterThan(0);
  // The relock quiesced the transport, and nothing dialed it back up.
  expect(stopSpy).toHaveBeenCalled();
  expect(resumeSpy).not.toHaveBeenCalled();
});

test('a foreground lock.status() rejection invalidates the cold-boot healing opening', async () => {
  const healingStartReached = deferred<void>();
  const releaseHealingStart = deferred<void>();
  let enabledReads = 0;
  let healingStartParked = false;
  crypto.__keychain.delete('authToken');
  crypto.__keychain.delete('lock.enabled');
  crypto.getSecret.mockImplementation(async (key: string) => {
    if (key === 'lock.enabled') {
      enabledReads += 1;
      if (enabledReads === 2) throw new Error('keychain sealed');
    }
    return crypto.__keychain.get(key) ?? null;
  });
  createOrRestoreAccountMock.mockImplementation(async () => {
    crypto.__keychain.set('authToken', 'healed-token');
    return PROFILE;
  });
  const realDb = sqlite.instances.get('tacendum.sqlite')!;
  const execute = realDb.execute;
  realDb.execute = jest.fn(async (...args: unknown[]) => {
    if (
      !healingStartParked &&
      String(args[0]).includes(
        'SELECT peerId FROM chats WHERE identityChangedAt IS NOT NULL',
      )
    ) {
      healingStartParked = true;
      healingStartReached.resolve();
      await releaseHealingStart.promise;
    }
    return execute(...args);
  });
  const stopSpy = jest.spyOn(messaging, 'stop');
  const resumeSpy = jest.spyOn(messaging, 'resume');

  const tree = await renderApp();
  await ReactTestRenderer.act(async () => {
    await healingStartReached.promise;
  });
  expect(currentRoute()).toBe('loading');
  expect(createOrRestoreAccountMock).toHaveBeenCalledTimes(1);

  stopSpy.mockClear();
  resumeSpy.mockClear();
  ws.__ws.calls.start.mockClear();
  await transition('background');
  await transition('active');

  await ReactTestRenderer.act(async () => {
    releaseHealingStart.resolve();
    await flush();
    await flush();
  });

  expect(currentRoute()).toBe('locked');
  expect(
    tree.root.findAllByProps({ testID: 'lock-screen' }).length,
  ).toBeGreaterThan(0);
  expect(stopSpy).toHaveBeenCalled();
  expect(resumeSpy).not.toHaveBeenCalled();
  // The relock invalidates the pending startup before it can dial.
  expect(ws.__ws.calls.start).not.toHaveBeenCalled();
  expect(ws.__ws.calls.running).toBe(false);
});

test('a foreground lock.status() rejection invalidates an opening still on the locked route', async () => {
  const openingRead = deferred<void>();
  const openingReadReached = deferred<void>();
  let enabledReads = 0;
  let readParked = false;
  crypto.getSecret.mockImplementation(async (key: string) => {
    if (key === 'lock.enabled') {
      enabledReads += 1;
      if (enabledReads === 2) throw new Error('keychain sealed');
    }
    if (key === 'tacendum.readReceipts' && !readParked) {
      readParked = true;
      openingReadReached.resolve();
      await openingRead.promise;
    }
    return crypto.__keychain.get(key) ?? null;
  });
  const stopSpy = jest.spyOn(messaging, 'stop');
  const resumeSpy = jest.spyOn(messaging, 'resume');

  const tree = await renderApp();
  expect(currentRoute()).toBe('locked');
  for (const key of ['1', '2', '3', '4', '5', '6']) {
    await press(tree, `pin-key-${key}`);
  }
  await press(tree, 'pin-submit');
  await ReactTestRenderer.act(async () => {
    await openingReadReached.promise;
  });
  expect(currentRoute()).toBe('locked');

  stopSpy.mockClear();
  resumeSpy.mockClear();
  ws.__ws.calls.start.mockClear();
  await transition('background');
  await transition('active');
  await ReactTestRenderer.act(async () => {
    openingRead.resolve();
    await flush();
    await flush();
  });

  expect(currentRoute()).toBe('locked');
  expect(
    tree.root.findAllByProps({ testID: 'lock-screen' }).length,
  ).toBeGreaterThan(0);
  expect(stopSpy).toHaveBeenCalled();
  expect(resumeSpy).not.toHaveBeenCalled();
  expect(ws.__ws.calls.start).not.toHaveBeenCalled();
});

test.each(['unlock', 'foreground'] as const)(
  'an expired decoy message is removed on %s without opening its thread or sending anything',
  async when => {
    const now = Date.now.bind(Date);
    let elapsed = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => now() + elapsed);
    const baseline = now();
    const message: db.MessageRow = {
      msgId: 'decoy-timed-message',
      peerId: 'decoy-peer',
      direction: 'out',
      body: 'See you soon',
      ts: baseline - 120_000,
      status: 'sent',
      expiresAt: baseline + (when === 'unlock' ? -60_000 : 60_000),
    };
    const decoy = seedWorkspaceWithProfile('tacendum-decoy.sqlite', {
      ...PROFILE,
      userId: '01DECBY0000000000000000000',
    });
    const execute = decoy.execute;
    let stored: db.MessageRow | null = message;
    const due = (cutoff: number) =>
      stored !== null && stored.expiresAt != null && stored.expiresAt <= cutoff;
    decoy.execute = jest.fn((sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM messages WHERE msgId = ? AND direction = ?')) {
        const matches = stored && params[0] === stored.msgId && params[1] === stored.direction;
        return { rows: matches ? [stored] : [] };
      }
      if (sql.startsWith('SELECT msgId, peerId, direction FROM messages WHERE expiresAt')) {
        return { rows: due(Number(params[0])) ? [{ msgId: message.msgId }] : [] };
      }
      if (sql.startsWith('DELETE FROM messages WHERE expiresAt') && due(Number(params[0]))) {
        stored = null;
      }
      if (sql.startsWith('SELECT MIN(deadline) AS deadline')) {
        return { rows: [{ deadline: stored?.expiresAt ?? null }] };
      }
      return execute(sql, params);
    });
    const resume = jest.spyOn(messaging, 'resume');

    try {
      const tree = await renderApp();
      expect(currentRoute()).toBe('locked');
      for (const key of '654321') await press(tree, `pin-key-${key}`);
      await press(tree, 'pin-submit');
      await ReactTestRenderer.act(flush);
      expect(session.mode).toBe('duress');
      expect(currentRoute()).toBe('chats');

      if (when === 'foreground') {
        expect(await db.getMessage(message.msgId, 'out')).toEqual(message);
        await transition('background');
        // The wall clock passes the deadline without running the scheduled timer.
        elapsed = 120_000;
        await transition('active');
      }

      expect(currentRoute()).toBe('chats');
      expect(sqlite.opened).not.toContain('tacendum.sqlite');
      expect(resume).not.toHaveBeenCalled();
      expect(ws.__ws.calls.start).not.toHaveBeenCalled();
      expect(ws.__ws.calls.send).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await db.getMessage(message.msgId, 'out')).toBeNull();
    } finally {
      messaging.stop();
    }
  },
);

test('a clock moved BACKWARDS while backgrounded relocks, never resumes', async () => {
  // `away` is wall-clock arithmetic (Date.now() on the way in minus the
  // stamp taken on the way out). A clock set back while the app was in the
  // background makes it NEGATIVE — which `away >= autolock` read as a short
  // trip and resumed the workspace past any autolock owed. The lock fails
  // closed on the clock: a negative distance relocks.
  //
  // Only Date is faked — every timer family stays real — so the stamp and
  // the return read the same (moved) clock and nothing else in the relock
  // path is frozen. Nothing advances: this is one jump, not a duration.
  const stopSpy = jest.spyOn(messaging, 'stop');
  const resumeSpy = jest.spyOn(messaging, 'resume');

  const tree = await renderApp();
  expect(currentRoute()).toBe('locked');
  for (const key of ['1', '2', '3', '4', '5', '6']) {
    await press(tree, `pin-key-${key}`);
  }
  await press(tree, 'pin-submit');
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('chats');

  stopSpy.mockClear();
  resumeSpy.mockClear();
  const wentToBackgroundAt = Date.now();
  jest.useFakeTimers({
    now: wentToBackgroundAt,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
  try {
    await transition('background');
    // The clock is a minute EARLIER when the app comes back.
    jest.setSystemTime(wentToBackgroundAt - 60_000);
    await transition('active');
    await ReactTestRenderer.act(flush);

    expect(currentRoute()).toBe('locked');
    expect(
      tree.root.findAllByProps({ testID: 'lock-screen' }).length,
    ).toBeGreaterThan(0);
    expect(stopSpy).toHaveBeenCalled();
    expect(resumeSpy).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});
