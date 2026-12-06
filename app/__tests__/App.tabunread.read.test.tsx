/**
 * Reading a chat clears its badge and the Chats tab's count at once.
 *
 * On a wide window the chat list stands beside the open conversation and
 * stays mounted. Opening a chat writes its read mark, and no message
 * arrives to wake the list, so once the mark is written the list reads its
 * counts again and hands them to the tab as every refresh does. Closing the
 * chat writes the mark again, for what arrived while it was open. On a
 * phone the list comes back when the person goes back to it, and reads
 * then. A mark that fails to write changes neither the badge nor the tab.
 * Anything else that shows the counts can subscribe to the same ask, and
 * the tab does, so its count follows a read on a wide window with Calls in
 * the list pane, where no chat list is mounted. The same in the real
 * workspace and the decoy.
 *
 * Harness: App.tabunread.listactions.test.tsx's (the ws mock, the finished
 * account, a workspace file per session whose counts follow its writes),
 * with the window set as wide-panes.test.tsx sets it.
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
import { Dimensions } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { ChatListScreen } from '../src/screens/ChatListScreen';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';
import { session } from '../src/session';
import { TabBar } from '../src/ui/TabBar';

// The App graph pays react-native's lazy-getter cost cold on first render.
jest.setTimeout(60_000);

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
const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ANA = pad('ANA');
const BEN = pad('BEN');

/** `db.unreadCounts`' statement, recognised by its own shape. */
const isUnreadCounts = (sql: string): boolean =>
  sql.includes('COUNT(*) AS n') && sql.includes('LEFT JOIN seen s');
/** `db.markChatOpened`'s statement: the read mark. */
const isReadMark = (sql: string): boolean =>
  /^UPDATE chats SET lastOpenedAt = \? WHERE peerId = \?$/.test(sql.trim());

function chatRow(peerId: string) {
  return {
    peerId,
    displayName: peerId.slice(0, 3),
    lastMessageAt: 1,
    lastMessageText: 'hello',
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
  };
}

/** An ended call with `peerId`, the row the Calls list draws. */
function callRow(peerId: string) {
  return {
    cid: `call-${peerId}`,
    peerId,
    direction: 'in' as const,
    kind: 'audio' as const,
    state: 'ended' as const,
    reason: null,
    startedAt: 1,
    connectedAt: 1,
    endedAt: 2,
    lastSeenAt: 2,
    missed: 0,
  };
}

/**
 * A workspace file holding the account and two chats, both unread. Its
 * count follows the read mark, and the mark can be made to fail.
 */
function workspaceFile(name: string) {
  const state = {
    unread: new Set([ANA, BEN]),
    failReadMark: false,
    readMarks: 0,
    /** The Calls list's ended calls; none unless a test puts them there. */
    calls: [] as ReturnType<typeof callRow>[],
  };
  const instance: FakeDb = {
    name,
    execute: jest.fn(async (sql: string, params?: unknown[]) => {
      const s = String(sql);
      if (s.includes("FROM call_log WHERE state = 'ended'")) {
        return { rows: state.calls };
      }
      if (isUnreadCounts(s)) {
        return { rows: [...state.unread].map(peerId => ({ peerId, n: 1 })) };
      }
      if (isReadMark(s)) {
        state.readMarks += 1;
        if (state.failReadMark) throw new Error('database busy');
        state.unread.delete(String(params?.[1]));
        return { rows: [] };
      }
      if (s.includes('FROM chats ORDER BY')) {
        return { rows: [chatRow(ANA), chatRow(BEN)] };
      }
      if (s.includes('FROM chats WHERE peerId = ?')) {
        return { rows: [chatRow(String(params?.[0]))] };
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
  sqlite.instances.set(name, instance);
  return state;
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

function currentRoute(): string {
  return (globalThis as Record<string, unknown>).TacendumDevRoute as string;
}

async function flush(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  });
}

async function pressId(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  const node = tree.root.findAll(
    n => n.props.testID === id && typeof n.props.onPress === 'function',
  )[0]!;
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
  });
  await flush();
}

async function typeCode(
  tree: ReactTestRenderer.ReactTestRenderer,
  code: string,
): Promise<void> {
  for (const digit of code) await pressId(tree, `pin-key-${digit}`);
  await pressId(tree, 'pin-submit');
}

const tabCount = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root.findAllByType(TabBar)[0]!.props.unreadChats as number;

const hasBadge = (tree: ReactTestRenderer.ReactTestRenderer, peerId: string) =>
  tree.root.findAll(n => n.props.testID === `unread-badge-${peerId}`).length > 0;

/** What messaging tells its subscribers when something arrives. Watched, so
 * a test can say that nothing arrived. */
const notifies = () =>
  jest.spyOn(messaging as unknown as { notify(): void }, 'notify');

const initialDimensions = {
  window: { ...Dimensions.get('window') },
  screen: { ...Dimensions.get('screen') },
};
/** An expanded window: the chat list beside the conversation. */
const goWide = () =>
  Dimensions.set({ window: { width: 1024, height: 768, scale: 2, fontScale: 2 } });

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
  crypto.__keychain.set('lock.enabled', '1');
  crypto.__keychain.set('lock.passcode', '123456');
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
  jest.restoreAllMocks();
  Dimensions.set(initialDimensions);
  session.setMode('real');
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

describe.each([
  ['real', '123456', 'tacendum.sqlite', 'tacendum-decoy.sqlite'],
  ['decoy', '654321', 'tacendum-decoy.sqlite', 'tacendum.sqlite'],
] as const)('in the %s workspace', (_name, code, file, other) => {
  /** Unlocks into the workspace under test, both chats unread. */
  async function openWorkspace() {
    // The other file holds the same chats, read, so only the open one can
    // move a badge or the count.
    workspaceFile(other).unread.clear();
    const state = workspaceFile(file);
    const tree = await renderApp();
    await typeCode(tree, code);
    expect(currentRoute()).toBe('chats');
    expect(tabCount(tree)).toBe(2);
    expect(hasBadge(tree, ANA)).toBe(true);
    expect(hasBadge(tree, BEN)).toBe(true);
    return { tree, state };
  }

  test('on a wide window, opening an unread chat beside the list takes its badge off and the tab count down, with nothing arriving', async () => {
    goWide();
    const { tree } = await openWorkspace();
    const arrivals = notifies();

    await pressId(tree, `chat-${ANA}`);

    // Both panes are up: the list stayed mounted beside the conversation.
    expect(currentRoute()).toBe('thread');
    expect(tree.root.findAllByType(ChatListScreen)).toHaveLength(1);
    expect(tree.root.findAllByType(ChatThreadScreen)).toHaveLength(1);
    expect(hasBadge(tree, ANA)).toBe(false);
    expect(hasBadge(tree, BEN)).toBe(true);
    expect(tabCount(tree)).toBe(1);
    expect(arrivals).not.toHaveBeenCalled();
  });

  test('on a wide window, what arrived while the chat was open is cleared when it closes, with nothing arriving', async () => {
    goWide();
    const { tree, state } = await openWorkspace();
    await pressId(tree, `chat-${ANA}`);
    expect(hasBadge(tree, ANA)).toBe(false);

    // A message lands in the open chat after its open stamp: the list, woken
    // by the arrival, shows it beside the conversation.
    state.unread.add(ANA);
    await ReactTestRenderer.act(async () => {
      (messaging as unknown as { notify(): void }).notify();
      await new Promise<void>(resolve => setTimeout(resolve, 150));
    });
    await flush();
    expect(hasBadge(tree, ANA)).toBe(true);
    expect(tabCount(tree)).toBe(2);

    const arrivals = notifies();
    await pressId(tree, 'thread-back');
    expect(tree.root.findAllByType(ChatThreadScreen)).toHaveLength(0);
    expect(hasBadge(tree, ANA)).toBe(false);
    expect(tabCount(tree)).toBe(1);
    expect(arrivals).not.toHaveBeenCalled();
  });

  test('on a phone, going back to the list shows the chat read and the tab count down', async () => {
    const { tree } = await openWorkspace();

    await pressId(tree, `chat-${ANA}`);
    expect(currentRoute()).toBe('thread');
    // One surface: the list and the rail are off the screen.
    expect(tree.root.findAllByType(ChatListScreen)).toHaveLength(0);
    expect(tree.root.findAllByType(TabBar)).toHaveLength(0);

    await pressId(tree, 'thread-back');
    expect(currentRoute()).toBe('chats');
    expect(hasBadge(tree, ANA)).toBe(false);
    expect(hasBadge(tree, BEN)).toBe(true);
    expect(tabCount(tree)).toBe(1);
  });

  test('a reader subscribed beside the list is asked to read again each time a mark is written, never for a mark that fails, and not once it unsubscribes', async () => {
    goWide();
    const { tree, state } = await openWorkspace();
    const reader = jest.fn();
    const off = ChatListScreen.subscribeRead(reader);

    state.failReadMark = true;
    await pressId(tree, `chat-${ANA}`);
    expect(reader).not.toHaveBeenCalled();

    // Opening Ben from the list closes Ana: two marks written, two asks.
    state.failReadMark = false;
    await pressId(tree, `chat-${BEN}`);
    expect(reader).toHaveBeenCalledTimes(2);

    off();
    await pressId(tree, 'thread-back');
    expect(reader).toHaveBeenCalledTimes(2);
  });

  test('a read mark that fails to write leaves the badge and the tab count as they were', async () => {
    goWide();
    const { tree, state } = await openWorkspace();
    state.failReadMark = true;

    await pressId(tree, `chat-${ANA}`);
    expect(tree.root.findAllByType(ChatThreadScreen)).toHaveLength(1);
    // The mark was attempted and refused.
    expect(state.readMarks).toBeGreaterThan(0);
    expect(hasBadge(tree, ANA)).toBe(true);
    expect(tabCount(tree)).toBe(2);

    // Closing writes the mark again, and that fails too.
    const before = state.readMarks;
    await pressId(tree, 'thread-back');
    expect(state.readMarks).toBeGreaterThan(before);
    expect(hasBadge(tree, ANA)).toBe(true);
    expect(tabCount(tree)).toBe(2);
  });

  /** On a wide window, puts the Calls list in the list pane, where no chat
   * list is mounted to read the counts again, with a call from Ana in it. */
  async function showCalls(
    tree: ReactTestRenderer.ReactTestRenderer,
    state: ReturnType<typeof workspaceFile>,
  ) {
    state.calls = [callRow(ANA)];
    await pressId(tree, 'tab-calls');
    expect(currentRoute()).toBe('calls');
    expect(tree.root.findAllByType(ChatListScreen)).toHaveLength(0);
    expect(tabCount(tree)).toBe(2);
  }

  /** Presses the Calls list's row for the call with Ana, which opens her
   * chat. */
  async function pressAnaCall(tree: ReactTestRenderer.ReactTestRenderer) {
    const row = tree.root.findAll(
      n =>
        typeof n.props.onPress === 'function' &&
        typeof n.props.accessibilityLabel === 'string' &&
        n.props.accessibilityLabel.startsWith('ANA, '),
    )[0]!;
    await ReactTestRenderer.act(async () => {
      row.props.onPress();
    });
    await flush();
  }

  test('on a wide window with Calls in the list pane, opening an unread chat from its call takes the tab count down, with nothing arriving', async () => {
    goWide();
    const { tree, state } = await openWorkspace();
    await showCalls(tree, state);
    const arrivals = notifies();

    await pressAnaCall(tree);

    // The conversation opened beside the Calls list; no chat list is up.
    expect(currentRoute()).toBe('thread');
    expect(tree.root.findAllByType(ChatThreadScreen)).toHaveLength(1);
    expect(tree.root.findAllByType(ChatListScreen)).toHaveLength(0);
    expect(state.unread.has(ANA)).toBe(false);
    expect(tabCount(tree)).toBe(1);
    expect(arrivals).not.toHaveBeenCalled();
  });

  test('on a wide window with Calls in the list pane, a read mark that fails to write leaves the tab count as it was', async () => {
    goWide();
    const { tree, state } = await openWorkspace();
    await showCalls(tree, state);
    state.failReadMark = true;

    await pressAnaCall(tree);
    expect(tree.root.findAllByType(ChatThreadScreen)).toHaveLength(1);
    expect(state.readMarks).toBeGreaterThan(0);
    expect(tabCount(tree)).toBe(2);

    // Closing writes the mark again, and that fails too.
    const before = state.readMarks;
    await pressId(tree, 'thread-back');
    expect(currentRoute()).toBe('calls');
    expect(state.readMarks).toBeGreaterThan(before);
    expect(tabCount(tree)).toBe(2);
  });
});
