/**
 * The chat list's frame.
 *
 *  - the home header is the SHARED `HomeHeader` primitive — the
 *    same one the Calls tab renders — one bar holding the title at the start
 *    and the trailing actions at the end of the same line. The Chats tab's
 *    title is the product's name beside the app mark. It draws no
 *    profile avatar: the profile is reached from Settings. Its trailing slot
 *    holds one control, New chat, its glyph on the accent at the header
 *    glyph size in a 44-point target.
 *  - on Android the list's content clears the round New chat button. The
 *    FAB floats at 24pt from the bottom and is 56pt tall, so without bottom
 *    padding the last row's right half — and its long-press Block/Delete
 *    drawer — sat under it, and the Delete confirm for the last row was
 *    partly unreachable. The scroll indicator is inset by the same amount.
 *    iPhone and iPad have no round button, so nothing is reserved for one.
 *
 * Harness follows ChatList.blocking.test.tsx: the fake op-sqlite answers by
 * SQL fragment, so the real db module runs under the screen. */

import React from 'react';
import { FlatList, Platform, StyleSheet, View } from 'react-native';
import { Icon } from '../src/ui/Icon';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { ChatListScreen } from '../src/screens/ChatListScreen';
import { themeTokens } from '../src/theme';

const theme = themeTokens();
import { Avatar } from '../src/ui/Avatar';
import { BrandMark } from '../src/ui/BrandMark';
import { HomeHeader } from '../src/ui/primitives';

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

const T0 = new Date('2026-07-23T09:00:00').getTime();

const PROFILE: db.ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: 'Nat',
  about: '',
  avatarB64: '',
  profileVersion: 0,
};

const SAM = '01SAMZ3NDEKTSV4RRFFQ69G5FA';

function chatRow(peerId: string, name: string, lastMessageAt: number | null) {
  return {
    peerId,
    displayName: name,
    lastMessageAt,
    lastMessageText: lastMessageAt === null ? null : 'see you',
    about: null,
    avatarB64: null,
    profileVersion: null,
    safetyCheckedAt: null,
    localName: null,
    createdAt: T0,
    lastOpenedAt: null,
    identityChangedAt: null,
    safetyMismatchAt: null,
  };
}

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();

  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    const s = String(sql);
    if (s.includes('FROM blocked_peers')) return { rows: [] };
    if (s.includes('FROM chats')) return { rows: [chatRow(SAM, 'Sam', T0)] };
    return base(s, params);
  });
});

afterEach(async () => {
  await db.close();
  jest.restoreAllMocks();
});

async function renderList(
  onOpenProfile: jest.Mock = jest.fn(),
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ChatListScreen
        profile={PROFILE}
        onOpenChat={jest.fn()}
        onOpenProfile={onOpenProfile}
        onStartChat={jest.fn()}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

/** HomeHeader's bar: the host row that holds the title. */
function barOf(node: ReactTestRenderer.ReactTestInstance) {
  const title = node.find(
    n => typeof n.type === 'string' && n.props.accessibilityRole === 'header',
  );
  let row = title.parent!;
  while (typeof row.type !== 'string') row = row.parent!;
  return { title, row };
}

test('the shared HomeHeader holds the app mark, name and New chat on the same bar, without a profile door', async () => {
  const onOpenProfile = jest.fn();
  const tree = await renderList(onOpenProfile);

  const header = tree.root.findByType(HomeHeader);
  expect(header.props.title).toBe('Tacendum');
  expect(header.props.titleRole).toBe('display');

  // One bar, the header's height, the title and New chat on its one line.
  const { title, row } = barOf(header);
  expect(title.props.children).toBe('Tacendum');
  expect(StyleSheet.flatten(title.props.style)).toMatchObject({
    ...theme.type.display,
    color: theme.color.inkStrong,
  });
  expect(StyleSheet.flatten(row.props.style)).toMatchObject({
    flexDirection: 'row',
    minHeight: theme.layout.headerHeight,
  });
  expect(row.findByType(BrandMark).props.color).toBe(theme.color.onBubbleOut);
  const compose = row.findAll(
    n => n.props.testID === 'new-chat-header' && typeof n.props.onPress === 'function',
  );
  expect(compose).toHaveLength(1);
  const box = StyleSheet.flatten(compose[0]!.props.style({ pressed: false })) as {
    width?: number;
    height?: number;
  };
  expect(box.width).toBe(theme.layout.touchTarget);
  expect(box.height).toBe(theme.layout.touchTarget);
  expect(StyleSheet.flatten(compose[0]!.props.style({ pressed: false }))).toMatchObject({
    backgroundColor: theme.color.bubbleOut,
  });
  const glyph = compose[0]!.findByType(Icon);
  expect(glyph.props.color).toBe(theme.color.onBubbleOut);
  expect(glyph.props.size).toBe(theme.layout.icon.header);

  // No avatar in the header: the profile is reached from Settings. The
  // screen still takes the handler, and nothing in the header calls it.
  expect(tree.root.findAll(n => n.props.testID === 'home-profile-door')).toHaveLength(0);
  expect(header.findAllByType(Avatar)).toHaveLength(0);
  expect(onOpenProfile).not.toHaveBeenCalled();

  // The connection line still rides under the bar, inside the header. It
  // is keyed by the live socket state (`ws-<state>`) — 'closed' here, since
  // nothing started the messaging session — so the prefix is the invariant.
  expect(
    header.findAll(n => /^ws-/.test(String(n.props.testID ?? ''))).length,
  ).toBeGreaterThan(0);
  expect(row.findAll(n => /^ws-/.test(String(n.props.testID ?? '')))).toHaveLength(0);
});

test('HomeHeader puts the control it is given at the trailing end of the title’s own line', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <HomeHeader
        title="Calls"
        right={<View testID="trailing-control" />}
      />,
    );
  });
  // The title, then the control, in the one row.
  const hosts = tree.root.findAll(n => typeof n.type === 'string');
  const control = hosts.find(n => n.props.testID === 'trailing-control')!;
  const { title, row } = barOf(tree.root);
  expect(row.findAll(n => n === control)).toHaveLength(1);
  expect(hosts.indexOf(title)).toBeLessThan(hosts.indexOf(control));
  expect(StyleSheet.flatten(row.props.style)).toMatchObject({
    flexDirection: 'row',
    minHeight: theme.layout.headerHeight,
  });
  expect(tree.root.findAllByType(Avatar)).toHaveLength(0);

  // Without a control the bar holds the title alone.
  await ReactTestRenderer.act(() => {
    tree.update(<HomeHeader title="Calls" />);
  });
  expect(tree.root.findAll(n => n.props.testID === 'trailing-control')).toHaveLength(0);
});

test('on Android the list content and the scroll indicator clear the round button', async () => {
  const os = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    const tree = await renderList();
    expect(tree.root.findAll(n => n.props.testID === 'new-chat-fab').length).toBeGreaterThan(0);
    const list = tree.root.findByType(FlatList);
    // 24pt from the bottom + 56pt tall, plus one s6 of breathing room: the
    // last row and its action drawer must sit ABOVE the FAB, not under it.
    const clearance = 24 + 56 + theme.space.s6;
    const content = StyleSheet.flatten(list.props.contentContainerStyle) as {
      paddingBottom?: number;
    };
    expect(content.paddingBottom).toBeGreaterThanOrEqual(clearance);
    expect(list.props.scrollIndicatorInsets?.bottom).toBeGreaterThanOrEqual(
      clearance,
    );
  } finally {
    os.restore();
  }
});

test('on iPhone and iPad nothing floats over the list, so no clearance is reserved', async () => {
  const tree = await renderList();
  expect(tree.root.findAll(n => n.props.testID === 'new-chat-fab')).toHaveLength(0);
  const list = tree.root.findByType(FlatList);
  const content = StyleSheet.flatten(list.props.contentContainerStyle) as {
    paddingBottom?: number;
  };
  expect(content.paddingBottom).toBeLessThan(24 + 56);
  expect(list.props.scrollIndicatorInsets?.bottom ?? 0).toBeLessThan(24 + 56);
});
