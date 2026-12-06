/**
 * The home screen stops flashing its empty state.
 *
 * `chats` initialised to `[]` with no loading gate, and the router is
 * deliberately not keep-alive, so
 * every return from a thread remounted this screen and painted the empty
 * state — "No chats yet" and its first-run buttons — at a person with
 * forty conversations, until `db.listChats()` answered. It is the
 * highest-frequency friction in the app: it happens on every navigation, to
 * everyone.
 *
 * Before the first answer there is no placeholder. Only a successful empty
 * read shows the invitation, and a failed read keeps the last good list.
 *
 * Harness: ChatListScreen.test.tsx's. The `listChats` read alone is parked,
 * so "before the list answers" is a state this file can actually hold.
 */

import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { ChatListScreen } from '../src/screens/ChatListScreen';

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

const T0 = new Date('2026-09-01T09:00:00').getTime();
const SAM = '01SAMZ3NDEKTSV4RRFFQ69G5FA';

const PROFILE: db.ProfileRow = {
  userId: '01LOADDBSSDJSPC9J0E5N2AWMJ',
  registrationId: 7,
  displayName: 'Nat',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

function chatRow(peerId: string) {
  return {
    peerId,
    displayName: 'Sam',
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
  };
}
type ChatRows = ReturnType<typeof chatRow>[];

/** Every `listChats` read, parked until the test answers it — either way. */
const reads: {
  resolve: (rows: ChatRows) => void;
  reject: (reason: Error) => void;
}[] = [];

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  reads.length = 0;
  // The lock nudge would otherwise mount its own card in the empty state and
  // muddy "nothing is painted yet".
  keychain.set('lockNudge.dismissed', '1');

  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    const s = String(sql);
    if (s.includes('FROM chats ORDER BY')) {
      return new Promise<{ rows: ChatRows }>((resolve, reject) => {
        reads.push({ resolve: rows => resolve({ rows }), reject });
      });
    }
    return base(s, params);
  });
});

afterEach(async () => {
  // Answer whatever is still parked BEFORE closing. The harness cuts every
  // in-flight statement on close, and a rejection nobody owns takes the
  // worker down rather than failing a test.
  for (const read of reads) read.resolve([]);
  reads.length = 0;
  await new Promise<void>(resolve => setTimeout(() => resolve(), 0));
  keychain.clear();
  jest.restoreAllMocks();
  await db.close();
});

async function mount(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ChatListScreen
        profile={PROFILE}
        onOpenChat={jest.fn()}
        onOpenProfile={jest.fn()}
        onStartChat={jest.fn()}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function has(tree: ReactTestRenderer.ReactTestRenderer, id: string): boolean {
  return tree.root.findAll(n => n.props.testID === id).length > 0;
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

async function answer(rows: ChatRows): Promise<void> {
  await ReactTestRenderer.act(async () => {
    reads[reads.length - 1]!.resolve(rows);
  });
}

describe('the chat list before its first answer', () => {
  test('nothing is painted where the empty state goes — no title, no steps', async () => {
    const tree = await mount();
    expect(reads.length).toBe(1); // the read is genuinely still in flight

    expect(texts(tree)).not.toContain('No chats yet');
    expect(texts(tree)).not.toContain(
      'Scan someone’s QR code or share your ID to start a chat.',
    );
    expect(has(tree, 'empty-new-chat')).toBe(false);
    // And no substitute was invented in its place (app-spec cut list).
    expect(has(tree, 'chat-list-skeleton')).toBe(false);
    expect(has(tree, 'chat-list-spinner')).toBe(false);
    // The header is furniture and still paints: the gate is about the LIST.
    expect(
      tree.root.findAll(n => /^ws-/.test(String(n.props.testID ?? ''))).length,
    ).toBeGreaterThan(0);

    await ReactTestRenderer.act(() => tree.unmount());
  });

  test('an answer of zero rows is what raises the empty state, once', async () => {
    const tree = await mount();
    expect(texts(tree)).not.toContain('No chats yet');

    await answer([]);
    expect(texts(tree)).toContain('No chats yet');
    expect(has(tree, 'empty-new-chat')).toBe(true);

    await ReactTestRenderer.act(() => tree.unmount());
  });

  test('an answer with rows paints rows and never the empty state', async () => {
    const tree = await mount();
    await answer([chatRow(SAM)]);
    expect(has(tree, `chat-${SAM}`)).toBe(true);
    expect(texts(tree)).not.toContain('No chats yet');

    await ReactTestRenderer.act(() => tree.unmount());
  });

  test('a failed read offers Retry without showing the first-run invitation', async () => {
    const tree = await mount();
    await ReactTestRenderer.act(async () => {
      reads[reads.length - 1]!.reject(new Error('connection closed'));
    });

    expect(texts(tree)).not.toContain('No chats yet');
    expect(has(tree, 'empty-new-chat')).toBe(false);
    expect(texts(tree)).toContain('Tacendum couldn’t load the chat list.');

    await ReactTestRenderer.act(async () => {
      tree.root.findAll(n => n.props.testID === 'rooms-load-retry')[0].props.onPress();
    });
    expect(reads).toHaveLength(2);
    expect(texts(tree)).not.toContain('No chats yet');
    await answer([chatRow(SAM)]);
    expect(has(tree, `chat-${SAM}`)).toBe(true);
    expect(has(tree, 'rooms-load-retry')).toBe(false);
    expect(texts(tree)).not.toContain('No chats yet');

    await ReactTestRenderer.act(() => tree.unmount());
  });

  test('a failed refresh keeps the previous Rooms and offers Retry', async () => {
    const subscribe = jest.spyOn(messaging, 'subscribe');
    const anchors = jest.spyOn(db, 'listGroups').mockResolvedValue([
      { groupId: SAM, ownerId: PROFILE.userId, name: 'Picnic' },
    ]);
    const tree = await mount();
    await answer([chatRow(SAM)]);
    expect(texts(tree)).toContain('Picnic');

    await ReactTestRenderer.act(async () => {
      subscribe.mock.calls[0]![0]();
      await new Promise<void>(resolve => setTimeout(resolve, 150));
    });
    expect(reads).toHaveLength(2);
    await ReactTestRenderer.act(async () => {
      reads[1]!.reject(new Error('connection closed'));
    });

    expect(has(tree, `chat-${SAM}`)).toBe(true);
    expect(texts(tree)).toContain('Picnic');
    expect(has(tree, 'rooms-load-retry')).toBe(true);
    expect(texts(tree)).not.toContain('No chats yet');

    // Without the anchors, an empty rows answer still isn't a usable snapshot.
    anchors.mockRejectedValueOnce(new Error('connection closed'));
    await ReactTestRenderer.act(async () => {
      tree.root.findAll(n => n.props.testID === 'rooms-load-retry')[0].props.onPress();
    });
    await answer([]);
    expect(texts(tree)).toContain('Picnic');
    expect(texts(tree)).not.toContain('No chats yet');
    await ReactTestRenderer.act(() => tree.unmount());
  });

  test('New chat is always reachable: the compose control stands until an empty answer hands it to the empty state', async () => {
    const compose = (tree: ReactTestRenderer.ReactTestRenderer) =>
      has(tree, 'new-chat-header') || has(tree, 'new-chat-fab');
    // Before the first answer the header's control is there.
    const tree = await mount();
    expect(compose(tree)).toBe(true);
    // An empty answer: the empty state's own button replaces it.
    await answer([]);
    expect(compose(tree)).toBe(false);
    expect(has(tree, 'empty-new-chat')).toBe(true);
    await ReactTestRenderer.act(() => tree.unmount());

    // A failed first read shows no empty state, so the control stays.
    const failed = await mount();
    await ReactTestRenderer.act(async () => {
      reads[reads.length - 1]!.reject(new Error('connection closed'));
    });
    expect(has(failed, 'empty-new-chat')).toBe(false);
    expect(compose(failed)).toBe(true);
    await ReactTestRenderer.act(() => failed.unmount());
  });

  test('a remount is a fresh gate: the return from a thread paints nothing either', async () => {
    // The router is not keep-alive, so this IS what coming back from a
    // conversation does. It was the whole defect.
    const first = await mount();
    await answer([chatRow(SAM)]);
    await ReactTestRenderer.act(() => first.unmount());

    const again = await mount();
    expect(texts(again)).not.toContain('No chats yet');
    await answer([chatRow(SAM)]);
    expect(has(again, `chat-${SAM}`)).toBe(true);

    await ReactTestRenderer.act(() => again.unmount());
  });
});


test('the Rooms list has no AI entry and no Needs attention door', async () => {
  const tree = await mount();
  await answer([chatRow(SAM)]);
  expect(has(tree, `chat-${SAM}`)).toBe(true);
  expect(has(tree, 'open-attention')).toBe(false);
  expect(texts(tree)).not.toContain('AI activity and setup');
  expect(texts(tree)).not.toContain('Needs attention');
  await ReactTestRenderer.act(() => tree.unmount());
});
