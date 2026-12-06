/**
 * The doors into three places, through the real App and its router:
 *
 *  - New group is offered by New chat, under the rule that offered it on the
 *    chat list before: there is at least one chat to start a group from.
 *  - The profile opens from the card at the top of Settings; neither the
 *    Chats nor the Calls header draws a door to it.
 *  - Delete account is the last row of Settings › Account, and nowhere else
 *    on the way: not on the Settings root, not in the profile, not on either
 *    list.
 *
 * Harness: App.callsprofile.test.tsx (the ws mock, the finished-account
 * fixture, the dev route probe), with one chat in the workspace where the
 * group rule needs it.
 */

jest.mock('../src/ws', () => {
  const calls = {
    start: jest.fn(),
    stop: jest.fn(),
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
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { GroupCreateScreen } from '../src/screens/GroupCreateScreen';
import { StartChatScreen } from '../src/screens/StartChatScreen';
import { session } from '../src/session';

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
  hasIdentity: jest.Mock;
  identityPublicKey: jest.Mock;
};

const USER_ID = '01KYDBSSDJSPC9J0E5N2AWMJ5Y';
const SAM = '01HQBBBB00000000000000000A';

/** A real workspace holding a finished, named account, with `chats` in its
 * chat list. */
function seedRealWorkspace(chats: number): void {
  const instance: FakeDb = {
    name: 'tacendum.sqlite',
    execute: jest.fn(async (sql: string) => {
      const s = String(sql);
      if (s.includes('FROM chats ORDER BY')) {
        return {
          rows:
            chats === 0
              ? []
              : [
                  {
                    peerId: SAM,
                    displayName: 'Sam',
                    lastMessageAt: 1,
                    lastMessageText: 'see you',
                    about: null,
                    avatarB64: null,
                    profileVersion: null,
                    safetyCheckedAt: null,
                    localName: null,
                    createdAt: 1,
                    lastOpenedAt: null,
                    identityChangedAt: null,
                    safetyMismatchAt: null,
                    pinnedAt: null,
                  },
                ],
        };
      }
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
  sqlite.instances.set('tacendum.sqlite', instance);
}

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

async function renderApp(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  mounted.push(tree);
  await ReactTestRenderer.act(flushMicrotasks);
  return tree;
}

function currentRoute(): string {
  return (globalThis as Record<string, unknown>).TacendumDevRoute as string;
}

/** The control a person presses: the one element with that testID that
 * takes a press. */
function control(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): ReactTestRenderer.ReactTestInstance[] {
  return tree.root
    .findAllByProps({ testID })
    .filter(node => typeof node.props.onPress === 'function')
    .slice(0, 1);
}

async function press(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  const [node] = control(tree, testID);
  if (!node) throw new Error(`nothing to press: ${testID}`);
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
    await flushMicrotasks();
  });
}

async function selectTab(
  tree: ReactTestRenderer.ReactTestRenderer,
  tab: 'chats' | 'calls' | 'settings',
): Promise<void> {
  await press(tree, `tab-${tab}`);
  expect(currentRoute()).toBe(tab);
}

const realFetch = globalThis.fetch;
const fetchMock = jest.fn(async () => ({
  ok: true,
  status: 200,
  json: async () => ({}),
  text: async () => '',
}));

beforeEach(async () => {
  messaging.stop();
  resetCallingForTests();
  await db.close();
  db.setWorkspace('real');
  session.setMode('real');
  crypto.__keychain.clear();
  crypto.__keychain.set('authToken', 'token-for-this-test');
  crypto.hasIdentity.mockResolvedValue(true);
  crypto.identityPublicKey.mockResolvedValue('BQ0IDENTITYKEYBASE64');
  sqlite.reset();
  fetchMock.mockClear();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    while (mounted.length) mounted.pop()!.unmount();
  });
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

describe('New group is offered by New chat', () => {
  test('with a chat on the list: the compose control opens New chat, and its New group row opens group creation', async () => {
    seedRealWorkspace(1);
    const tree = await renderApp();
    expect(currentRoute()).toBe('chats');
    // The list itself offers no New group of its own.
    expect(control(tree, 'new-room')).toHaveLength(0);

    await press(tree, 'new-chat-header');
    expect(currentRoute()).toBe('newChat');
    expect(tree.root.findAllByType(StartChatScreen)).toHaveLength(1);
    const row = control(tree, 'new-room');
    expect(row).toHaveLength(1);
    expect(row[0]!.props.accessibilityLabel ?? row[0]!.props.label).toBe('New group');

    await press(tree, 'new-room');
    expect(currentRoute()).toBe('newRoom');
    expect(tree.root.findAllByType(GroupCreateScreen)).toHaveLength(1);
    expect(tree.root.findAllByProps({ testID: 'room-name-input' }).length).toBeGreaterThan(0);
  });

  test('with no chat yet, New chat offers no New group, as the list did not before', async () => {
    seedRealWorkspace(0);
    const tree = await renderApp();
    expect(currentRoute()).toBe('chats');

    await press(tree, 'empty-new-chat');
    expect(currentRoute()).toBe('newChat');
    expect(tree.root.findAllByType(StartChatScreen)).toHaveLength(1);
    expect(tree.root.findAllByProps({ testID: 'new-room' })).toHaveLength(0);
  });
});

describe('the profile and Delete account have one door each', () => {
  test('the profile opens from the card at the top of Settings, and neither list draws a door to it', async () => {
    seedRealWorkspace(1);
    const tree = await renderApp();

    expect(currentRoute()).toBe('chats');
    expect(tree.root.findAllByProps({ testID: 'home-profile-door' })).toHaveLength(0);
    await selectTab(tree, 'calls');
    expect(tree.root.findAllByProps({ testID: 'home-profile-door' })).toHaveLength(0);

    await selectTab(tree, 'settings');
    await press(tree, 'settings-profile-card');
    expect(currentRoute()).toBe('profile');
    // The profile carries no way back into Settings of its own, and no
    // Delete account.
    expect(tree.root.findAllByProps({ testID: 'profile-open-settings' })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: 'profile-sign-out' })).toHaveLength(0);
  });

  test('Delete account is the last row of Settings › Account and is on no other surface along the way', async () => {
    seedRealWorkspace(1);
    const tree = await renderApp();

    expect(currentRoute()).toBe('chats');
    expect(tree.root.findAllByProps({ testID: 'profile-sign-out' })).toHaveLength(0);
    await selectTab(tree, 'calls');
    expect(tree.root.findAllByProps({ testID: 'profile-sign-out' })).toHaveLength(0);
    await selectTab(tree, 'settings');
    // The root lists Account; the row lives inside it.
    expect(tree.root.findAllByProps({ testID: 'profile-sign-out' })).toHaveLength(0);

    await press(tree, 'settings-category-account');
    expect(currentRoute()).toBe('settings');
    const row = control(tree, 'profile-sign-out');
    expect(row).toHaveLength(1);
    expect(row[0]!.props.accessibilityLabel).toBe('Delete account');
    // Last: no other row of the section follows it in reading order.
    const order = tree.root
      .findAll(
        node =>
          typeof node.props.testID === 'string' &&
          typeof node.props.onPress === 'function' &&
          node.props.accessibilityRole === 'button' &&
          /^(settings-account-(email|username|phone)$|profile-sign-out$)/.test(
            node.props.testID,
          ),
      )
      .map(node => node.props.testID as string)
      .filter((id, i, all) => all.indexOf(id) === i);
    expect(order.length).toBeGreaterThan(1);
    expect(order[order.length - 1]).toBe('profile-sign-out');
  });
});
