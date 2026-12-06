/**
 * A NOTIFICATION TAP WAITING WHEN THE DECOY OPENS.
 *
 * Tapping a notification leaves one line in the shared container: when it was
 * tapped and which conversation it was about. Both belong to the real
 * workspace. Opening the decoy deletes the line without reading it, so the
 * conversation's ID never enters the decoy session, and the tap cannot open
 * that conversation in a later session either. Opening the real workspace
 * still opens it, as it always has.
 *
 * The whole app, from a cold process behind the lock screen, in a fresh module
 * registry per case (the harness of App.coldstart.lock.test.tsx).
 */

jest.mock('../src/ws', () => {
  const calls = {
    start: jest.fn(),
    stop: jest.fn(),
    suspend: jest.fn(),
    adoptToken: jest.fn(),
    send: jest.fn((_frame: unknown) => true),
  };
  class WsClient {
    onFrame(_cb: (f: unknown) => void) {}
    onState(_cb: (s: string) => void) {}
    start(token: string) {
      calls.start(token);
    }
    stop() {
      calls.stop();
    }
    suspend() {
      calls.suspend();
    }
    adoptToken(token: string) {
      calls.adoptToken(token);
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

import type ReactTestRenderer from 'react-test-renderer';
import type { session as SessionType } from '../src/session';

interface FakeDb {
  name: string;
  execute: jest.Mock;
  close: jest.Mock;
}
interface FakeSqlite {
  instances: Map<string, FakeDb>;
}
interface FakeCrypto {
  __keychain: Map<string, string>;
  __sharedState: Map<string, string>;
  hasIdentity: jest.Mock;
  readSharedState: jest.Mock;
  deleteSharedState: jest.Mock;
}
interface Boot {
  renderer: typeof ReactTestRenderer;
  crypto: FakeCrypto;
  session: typeof SessionType;
  appState: (next: string) => Promise<void>;
  render: () => Promise<ReactTestRenderer.ReactTestRenderer>;
}

const PENDING_NAV = 'pending-nav';
/** The conversation the notification was about: a real-workspace ID. */
const TAPPED = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

const realFetch = globalThis.fetch;
let live: { renderer: typeof ReactTestRenderer; tree: ReactTestRenderer.ReactTestRenderer }[] = [];

function coldStart(): Boot {
  jest.resetModules();
  const React = require('react') as typeof import('react');
  const renderer = require('react-test-renderer') as typeof ReactTestRenderer;
  const sqlite = (jest.requireMock('@op-engineering/op-sqlite') as { __sqlite: FakeSqlite }).__sqlite;
  const crypto = jest.requireMock('tacendum-crypto') as unknown as FakeCrypto;
  (jest.requireMock('tacendum-call') as { __call: { reset: () => void } }).__call.reset();
  const session = (jest.requireActual('../src/session') as { session: typeof SessionType }).session;

  crypto.hasIdentity.mockResolvedValue(true);
  crypto.__keychain.set('authToken', 'real-owner-token');
  crypto.__keychain.set('lock.enabled', '1');
  crypto.__keychain.set('lock.passcode', '123456');
  seedWorkspace(sqlite, 'tacendum.sqlite', '01HQREA10WNER0000000000000');
  seedWorkspace(sqlite, 'tacendum-decoy.sqlite', '01HQREA10WNER0000000000000');

  globalThis.fetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    text: async () => '',
  })) as unknown as typeof fetch;

  const RN = require('react-native') as typeof import('react-native');
  const appStateListeners: ((next: string) => void)[] = [];
  jest.spyOn(RN.AppState, 'addEventListener').mockImplementation(((
    _event: string,
    cb: (next: string) => void,
  ) => {
    appStateListeners.push(cb);
    return { remove: () => undefined };
  }) as unknown as typeof RN.AppState.addEventListener);
  const appState = async (next: string) => {
    await renderer.act(async () => {
      for (const cb of [...appStateListeners]) cb(next);
      for (let i = 0; i < 60; i++) await Promise.resolve();
    });
  };

  const render = async () => {
    const App = (require('../App') as { default: React.ComponentType }).default;
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await renderer.act(async () => {
      tree = renderer.create(React.createElement(App));
    });
    live.push({ renderer, tree });
    return tree;
  };

  return { renderer, crypto, session, appState, render };
}

function seedWorkspace(sqlite: FakeSqlite, file: string, userId: string): void {
  const profile = [
    { key: 'userId', value: userId },
    { key: 'registrationId', value: '7' },
    { key: 'displayName', value: 'Me' },
    { key: 'about', value: '' },
    { key: 'avatarB64', value: '' },
    { key: 'profileVersion', value: '1' },
  ];
  sqlite.instances.set(file, {
    name: file,
    execute: jest.fn(async (sql: string) => {
      const s = String(sql);
      if (s.includes('FROM profile')) return { rows: profile };
      if (s.includes('PRAGMA table_info(attachments')) return { rows: [{ name: 'direction' }] };
      if (s.includes('PRAGMA table_info(reactions')) {
        return { rows: [{ name: 'targetDirection' }, { name: 'reactorId' }] };
      }
      if (s.includes('PRAGMA table_info(pending_revisions')) return { rows: [{ name: 'writerId' }] };
      return { rows: [] };
    }),
    close: jest.fn(),
  });
}

async function enterCode(
  boot: Boot,
  tree: ReactTestRenderer.ReactTestRenderer,
  digits: string[],
): Promise<void> {
  for (const testID of [...digits.map(d => `pin-key-${d}`), 'pin-submit']) {
    await boot.renderer.act(async () => {
      tree.root.findByProps({ testID }).props.onPress();
    });
  }
  await boot.renderer.act(async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  });
}

const route = () => (globalThis as Record<string, unknown>).TacendumDevRoute as string;
const tapReads = (boot: Boot) =>
  boot.crypto.readSharedState.mock.calls.filter(c => c[0] === PENDING_NAV).length;
const locked = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root.findAllByProps({ testID: 'lock-screen' }).length > 0;

afterEach(async () => {
  for (const { renderer, tree } of live) {
    await renderer.act(async () => {
      tree.unmount();
    });
  }
  live = [];
  globalThis.fetch = realFetch;
});

test('entering the decoy deletes a waiting tap without reading it, and a later real session does not open it', async () => {
  const boot = coldStart();
  const tree = await boot.render();
  boot.crypto.__sharedState.set(PENDING_NAV, `${Date.now()} ${TAPPED}`);

  await enterCode(boot, tree, [...'654321']);
  expect(boot.session.mode).toBe('duress');
  expect(route()).toBe('chats');
  expect(tapReads(boot)).toBe(0);
  expect(boot.crypto.deleteSharedState).toHaveBeenCalledWith(PENDING_NAV);
  expect(boot.crypto.__sharedState.has(PENDING_NAV)).toBe(false);

  await boot.appState('background');
  await boot.appState('active');
  expect(locked(tree)).toBe(true);
  await enterCode(boot, tree, [...'123456']);
  expect(boot.session.mode).toBe('real');
  expect(route()).toBe('chats');
}, 60_000);

test('entering the real workspace still opens the conversation a waiting tap names', async () => {
  const boot = coldStart();
  const tree = await boot.render();
  boot.crypto.__sharedState.set(PENDING_NAV, `${Date.now()} ${TAPPED}`);

  await enterCode(boot, tree, [...'123456']);
  expect(boot.session.mode).toBe('real');
  expect(tapReads(boot)).toBe(1);
  expect(route()).toBe('thread');
  expect(boot.crypto.__sharedState.has(PENDING_NAV)).toBe(false);
}, 60_000);
