/**
 * A lock code checked after the person has left starts nothing.
 *
 * Turning off App Lock and deleting the account each ask for the App Lock
 * code, and checking it takes a moment. On a wide window the tabs and the
 * Settings root stay beside the open section in that moment, and a relock can
 * land in it too. A valid code that comes back once its screen is gone
 * disables nothing, deletes nothing, writes nothing and says nothing. Staying
 * on the screen, the same code does what it always did.
 *
 * The real App, the real lock and the real registration module; the code
 * check is held by holding its read of the stored code, and the delete
 * request goes to a scripted `fetch`.
 * Harness: App.deletion.hold.test.tsx.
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

import React from 'react';
import { AppState, Dimensions } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { resetAccountReauth, resumeReauth } from '../src/reauth';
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
  resetProtocolState: jest.Mock;
};

const USER_ID = '01SYNTHET1CACC0VNT0000000A';
const CODE = '123456';

function seedWorkspace(name = 'tacendum.sqlite'): FakeDb {
  const instance: FakeDb = {
    name,
    execute: jest.fn(async (sql: string) => {
      const s = String(sql);
      if (s.includes('FROM profile')) {
        return {
          rows: [
            { key: 'userId', value: USER_ID },
            { key: 'registrationId', value: '7' },
            { key: 'displayName', value: 'Me' },
            { key: 'about', value: '' },
            { key: 'avatarB64', value: '' },
            { key: 'profileVersion', value: '3' },
          ],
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

const fetchMock = jest.fn(async (_url: string, _init?: { method?: string }) => ({
  ok: true,
  status: 204,
  headers: { get: (): string | null => null },
  json: async () => ({}),
  text: async () => '',
}));
const deleteRequests = (): number =>
  fetchMock.mock.calls.filter(
    ([url, init]) => String(url).endsWith('/v1/account') && init?.method === 'DELETE',
  ).length;

/** The code check's read of the stored code, held from the next read on. */
let codeRead: Promise<void> | null = null;
let releaseCode!: () => void;
function holdCodeCheck(): void {
  codeRead = new Promise<void>(resolve => (releaseCode = resolve));
}
const keychainRead = async (key: string): Promise<string | null> => {
  if (key === 'lock.passcode' && codeRead) await codeRead;
  return crypto.__keychain.get(key) ?? null;
};

let appStateListeners: Array<(next: string) => void> = [];

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

async function renderApp(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  await ReactTestRenderer.act(flush);
  return tree;
}

function currentRoute(): string {
  return (globalThis as Record<string, unknown>).TacendumDevRoute as string;
}
const has = (tree: ReactTestRenderer.ReactTestRenderer, testID: string): boolean =>
  tree.root.findAllByProps({ testID }).length > 0;
const shows = (tree: ReactTestRenderer.ReactTestRenderer, words: string): boolean =>
  JSON.stringify(tree.toJSON()).includes(words);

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
  for (const digit of code) await press(tree, `pin-key-${digit}`);
  await press(tree, 'pin-submit');
}

async function release(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    releaseCode();
    await flush();
  });
  await ReactTestRenderer.act(flush);
}

async function relock(): Promise<void> {
  for (const next of ['background', 'active'] as const) {
    await ReactTestRenderer.act(async () => {
      AppState.currentState = next;
      for (const listener of [...appStateListeners]) listener(next);
      await flush();
    });
  }
  await ReactTestRenderer.act(flush);
}

function setWindow(width: number, height: number) {
  Dimensions.set({ window: { width, height, scale: 2, fontScale: 2 } });
}
const initialDimensions = {
  window: { ...Dimensions.get('window') },
  screen: { ...Dimensions.get('screen') },
};

const realFetch = globalThis.fetch;

beforeEach(async () => {
  resetAccountReauth();
  resumeReauth();
  messaging.stop();
  resetCallingForTests();
  await db.close();
  db.setWorkspace('real');
  session.setMode('real');
  codeRead = null;
  crypto.getSecret.mockImplementation(keychainRead);
  crypto.__keychain.clear();
  crypto.__keychain.set('authToken', 'token-for-this-test');
  crypto.__keychain.set('lock.enabled', '1');
  crypto.__keychain.set('lock.passcode', CODE);
  crypto.__keychain.set('lock.autolockSec', '0');
  crypto.hasIdentity.mockResolvedValue(true);
  crypto.identityPublicKey.mockResolvedValue('BQ0IDENTITYKEYBASE64');
  crypto.resetProtocolState.mockClear();
  sqlite.reset();
  seedWorkspace();
  fetchMock.mockClear();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  AppState.currentState = 'active';
  appStateListeners = [];
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation(((_type: string, fn: (next: string) => void) => {
      appStateListeners.push(fn);
      return { remove: jest.fn() };
    }) as unknown as typeof AppState.addEventListener);
});

afterEach(async () => {
  if (codeRead) releaseCode();
  jest.restoreAllMocks();
  crypto.getSecret.mockImplementation(
    async (key: string) => crypto.__keychain.get(key) ?? null,
  );
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
  Dimensions.set(initialDimensions);
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

async function unlocked(width: number, height: number): Promise<ReactTestRenderer.ReactTestRenderer> {
  setWindow(width, height);
  const tree = await renderApp();
  expect(currentRoute()).toBe('locked');
  await enterCode(tree, CODE);
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('chats');
  return tree;
}

/** Settings › Privacy and security › Turn off App Lock, the code typed and
 * sent, its check held. */
async function turnOffWithCheckHeld(tree: ReactTestRenderer.ReactTestRenderer): Promise<void> {
  await press(tree, 'tab-settings');
  await press(tree, 'settings-category-privacy');
  await press(tree, 'settings-lock-disable');
  holdCodeCheck();
  await enterCode(tree, CODE);
}

/** Settings › Account › Delete account, the code typed and sent, its check
 * held. */
async function deleteWithCheckHeld(tree: ReactTestRenderer.ReactTestRenderer): Promise<void> {
  await press(tree, 'tab-settings');
  await press(tree, 'settings-category-account');
  await press(tree, 'profile-sign-out');
  expect(has(tree, 'profile-delete-code-prompt')).toBe(true);
  holdCodeCheck();
  await enterCode(tree, CODE);
}

const lockStillOn = (): boolean => crypto.__keychain.get('lock.enabled') === '1';

describe('Turn off App Lock', () => {
  test('staying on the screen, the valid code turns App Lock off', async () => {
    const tree = await unlocked(1024, 768);
    await turnOffWithCheckHeld(tree);
    await release();
    expect(lockStillOn()).toBe(false);
    expect(shows(tree, 'App Lock is off.')).toBe(true);
  });

  test('after leaving by a tab, the valid code turns nothing off and says nothing', async () => {
    const tree = await unlocked(1024, 768);
    await turnOffWithCheckHeld(tree);
    await press(tree, 'tab-chats');
    expect(currentRoute()).toBe('chats');
    await release();
    expect(lockStillOn()).toBe(true);
    await press(tree, 'tab-settings');
    await press(tree, 'settings-category-privacy');
    expect(shows(tree, 'App Lock is off.')).toBe(false);
    expect(has(tree, 'settings-lock-disable')).toBe(true);
  });

  test('after leaving by another section, the valid code turns nothing off and says nothing', async () => {
    const tree = await unlocked(1024, 768);
    await turnOffWithCheckHeld(tree);
    // The Settings root in the list pane, beside the code step.
    await press(tree, 'settings-category-account');
    expect(has(tree, 'profile-sign-out')).toBe(true);
    await release();
    expect(lockStillOn()).toBe(true);
    await press(tree, 'settings-category-privacy');
    expect(shows(tree, 'App Lock is off.')).toBe(false);
    expect(has(tree, 'settings-lock-disable')).toBe(true);
  });

  test('after a relock, the valid code turns nothing off', async () => {
    const tree = await unlocked(390, 844);
    await turnOffWithCheckHeld(tree);
    await relock();
    expect(currentRoute()).toBe('locked');
    await release();
    expect(lockStillOn()).toBe(true);
    expect(currentRoute()).toBe('locked');
    expect(has(tree, 'lock-screen')).toBe(true);
  });
});

describe('Delete account', () => {
  test('staying on the screen, the valid code starts the deletion', async () => {
    const tree = await unlocked(1024, 768);
    await deleteWithCheckHeld(tree);
    expect(deleteRequests()).toBe(0);
    await release();
    expect(deleteRequests()).toBe(1);
  });

  test('after leaving by a tab, the valid code deletes nothing', async () => {
    const tree = await unlocked(1024, 768);
    await deleteWithCheckHeld(tree);
    await press(tree, 'tab-chats');
    expect(currentRoute()).toBe('chats');
    await release();
    expect(deleteRequests()).toBe(0);
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
    expect(has(tree, 'account-deletion-running')).toBe(false);
    expect(currentRoute()).toBe('chats');
  });

  test('after leaving by another section, the valid code deletes nothing', async () => {
    const tree = await unlocked(1024, 768);
    await deleteWithCheckHeld(tree);
    await press(tree, 'settings-category-privacy');
    expect(has(tree, 'profile-sign-out')).toBe(false);
    await release();
    expect(deleteRequests()).toBe(0);
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
    expect(has(tree, 'account-deletion-running')).toBe(false);
    expect(currentRoute()).toBe('settings');
  });

  test('after a relock, the valid code deletes nothing', async () => {
    const tree = await unlocked(390, 844);
    await deleteWithCheckHeld(tree);
    await relock();
    expect(currentRoute()).toBe('locked');
    await release();
    expect(deleteRequests()).toBe(0);
    expect(crypto.resetProtocolState).not.toHaveBeenCalled();
    expect(currentRoute()).toBe('locked');
  });
});
