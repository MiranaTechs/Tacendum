/**
 * The Chats tab's count is right at once after the chat list's own actions.
 *
 * Mark unread and deleting a chat are local writes that tell nobody: no
 * message arrives, so nothing wakes the rail's own coalesced read. The list
 * refreshes itself after each, and the rail takes the counts that refresh
 * read, so the tab's number moves in the same moment as the list's marks,
 * in the real workspace and the decoy alike.
 *
 * Harness: App.tabunread.test.tsx's (the ws mock, the finished account, a
 * workspace file per session), with a chats table and the two writes the
 * actions make.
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
import { session } from '../src/session';
import { TabBar } from '../src/ui/TabBar';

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

/** `db.unreadCounts`' statement, recognised by its own shape. */
const isUnreadCounts = (sql: string): boolean =>
  sql.includes('COUNT(*) AS n') && sql.includes('LEFT JOIN seen s');

/** A workspace file holding the account and the given unread counts. */
function workspaceFile(
  name: string,
  unread: Array<{ peerId: string; n: number }>,
): FakeDb {
  const instance: FakeDb = {
    name,
    execute: jest.fn(async (sql: string) => {
      const s = String(sql);
      if (isUnreadCounts(s)) return { rows: unread };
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
  return instance;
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

async function typeCode(
  tree: ReactTestRenderer.ReactTestRenderer,
  code: string,
): Promise<void> {
  const press = async (testID: string) => {
    const node = tree.root.findAll(
      n => n.props.testID === testID && typeof n.props.onPress === 'function',
    )[0]!;
    await ReactTestRenderer.act(async () => {
      node.props.onPress();
    });
  };
  for (const digit of code) await press(`pin-key-${digit}`);
  await press('pin-submit');
  await flush();
}

const rails = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root.findAllByType(TabBar);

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
  session.setMode('real');
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
});

afterAll(() => {
  globalThis.fetch = realFetch;
});


/** A workspace file whose chats and unread counts follow the list's writes. */
function liveWorkspace(name: string, peers: string[], unread: string[]) {
  const state = { chats: [...peers], unread: new Set(unread) };
  const file = workspaceFile(name, []);
  const base = file.execute.getMockImplementation()!;
  file.execute.mockImplementation(async (sql: string, params?: unknown[]) => {
    const s = String(sql);
    if (isUnreadCounts(s)) {
      return {
        rows: [...state.unread]
          .filter(id => state.chats.includes(id))
          .map(peerId => ({ peerId, n: 1 })),
      };
    }
    if (s.includes('FROM chats ORDER BY')) {
      return {
        rows: state.chats.map(peerId => ({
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
        })),
      };
    }
    // What the drawer asks before it offers Mark unread: something inbound.
    if (s.includes('FROM messages WHERE peerId = ? ORDER BY ts, msgId')) {
      return { rows: [{ direction: 'in' }] };
    }
    // markChatUnread's roll-back, and deleteChat's last statement.
    if (s.includes('UPDATE chats SET lastOpenedAt = COALESCE(')) {
      state.unread.add(String(params?.[0]));
      return { rows: [] };
    }
    if (/DELETE FROM chats WHERE peerId = \?/.test(s)) {
      state.chats = state.chats.filter(id => id !== String(params?.[0]));
      return { rows: [] };
    }
    return base(s, params as unknown);
  });
  return file;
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

async function longPress(tree: ReactTestRenderer.ReactTestRenderer, peerId: string) {
  const row = tree.root.findAll(
    n => n.props.testID === `chat-${peerId}` && typeof n.props.onLongPress === 'function',
  )[0]!;
  await ReactTestRenderer.act(async () => {
    row.props.onLongPress();
  });
  await flush();
}

const ANA = pad('ANA');
const BEN = pad('BEN');

describe.each([
  ['real', '123456', 'tacendum.sqlite'],
  ['decoy', '654321', 'tacendum-decoy.sqlite'],
] as const)('in the %s workspace', (_name, code, file) => {
  test('Mark unread and deleting a chat move the tab count with no arrival to wake it', async () => {
    // The other file holds nothing, so only the open one can move the count.
    workspaceFile(file === 'tacendum.sqlite' ? 'tacendum-decoy.sqlite' : 'tacendum.sqlite', []);
    liveWorkspace(file, [ANA, BEN], [ANA]);
    const tree = await renderApp();
    await typeCode(tree, code);
    expect(currentRoute()).toBe('chats');
    expect(rails(tree)[0]!.props.unreadChats).toBe(1);

    // Mark unread on Ben: the count is 2 at once, no notify, no timer.
    await longPress(tree, BEN);
    await pressId(tree, `chat-markunread-${BEN}`);
    expect(rails(tree)[0]!.props.unreadChats).toBe(2);

    // Delete Ana: the count is 1 at once.
    await longPress(tree, ANA);
    await pressId(tree, `chat-delete-${ANA}`);
    const confirm = tree.root.findAll(
      n =>
        typeof n.props.testID === 'string' &&
        String(n.props.testID).startsWith('chat-delete-confirm') &&
        typeof n.props.onPress === 'function',
    )[0]!;
    await ReactTestRenderer.act(async () => {
      confirm.props.onPress();
    });
    await flush();
    expect(rails(tree)[0]!.props.unreadChats).toBe(1);
  });
});
