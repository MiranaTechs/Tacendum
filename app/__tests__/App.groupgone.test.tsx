/**
 * A group that is gone moves the app to Chats only from the group's own
 * profile.
 *
 * Deleting a group (or leaving it) answers after a moment, and the group
 * profile then hands the app `onRoomGone`. By then the person may have gone
 * back to the conversation, or a relock may have put up the lock screen: the
 * late answer leaves either where it is, and it never takes the lock screen
 * down. Answered while the profile is still shown, it still goes to Chats.
 *
 * The real App and the real group profile; the local delete is held.
 * Harness: App.foreground.failclosed.test.tsx and GroupProfile.test.tsx.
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
import App from '../App';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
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

const ulid = (tag: string) => (tag + '0'.repeat(26)).slice(0, 26);
const ME = ulid('01ME');
const ANA = ulid('ANA');
const ROOM = ulid('R00MK7CHN');

function seedWorkspace(): FakeDb {
  const profile = {
    userId: ME,
    registrationId: 7,
    displayName: 'Me',
    about: '',
    avatarB64: '',
    profileVersion: 3,
  };
  const chats = [
    { peerId: ANA, displayName: 'Ana', localName: null, safetyCheckedAt: null, safetyMismatchAt: null },
    { peerId: ROOM, displayName: null, localName: null, safetyCheckedAt: null, safetyMismatchAt: null },
  ];
  const slots = [
    { memberId: ANA, writerId: ANA, seq: 1, state: 'in' },
    { memberId: ME, writerId: ANA, seq: 1, state: 'in' },
  ];
  const instance: FakeDb = {
    name: 'tacendum.sqlite',
    execute: jest.fn(async (sql: string, params?: unknown[]) => {
      const s = String(sql);
      if (s.includes('FROM profile')) {
        return {
          rows: Object.entries(profile).map(([key, value]) => ({ key, value: String(value) })),
        };
      }
      if (s.includes('SELECT groupId, ownerId, name FROM groups')) {
        return params?.[0] === ROOM
          ? { rows: [{ groupId: ROOM, ownerId: ANA, name: 'Kitchen' }] }
          : { rows: [] };
      }
      if (s.includes('FROM group_members')) return { rows: slots };
      if (s.includes('FROM chats') && s.includes('WHERE peerId')) {
        return { rows: chats.filter(c => c.peerId === params?.[0]) };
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
  sqlite.instances.set(instance.name, instance);
  return instance;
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
  seedWorkspace();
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
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
  await db.close();
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

/** The group's profile on glass, its local delete confirmed and held. */
async function deleteHeld(): Promise<{
  tree: ReactTestRenderer.ReactTestRenderer;
  finish: () => Promise<void>;
}> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  for (const key of '123456') await press(tree, `pin-key-${key}`);
  await press(tree, 'pin-submit');
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('chats');
  await ReactTestRenderer.act(async () => {
    (globalThis as unknown as { TacendumDevNav: (route: unknown) => void }).TacendumDevNav({
      name: 'groupProfile',
      groupId: ROOM,
    });
  });
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('groupProfile');

  let release!: () => void;
  const held = new Promise<void>(resolve => (release = resolve));
  const deleteGroup = jest.spyOn(db, 'deleteGroup').mockImplementation(() => held);
  await press(tree, 'room-delete');
  await press(tree, 'room-delete-confirm');
  expect(deleteGroup).toHaveBeenCalledWith(ROOM);
  return {
    tree,
    finish: async () => {
      await ReactTestRenderer.act(async () => {
        release();
        await flush();
      });
      await ReactTestRenderer.act(flush);
    },
  };
}

test('answered while the group profile is shown, the delete goes to Chats', async () => {
  const { finish } = await deleteHeld();
  await finish();
  expect(currentRoute()).toBe('chats');
});

test('answered after a relock, the delete leaves the lock screen standing', async () => {
  const { tree, finish } = await deleteHeld();
  for (const next of ['background', 'active']) {
    await ReactTestRenderer.act(async () => {
      AppState.currentState = next as typeof AppState.currentState;
      for (const listener of [...appStateListeners]) listener(next);
      await flush();
    });
  }
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('locked');

  await finish();
  expect(currentRoute()).toBe('locked');
  expect(tree.root.findAllByProps({ testID: 'lock-screen' }).length).toBeGreaterThan(0);
});

test('answered after an ordinary Back, the delete leaves the conversation where it is', async () => {
  const { tree, finish } = await deleteHeld();
  await press(tree, 'group-profile-back');
  expect(currentRoute()).toBe('thread');
  await finish();
  expect(currentRoute()).toBe('thread');
});
