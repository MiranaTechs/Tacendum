/**
 * The ground under the tab bar.
 *
 * The rail stands on the bar's own ground (barGround), and that ground goes
 * on under it to the screen's bottom edge: the bottom inset beneath the rail
 * is the bar's, not the page's. Across the window on a phone; under the list
 * pane, where the rail is, on a wide window. Nothing is drawn there when no
 * rail is on glass, or when the screen has no bottom inset.
 *
 * Harness: App.tabunread.test.tsx (the ws mock, the finished-account
 * fixture and the lock code that opens it).
 */

jest.mock('../src/ws', () => {
  class WsClient {
    onFrame(_cb: (f: unknown) => void) {}
    onState(_cb: (s: string) => void) {}
    start(_token: string) {}
    stop() {}
    send(_frame: unknown) {
      return true;
    }
    get isOpen() {
      return false;
    }
  }
  return { WsClient };
});

/** A bar ground that differs from the page ground, so the test can tell
 * which of the two the strip took: today both hold the same value. */
const BAR = '#0A0B0C';
jest.mock('../src/theme', () => {
  const actual = jest.requireActual('../src/theme') as typeof import('../src/theme');
  return {
    ...actual,
    useTheme: () => {
      const live = actual.useTheme();
      return { ...live, color: { ...live.color, barGround: BAR } };
    },
  };
});

/** The window class, held at expanded while a test asks for it. */
const windowState = { expanded: false };
jest.mock('../src/windowClass', () => {
  const actual = jest.requireActual('../src/windowClass') as typeof import('../src/windowClass');
  return {
    ...actual,
    useWindowClass: () => (windowState.expanded ? 'expanded' : actual.useWindowClass()),
  };
});

import React from 'react';
import { StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import App from '../App';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { session } from '../src/session';
import { themeTokens } from '../src/theme';
import { TabBar } from '../src/ui/TabBar';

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
const insets = useSafeAreaInsets as jest.Mock;

const USER_ID = '01KYDBSSDJSPC9J0E5N2AWMJ5Y';

/** The workspace file holding the account and nothing else. */
function workspaceFile(name: string): FakeDb {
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

async function flush(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  });
}

/** The App, opened with its lock code onto the Chats tab. */
async function openApp(): Promise<ReactTestRenderer.ReactTestRenderer> {
  workspaceFile('tacendum.sqlite');
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  mounted.push(tree);
  for (const digit of '123456') {
    const key = tree.root.findAll(
      n => n.props.testID === `pin-key-${digit}` && typeof n.props.onPress === 'function',
    )[0]!;
    await ReactTestRenderer.act(async () => {
      key.props.onPress();
    });
  }
  const submit = tree.root.findAll(
    n => n.props.testID === 'pin-submit' && typeof n.props.onPress === 'function',
  )[0]!;
  await ReactTestRenderer.act(async () => {
    submit.props.onPress();
  });
  await flush();
  return tree;
}

/** The strip under the rail, as drawn, or undefined when there is none. */
function strip(tree: ReactTestRenderer.ReactTestRenderer) {
  const host = tree.root.findAll(
    n => n.props.testID === 'tab-bar-ground' && typeof n.type === 'string',
  )[0];
  return host === undefined
    ? undefined
    : (StyleSheet.flatten(host.props.style) as Record<string, unknown>);
}

const realFetch = globalThis.fetch;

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
  globalThis.fetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    text: async () => '',
  })) as unknown as typeof fetch;
  windowState.expanded = false;
  insets.mockReturnValue({ top: 47, left: 0, right: 0, bottom: 34 });
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    while (mounted.length) mounted.pop()!.unmount();
  });
  session.setMode('real');
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
  insets.mockReset();
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

test('on a phone the bar’s ground fills the bottom inset across the window, under the rail', async () => {
  const tree = await openApp();
  expect(tree.root.findAllByType(TabBar)).toHaveLength(1);
  expect(strip(tree)).toEqual({
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 34,
    backgroundColor: BAR,
  });
  // The page keeps its own ground everywhere else.
  expect(BAR).not.toBe(themeTokens('light').color.paperGround);
});

test('no strip while no rail is on glass: the lock screen draws none', async () => {
  workspaceFile('tacendum.sqlite');
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  mounted.push(tree);
  await flush();
  expect(tree.root.findAllByType(TabBar)).toHaveLength(0);
  expect(strip(tree)).toBeUndefined();
});

test('no strip on a screen with no bottom inset', async () => {
  insets.mockReturnValue({ top: 20, left: 0, right: 0, bottom: 0 });
  const tree = await openApp();
  expect(tree.root.findAllByType(TabBar)).toHaveLength(1);
  expect(strip(tree)).toBeUndefined();
});

test('on a wide window the strip lies under the list pane, where the rail is, inset included', async () => {
  windowState.expanded = true;
  insets.mockReturnValue({ top: 24, left: 20, right: 20, bottom: 20 });
  const tree = await openApp();
  const pane = tree.root.find(
    n => n.props.testID === 'list-pane' && typeof n.type === 'string',
  );
  const paneWidth = StyleSheet.flatten(pane.props.style).width as number;
  expect(paneWidth).toBeGreaterThan(0);
  expect(strip(tree)).toEqual({
    position: 'absolute',
    left: 0,
    bottom: 0,
    height: 20,
    width: 20 + paneWidth,
    backgroundColor: BAR,
  });
  // The seam between the panes stays a lineSoft hairline.
  expect(StyleSheet.flatten(pane.props.style)).toMatchObject({
    borderRightWidth: themeTokens('light').hairline,
    borderRightColor: themeTokens('light').color.lineSoft,
  });
});
