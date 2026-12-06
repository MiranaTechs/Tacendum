/**
 * The first launch after a reinstall asks the key store once.
 *
 * A lock setting can outlive the app that set it, so the first launch after
 * an install asks the native key store whether the identity key is still
 * here, before the lock is answered, and clears a lock that guards nothing.
 * Call start-up, running at the same moment, needs the same answer to decide
 * whether to ask the notification question at launch. It takes that answer
 * from the reinstall check instead of asking the key store itself, so the
 * launch makes one identity call, not two, and still asks the question only
 * where an account may be.
 *
 * Each case is a cold process. Harness: App.lockedlaunch.probe.test.tsx.
 */

jest.mock('../src/ws', () => {
  class WsClient {
    onFrame() {}
    onState() {}
    start() {}
    stop() {}
    suspend() {}
    resume() {}
    adoptToken() {}
    send() {
      return true;
    }
    get isOpen() {
      return false;
    }
  }
  return { WsClient };
});

import type ReactTestRenderer from 'react-test-renderer';

interface FakeDb {
  name: string;
  execute: jest.Mock;
  close: jest.Mock;
}

const realFetch = globalThis.fetch;
let live: Array<{ renderer: typeof ReactTestRenderer; tree: ReactTestRenderer.ReactTestRenderer }> = [];

/** A workspace file: with a finished account, or empty as after a reinstall. */
function seedWorkspace(instances: Map<string, FakeDb>, file: string, userId: string | null): void {
  const profile = userId
    ? [
        { key: 'userId', value: userId },
        { key: 'registrationId', value: '7' },
        { key: 'displayName', value: 'Me' },
        { key: 'about', value: '' },
        { key: 'avatarB64', value: '' },
        { key: 'profileVersion', value: '1' },
      ]
    : [];
  instances.set(file, {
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

/** A cold first launch after an install, with App Lock's setting retained. */
function reinstalledLaunch(identityKept: boolean, checkFails = false) {
  jest.resetModules();
  const React = require('react') as typeof import('react');
  const renderer = require('react-test-renderer') as typeof ReactTestRenderer;
  const install = jest.requireMock('../src/install') as { __install: { firstRun: boolean } };
  install.__install.firstRun = true;
  const sqlite = (
    jest.requireMock('@op-engineering/op-sqlite') as {
      __sqlite: { instances: Map<string, FakeDb>; reset: () => void };
    }
  ).__sqlite;
  const crypto = jest.requireMock('tacendum-crypto') as {
    __keychain: Map<string, string>;
    hasIdentity: jest.Mock;
  };
  const native = jest.requireMock('tacendum-call') as {
    requestNotificationPermission: jest.Mock;
    __call: { reset: () => void };
  };
  native.__call.reset();
  sqlite.reset();
  crypto.__keychain.clear();
  crypto.__keychain.set('lock.enabled', '1');
  crypto.__keychain.set('lock.passcode', '135790');
  if (identityKept) crypto.__keychain.set('authToken', 'owner-token');
  seedWorkspace(sqlite.instances, 'tacendum.sqlite', identityKept ? 'account-real' : null);
  seedWorkspace(sqlite.instances, 'tacendum-decoy.sqlite', null);

  const verdict = { given: false };
  /** Each identity call, marked with whether the lock had been answered. */
  const identityChecks: boolean[] = [];
  crypto.hasIdentity.mockReset().mockImplementation(async () => {
    identityChecks.push(verdict.given);
    if (checkFails) throw new Error('key store unavailable');
    return identityKept;
  });
  native.requestNotificationPermission.mockClear();

  globalThis.fetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    text: async () => '',
  })) as unknown as typeof fetch;
  const RN = require('react-native') as typeof import('react-native');
  jest
    .spyOn(RN.AppState, 'addEventListener')
    .mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof RN.AppState.addEventListener);

  const render = async () => {
    const App = (require('../App') as { default: React.ComponentType }).default;
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await renderer.act(async () => {
      tree = renderer.create(React.createElement(App));
    });
    await renderer.act(async () => {
      for (let i = 0; i < 120; i++) await Promise.resolve();
    });
    live.push({ renderer, tree });
    return tree;
  };
  const route = () => (globalThis as Record<string, unknown>).TacendumDevRoute as string;
  return { crypto, native, identityChecks, verdict, render, route };
}

afterEach(async () => {
  for (const { renderer, tree } of live) {
    await renderer.act(async () => {
      tree.unmount();
    });
  }
  live = [];
  globalThis.fetch = realFetch;
  jest.restoreAllMocks();
});

test('with the identity key kept, the lock stands, the key store is asked once before the code, and the question is asked at start-up', async () => {
  const launch = reinstalledLaunch(true);
  const tree = await launch.render();
  expect(launch.route()).toBe('locked');
  expect(tree.root.findAllByProps({ testID: 'lock-screen' }).length).toBeGreaterThan(0);
  expect(launch.identityChecks).toEqual([false]);
  expect(launch.native.requestNotificationPermission).toHaveBeenCalledTimes(1);
}, 20_000);

test('with the identity key gone, the lock is cleared, the key store is asked once, and no question is asked at launch', async () => {
  const launch = reinstalledLaunch(false);
  await launch.render();
  expect(launch.route()).toBe('landing');
  expect(launch.crypto.__keychain.has('lock.enabled')).toBe(false);
  expect(launch.identityChecks).toEqual([false]);
  expect(launch.native.requestNotificationPermission).not.toHaveBeenCalled();
}, 20_000);

test('a reinstall check that fails ends at the lock screen, and call start-up still finishes as for a lock it could not read', async () => {
  const launch = reinstalledLaunch(true, true);
  await launch.render();
  expect(launch.route()).toBe('locked');
  expect(launch.identityChecks).toEqual([false]);
  // Told the read failed, start-up treats the device as holding an account.
  expect(launch.native.requestNotificationPermission).toHaveBeenCalledTimes(1);
}, 20_000);
