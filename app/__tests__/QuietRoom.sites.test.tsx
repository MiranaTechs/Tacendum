/**
 * Where the empty-state icon is drawn, and where it is not.
 *
 * The empty chat list and an empty conversation show the chat-bubbles icon
 * above their title and sentence, and draw no one: no circle of the owner or
 * of the other person. A person's profile has no picture above the person's
 * own large circle.
 *
 * Harness: the recorded op-sqlite fake, answering each screen's reads.
 */

import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { ChatListScreen } from '../src/screens/ChatListScreen';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';
import { PeerProfileScreen } from '../src/screens/PeerProfileScreen';
import { Avatar } from '../src/ui/Avatar';
import { Icon } from '../src/ui/Icon';
import { QuietRoom } from '../src/ui/QuietRoom';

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

const T0 = new Date('2026-09-01T09:00:00').getTime();
const PEER = '01SAMZ3NDEKTSV4RRFFQ69G5FA';
const ME: db.ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: 'Nat',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

const chats: { rows: Record<string, unknown>[] } = { rows: [] };

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  chats.rows = [];
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    const s = String(sql);
    if (s.includes('FROM blocked_peers')) return { rows: [] };
    if (s.includes('FROM chats')) return { rows: chats.rows };
    return base(s, params);
  });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await db.close();
});

async function render(element: React.ReactElement) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(element);
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

/** The icon, then the title: the order the two are drawn in. */
function iconThenTitle(tree: ReactTestRenderer.ReactTestRenderer, title: string) {
  return tree.root
    .findAll(
      n =>
        (n.type === Icon && n.props.testID === 'empty-state-icon') ||
        (n.type === Text && n.props.children === title),
    )
    .map(n => (n.type === Icon ? `icon:${String(n.props.name)}` : 'title'));
}

test('the empty chat list: chat bubbles above No chats yet, and no circle of the owner', async () => {
  const tree = await render(
    <ChatListScreen
      profile={ME}
      onOpenChat={jest.fn()}
      onOpenProfile={jest.fn()}
      onStartChat={jest.fn()}
    />,
  );
  expect(iconThenTitle(tree, 'No chats yet')).toEqual([
    'icon:chatbubbles-outline',
    'title',
  ]);
  expect(tree.root.findAllByType(Avatar)).toHaveLength(0);
  ReactTestRenderer.act(() => tree.unmount());
});

test('an empty conversation: chat bubbles above No messages yet, drawing neither person', async () => {
  chats.rows = [
    {
      peerId: PEER,
      displayName: 'Sam',
      lastMessageAt: null,
      lastMessageText: null,
      about: null,
      avatarB64: null,
      profileVersion: null,
      safetyCheckedAt: null,
      localName: null,
      createdAt: T0,
      lastOpenedAt: null,
      identityChangedAt: null,
      safetyMismatchAt: null,
    },
  ];
  const tree = await render(
    <ChatThreadScreen
      peerId={PEER}
      onBack={jest.fn()}
      onOpenPeerProfile={jest.fn()}
      onOpenPhoto={jest.fn()}
    />,
  );
  expect(iconThenTitle(tree, 'No messages yet')).toEqual([
    'icon:chatbubbles-outline',
    'title',
  ]);
  // The only circle on the screen is the header's.
  const empty = tree.root.findByType(QuietRoom);
  expect(empty.findAllByType(Avatar)).toHaveLength(0);
  ReactTestRenderer.act(() => tree.unmount());
});

test("a person's profile has no picture above their own large circle", async () => {
  chats.rows = [
    {
      peerId: PEER,
      displayName: 'Sam',
      lastMessageAt: T0,
      lastMessageText: 'see you',
      about: null,
      avatarB64: null,
      profileVersion: 3,
      safetyCheckedAt: null,
      localName: null,
      createdAt: T0,
      lastOpenedAt: null,
      identityChangedAt: null,
      safetyMismatchAt: null,
    },
  ];
  jest.spyOn(messaging, 'getSafetyNumber').mockResolvedValue('4'.repeat(60));
  jest.spyOn(messaging, 'isPeerBlocked').mockReturnValue(false);
  const tree = await render(<PeerProfileScreen peerId={PEER} me={ME} onBack={jest.fn()} />);

  expect(tree.root.findAllByType(QuietRoom)).toHaveLength(0);
  expect(tree.root.findAll(n => n.props.testID === 'empty-state-icon')).toHaveLength(0);
  // The person's own circle is still there, and the owner's is not drawn.
  const circles = tree.root.findAllByType(Avatar).map(a => a.props.peerId);
  expect(circles).toContain(PEER);
  expect(circles).not.toContain(ME.userId);
  ReactTestRenderer.act(() => tree.unmount());
});
