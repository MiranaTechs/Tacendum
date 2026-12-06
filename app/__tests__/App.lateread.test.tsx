/**
 * A read started for one workspace never paints or navigates in the next.
 *
 * Two reads in the app shell run on their own schedule: the profile refresh
 * behind the card at the top of Settings, and the recovery notice that opens
 * Linked devices by itself. Each belongs to the session and the workspace
 * that started it. Here each is held while the real workspace relocks and
 * the decoy opens, then answered with the real workspace's data: the decoy's
 * Settings card keeps its own name, and the decoy does not move.
 *
 * The two workspaces carry distinct sentinel names. The real App, with the
 * recorded op-sqlite mock answering each workspace file on its own.
 * Harness: App.deletion.hold.test.tsx.
 *
 * The link confirmation's "They don't match" is the same kind of answer: it
 * declines, then closes the confirmation. Its close moves the app only while
 * that confirmation is still on glass, in the opening and the session that
 * showed it. So do the ways into a conversation from New chat, New group and
 * Find: each opens one only for the visit of its screen that asked.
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
import { AppState } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';
import * as accounts from '../src/accounts';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import * as linking from '../src/linking';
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

const USER_ID = '01SYNTHET1CACC0VNT0000000A';
const REAL_NAME = 'Sentinel Real';
const DECOY_NAME = 'Sentinel Decoy';

/** A workspace file holding a finished account under `displayName`. The
 * name can be changed later, as a profile save would. */
function seedWorkspace(name: string, displayName: string): { rename: (next: string) => void } {
  let current = displayName;
  const instance: FakeDb = {
    name,
    execute: jest.fn(async (sql: string) => {
      const s = String(sql);
      if (s.includes('FROM profile')) {
        return {
          rows: [
            { key: 'userId', value: USER_ID },
            { key: 'registrationId', value: '7' },
            { key: 'displayName', value: current },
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
  sqlite.instances.set(name, instance);
  return {
    rename: next => {
      current = next;
    },
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

/** Longer than the profile refresh's coalescing window, on the real clock. */
async function pastRefreshWindow(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 150));
    await flush();
  });
}

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
async function renderApp(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  await ReactTestRenderer.act(flush);
  mounted.push(tree);
  return tree;
}

function currentRoute(): string {
  return (globalThis as Record<string, unknown>).TacendumDevRoute as string;
}

async function unlock(code: string): Promise<void> {
  await ReactTestRenderer.act(async () => {
    await (globalThis as unknown as { TacendumDevUnlock: (c: string) => Promise<string> })
      .TacendumDevUnlock(code);
    await flush();
  });
  await ReactTestRenderer.act(flush);
}

let appStateListeners: Array<(next: string) => void> = [];
/** Away and back: with a zero auto-lock, the app relocks. */
async function relock(): Promise<void> {
  for (const next of ['background', 'active']) {
    await ReactTestRenderer.act(async () => {
      AppState.currentState = next as typeof AppState.currentState;
      for (const listener of [...appStateListeners]) listener(next);
      await flush();
    });
  }
  expect(currentRoute()).toBe('locked');
}

/** The name the Settings card shows, through the Settings tab. */
async function settingsCardName(tree: ReactTestRenderer.ReactTestRenderer): Promise<string> {
  if (currentRoute() !== 'settings') {
    const tab = tree.root.findAll(
      n => n.props.testID === 'tab-settings' && typeof n.props.onPress === 'function',
    )[0]!;
    await ReactTestRenderer.act(async () => {
      tab.props.onPress();
      await flush();
    });
  }
  const card = tree.root.findAll(
    n => n.props.testID === 'settings-profile-card' && typeof n.props.onPress === 'function',
  )[0]!;
  return card.props.accessibilityLabel as string;
}

const realFetch = globalThis.fetch;
const fetchMock = jest.fn(async () => ({
  ok: true,
  status: 200,
  headers: { get: (): string | null => null },
  json: async () => ({}),
  text: async () => '',
}));
let real: { rename: (next: string) => void };

beforeEach(async () => {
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
  real = seedWorkspace('tacendum.sqlite', REAL_NAME);
  seedWorkspace('tacendum-decoy.sqlite', DECOY_NAME);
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
  await ReactTestRenderer.act(async () => {
    while (mounted.length) mounted.pop()!.unmount();
  });
  jest.restoreAllMocks();
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

test('a profile refresh in the same workspace still reaches the Settings card', async () => {
  const tree = await renderApp();
  await unlock('123456');
  expect(await settingsCardName(tree)).toBe(REAL_NAME);
  real.rename('Sentinel Real, renamed');
  await ReactTestRenderer.act(async () => {
    (messaging as unknown as { notify(): void }).notify();
  });
  await pastRefreshWindow();
  expect(await settingsCardName(tree)).toBe('Sentinel Real, renamed');
});

test('a profile refresh answered after a relock and a decoy opening leaves the decoy card its own', async () => {
  const tree = await renderApp();
  await unlock('123456');
  expect(session.mode).toBe('real');
  expect(await settingsCardName(tree)).toBe(REAL_NAME);

  // The refresh reads the real workspace's card, and its answer is held.
  real.rename('Sentinel Real, renamed');
  let deliver!: () => void;
  const gate = new Promise<void>(resolve => (deliver = resolve));
  const read = db.loadProfile;
  const held = jest.spyOn(db, 'loadProfile').mockImplementationOnce(async () => {
    const card = await read();
    await gate;
    return card;
  });
  await ReactTestRenderer.act(async () => {
    (messaging as unknown as { notify(): void }).notify();
  });
  await pastRefreshWindow();
  expect(held).toHaveBeenCalledTimes(1);

  await relock();
  await unlock('654321');
  expect(session.mode).toBe('duress');
  expect(await settingsCardName(tree)).toBe(DECOY_NAME);

  await ReactTestRenderer.act(async () => {
    deliver();
    await flush();
  });
  expect(await settingsCardName(tree)).toBe(DECOY_NAME);
  expect(JSON.stringify(tree.toJSON())).not.toContain('Sentinel Real');
});

test('a recovery notice read answered after a relock and a decoy opening does not move the decoy', async () => {
  const listeners: Array<() => void> = [];
  jest.spyOn(linking, 'onRecoveryNotice').mockImplementation(listener => {
    listeners.push(listener);
    return () => {
      listeners.splice(listeners.indexOf(listener), 1);
    };
  });
  let deliver!: () => void;
  const gate = new Promise<void>(resolve => (deliver = resolve));
  const noticeRead = jest.spyOn(db, 'loadRecoveryNotice').mockImplementation(async () => {
    await gate;
    return { kind: 'requested', groupId: 'g', class: null, completesAt: null, receivedAt: 1 };
  });

  await renderApp();
  await unlock('123456');
  expect(currentRoute()).toBe('chats');

  // The notice lands over the real chat list; its read is held.
  await ReactTestRenderer.act(async () => {
    for (const listener of [...listeners]) listener();
    await flush();
  });
  expect(noticeRead).toHaveBeenCalledTimes(1);

  await relock();
  await unlock('654321');
  expect(session.mode).toBe('duress');
  expect(currentRoute()).toBe('chats');

  await ReactTestRenderer.act(async () => {
    deliver();
    await flush();
  });
  expect(currentRoute()).toBe('chats');
});

test('a recovery notice read answered in its own workspace opens Linked devices', async () => {
  const listeners: Array<() => void> = [];
  jest.spyOn(linking, 'onRecoveryNotice').mockImplementation(listener => {
    listeners.push(listener);
    return () => {
      listeners.splice(listeners.indexOf(listener), 1);
    };
  });
  jest.spyOn(db, 'loadRecoveryNotice').mockResolvedValue({
    kind: 'requested', groupId: 'g', class: null, completesAt: null, receivedAt: 1,
  });
  await renderApp();
  await unlock('123456');
  expect(currentRoute()).toBe('chats');
  await ReactTestRenderer.act(async () => {
    for (const listener of [...listeners]) listener();
    await flush();
  });
  expect(currentRoute()).toBe('linkedDevices');
});

const OFFERER_ID = '01SYNTHET1CACC0VNT0000000B';

/** A link request waiting for this device, whose "They don't match" answer
 * the test holds. The confirmation opens over the home tab on glass when the
 * request lands. */
function linkRequestWithHeldDecline() {
  const listeners: Array<() => void> = [];
  jest.spyOn(linking, 'onPendingOffer').mockImplementation(listener => {
    listeners.push(listener);
    return () => {
      listeners.splice(listeners.indexOf(listener), 1);
    };
  });
  jest.spyOn(linking, 'pendingOfferWaiting').mockResolvedValue(false);
  let answer!: () => void;
  const declined = new Promise<void>(resolve => (answer = resolve));
  const decline = jest.fn(() => declined);
  const ceremony = {
    phase: 'code',
    offer: { offererUserId: OFFERER_ID, acceptorClass: 'phone' },
    code: '123451234512345123451234512345',
    accept: jest.fn(),
    decline,
  } as unknown as linking.AcceptorCeremony;
  jest.spyOn(linking.AcceptorCeremony, 'open').mockResolvedValue(ceremony);
  return {
    lands: async (): Promise<void> => {
      await ReactTestRenderer.act(async () => {
        for (const listener of [...listeners]) listener();
        await flush();
      });
      expect(currentRoute()).toBe('linkConfirm');
    },
    decline,
    answer: async (): Promise<void> => {
      await ReactTestRenderer.act(async () => {
        answer();
        await flush();
      });
    },
  };
}

async function pressControl(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  const node = tree.root.findAll(
    n => n.props.testID === testID && typeof n.props.onPress === 'function',
  )[0];
  if (!node) throw new Error(`nothing to press: ${testID}`);
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
    await flush();
  });
}

test('“They don’t match” answered after a relock leaves the lock screen up', async () => {
  const request = linkRequestWithHeldDecline();
  const tree = await renderApp();
  await unlock('123456');
  await request.lands();
  await pressControl(tree, 'link-decline');
  expect(request.decline).toHaveBeenCalledTimes(1);

  await relock();
  await request.answer();
  expect(currentRoute()).toBe('locked');
});

test('“They don’t match” answered after another screen opened leaves that screen', async () => {
  const request = linkRequestWithHeldDecline();
  const tree = await renderApp();
  await unlock('123456');
  await request.lands();
  await pressControl(tree, 'link-decline');

  await ReactTestRenderer.act(async () => {
    (globalThis as unknown as { TacendumDevNav: (r: unknown) => void })
      .TacendumDevNav({ name: 'settings' });
    await flush();
  });
  await request.answer();
  expect(currentRoute()).toBe('settings');
});

test('“They don’t match” answered with the confirmation still showing closes it to the tab it opened over', async () => {
  const request = linkRequestWithHeldDecline();
  const tree = await renderApp();
  await unlock('123456');
  await pressControl(tree, 'tab-calls');
  expect(currentRoute()).toBe('calls');
  await request.lands();
  await pressControl(tree, 'link-decline');
  expect(currentRoute()).toBe('linkConfirm');

  await request.answer();
  expect(currentRoute()).toBe('calls');
});

const PEER_ID = '01SYNTHET1CACC0VNT0000000C';

/** New chat from the empty chat list, with a whole ID typed in its field and
 * Start pressed. The conversation read Start begins with is held. */
async function startChatWithReadHeld(
  tree: ReactTestRenderer.ReactTestRenderer,
): Promise<(answer: null) => void> {
  await pressControl(tree, 'empty-new-chat');
  expect(currentRoute()).toBe('newChat');
  await ReactTestRenderer.act(async () => {
    tree.root
      .findAll(
        n => n.props.testID === 'new-peer-input' && typeof n.props.onChangeText === 'function',
      )[0]!
      .props.onChangeText(PEER_ID);
    await flush();
  });
  let answer!: (value: null) => void;
  const read = jest
    .spyOn(db, 'getGroup')
    .mockImplementationOnce(() => new Promise(resolve => (answer = resolve)));
  await pressControl(tree, 'start-chat');
  expect(read).toHaveBeenCalledWith(PEER_ID);
  return value => answer(value);
}

/** The edge swipe's release, as the route transition reports it. */
function swipeBack(tree: ReactTestRenderer.ReactTestRenderer): boolean {
  const transition = tree.root.find(
    node =>
      typeof node.type === 'function' &&
      (node.type as { name?: string }).name === 'RouteTransition',
  );
  return transition.props.onGoBack() as boolean;
}

test('an open from New chat answered after Back leaves the route where Back put it', async () => {
  const tree = await renderApp();
  await unlock('123456');
  const answer = await startChatWithReadHeld(tree);

  await ReactTestRenderer.act(async () => {
    expect(swipeBack(tree)).toBe(true);
  });
  expect(currentRoute()).toBe('chats');
  await ReactTestRenderer.act(async () => {
    answer(null);
    await flush();
  });
  expect(currentRoute()).toBe('chats');
});

test('an open from New chat answered in the same moment as Back, before New chat has gone, leaves the route where Back put it', async () => {
  const tree = await renderApp();
  await unlock('123456');
  const answer = await startChatWithReadHeld(tree);

  // The answer passes every check New chat makes, because the screen is
  // still mounted: only the shell knows Back has already been asked for.
  await ReactTestRenderer.act(async () => {
    expect(swipeBack(tree)).toBe(true);
    answer(null);
    await flush();
    await flush();
  });
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('chats');
});

test('an open from New chat answered on the same visit opens the conversation', async () => {
  const tree = await renderApp();
  await unlock('123456');
  const answer = await startChatWithReadHeld(tree);
  await ReactTestRenderer.act(async () => {
    answer(null);
    await flush();
    await flush();
  });
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('thread');
});

function devNav(route: { name: string }): void {
  (globalThis as unknown as { TacendumDevNav: (r: unknown) => void }).TacendumDevNav(route);
}

/** New group from New chat's row, with a name typed, one person picked and
 * Create pressed. The members check Create starts with is held; everything
 * after it answers at once. */
async function createGroupWithCheckHeld(
  tree: ReactTestRenderer.ReactTestRenderer,
): Promise<() => void> {
  const person = {
    peerId: PEER_ID,
    displayName: 'Sam',
    lastMessageAt: null,
    lastMessageText: null,
    about: null,
    avatarB64: null,
    profileVersion: null,
    safetyCheckedAt: null,
    localName: null,
    createdAt: 1,
    lastOpenedAt: null,
    identityChangedAt: null,
    safetyMismatchAt: null,
  } as unknown as db.ChatRow;
  jest.spyOn(db, 'listChats').mockResolvedValue([person]);
  jest.spyOn(db, 'listBlockedPeers').mockResolvedValue([]);
  jest.spyOn(db, 'listRecognisedAgents').mockResolvedValue([]);
  jest.spyOn(db, 'reserveGroupSeq').mockResolvedValue(1);
  jest
    .spyOn(messaging, 'fanOutMembership')
    .mockResolvedValue({ skipped: [], failed: [] } as never);
  let answer!: () => void;
  const check = jest
    .spyOn(messaging, 'checkNewRoomMembers')
    .mockImplementationOnce(() => new Promise<void>(resolve => (answer = resolve)));
  await ReactTestRenderer.act(async () => {
    devNav({ name: 'newChat' });
    await flush();
  });
  await pressControl(tree, 'new-room');
  expect(currentRoute()).toBe('newRoom');
  await ReactTestRenderer.act(async () => {
    tree.root
      .findAll(
        n => n.props.testID === 'room-name-input' && typeof n.props.onChangeText === 'function',
      )[0]!
      .props.onChangeText('Walkers');
    await flush();
  });
  await pressControl(tree, `room-pick-${PEER_ID}`);
  await pressControl(tree, 'room-create');
  expect(check).toHaveBeenCalledTimes(1);
  return () => answer();
}

test('a group created in the same moment as Back, before New group has gone, leaves the route where Back put it', async () => {
  const tree = await renderApp();
  await unlock('123456');
  const answer = await createGroupWithCheckHeld(tree);
  await ReactTestRenderer.act(async () => {
    expect(swipeBack(tree)).toBe(true);
    answer();
    await flush();
    await flush();
  });
  await ReactTestRenderer.act(flush);
  expect(messaging.fanOutMembership).toHaveBeenCalledTimes(1);
  expect(currentRoute()).toBe('newChat');
});

test('a group created after a relock leaves the lock screen up', async () => {
  const tree = await renderApp();
  await unlock('123456');
  const answer = await createGroupWithCheckHeld(tree);
  await relock();
  await ReactTestRenderer.act(async () => {
    answer();
    await flush();
    await flush();
  });
  await ReactTestRenderer.act(flush);
  // The creation itself ends at the relock: nothing is announced anywhere.
  expect(messaging.fanOutMembership).not.toHaveBeenCalled();
  expect(currentRoute()).toBe('locked');
});

test('a group created on the same visit of New group opens its conversation', async () => {
  const tree = await renderApp();
  await unlock('123456');
  const answer = await createGroupWithCheckHeld(tree);
  await ReactTestRenderer.act(async () => {
    answer();
    await flush();
    await flush();
  });
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('thread');
});

/** Find, with an email found and its card pressed. The write that starts the
 * conversation is held. */
async function findAndStartWithWriteHeld(
  tree: ReactTestRenderer.ReactTestRenderer,
): Promise<() => void> {
  jest
    .spyOn(accounts, 'discoverySearch')
    .mockResolvedValue({ outcome: 'found', anchor: PEER_ID, deviceCount: 1 });
  jest.spyOn(messaging, 'syncLocalName').mockResolvedValue(undefined as never);
  let answer!: () => void;
  const write = jest
    .spyOn(accounts, 'startDiscoveredChat')
    .mockImplementationOnce(() => new Promise<never>(resolve => (answer = () => resolve(undefined as never))));
  await ReactTestRenderer.act(async () => {
    devNav({ name: 'discover' });
    await flush();
  });
  expect(currentRoute()).toBe('discover');
  await ReactTestRenderer.act(async () => {
    tree.root
      .findAll(
        n => n.props.testID === 'discovery-input' && typeof n.props.onChangeText === 'function',
      )[0]!
      .props.onChangeText('sam@example.com');
    await flush();
  });
  await pressControl(tree, 'discovery-search');
  await pressControl(tree, 'discovery-result');
  expect(write).toHaveBeenCalledTimes(1);
  return () => answer();
}

test('a chat started from Find in the same moment as Back, before Find has gone, leaves the route where Back put it', async () => {
  const tree = await renderApp();
  await unlock('123456');
  const answer = await findAndStartWithWriteHeld(tree);
  await ReactTestRenderer.act(async () => {
    expect(swipeBack(tree)).toBe(true);
    answer();
    await flush();
  });
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('newChat');
});

test('a chat started from Find after a relock leaves the lock screen up', async () => {
  const tree = await renderApp();
  await unlock('123456');
  const answer = await findAndStartWithWriteHeld(tree);
  await relock();
  await ReactTestRenderer.act(async () => {
    answer();
    await flush();
  });
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('locked');
});

test('a chat started from Find on the same visit opens the conversation', async () => {
  const tree = await renderApp();
  await unlock('123456');
  const answer = await findAndStartWithWriteHeld(tree);
  await ReactTestRenderer.act(async () => {
    answer();
    await flush();
  });
  await ReactTestRenderer.act(flush);
  expect(currentRoute()).toBe('thread');
});
