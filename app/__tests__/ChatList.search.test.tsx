/**
 * The chat list's Search field.
 *
 *  - It is shown whenever the list has at least one chat, and never on an
 *    empty list, where there is nothing to look through.
 *  - It looks only through the chats already on this device, with the same
 *    matching the list has always had: the private nickname, the name they
 *    shared, a group's name, and a run of the ID. Nothing is sent anywhere.
 *  - A clear control empties it; a search that matches nothing says so and
 *    offers New chat.
 *  - The list carries no New group entry: New chat offers it.
 *
 * Harness follows ChatList.header.test.tsx: the fake op-sqlite answers by SQL
 * fragment, so the real db module runs under the screen.
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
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

const PROFILE: db.ProfileRow = {
  userId: '01SRCHBSSDJSPC9J0E5N2AWMJ5',
  registrationId: 7,
  displayName: 'Nat',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

const SAM = '01SAMZ3NDEKTSV4RRFFQ69G5FA';
const KIM = '01KIMZ3NDEKTSV4RRFFQ69G5FB';
const ROOM = '01R00MZ3NDEKTSV4RRFFQ69G5C';

function chatRow(
  peerId: string,
  displayName: string | null,
  localName: string | null = null,
) {
  return {
    peerId,
    displayName,
    lastMessageAt: T0,
    lastMessageText: 'see you',
    about: null,
    avatarB64: null,
    profileVersion: null,
    safetyCheckedAt: null,
    localName,
    createdAt: T0,
    lastOpenedAt: null,
    identityChangedAt: null,
    safetyMismatchAt: null,
    pinnedAt: null,
  };
}

const state: { chats: ReturnType<typeof chatRow>[] } = { chats: [] };

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  // The one-time App Lock card is not what this file is about.
  keychain.set('lockNudge.dismissed', '1');
  state.chats = [
    chatRow(SAM, 'Sam'),
    // Shared "Kimberly", renamed "Coach" on this device.
    chatRow(KIM, 'Kimberly', 'Coach'),
    // A group: its row name comes from the group's anchor.
    chatRow(ROOM, null),
  ];
  jest.spyOn(db, 'listGroups').mockResolvedValue([
    { groupId: ROOM, ownerId: PROFILE.userId, name: 'Picnic crew' },
  ]);

  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    const s = String(sql);
    if (s.includes('FROM chats ORDER BY')) return { rows: state.chats };
    return base(s, params);
  });
});

afterEach(async () => {
  keychain.clear();
  jest.restoreAllMocks();
  await db.close();
});

async function renderList(
  over: { onStartChat?: jest.Mock } = {},
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ChatListScreen
        profile={PROFILE}
        onOpenChat={jest.fn()}
        onOpenProfile={jest.fn()}
        onStartChat={over.onStartChat ?? jest.fn()}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function byId(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(n => n.props.testID === id);
}

function control(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.find(
    n => n.props.testID === id && typeof n.props.onPress === 'function',
  );
}

function field(tree: ReactTestRenderer.ReactTestRenderer) {
  return tree.root.find(
    n =>
      n.props.testID === 'chat-filter' &&
      typeof n.props.onChangeText === 'function',
  );
}

async function type(
  tree: ReactTestRenderer.ReactTestRenderer,
  text: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    field(tree).props.onChangeText(text);
  });
}

/** The rows the list is drawing, by peer id, in order. */
function rows(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  return tree.root
    .findAll(n => /^chat-[0-9A-Z]{26}$/.test(String(n.props.testID ?? '')))
    .filter(n => typeof n.props.onPress === 'function')
    .map(n => String(n.props.testID).slice('chat-'.length));
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map(n => {
      const kids = n.props.children;
      return Array.isArray(kids) ? kids.join('') : String(kids ?? '');
    })
    .join('\n');
}

async function unmount(tree: ReactTestRenderer.ReactTestRenderer) {
  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
}

describe('when the field is shown', () => {
  test('with a single chat the field is there, named Search chats', async () => {
    state.chats = [chatRow(SAM, 'Sam')];
    const tree = await renderList();
    const input = field(tree);
    expect(input.props.placeholder).toBe('Search chats');
    expect(input.props.accessibilityLabel).toBe('Search chats');
    await unmount(tree);
  });

  test('an empty list has no field', async () => {
    state.chats = [];
    const tree = await renderList();
    expect(byId(tree, 'chat-filter')).toHaveLength(0);
    expect(byId(tree, 'inbox-scope-all')).toHaveLength(0);
    await unmount(tree);
  });
});

describe('inbox filters', () => {
  async function choose(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
    const button = control(tree, `inbox-scope-${id}`);
    expect(button.props.accessibilityRole).toBe('button');
    await ReactTestRenderer.act(async () => button.props.onPress());
    expect(control(tree, `inbox-scope-${id}`).props.accessibilityState.selected).toBe(true);
  }

  test('counts chats, keeps the list order and intersects each filter with the local search', async () => {
    const counts = jest.spyOn(db, 'unreadCounts').mockResolvedValue({
      [SAM]: 12,
      [ROOM]: 4,
      [KIM]: 0,
      absent: 1,
    });
    const tree = await renderList();
    const unread = () => control(tree, 'inbox-scope-unread').props.accessibilityLabel;
    expect(unread()).toBe('Unread, 2 chats');
    await choose(tree, 'unread');
    expect(rows(tree)).toEqual([SAM, ROOM]);
    await type(tree, 'sam');
    expect(unread()).toBe('Unread, 1 chat');
    expect(rows(tree)).toEqual([SAM]);
    await choose(tree, 'groups');
    expect(rows(tree)).toEqual([]);
    expect(texts(tree)).toContain('No chats match');
    await type(tree, 'crew');
    expect(rows(tree)).toEqual([ROOM]);
    await type(tree, '');
    expect(rows(tree)).toEqual([ROOM]);
    await choose(tree, 'all');
    expect(rows(tree)).toEqual([SAM, KIM, ROOM]);
    expect(counts).toHaveBeenCalledTimes(1);
    await unmount(tree);
  });

  test('an open unread list follows local read marks and offers a way back when empty', async () => {
    const counts = jest.spyOn(db, 'unreadCounts').mockResolvedValue({ [SAM]: 1 });
    const tree = await renderList();
    await choose(tree, 'unread');
    expect(rows(tree)).toEqual([SAM]);
    counts.mockResolvedValue({});
    await ReactTestRenderer.act(async () => ChatListScreen.refreshUnread());
    expect(rows(tree)).toEqual([]);
    expect(texts(tree)).toContain('No unread chats');
    expect(texts(tree)).not.toContain('No chats yet');
    await ReactTestRenderer.act(async () => control(tree, 'inbox-scope-reset').props.onPress());
    expect(control(tree, 'inbox-scope-all').props.accessibilityState.selected).toBe(true);
    expect(rows(tree)).toEqual([SAM, KIM, ROOM]);
    await unmount(tree);
  });

  test('a list with no groups shows the filtered empty state and keeps the compose control', async () => {
    state.chats = [chatRow(SAM, 'Sam')];
    const tree = await renderList();
    await choose(tree, 'groups');
    expect(texts(tree)).toContain('No group chats yet');
    expect(rows(tree)).toHaveLength(0);
    expect(control(tree, 'new-chat-header')).toBeTruthy();
    await unmount(tree);
  });
});

describe('what it matches', () => {
  test('the private nickname, the shared name, a group’s name and a run of the ID, in any case', async () => {
    const tree = await renderList();
    expect(rows(tree)).toEqual([SAM, KIM, ROOM]);

    // The private nickname given on this device…
    await type(tree, 'coach');
    expect(rows(tree)).toEqual([KIM]);
    // …and the name they shared, which the nickname does not hide.
    await type(tree, 'KIMBER');
    expect(rows(tree)).toEqual([KIM]);
    // A group, by the name its row shows.
    await type(tree, 'picnic');
    expect(rows(tree)).toEqual([ROOM]);
    // A run of the ID, typed in lower case.
    await type(tree, SAM.slice(-6).toLowerCase());
    expect(rows(tree)).toEqual([SAM]);
    // Spaces around a query do not count.
    await type(tree, '  sam  ');
    expect(rows(tree)).toEqual([SAM]);
    // An empty query shows every chat again.
    await type(tree, '');
    expect(rows(tree)).toEqual([SAM, KIM, ROOM]);

    await unmount(tree);
  });

  test('looking sends nothing: no request, no frame', async () => {
    const fetchSpy = jest.fn();
    const realFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    // The socket messaging owns: every frame this app sends goes through it.
    const send = jest.spyOn(
      (messaging as unknown as { ws: { send: (frame: unknown) => boolean } }).ws,
      'send',
    );
    try {
      const tree = await renderList();
      await type(tree, 'sam');
      await type(tree, 'nobody');
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      await unmount(tree);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('clearing it, and finding nothing', () => {
  test('a labelled 44pt clear control appears with text and empties the field', async () => {
    const tree = await renderList();
    expect(byId(tree, 'chat-filter-clear')).toHaveLength(0);

    await type(tree, 'sam');
    const clear = control(tree, 'chat-filter-clear');
    expect(clear.props.accessibilityRole).toBe('button');
    expect(clear.props.accessibilityLabel).toBe('Clear search');
    expect(clear.findByType(Icon).props.name).toBe('close-circle');
    const box = StyleSheet.flatten(clear.props.style({ pressed: false })) as {
      width?: number;
      height?: number;
    };
    expect(box.width).toBe(theme.layout.touchTarget);
    expect(box.height).toBe(theme.layout.touchTarget);
    // One clear control: the platform's own iOS button is not added beside it.
    expect(field(tree).props.clearButtonMode ?? 'never').toBe('never');

    await ReactTestRenderer.act(async () => {
      clear.props.onPress();
    });
    expect(field(tree).props.value).toBe('');
    expect(rows(tree)).toEqual([SAM, KIM, ROOM]);
    expect(byId(tree, 'chat-filter-clear')).toHaveLength(0);

    await unmount(tree);
  });

  test('no match says so and offers New chat', async () => {
    const onStartChat = jest.fn();
    const tree = await renderList({ onStartChat });
    await type(tree, 'zzz');

    expect(rows(tree)).toEqual([]);
    expect(texts(tree)).toContain('No chats match');
    // Not the first-run invitation: there are chats, just none that match.
    expect(texts(tree)).not.toContain('No chats yet');
    const start = control(tree, 'chat-search-new-chat');
    expect(start.props.accessibilityLabel ?? texts(tree)).toContain('New chat');
    await ReactTestRenderer.act(async () => {
      start.props.onPress();
    });
    expect(onStartChat).toHaveBeenCalledTimes(1);

    await unmount(tree);
  });
});

test('the list carries no New group entry and no list heading: New chat offers groups', async () => {
  const tree = await renderList();
  expect(byId(tree, 'new-room')).toHaveLength(0);
  expect(texts(tree)).not.toContain('New group');
  expect(texts(tree)).not.toContain('Your rooms');
  await unmount(tree);
});
