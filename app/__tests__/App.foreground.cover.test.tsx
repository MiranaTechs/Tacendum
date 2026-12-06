/**
 * The return to the foreground stays covered until its lock decision has
 * been carried out.
 *
 * Coming back from the background, the app asks `lock.status()` whether a
 * lock is owed, and when it is, `relock()` takes the workspace down before
 * the lock screen stands. Both take a moment. Through all of it the cover the
 * app draws (`privacy-overlay`) stays over whatever was open: it comes down
 * when no lock is due, or over the lock screen once that stands. A status
 * read that fails, or does not answer, ends at the lock screen in the same
 * way, and an open decoy is decided exactly as the real workspace is.
 *
 * Every frame the app commits is recorded through a Profiler around the real
 * App, so a single uncovered frame between two steps fails the test.
 *
 * Harness: App.foreground.failclosed.test.tsx.
 */

jest.mock('../src/ws', () => {
  class WsClient {
    onFrame(_cb: (f: unknown) => void) {}
    onState(_cb: (s: string) => void) {}
    start(_token: string) {}
    stop() {}
    suspend() {}
    send(_frame: unknown) {
      return true;
    }
    get isOpen() {
      return false;
    }
  }
  return { WsClient };
});

jest.mock('../src/registration', () => ({
  hasPendingAccountDeletion: jest.fn(async () => false),
  clearStaleInstallationCredentials: jest.fn(async () => undefined),
  createOrRestoreAccount: jest.fn(async () => {
    throw new Error('unused');
  }),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { AppState } from 'react-native';
import App, { LOCK_STATUS_DEADLINE_MS } from '../App';
import * as calling from '../src/call';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { ChatListScreen } from '../src/screens/ChatListScreen';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';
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
  getSecret: jest.Mock;
  hasIdentity: jest.Mock;
  identityPublicKey: jest.Mock;
};

const REAL_ID = '01KYDBSSDJSPC9J0E5N2AWMJ5Y';
const DECOY_ID = '01DECBY0000000000000000000';
const PEER = '01KYDBSSDJSPC9J0E5N2PEER0A';

function seedWorkspace(name: string, userId: string): FakeDb {
  const profile = {
    userId,
    registrationId: 7,
    displayName: 'Me',
    about: '',
    avatarB64: '',
    profileVersion: 3,
  };
  const instance: FakeDb = {
    name,
    execute: jest.fn(async (sql: string) => {
      const s = String(sql);
      if (s.includes('FROM profile')) {
        return {
          rows: Object.entries(profile).map(([key, value]) => ({ key, value: String(value) })),
        };
      }
      if (s.includes('PRAGMA table_info(attachments')) return { rows: [{ name: 'direction' }] };
      if (s.includes('PRAGMA table_info(reactions')) {
        return { rows: [{ name: 'targetDirection' }, { name: 'reactorId' }] };
      }
      if (s.includes('PRAGMA table_info(pending_revisions')) return { rows: [{ name: 'writerId' }] };
      return { rows: [] };
    }),
    close: jest.fn(),
  };
  sqlite.instances.set(name, instance);
  return instance;
}

function deferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

/** What one committed frame showed. */
interface Frame {
  workspace: boolean;
  cover: boolean;
  lock: boolean;
}
let live: ReactTestRenderer.ReactTestRenderer | null = null;
let recording = false;
let frames: Frame[] = [];

function look(tree: ReactTestRenderer.ReactTestRenderer): Frame {
  const root = tree.root;
  return {
    workspace:
      root.findAllByType(ChatThreadScreen).length + root.findAllByType(ChatListScreen).length > 0,
    cover: root.findAllByProps({ testID: 'privacy-overlay' }).length > 0,
    lock: root.findAllByProps({ testID: 'lock-screen' }).length > 0,
  };
}

/** Called by React after every commit inside the App. */
function recordFrame(): void {
  if (recording && live) frames.push(look(live));
}

async function renderApp(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <React.Profiler id="app" onRender={recordFrame}>
        <App />
      </React.Profiler>,
    );
  });
  live = tree;
  return tree;
}

let appStateListeners: ((next: string) => void)[] = [];

const realFetch = globalThis.fetch;
const fetchMock = jest.fn(async () => ({
  ok: true,
  status: 200,
  json: async () => ({}),
  text: async () => '',
}));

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

async function press(tree: ReactTestRenderer.ReactTestRenderer, testID: string): Promise<void> {
  await ReactTestRenderer.act(async () => {
    tree.root.findByProps({ testID }).props.onPress();
  });
}

async function unlock(tree: ReactTestRenderer.ReactTestRenderer, code: string): Promise<void> {
  for (const key of code) await press(tree, `pin-key-${key}`);
  await press(tree, 'pin-submit');
  await ReactTestRenderer.act(flush);
}

/** The lock status read, held or failed from the next read on. */
let statusRead: { promise: Promise<void> } | null = null;
let statusFails = false;
const keychainRead = async (key: string): Promise<string | null> => {
  if (key === 'lock.enabled' && statusRead) {
    await statusRead.promise;
    if (statusFails) throw new Error('keychain sealed');
  }
  return crypto.__keychain.get(key) ?? null;
};

beforeEach(async () => {
  AppState.currentState = 'active';
  messaging.stop();
  resetCallingForTests();
  await db.close();
  db.setWorkspace('real');
  session.setMode('real');
  statusRead = null;
  statusFails = false;
  crypto.getSecret.mockImplementation(keychainRead);
  crypto.__keychain.clear();
  crypto.__keychain.set('authToken', 'token-for-this-test');
  crypto.__keychain.set('lock.enabled', '1');
  crypto.__keychain.set('lock.passcode', '123456');
  // Right away: any time in the background owes the lock.
  crypto.__keychain.set('lock.autolockSec', '0');
  crypto.hasIdentity.mockResolvedValue(true);
  crypto.identityPublicKey.mockResolvedValue('BQ0IDENTITYKEYBASE64');
  sqlite.reset();
  seedWorkspace('tacendum.sqlite', REAL_ID);
  seedWorkspace('tacendum-decoy.sqlite', DECOY_ID);
  recording = false;
  frames = [];
  live = null;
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
  recording = false;
  await ReactTestRenderer.act(async () => {
    live?.unmount();
  });
  live = null;
  jest.restoreAllMocks();
  crypto.getSecret.mockImplementation(
    async (key: string) => crypto.__keychain.get(key) ?? null,
  );
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
  await db.close();
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

/** Opens the real workspace on a conversation. */
async function openConversation(): Promise<ReactTestRenderer.ReactTestRenderer> {
  const tree = await renderApp();
  expect(currentRoute()).toBe('locked');
  await unlock(tree, '123456');
  expect(currentRoute()).toBe('chats');
  await ReactTestRenderer.act(async () => {
    (globalThis as unknown as { TacendumDevNav: (route: unknown) => void }).TacendumDevNav({
      name: 'thread',
      peerId: PEER,
    });
  });
  expect(currentRoute()).toBe('thread');
  expect(look(tree).workspace).toBe(true);
  return tree;
}

/** Leaves for the background, then comes back with the status read held and
 * the relock's first step held: returns the two releases. */
async function returnWithDecisionHeld(beforeReturn?: () => void) {
  const status = deferred();
  const teardown = deferred();
  jest.spyOn(calling, 'endCallOnQuiesce').mockImplementation(() => teardown.promise);
  await transition('background');
  statusRead = status;
  recording = true;
  beforeReturn?.();
  await transition('active');
  return { status, teardown };
}

/** No committed frame showed the workspace without the cover over it. */
function uncoveredFrames(): Frame[] {
  return frames.filter(frame => frame.workspace && !frame.cover);
}

test('a conversation under an expired grace stays covered through the status read and the relock, until the lock screen stands', async () => {
  const tree = await openConversation();
  const { status, teardown } = await returnWithDecisionHeld();

  // The decision is outstanding: the conversation is still mounted, under the cover.
  expect(currentRoute()).toBe('thread');
  expect(look(tree)).toEqual({ workspace: true, cover: true, lock: false });

  // The status answers that a lock is due; the relock's teardown is held.
  await ReactTestRenderer.act(async () => {
    status.resolve();
    await flush();
  });
  expect(calling.endCallOnQuiesce).toHaveBeenCalled();
  expect(look(tree)).toEqual({ workspace: true, cover: true, lock: false });

  await ReactTestRenderer.act(async () => {
    teardown.resolve();
    await flush();
  });
  expect(currentRoute()).toBe('locked');
  // The lock screen stands, and the cover has come down over it.
  expect(look(tree)).toEqual({ workspace: false, cover: false, lock: true });
  expect(frames.length).toBeGreaterThan(0);
  expect(uncoveredFrames()).toEqual([]);
});

test('a status read that fails keeps the conversation covered until the lock screen stands', async () => {
  const tree = await openConversation();
  statusFails = true;
  const { status, teardown } = await returnWithDecisionHeld();
  expect(look(tree)).toEqual({ workspace: true, cover: true, lock: false });

  await ReactTestRenderer.act(async () => {
    status.resolve();
    await flush();
  });
  expect(calling.endCallOnQuiesce).toHaveBeenCalled();
  expect(look(tree)).toEqual({ workspace: true, cover: true, lock: false });

  await ReactTestRenderer.act(async () => {
    teardown.resolve();
    await flush();
  });
  expect(currentRoute()).toBe('locked');
  expect(look(tree)).toEqual({ workspace: false, cover: false, lock: true });
  expect(uncoveredFrames()).toEqual([]);
});

test('a status read that does not answer ends at the lock screen, covered all the way, and its late answer changes nothing', async () => {
  const resume = jest.spyOn(messaging, 'resume');
  const timers = jest.spyOn(globalThis, 'setTimeout');
  const tree = await openConversation();
  // Only the timers the return itself starts.
  const { status, teardown } = await returnWithDecisionHeld(() => timers.mockClear());
  teardown.resolve();
  await ReactTestRenderer.act(flush);
  expect(look(tree)).toEqual({ workspace: true, cover: true, lock: false });

  // The read's deadline passes with no answer.
  const deadline = timers.mock.calls.find(([, ms]) => ms === LOCK_STATUS_DEADLINE_MS);
  expect(deadline).toBeDefined();
  await ReactTestRenderer.act(async () => {
    (deadline![0] as () => void)();
    await flush();
  });
  expect(currentRoute()).toBe('locked');
  expect(look(tree)).toEqual({ workspace: false, cover: false, lock: true });

  // The answer arrives afterwards: the app stays locked and nothing resumes.
  resume.mockClear();
  await ReactTestRenderer.act(async () => {
    status.resolve();
    await flush();
  });
  expect(currentRoute()).toBe('locked');
  expect(resume).not.toHaveBeenCalled();
  expect(uncoveredFrames()).toEqual([]);
});

test('an open decoy is decided the same way: covered through the status read and the relock, until the lock screen stands', async () => {
  const tree = await renderApp();
  await unlock(tree, '654321');
  expect(session.mode).toBe('duress');
  expect(currentRoute()).toBe('chats');
  expect(look(tree).workspace).toBe(true);

  const { status, teardown } = await returnWithDecisionHeld();
  expect(look(tree)).toEqual({ workspace: true, cover: true, lock: false });
  await ReactTestRenderer.act(async () => {
    status.resolve();
    await flush();
  });
  expect(calling.endCallOnQuiesce).toHaveBeenCalled();
  expect(look(tree)).toEqual({ workspace: true, cover: true, lock: false });
  await ReactTestRenderer.act(async () => {
    teardown.resolve();
    await flush();
  });
  expect(currentRoute()).toBe('locked');
  expect(look(tree)).toEqual({ workspace: false, cover: false, lock: true });
  expect(uncoveredFrames()).toEqual([]);
});

test('with no lock due the cover comes down as soon as the status answers, and the conversation stays', async () => {
  crypto.__keychain.set('lock.autolockSec', '3600');
  const tree = await openConversation();
  const { status } = await returnWithDecisionHeld();
  expect(look(tree)).toEqual({ workspace: true, cover: true, lock: false });

  await ReactTestRenderer.act(async () => {
    status.resolve();
    await flush();
  });
  expect(currentRoute()).toBe('thread');
  expect(look(tree)).toEqual({ workspace: true, cover: false, lock: false });
  expect(calling.endCallOnQuiesce).not.toHaveBeenCalled();
});

test('with no App Lock set up the cover waits for nothing but the status read, and nothing locks', async () => {
  crypto.__keychain.delete('lock.enabled');
  crypto.__keychain.delete('lock.passcode');
  const tree = await renderApp();
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('chats');
  const { status } = await returnWithDecisionHeld();
  expect(look(tree)).toEqual({ workspace: true, cover: true, lock: false });

  // The cover comes down in the same moment the read answers.
  await ReactTestRenderer.act(async () => {
    status.resolve();
    await flush();
  });
  expect(currentRoute()).toBe('chats');
  expect(look(tree)).toEqual({ workspace: true, cover: false, lock: false });
  expect(calling.endCallOnQuiesce).not.toHaveBeenCalled();
});

test('a second return that owes no lock keeps the cover while the first return’s relock is still running', async () => {
  crypto.__keychain.set('lock.autolockSec', '60');
  const now = Date.now.bind(Date);
  let elapsed = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => now() + elapsed);
  const tree = await openConversation();
  const teardown = deferred();
  jest.spyOn(calling, 'endCallOnQuiesce').mockImplementation(() => teardown.promise);

  // Two minutes away: the first return owes the lock, and its relock is held.
  await transition('background');
  elapsed += 120_000;
  recording = true;
  await transition('active');
  expect(calling.endCallOnQuiesce).toHaveBeenCalled();
  expect(look(tree)).toEqual({ workspace: true, cover: true, lock: false });

  // Away and straight back: this return owes nothing, but the first one's
  // relock is still taking the conversation down.
  await transition('background');
  await transition('active');
  expect(currentRoute()).toBe('thread');
  expect(look(tree)).toEqual({ workspace: true, cover: true, lock: false });

  await ReactTestRenderer.act(async () => {
    teardown.resolve();
    await flush();
  });
  expect(currentRoute()).toBe('locked');
  expect(look(tree)).toEqual({ workspace: false, cover: false, lock: true });
  expect(uncoveredFrames()).toEqual([]);
});
