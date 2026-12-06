/**
 * Repairing an account this device already holds changes nothing in its
 * profile.
 *
 * The state: a profile and its identity key on this device, and no sign-in
 * token (an upgrade whose token was lost, say). The launch repairs it on its
 * own when the server answers. When the server does not answer, Welcome
 * shows, and the set-up screen repairs it on a later press. Either way the
 * same account is signed back in, and its name, photo, card version and
 * naming-reminder answer stay byte for byte what they were: whatever was
 * typed or picked at set-up belongs to a new account only, and nothing about
 * the profile is sent to anyone.
 *
 * Every combination of a named or unnamed profile and a settled or unsettled
 * reminder, through both repairs, against the real App, the real
 * registration and the real database module over the recording sqlite fake.
 */

jest.mock('../src/ws', () => {
  const calls = { start: jest.fn(), stop: jest.fn(), send: jest.fn((_frame: unknown) => true) };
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
      calls.stop();
    }
    resume() {}
    send(frame: unknown) {
      return calls.send(frame) as boolean;
    }
    get isOpen() {
      return false;
    }
  }
  return { WsClient, __ws: { calls } };
});

import React from 'react';
import { AppState } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';
import { setRecoveryIntent } from '../src/accounts';
import * as calling from '../src/call';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import * as media from '../src/media';
import { messaging } from '../src/messaging';
import { session } from '../src/session';
import { updateGate } from '../src/updateGate';

const USER_ID = '01KYDBSSDJSPC9J0E5N2AWMJ5Y';
const KEYS = { identityKey: 'aWRlbnRpdHk=', registrationId: 7 };
const OLD_PHOTO = 'b2xkLXBob3Rv';
const PICKED_PHOTO = 'cGlja2VkLWF0LXNldC11cA==';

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
  existingKeysForUpload: jest.Mock;
  generateAndStoreKeys: jest.Mock;
  encryptText: jest.Mock;
};
const ws = (
  jest.requireMock('../src/ws') as { __ws: { calls: { send: jest.Mock } } }
).__ws;

const SCHEMA_ANSWERS = (s: string) => {
  if (s.includes('PRAGMA table_info(attachments')) return { rows: [{ name: 'direction' }] };
  if (s.includes('PRAGMA table_info(reactions')) {
    return { rows: [{ name: 'targetDirection' }, { name: 'reactorId' }] };
  }
  if (s.includes('PRAGMA table_info(pending_revisions')) return { rows: [{ name: 'writerId' }] };
  return null;
};

/** The real workspace, its `profile` table kept in a map the test reads. */
function seedWorkspace(profile: Record<string, string>): Map<string, string> {
  const kv = new Map(Object.entries(profile));
  sqlite.instances.set('tacendum.sqlite', {
    name: 'tacendum.sqlite',
    execute: jest.fn(async (sql: string, params?: unknown[]) => {
      const s = String(sql);
      const p = (params ?? []) as string[];
      if (s.includes('INSERT OR REPLACE INTO profile')) {
        kv.set(p[0]!, p[1]!);
        return { rows: [] };
      }
      if (s.includes('SELECT key, value FROM profile')) {
        return { rows: [...kv].map(([key, value]) => ({ key, value })) };
      }
      if (s.includes('SELECT value FROM profile WHERE key = ?')) {
        const value = kv.get(p[0]!);
        return { rows: value === undefined ? [] : [{ value }] };
      }
      if (s.includes("DELETE FROM profile WHERE key = 'phone'")) return { rows: [] };
      return SCHEMA_ANSWERS(s) ?? { rows: [] };
    }),
    close: jest.fn(),
  });
  return kv;
}

/** Every path the fake server was asked for. */
let asked: string[] = [];
let online = false;
const realFetch = globalThis.fetch;

function installServer(): void {
  globalThis.fetch = (async (url: string) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '').split('?')[0]!;
    if (!online) throw new TypeError('Network request failed');
    asked.push(path);
    const body: unknown =
      path === '/v1/client-policy'
        ? { ios: { minBuild: 0 }, android: { minBuild: 0 } }
        : path === '/v1/auth/challenge'
          ? { challenge: 'Y2hhbGxlbmdl' }
          : path === '/v1/auth'
            ? { userId: USER_ID, authToken: 'renewed-bearer' }
            : {};
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  }) as unknown as typeof fetch;
}

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
async function renderApp(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  mounted.push(tree);
  return tree;
}
async function flush(): Promise<void> {
  for (let i = 0; i < 80; i++) await Promise.resolve();
}
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await ReactTestRenderer.act(flush);
}
async function press(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  await ReactTestRenderer.act(async () => {
    tree.root
      .findAllByProps({ testID })
      .find(n => typeof n.props.onPress === 'function')!
      .props.onPress();
    await flush();
  });
}
const route = () => (globalThis as Record<string, unknown>).TacendumDevRoute as string;
const APP_STATE_BEFORE = AppState.currentState;

beforeEach(async () => {
  messaging.stop();
  resetCallingForTests();
  updateGate.resetForTests();
  await db.close();
  db.setWorkspace('real');
  session.setMode('real');
  crypto.__keychain.clear();
  sqlite.reset();
  jest.clearAllMocks();
  asked = [];
  online = false;
  installServer();
  crypto.hasIdentity.mockResolvedValue(true);
  crypto.identityPublicKey.mockResolvedValue(KEYS.identityKey);
  crypto.existingKeysForUpload.mockResolvedValue(KEYS);
  // The person is pressing, so the app is in front.
  AppState.currentState = 'active';
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((() => ({ remove: jest.fn() })) as unknown as typeof AppState.addEventListener);
  // No socket really opens here, so there is no metric queue to drain.
  jest.spyOn(calling, 'activateCallMetricDrainForWorkspace').mockResolvedValue(undefined);
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    while (mounted.length) mounted.pop()!.unmount();
  });
  jest.restoreAllMocks();
  setRecoveryIntent(false);
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
  AppState.currentState = APP_STATE_BEFORE;
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

const NAMED = {
  displayName: 'Sara Haile',
  avatarB64: OLD_PHOTO,
  profileVersion: '1733500000000',
};
const UNNAMED = { displayName: '', avatarB64: '', profileVersion: '0' };

const CASES: Array<[string, Record<string, string>, boolean]> = [
  ['a named profile, reminder settled', NAMED, true],
  ['a named profile, reminder never answered', NAMED, false],
  ['an unnamed profile, reminder settled', UNNAMED, true],
  ['an unnamed profile, reminder never answered', UNNAMED, false],
];

function seedAccount(card: Record<string, string>, settled: boolean): Map<string, string> {
  return seedWorkspace({
    userId: USER_ID,
    registrationId: '7',
    about: '',
    ...card,
    ...(settled ? { namingSettled: '1' } : {}),
  });
}

/** Nothing about the profile left this device: no card was encrypted for
 * anyone, no frame went out, and no photo was uploaded. */
function expectNothingSentAboutTheProfile(): void {
  expect(crypto.encryptText).not.toHaveBeenCalled();
  expect(ws.calls.send).not.toHaveBeenCalled();
  expect(asked.filter(path => path.startsWith('/v1/attachments'))).toEqual([]);
}

describe.each(CASES)('%s', (_label, card, settled) => {
  it('the launch’s own repair signs the account back in and leaves the profile as it was', async () => {
    const kv = seedAccount(card, settled);
    const before = new Map(kv);
    online = true;
    await renderApp();
    await settle();
    expect(route()).toBe('chats');
    expect(asked).toContain('/v1/auth');
    expect(crypto.__keychain.get('authToken')).toBe('renewed-bearer');
    expect(new Map(kv)).toEqual(before);
    expectNothingSentAboutTheProfile();
  });

  it('a repair through set-up, with a name and a photo typed and picked there, leaves the profile as it was', async () => {
    const kv = seedAccount(card, settled);
    const before = new Map(kv);
    jest
      .spyOn(media, 'pickImage')
      .mockResolvedValue({ base64: PICKED_PHOTO, width: 1, height: 1 });
    const tree = await renderApp();
    await settle();
    // The launch could not reach the server, so its repair waits on Welcome.
    expect(route()).toBe('landing');
    online = true;
    await press(tree, 'landing-get-started');
    await settle();
    expect(route()).toBe('register');
    await ReactTestRenderer.act(async () => {
      tree.root
        .findAllByProps({ testID: 'register-name' })
        .find(n => typeof n.props.onChangeText === 'function')!
        .props.onChangeText('Typed At Set-up');
    });
    await press(tree, 'register-add-photo');
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await settle();

    expect(route()).toBe('chats');
    expect(crypto.generateAndStoreKeys).not.toHaveBeenCalled();
    expect(crypto.__keychain.get('authToken')).toBe('renewed-bearer');
    expect(new Map(kv)).toEqual(before);
    expect([...kv.values()]).not.toContain('Typed At Set-up');
    expect([...kv.values()]).not.toContain(PICKED_PHOTO);
    expectNothingSentAboutTheProfile();
  });

  it('a repair through set-up with nothing typed leaves the reminder answer as it was', async () => {
    const kv = seedAccount(card, settled);
    const before = new Map(kv);
    const tree = await renderApp();
    await settle();
    expect(route()).toBe('landing');
    online = true;
    await press(tree, 'landing-get-started');
    await settle();
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await settle();

    expect(route()).toBe('chats');
    expect(kv.get('namingSettled')).toBe(before.get('namingSettled'));
    expect(new Map(kv)).toEqual(before);
    expectNothingSentAboutTheProfile();
  });
});

describe('a key this device kept, with no profile beside it', () => {
  // The server already knows the key: it answers with the account it
  // belongs to, which may have people who talk to it. Set-up signs that
  // account in and gives it a profile with no card; it makes no new key.
  it('a name and a photo typed and picked at set-up are neither stored nor sent, and the account opens nameless', async () => {
    const kv = seedWorkspace({});
    jest
      .spyOn(media, 'pickImage')
      .mockResolvedValue({ base64: PICKED_PHOTO, width: 1, height: 1 });
    online = true;
    const tree = await renderApp();
    await settle();
    expect(route()).toBe('landing');
    await press(tree, 'landing-get-started');
    await settle();
    expect(route()).toBe('register');
    await ReactTestRenderer.act(async () => {
      tree.root
        .findAllByProps({ testID: 'register-name' })
        .find(n => typeof n.props.onChangeText === 'function')!
        .props.onChangeText('Typed At Set-up');
    });
    await press(tree, 'register-add-photo');
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await settle();

    expect(route()).toBe('chats');
    expect(crypto.generateAndStoreKeys).not.toHaveBeenCalled();
    expect(crypto.existingKeysForUpload).toHaveBeenCalled();
    expect(kv.get('userId')).toBe(USER_ID);
    expect(kv.get('displayName')).toBe('');
    expect(kv.get('avatarB64')).toBe('');
    expect(kv.get('profileVersion')).toBe('0');
    expect([...kv.values()]).not.toContain('Typed At Set-up');
    expect([...kv.values()]).not.toContain(PICKED_PHOTO);
    // The reminder stays owed, so the list asks for a name.
    expect(kv.has('namingSettled')).toBe(false);
    expect(tree.root.findAllByProps({ testID: 'naming-nudge' }).length).toBeGreaterThan(0);
    expectNothingSentAboutTheProfile();
  });

  it('with nothing typed, the naming reminder is left owed rather than answered', async () => {
    const kv = seedWorkspace({});
    online = true;
    const tree = await renderApp();
    await settle();
    await press(tree, 'landing-get-started');
    await settle();
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await settle();

    expect(route()).toBe('chats');
    expect(kv.get('userId')).toBe(USER_ID);
    expect(kv.has('namingSettled')).toBe(false);
    expectNothingSentAboutTheProfile();
  });
});
