/**
 * The top inset over a screen on the grouped ground, in the running app.
 *
 * The root paints the safe area's top inset in the page's ground; a header
 * whose screen stands on the grouped ground (the Settings root and its
 * sections) paints the inset above it in groupedGround. On a phone that is
 * the whole width; on a wide window each pane's header paints its own part,
 * and the one status bar over both panes is left as the root sets it.
 *
 * Harness: App.tabground.test.tsx (the ws mock, the finished-account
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
import { ScrollView, StatusBar, StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import App from '../App';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { rootSafeAreaMetrics } from '../src/rootSafeArea';
import { session } from '../src/session';
import { themeTokens } from '../src/theme';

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

const light = themeTokens('light');

/** Every inset strip on glass. */
function strips(tree: ReactTestRenderer.ReactTestRenderer) {
  return tree.root.findAll(
    n => n.props.testID === 'header-inset-ground' && typeof n.type === 'string',
  );
}

/** Whether `node` is drawn inside the host element `testID` names. */
function within(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
  node: ReactTestRenderer.ReactTestInstance,
): boolean {
  const host = tree.root.find(n => n.props.testID === testID && typeof n.type === 'string');
  return host.findAll(n => n === node).length === 1;
}

/** The status bar colours asked for, in mount order. */
function barColours(tree: ReactTestRenderer.ReactTestRenderer): unknown[] {
  return tree.root.findAllByType(StatusBar).map(n => n.props.backgroundColor);
}

async function pressFirst(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  const node = tree.root.findAll(
    n => n.props.testID === testID && typeof n.props.onPress === 'function',
  )[0]!;
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
  });
  await flush();
}

test('on a phone the Settings root and its sections paint the top inset in groupedGround; Chats does not', async () => {
  const tree = await openApp();
  // Chats stands on the page's ground: nothing above its header.
  expect(strips(tree)).toHaveLength(0);
  expect(barColours(tree)).toEqual([light.color.paperGround]);

  await pressFirst(tree, 'tab-settings');
  const [root] = strips(tree);
  expect(strips(tree)).toHaveLength(1);
  expect(within(tree, 'settings-home-header', root!)).toBe(true);
  expect(StyleSheet.flatten(root!.props.style)).toMatchObject({
    top: -47,
    height: 47,
    backgroundColor: light.color.groupedGround,
  });
  expect(barColours(tree)).toEqual([light.color.paperGround, light.color.groupedGround]);

  await pressFirst(tree, 'settings-category-account');
  expect(strips(tree)).toHaveLength(1);
  expect(within(tree, 'settings-screen', strips(tree)[0]!)).toBe(true);
  expect(tree.root.findAll(n => n.props.testID === 'settings-home-header')).toHaveLength(0);

  // Back on Chats the root's own colour is all that is asked for.
  await pressFirst(tree, 'settings-back');
  await pressFirst(tree, 'tab-chats');
  expect(strips(tree)).toHaveLength(0);
  expect(barColours(tree)).toEqual([light.color.paperGround]);
});

test('on a wide window each pane’s header paints its own part of the inset, and the status bar is left as the root sets it', async () => {
  windowState.expanded = true;
  insets.mockReturnValue({ top: 24, left: 0, right: 0, bottom: 20 });
  const tree = await openApp();
  expect(strips(tree)).toHaveLength(0);

  await pressFirst(tree, 'tab-settings');
  expect(strips(tree)).toHaveLength(1);
  expect(within(tree, 'list-pane', strips(tree)[0]!)).toBe(true);

  // A section opens beside the root, in the detail pane, with its own.
  await pressFirst(tree, 'settings-category-account');
  const both = strips(tree);
  expect(both).toHaveLength(2);
  expect(both.filter(s => within(tree, 'list-pane', s))).toHaveLength(1);
  expect(both.filter(s => within(tree, 'detail-pane', s))).toHaveLength(1);
  for (const s of both) {
    expect(StyleSheet.flatten(s.props.style)).toMatchObject({
      top: -24,
      height: 24,
      left: 0,
      right: 0,
      backgroundColor: light.color.groupedGround,
    });
  }
  expect(barColours(tree)).toEqual([light.color.paperGround]);
});

/** A phone with a home indicator, and a wide window with one. */
const PHONE_INSETS = { top: 47, left: 0, right: 0, bottom: 34 };
const WIDE_INSETS = { top: 24, left: 0, right: 0, bottom: 20 };

/** Every bottom strip on glass. */
function bottomStrips(tree: ReactTestRenderer.ReactTestRenderer) {
  return tree.root.findAll(
    n => n.props.testID === 'header-bottom-inset-ground' && typeof n.type === 'string',
  );
}

/** The bottom strip a pushed screen on the grouped ground must draw: from its
 * header's top, which stands at the safe area's top edge, down to where the
 * root's frame starts its bottom inset; the inset's height; groupedGround;
 * edge to edge of the header. */
function expectedBottom(inset: typeof PHONE_INSETS) {
  const { height } = rootSafeAreaMetrics()!.frame;
  return {
    position: 'absolute',
    left: 0,
    right: 0,
    top: height - inset.bottom - inset.top,
    height: inset.bottom,
    backgroundColor: light.color.groupedGround,
  };
}

test('on a phone a Settings section pushed over the tabs paints the bottom inset in groupedGround; the Settings root, Chats and a page of its own do not', async () => {
  insets.mockReturnValue(PHONE_INSETS);
  const tree = await openApp();
  expect(bottomStrips(tree)).toHaveLength(0);

  // The tab root: the tab bar paints its own ground to the screen's edge.
  await pressFirst(tree, 'tab-settings');
  expect(bottomStrips(tree)).toHaveLength(0);

  await pressFirst(tree, 'settings-category-account');
  const [strip] = bottomStrips(tree);
  expect(bottomStrips(tree)).toHaveLength(1);
  expect(within(tree, 'settings-screen', strip!)).toBe(true);
  expect(StyleSheet.flatten(strip!.props.style)).toEqual(expectedBottom(PHONE_INSETS));
  // Outside the section's scroll view: scrolling does not move it.
  for (const scroll of tree.root.findAllByType(ScrollView)) {
    expect(scroll.findAll(n => n === strip)).toHaveLength(0);
  }

  // A page of its own inside Settings stands on the page's ground.
  await pressFirst(tree, 'settings-back');
  await pressFirst(tree, 'settings-category-about');
  expect(bottomStrips(tree)).toHaveLength(1);
  await pressFirst(tree, 'settings-licenses');
  expect(tree.root.findAll(n => n.props.testID === 'settings-licenses-body')).not.toHaveLength(0);
  expect(bottomStrips(tree)).toHaveLength(0);
});

test('on a wide window a section beside the Settings root paints the bottom inset of the detail pane only; the list pane leaves its own to the tab bar', async () => {
  windowState.expanded = true;
  insets.mockReturnValue(WIDE_INSETS);
  const tree = await openApp();
  await pressFirst(tree, 'tab-settings');
  expect(bottomStrips(tree)).toHaveLength(0);

  await pressFirst(tree, 'settings-category-account');
  const found = bottomStrips(tree);
  expect(found).toHaveLength(1);
  expect(within(tree, 'detail-pane', found[0]!)).toBe(true);
  expect(within(tree, 'list-pane', found[0]!)).toBe(false);
  // Edge to edge of the detail pane's header, with no width of its own.
  expect(StyleSheet.flatten(found[0]!.props.style)).toEqual(expectedBottom(WIDE_INSETS));
});
