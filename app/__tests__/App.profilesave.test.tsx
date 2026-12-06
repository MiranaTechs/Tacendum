/**
 * A profile save from one workspace never becomes the profile of the next.
 *
 * The real workspace's profile is saved, and the save is held. A relock and a
 * duress unlock open the decoy, and only then does the save answer: the app
 * keeps the decoy's own profile, so Settings shows the decoy's card and
 * nothing of the real one. Each workspace holds its own sentinel name. The
 * app refuses the late card itself, whatever the screen that hands it over
 * does.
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

jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { AppState } from 'react-native';
import App from '../App';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { ProfileScreen } from '../src/screens/ProfileScreen';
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
  identityPublicKey: jest.Mock;
};

const REAL: db.ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: 'Real Sentinel',
  about: '',
  avatarB64: '',
  profileVersion: 3,
};
const DECOY: db.ProfileRow = {
  userId: '01DECBY0000000000000000000',
  registrationId: 9,
  displayName: 'Decoy Sentinel',
  about: '',
  avatarB64: '',
  profileVersion: 2,
};

function seedWorkspace(name: string, profile: db.ProfileRow): void {
  sqlite.instances.set(name, {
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
  });
}

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

let appStateListeners: ((next: string) => void)[] = [];

function currentRoute(): string {
  return (globalThis as Record<string, unknown>).TacendumDevRoute as string;
}

async function press(tree: ReactTestRenderer.ReactTestRenderer, testID: string): Promise<void> {
  const node = tree.root.findAll(
    n => n.props.testID === testID && typeof n.props.onPress === 'function',
  )[0];
  if (!node) throw new Error(`nothing to press: ${testID}`);
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
    await flush();
  });
}

async function enterCode(tree: ReactTestRenderer.ReactTestRenderer, code: string): Promise<void> {
  for (const key of code) await press(tree, `pin-key-${key}`);
  await press(tree, 'pin-submit');
  await ReactTestRenderer.act(flush);
}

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
  crypto.__keychain.clear();
  crypto.__keychain.set('authToken', 'token-for-this-test');
  crypto.__keychain.set('lock.enabled', '1');
  crypto.__keychain.set('lock.passcode', '123456');
  crypto.__keychain.set('lock.autolockSec', '0');
  crypto.hasIdentity.mockResolvedValue(true);
  crypto.identityPublicKey.mockResolvedValue('BQ0IDENTITYKEYBASE64');
  sqlite.reset();
  seedWorkspace('tacendum.sqlite', REAL);
  seedWorkspace('tacendum-decoy.sqlite', DECOY);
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
  jest.restoreAllMocks();
  session.setMode('real');
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
  await db.close();
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

test('a real profile save answered after the decoy opened leaves the decoy its own profile', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  await enterCode(tree, '123456');
  expect(currentRoute()).toBe('chats');
  await ReactTestRenderer.act(async () => {
    (globalThis as unknown as { TacendumDevNav: (route: unknown) => void }).TacendumDevNav({
      name: 'profile',
      from: 'settings',
    });
  });
  expect(currentRoute()).toBe('profile');

  // The save is held, and answers with the real workspace's card.
  let answer!: (row: db.ProfileRow) => void;
  jest
    .spyOn(messaging, 'saveProfile')
    .mockImplementation(() => new Promise<db.ProfileRow | null>(resolve => (answer = resolve)));
  await press(tree, 'profile-edit');
  await ReactTestRenderer.act(async () => {
    tree.root
      .find(n => n.props.testID === 'profile-name-input' && typeof n.props.onChangeText === 'function')
      .props.onChangeText('Real Sentinel Two');
  });
  await press(tree, 'profile-save');
  expect(messaging.saveProfile).toHaveBeenCalledTimes(1);

  // Away and back: the lock is owed. Then the reversed code opens the decoy.
  for (const next of ['background', 'active']) {
    await ReactTestRenderer.act(async () => {
      AppState.currentState = next as typeof AppState.currentState;
      for (const listener of [...appStateListeners]) listener(next);
      await flush();
    });
  }
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('locked');
  await enterCode(tree, '654321');
  expect(session.mode).toBe('duress');
  expect(currentRoute()).toBe('chats');

  await ReactTestRenderer.act(async () => {
    answer({ ...REAL, displayName: 'Real Sentinel Two', profileVersion: 4 });
    await flush();
  });
  await press(tree, 'tab-settings');
  expect(currentRoute()).toBe('settings');
  const shown = JSON.stringify(tree.toJSON());
  expect(shown).toContain('Decoy Sentinel');
  expect(shown).not.toContain('Real Sentinel');
});

test('the app takes no card from a profile screen of an opening that has ended', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  await enterCode(tree, '123456');
  await ReactTestRenderer.act(async () => {
    (globalThis as unknown as { TacendumDevNav: (route: unknown) => void }).TacendumDevNav({
      name: 'profile',
      from: 'settings',
    });
  });
  // The callback the real workspace's profile screen was given.
  const handOver = tree.root.findByType(ProfileScreen).props.onProfileChanged as (
    row: db.ProfileRow,
  ) => void;

  for (const next of ['background', 'active']) {
    await ReactTestRenderer.act(async () => {
      AppState.currentState = next as typeof AppState.currentState;
      for (const listener of [...appStateListeners]) listener(next);
      await flush();
    });
  }
  await ReactTestRenderer.act(flush);
  await enterCode(tree, '654321');
  expect(session.mode).toBe('duress');

  await ReactTestRenderer.act(async () => {
    handOver({ ...REAL, displayName: 'Real Sentinel Two', profileVersion: 4 });
    await flush();
  });
  await press(tree, 'tab-settings');
  const shown = JSON.stringify(tree.toJSON());
  expect(shown).toContain('Decoy Sentinel');
  expect(shown).not.toContain('Real Sentinel');
});
