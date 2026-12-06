/**
 * The Chats tab's unread count, against the real App.
 *
 * The count is the number of chats holding unread messages in the workspace
 * that is OPEN: read with the chat list's own unread query from whichever
 * file is open. A real unlock counts the real workspace; after a relock, a
 * duress unlock counts the decoy's chats and never shows the real number —
 * the rail, and its count, are gone while the lock screen is up, and the
 * real file is not read again.
 *
 * Harness: App.seams.test.tsx (the ws mock and the finished-account
 * fixture) and App.lock.test.tsx (the decoy file beside the real one).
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
import { SettingsScreen } from '../src/screens/SettingsScreen';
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

const unreadReads = (file: FakeDb): number =>
  file.execute.mock.calls.filter(([sql]) => isUnreadCounts(String(sql))).length;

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

test('the Chats tab counts the open workspace’s unread chats, real then decoy, never the real number in the decoy', async () => {
  const real = workspaceFile('tacendum.sqlite', [
    { peerId: pad('ANA'), n: 2 },
    { peerId: pad('BEN'), n: 1 },
    { peerId: pad('CAL'), n: 7 },
  ]);
  const decoy = workspaceFile('tacendum-decoy.sqlite', [{ peerId: pad('DEE'), n: 4 }]);

  const tree = await renderApp();
  expect(currentRoute()).toBe('locked');
  expect(rails(tree)).toHaveLength(0);

  await typeCode(tree, '123456');
  expect(currentRoute()).toBe('chats');
  expect(session.mode).toBe('real');
  expect(rails(tree)).toHaveLength(1);
  expect(rails(tree)[0]!.props.unreadChats).toBe(3);
  expect(
    tree.root.findAll(
      n => n.props.accessibilityRole === 'tab' && n.props.accessibilityLabel === 'Chats, 3 unread chats',
    ).length,
  ).toBeGreaterThan(0);

  // The count goes with the rail onto the Settings tab.
  await ReactTestRenderer.act(async () => {
    rails(tree)[0]!.props.onSelect('settings');
  });
  await flush();
  expect(currentRoute()).toBe('settings');
  expect(rails(tree)[0]!.props.unreadChats).toBe(3);

  // Lock now, then the reversed code.
  await ReactTestRenderer.act(async () => {
    await tree.root.findByType(SettingsScreen).props.onLockNow();
  });
  await flush();
  expect(currentRoute()).toBe('locked');
  expect(rails(tree)).toHaveLength(0);
  const realReadsBefore = unreadReads(real);

  await typeCode(tree, '654321');
  expect(session.mode).toBe('duress');
  expect(currentRoute()).toBe('chats');
  expect(rails(tree)).toHaveLength(1);
  expect(rails(tree)[0]!.props.unreadChats).toBe(1);
  expect(unreadReads(decoy)).toBeGreaterThan(0);
  // The real file is not read for the count while the decoy is open.
  expect(unreadReads(real)).toBe(realReadsBefore);
});

test('the count follows new messages on the chat list’s own refresh, and a failed read leaves the last count standing', async () => {
  const real = workspaceFile('tacendum.sqlite', [{ peerId: pad('ANA'), n: 2 }]);
  const tree = await renderApp();
  await typeCode(tree, '123456');
  expect(rails(tree)[0]!.props.unreadChats).toBe(1);

  /** What messaging tells every subscriber when something arrives, then
   * the coalescing window the chat list refreshes on. */
  const somethingArrives = async () => {
    await ReactTestRenderer.act(async () => {
      (messaging as unknown as { notify(): void }).notify();
      await new Promise<void>(resolve => setTimeout(resolve, 150));
    });
    await flush();
  };

  const base = real.execute.getMockImplementation()!;
  real.execute.mockImplementation(async (sql: string, params?: unknown) => {
    if (isUnreadCounts(String(sql))) {
      return { rows: [{ peerId: pad('ANA'), n: 3 }, { peerId: pad('BEN'), n: 1 }] };
    }
    return base(sql, params);
  });
  await somethingArrives();
  expect(rails(tree)[0]!.props.unreadChats).toBe(2);

  // Now the read fails: the rail keeps the last count it read.
  real.execute.mockImplementation(async (sql: string, params?: unknown) => {
    if (isUnreadCounts(String(sql))) throw new Error('database busy');
    return base(sql, params);
  });
  await somethingArrives();
  expect(rails(tree)[0]!.props.unreadChats).toBe(2);
  await ReactTestRenderer.act(async () => {
    rails(tree)[0]!.props.onSelect('calls');
  });
  expect(currentRoute()).toBe('calls');
});
