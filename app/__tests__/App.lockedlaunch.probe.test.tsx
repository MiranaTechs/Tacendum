/**
 * A launch with App Lock set up asks the key store nothing before the lock
 * has its answer.
 *
 * Call start-up runs at mount, before the lock screen is answered, and its
 * last step asks the system's notification question on a device that holds
 * an account. On a device with no lock it learns that from the key store. On
 * a device with App Lock set up it does not ask: a lock code exists only on
 * an install with an account, and the native identity check may prepare the
 * protocol store's files, which nothing may touch before the verdict. So the
 * locked launch behaves as it always has for an account (the question
 * included) without that check, whichever workspace the code then opens.
 *
 * Each case is a cold process: a fresh module registry, so every latch in
 * the app starts where a launched process finds it.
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

/** A workspace that holds a finished account. */
function seedWorkspace(instances: Map<string, FakeDb>, file: string, userId: string): void {
  const profile = [
    { key: 'userId', value: userId },
    { key: 'registrationId', value: '7' },
    { key: 'displayName', value: 'Me' },
    { key: 'about', value: '' },
    { key: 'avatarB64', value: '' },
    { key: 'profileVersion', value: '1' },
  ];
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

/** A cold process with an account behind App Lock, code 135790. */
function coldStart(lock: boolean) {
  jest.resetModules();
  const React = require('react') as typeof import('react');
  const renderer = require('react-test-renderer') as typeof ReactTestRenderer;
  const sqlite = (
    jest.requireMock('@op-engineering/op-sqlite') as {
      __sqlite: { instances: Map<string, FakeDb>; opened: string[]; reset: () => void };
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
  crypto.__keychain.set('authToken', 'owner-token');
  if (lock) {
    crypto.__keychain.set('lock.enabled', '1');
    crypto.__keychain.set('lock.passcode', '135790');
  }
  seedWorkspace(sqlite.instances, 'tacendum.sqlite', 'account-real');
  seedWorkspace(sqlite.instances, 'tacendum-decoy.sqlite', 'account-decoy');

  // Every identity check is recorded with whether a verdict had been given.
  const verdict = { given: false };
  const identityChecks: boolean[] = [];
  crypto.hasIdentity.mockReset().mockImplementation(async () => {
    identityChecks.push(verdict.given);
    return true;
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
      for (let i = 0; i < 80; i++) await Promise.resolve();
    });
    live.push({ renderer, tree });
    return tree;
  };
  const enterCode = async (tree: ReactTestRenderer.ReactTestRenderer, code: string) => {
    verdict.given = true;
    for (const key of [...code]) {
      await renderer.act(async () => {
        tree.root.findByProps({ testID: `pin-key-${key}` }).props.onPress();
      });
    }
    await renderer.act(async () => {
      tree.root.findByProps({ testID: 'pin-submit' }).props.onPress();
    });
    await renderer.act(async () => {
      for (let i = 0; i < 120; i++) await Promise.resolve();
    });
  };
  const route = () => (globalThis as Record<string, unknown>).TacendumDevRoute as string;
  return { sqlite, native, identityChecks, render, enterCode, route };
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

describe('with App Lock set up', () => {
  it.each([
    ['the real workspace', '135790', 'tacendum.sqlite'],
    ['the decoy', '097531', 'tacendum-decoy.sqlite'],
  ])(
    'a launch that then opens %s asks the key store nothing before the code is entered, and still asks the notification question at start-up',
    async (_label, code, file) => {
      const boot = coldStart(true);
      const tree = await boot.render();
      expect(tree.root.findAllByProps({ testID: 'lock-screen' }).length).toBeGreaterThan(0);
      expect(boot.identityChecks).toEqual([]);
      // As for any account: the question at start-up, behind the lock.
      expect(boot.native.requestNotificationPermission).toHaveBeenCalledTimes(1);

      await boot.enterCode(tree, code);
      expect(boot.route()).toBe('chats');
      expect(boot.sqlite.opened).toContain(file);
      // Whatever the opened workspace checks, it checks after the verdict.
      expect(boot.identityChecks.every(afterVerdict => afterVerdict)).toBe(true);
    },
    20_000,
  );
});

describe('with no App Lock', () => {
  it('the launch asks the key store, as before, and asks the question for the account it finds', async () => {
    const boot = coldStart(false);
    await boot.render();
    expect(boot.route()).toBe('chats');
    expect(boot.identityChecks.length).toBeGreaterThan(0);
    expect(boot.native.requestNotificationPermission).toHaveBeenCalledTimes(1);
  }, 20_000);
});
