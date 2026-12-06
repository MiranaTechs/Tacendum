/**
 * A long press opens a chat's actions the way other messengers do: each
 * action leads with an icon of the shared family, the destructive one comes
 * last of the actions in the danger colour, and a Close row ends the list,
 * so nobody has to know that a second long press (or Back) closes it. The
 * actions, their order and their testIDs are unchanged.
 *
 * Harness: the recorded op-sqlite fake, with a lever per statement (the
 * shape ChatList.pin.test.tsx uses).
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { ChatListScreen } from '../src/screens/ChatListScreen';
import { themeTokens } from '../src/theme';
import { Icon } from '../src/ui/Icon';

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
const keychain = (
  jest.requireMock('tacendum-crypto') as { __keychain: Map<string, string> }
).__keychain;

const theme = themeTokens();
const T0 = new Date('2026-09-01T09:00:00').getTime();
const SAM = '01SAMZ3NDEKTSV4RRFFQ69G5FA';

/** A fresh account per case: the screen's memory of which chats have
 * something inbound is kept per account. */
let accountSeq = 0;
function profile(): db.ProfileRow {
  accountSeq += 1;
  return {
    userId: `01ACTDBSSDJSPC9J0E5N2AWM${String(accountSeq).padStart(2, '0')}`.slice(0, 26),
    registrationId: 7,
    displayName: 'Nat',
    about: '',
    avatarB64: '',
    profileVersion: 1,
  };
}

function chatRow(peerId: string, name: string) {
  return {
    peerId,
    displayName: name,
    lastMessageAt: T0,
    lastMessageText: 'see you',
    about: null,
    avatarB64: null,
    profileVersion: null,
    safetyCheckedAt: null,
    localName: null,
    createdAt: T0,
    lastOpenedAt: null,
    identityChangedAt: null,
    safetyMismatchAt: null,
    pinnedAt: null,
  };
}

const state: {
  blocked: { peerId: string }[];
  messages: Record<string, { direction: string }[]>;
} = { blocked: [], messages: {} };

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  state.blocked = [];
  state.messages = { [SAM]: [{ direction: 'in' }] };
  keychain.set('lockNudge.dismissed', '1');
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown[]) => {
    const s = String(sql);
    if (s.includes('FROM chats ORDER BY')) return { rows: [chatRow(SAM, 'Sam')] };
    if (s.includes('FROM blocked_peers')) return { rows: state.blocked };
    if (s.includes('FROM messages WHERE peerId = ? ORDER BY ts, msgId')) {
      return { rows: state.messages[String(params?.[0])] ?? [] };
    }
    return base(s, params);
  });
});

afterEach(async () => {
  keychain.clear();
  jest.restoreAllMocks();
  await db.close();
});

async function renderList(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ChatListScreen
        profile={profile()}
        onOpenChat={jest.fn()}
        onOpenProfile={jest.fn()}
        onStartChat={jest.fn()}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function byId(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(n => n.props.testID === id);
}
/** The pressable host for a testID. */
function control(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.find(
    n => n.props.testID === id && typeof n.props.onPress === 'function',
  );
}
async function longPress(tree: ReactTestRenderer.ReactTestRenderer): Promise<void> {
  await ReactTestRenderer.act(async () => {
    byId(tree, `chat-${SAM}`)[0]!.props.onLongPress();
  });
  await ReactTestRenderer.act(async () => {});
}
/** The drawer's actions in order, by testID. */
function actions(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const drawer = byId(tree, `chat-drawer-${SAM}`)[0]!;
  return drawer
    .findAll(n => typeof n.props.testID === 'string' && typeof n.props.onPress === 'function')
    .map(n => String(n.props.testID))
    .filter((id, i, all) => all.indexOf(id) === i);
}
function iconOf(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  const icons = control(tree, id).findAllByType(Icon);
  expect(icons.length).toBe(1);
  return icons[0]!.props as { name: string; color: string };
}

describe('the chat actions', () => {
  test('each action leads with an icon of the family, Delete last in the danger colour, then Close', async () => {
    const tree = await renderList();
    await longPress(tree);

    expect(actions(tree)).toEqual([
      `chat-pin-${SAM}`,
      `chat-markunread-${SAM}`,
      `chat-block-${SAM}`,
      `chat-delete-${SAM}`,
      `chat-drawer-close-${SAM}`,
    ]);
    expect(iconOf(tree, `chat-pin-${SAM}`).name).toBe('pin-outline');
    expect(iconOf(tree, `chat-markunread-${SAM}`).name).toBe('chatbubble-outline');
    expect(iconOf(tree, `chat-block-${SAM}`).name).toBe('hand-left-outline');
    const del = iconOf(tree, `chat-delete-${SAM}`);
    expect(del.name).toBe('trash-outline');
    expect(del.color).toBe(theme.color.danger);
    expect(iconOf(tree, `chat-drawer-close-${SAM}`).name).toBe('close');

    // No text character stands in for an icon anywhere in the drawer.
    const words = byId(tree, `chat-drawer-${SAM}`)[0]!
      .findAllByType(Text)
      .map(n => String(n.props.children));
    for (const word of words) expect(word).not.toMatch(/[×✕…›‹+]/);

    ReactTestRenderer.act(() => tree.unmount());
  });

  test('Close is a 44-point button named Close, and it closes the actions', async () => {
    const tree = await renderList();
    await longPress(tree);

    const close = control(tree, `chat-drawer-close-${SAM}`);
    expect(close.props.accessibilityRole).toBe('button');
    expect(close.props.accessibilityLabel).toBe('Close');
    const style = StyleSheet.flatten(
      typeof close.props.style === 'function'
        ? close.props.style({ pressed: false })
        : close.props.style,
    ) as { minHeight?: number };
    expect(style.minHeight).toBeGreaterThanOrEqual(44);

    await ReactTestRenderer.act(async () => {
      close.props.onPress();
    });
    expect(byId(tree, `chat-drawer-${SAM}`).length).toBe(0);

    ReactTestRenderer.act(() => tree.unmount());
  });

  test('a blocked chat keeps Pin and Unblock, each with its icon, and Close', async () => {
    state.blocked = [{ peerId: SAM }];
    const tree = await renderList();
    await longPress(tree);

    expect(actions(tree)).toEqual([
      `chat-pin-${SAM}`,
      `chat-unblock-${SAM}`,
      `chat-drawer-close-${SAM}`,
    ]);
    expect(iconOf(tree, `chat-pin-${SAM}`).name).toBe('pin-outline');
    expect(iconOf(tree, `chat-unblock-${SAM}`).name).toBe('hand-left-outline');

    ReactTestRenderer.act(() => tree.unmount());
  });
});
