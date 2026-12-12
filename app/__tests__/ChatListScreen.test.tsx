/**
 * The chat list's refresh ordering and its row-action discoverability.
 *
 *  - `refresh` is N async reads with no sequence guard, called
 *    directly after a delete/block and from the 80 ms notify window. Two
 *    overlapping refreshes could commit out of order, so an OLDER snapshot
 *    landed after a newer one — a just-deleted row flickering back until the
 *    next notify. The guard is CallsScreen's own `refreshSeq`.
 *  - A row's actions open with a long press, as in other messengers, or
 *    with the screen-reader action; an ordinary tap opens the chat. No "…"
 *    button sits on each row, so the name and the preview get its width.
 *
 * Harness follows ChatList.blocking.test.tsx: the fake op-sqlite from
 * jest.setup.js answers by SQL fragment, so the screen exercises the real db
 * module rather than a stubbed one. The `listChats` read alone can be HELD,
 * so two refreshes can be made to answer in the wrong order on purpose. */

/**
 * The row's avatar, counted: a plain function, never memoised, so its call
 * count is the row's render count. The screen's own `ConversationRow` is not
 * exported, and a memo that works leaves an untouched row's avatar uncalled
 * when a neighbour's drawer opens. The module's other exports stay real: a
 * group row's mark takes its colours from them. */
jest.mock('../src/ui/Avatar', () => ({
  ...jest.requireActual('../src/ui/Avatar'),
  Avatar: jest.fn(() => null),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { FlatList, StyleSheet, Text } from 'react-native';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { session } from '../src/session';
import { spellId } from '../src/person';
import { ChatListScreen } from '../src/screens/ChatListScreen';
import { Icon } from '../src/ui/Icon';

const AvatarMock = (
  jest.requireMock('../src/ui/Avatar') as { Avatar: jest.Mock }
).Avatar;
/** The Keychain the lock and the lock nudge both live in (jest.setup.js). */
const keychain = (
  jest.requireMock('tacendum-crypto') as { __keychain: Map<string, string> }
).__keychain;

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

const PROFILE: db.ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: 'Nat',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

const SAM = '01SAMZ3NDEKTSV4RRFFQ69G5FA';

function chatRow(
  peerId: string,
  /** Null is a real row: a peer who has never shared a card. */
  name: string | null,
  lastMessageAt: number | null,
) {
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

type ChatRows = ReturnType<typeof chatRow>[];
interface HeldRead {
  resolve: (rows: ChatRows) => void;
}

/** What the fake `chats` table answers with on an unheld read. */
const chatRows: { rows: ChatRows } = { rows: [] };
/** When set, every `listChats` read is parked here in call order and
 * answers only when the test says so — the one lever that makes two
 * refreshes commit out of order. */
const hold: { on: boolean; reads: HeldRead[] } = { on: false, reads: [] };
/** What `unreadCounts` answers with. Its statement is the only one in the
 * module carrying `COUNT(*) AS n`, so the match cannot catch a neighbour. */
const unreadRows: { rows: { peerId: string; n: number }[] } = { rows: [] };

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  chatRows.rows = [chatRow(SAM, 'Sam', T0)];
  hold.on = false;
  hold.reads = [];
  unreadRows.rows = [];

  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    const s = String(sql);
    // `listChats` alone carries this ORDER BY; getChat and the rest of the
    // chats-table reads keep answering through the stock fake.
    if (s.includes('FROM chats ORDER BY')) {
      if (!hold.on) return { rows: chatRows.rows };
      return new Promise<{ rows: ChatRows }>(resolve => {
        hold.reads.push({ resolve: rows => resolve({ rows }) });
      });
    }
    if (s.includes('COUNT(*) AS n')) return { rows: unreadRows.rows };
    return base(s, params);
  });
});

afterEach(async () => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  await db.close();
});

async function renderList(
  onOpenChat: jest.Mock = jest.fn(),
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ChatListScreen
        profile={PROFILE}
        onOpenChat={onOpenChat}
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

/** A testID reaches several nodes of one element; presence is the question. */
function has(tree: ReactTestRenderer.ReactTestRenderer, id: string): boolean {
  return byId(tree, id).length > 0;
}

/** The control itself: a Pressable's host View carries no `onPress`. */
function control(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.find(
    n => n.props.testID === id && typeof n.props.onPress === 'function',
  );
}

async function press(
  tree: ReactTestRenderer.ReactTestRenderer,
  id: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    control(tree, id).props.onPress();
  });
}

/** What a finger held on the row does. */
async function longPress(
  tree: ReactTestRenderer.ReactTestRenderer,
  peerId: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    control(tree, `chat-${peerId}`).props.onLongPress();
  });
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

/** What every receipt, frame and socket transition does to subscribers. */
function notify(): void {
  (messaging as unknown as { notify: () => void }).notify();
}

async function unmount(tree: ReactTestRenderer.ReactTestRenderer) {
  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
}

describe('chat list — refresh ordering', () => {
  test('an older refresh snapshot never lands after a newer one', async () => {
    hold.on = true;
    // Mount is refresh #1: its listChats read is parked.
    const tree = await renderList();
    expect(hold.reads.length).toBe(1);

    // A notify opens the 80 ms window; the window's refresh is #2, and its
    // read is parked behind the first.
    jest.useFakeTimers();
    await ReactTestRenderer.act(async () => {
      notify();
      jest.advanceTimersByTime(80);
    });
    expect(hold.reads.length).toBe(2);

    // The NEWER read answers first: Sam's conversation is gone.
    await ReactTestRenderer.act(async () => {
      hold.reads[1]!.resolve([]);
    });
    expect(has(tree, `chat-${SAM}`)).toBe(false);

    // The OLDER read answers last, still carrying Sam. It describes a
    // moment the list has already moved past, so it must not repaint him.
    await ReactTestRenderer.act(async () => {
      hold.reads[0]!.resolve([chatRow(SAM, 'Sam', T0)]);
    });
    expect(has(tree, `chat-${SAM}`)).toBe(false);

    await unmount(tree);
  });

  test('the newest refresh still lands when it is the last to answer', async () => {
    hold.on = true;
    const tree = await renderList();
    jest.useFakeTimers();
    await ReactTestRenderer.act(async () => {
      notify();
      jest.advanceTimersByTime(80);
    });
    expect(hold.reads.length).toBe(2);

    // In order this time: the guard drops only what has been superseded.
    await ReactTestRenderer.act(async () => {
      hold.reads[0]!.resolve([]);
    });
    expect(has(tree, `chat-${SAM}`)).toBe(false);
    await ReactTestRenderer.act(async () => {
      hold.reads[1]!.resolve([chatRow(SAM, 'Sam', T0)]);
    });
    expect(has(tree, `chat-${SAM}`)).toBe(true);

    await unmount(tree);
  });
});

describe('chat list — row actions', () => {
  test('a row carries no … button; a long press opens and closes the actions drawer', async () => {
    const tree = await renderList();
    expect(has(tree, `chat-${SAM}`)).toBe(true); // the fixture reached the list
    expect(has(tree, `chat-more-${SAM}`)).toBe(false);
    expect(texts(tree)).not.toContain('…');
    expect(has(tree, `chat-delete-${SAM}`)).toBe(false);

    await longPress(tree, SAM);
    expect(has(tree, `chat-block-${SAM}`)).toBe(true);
    expect(has(tree, `chat-delete-${SAM}`)).toBe(true);

    // A second long press closes what the first opened.
    await longPress(tree, SAM);
    expect(has(tree, `chat-delete-${SAM}`)).toBe(false);

    await unmount(tree);
  });

  test('the row is one control: its name and preview take the width, with no control nested beside them', async () => {
    const tree = await renderList();
    const row = control(tree, `chat-${SAM}`);
    const nested = row.findAll(
      n => n !== row && typeof n.props.onPress === 'function',
    );
    expect(nested).toHaveLength(0);
    await unmount(tree);
  });

  test('the screen-reader action stays, and an ordinary tap opens the chat', async () => {
    const onOpenChat = jest.fn();
    const tree = await renderList(onOpenChat);
    const row = control(tree, `chat-${SAM}`);
    expect(typeof row.props.onLongPress).toBe('function');
    expect(row.props.accessibilityActions).toEqual([
      { name: 'actions', label: 'Chat actions' },
    ]);
    // The action opens the same drawer a long press does.
    await ReactTestRenderer.act(async () => {
      row.props.onAccessibilityAction({ nativeEvent: { actionName: 'actions' } });
    });
    expect(has(tree, `chat-delete-${SAM}`)).toBe(true);

    await press(tree, `chat-${SAM}`);
    expect(onOpenChat).toHaveBeenCalledWith(SAM);
    expect(has(tree, `chat-delete-${SAM}`)).toBe(false);

    await unmount(tree);
  });

  test('the empty state names no … control', async () => {
    chatRows.rows = [];
    const tree = await renderList();
    expect(has(tree, 'empty-actions-hint')).toBe(false);
    expect(texts(tree)).not.toContain('…');

    await unmount(tree);
  });
});

const KIM = '01KIMZ3NDEKTSV4RRFFQ69G5FB';

describe('chat list — rows are memoised', () => {
  test('opening one row’s drawer does not re-render the others', async () => {
    chatRows.rows = [chatRow(SAM, 'Sam', T0), chatRow(KIM, 'Kim', T0 - 1)];
    const tree = await renderList();
    expect(has(tree, `chat-${SAM}`)).toBe(true);
    expect(has(tree, `chat-${KIM}`)).toBe(true);

    const rendersOf = (peerId: string) =>
      AvatarMock.mock.calls.filter(
        c => (c[0] as { peerId?: string }).peerId === peerId,
      ).length;
    const kimBefore = rendersOf(KIM);
    const samBefore = rendersOf(SAM);
    expect(kimBefore).toBeGreaterThan(0);

    // Sam's drawer opens: the list re-renders with a new `menu`, Sam's row
    // legitimately draws again — Kim's props are unchanged and her row must
    // not.
    await longPress(tree, SAM);
    expect(has(tree, `chat-delete-${SAM}`)).toBe(true);
    expect(rendersOf(SAM)).toBeGreaterThan(samBefore);
    expect(rendersOf(KIM)).toBe(kimBefore);

    await unmount(tree);
  });
});

/**
 * The delete confirmation describes everything removed.
 *
 * deleteChat now purges the conversation's 1:1 call log with it,
 * because a chatless person degraded to a bare id fragment in Calls and
 * stayed one tap from redial. The confirmation has to admit what it takes.
 *
 * For a person, the one question names the chat and its calls, says where
 * the delete happens and that the other person keeps their copy, so no
 * second line repeats the calls. A group's question is its own, and its
 * calls are a second line that names no device.
 */
test('deleting a chat dispatches once and Keep cannot close the pending question', async () => {
  const tree = await renderList();
  await longPress(tree, SAM);
  await press(tree, `chat-delete-${SAM}`);

  let settle!: () => void;
  const held = new Promise<void>(resolve => { settle = resolve; });
  const file = sqlite.instances.get('tacendum.sqlite')!;
  const execute = file.execute.getMockImplementation()!;
  file.execute.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (sql === 'BEGIN IMMEDIATE') await held;
    return execute(sql, params);
  });
  const mutation = jest.spyOn(db, 'deleteChat');
  const confirm = control(tree, `chat-delete-confirm-${SAM}`).props.onPress;
  const keepId = `chat-keep-${SAM}`;
  const keep = control(tree, keepId).props.onPress;
  await ReactTestRenderer.act(async () => {
    confirm();
    confirm();
    keep();
  });

  const pending = byId(tree, keepId).find(n => n.props.accessibilityRole === 'button');
  const disabledWhilePending = pending?.props.accessibilityState.disabled;
  await ReactTestRenderer.act(async () => {
    settle();
    await Promise.all(mutation.mock.results.map(result => result.value));
  });

  expect(mutation).toHaveBeenCalledTimes(1);
  expect(disabledWhilePending).toBe(true);
  expect(has(tree, keepId)).toBe(false);
  expect(has(tree, `chat-delete-error-${SAM}`)).toBe(false);
  ReactTestRenderer.act(() => tree.unmount());
});

describe('the delete confirmation admits the calls', () => {
  const GROUP = '01GR0UPZ3NDEKTSV4RRFFQ69G5';

  /** The list with one group row: its anchor is what makes the row a group. */
  function withGroup(): void {
    chatRows.rows = [chatRow(GROUP, 'Kitchen', T0)];
    const instance = sqlite.instances.get('tacendum.sqlite')!;
    const base = instance.execute.getMockImplementation()!;
    instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
      if (String(sql).includes('SELECT groupId, ownerId, name FROM groups')) {
        return { rows: [{ groupId: GROUP, ownerId: PROFILE.userId, name: 'Kitchen' }] };
      }
      return base(sql, params);
    });
  }

  test('for a person, the question names the calls and no second line repeats them', async () => {
    const tree = await renderList();
    await longPress(tree, SAM);
    await press(tree, `chat-delete-${SAM}`);

    const shown = texts(tree);
    expect(shown).toContain('and its calls from this');
    expect(shown).toContain('Tacendum has no copy to restore.');
    // True of a chat with someone: deleting it here leaves theirs alone, so
    // the question does not say the messages exist only on this device.
    expect(shown).toContain('The other person keeps theirs.');
    expect(shown).not.toContain('only on this');
    // The calls are said once, in the question: no line under it.
    expect(has(tree, `chat-delete-calls-${SAM}`)).toBe(false);
    expect(shown).not.toContain('calls with them go too');
    // The confirmation itself is up.
    expect(has(tree, `chat-delete-confirm-${SAM}`)).toBe(true);

    await unmount(tree);
  });

  test('for a group, the question is unchanged and a second line says the group’s calls go', async () => {
    withGroup();
    const tree = await renderList();
    await longPress(tree, GROUP);
    await press(tree, `chat-delete-${GROUP}`);

    const shown = texts(tree);
    expect(shown).toContain('The other members keep');
    expect(has(tree, `chat-delete-calls-${GROUP}`)).toBe(true);
    const line = tree.root.find(
      n => n.props.testID === `chat-delete-calls-${GROUP}`,
    ).props.children as string;
    expect(line).toBe('The group’s calls here go too.');
    // No device noun rides in on it.
    expect(line).not.toMatch(/phone|device|iphone|tablet/i);

    await unmount(tree);
  });

  test('the action and the question say chat, and where the delete happens', async () => {
    const { DEVICE_NOUN } = require('../src/deviceNoun') as typeof import('../src/deviceNoun');
    const tree = await renderList();
    await longPress(tree, SAM);
    const action = control(tree, `chat-delete-${SAM}`);
    expect(action.props.accessibilityLabel).toBe(`Delete chat from this ${DEVICE_NOUN}`);
    await press(tree, `chat-delete-${SAM}`);
    // The question names what the delete takes: deleteChat removes the
    // chat's 1:1 call records in the same transaction as its messages.
    expect(texts(tree)).toContain(
      `Delete this chat and its calls from this ${DEVICE_NOUN}? Tacendum has no copy to restore. The other person keeps theirs.`,
    );
    expect(texts(tree)).not.toMatch(/\broom\b/i);
    await unmount(tree);
  });

  test('the group’s line belongs to the confirmation, not the row', async () => {
    withGroup();
    const tree = await renderList();
    expect(has(tree, `chat-delete-calls-${GROUP}`)).toBe(false);
    await longPress(tree, GROUP);
    // The drawer alone does not claim it either — only the confirm step.
    expect(has(tree, `chat-delete-calls-${GROUP}`)).toBe(false);
    await press(tree, `chat-delete-${GROUP}`);
    expect(has(tree, `chat-delete-calls-${GROUP}`)).toBe(true);
    await unmount(tree);
  });
});

/**
 * A stranger who has never shared a name is their id, and a
 * screen reader said those eight ULID characters as invented words. The
 * row's SPOKEN label now spells the tail; the visible text is untouched, so
 * the two channels still name the same person.
 */
describe('chat list — an unnamed peer is spoken as an id', () => {
  const NOBODY = '01N0B0DYZ3NDEKTSV4RRFFQ69G';

  test('the unread row spells the id tail while its visible text is unchanged', async () => {
    chatRows.rows = [chatRow(NOBODY, null, T0)];
    unreadRows.rows = [{ peerId: NOBODY, n: 1 }];
    const tree = await renderList();

    const row = byId(tree, `chat-${NOBODY}`)[0]!;
    const spoken = String(row.props.accessibilityLabel);
    // Said: "ID ending 6 9 G 5" — the tail, spaced for a voice.
    expect(spoken).toContain('ID ending');
    expect(spoken).toContain(spellId(NOBODY.slice(-8)));
    // Not said: the run-together tail a screen reader turns into a word.
    expect(spoken).not.toContain(NOBODY.slice(-8));
    // The falsifier for "the label just became the visible string": it did
    // not — the ellipsis abbreviation is a visual mark and never spoken.
    expect(spoken).not.toContain('…');

    // Shown, unchanged: the same eight characters under the ellipsis.
    expect(texts(tree)).toContain(`…${NOBODY.slice(-8)}`);

    await unmount(tree);
  });

  test('the ID tail is drawn in the same face as a name, as New chat draws it', async () => {
    chatRows.rows = [chatRow(NOBODY, null, T0), chatRow(SAM, 'Sam', T0)];
    const tree = await renderList();

    const nameText = (peerId: string, shown: string) =>
      byId(tree, `chat-${peerId}`)[0]!
        .findAllByType(Text)
        .find(n => n.props.children === shown)!;
    const tail = StyleSheet.flatten(
      nameText(NOBODY, `…${NOBODY.slice(-8)}`).props.style,
    ) as Record<string, unknown>;
    const name = StyleSheet.flatten(nameText(SAM, 'Sam').props.style) as Record<
      string,
      unknown
    >;
    // The system face, not the monospace one the ID itself uses elsewhere.
    expect(tail.fontFamily).toBeUndefined();
    // The same type as a person with a name.
    expect(tail.fontSize).toBe(name.fontSize);
    expect(tail.fontWeight).toBe(name.fontWeight);

    await unmount(tree);
  });

  test('a named peer is spoken by name, exactly as before', async () => {
    unreadRows.rows = [{ peerId: SAM, n: 1 }];
    const tree = await renderList();
    const spoken = String(byId(tree, `chat-${SAM}`)[0]!.props.accessibilityLabel);
    expect(spoken).toContain('Sam');
    expect(spoken).not.toContain('ID ending');
    await unmount(tree);
  });
});

/**
 * The one-time App Lock invitation. Nothing else says the app can be
 * locked: the lock lives in Settings, and a person who never opens Settings
 * never learns their chats are only as private as the phone's own lock. The
 * chat list says it once — a row under the Search field, never an alert —
 * and either control settles it durably, in the Keychain
 * the lock itself lives in. Only once the list has a chat; never while the
 * lock is on; never in a duress session; never after the naming nudge has
 * been shown but not answered (one nudge at a time, naming first). */
describe('chat list — the App Lock nudge', () => {
  const LOCK_ENABLED = 'lock.enabled';
  const DISMISSED = 'lockNudge.dismissed';
  const NAMELESS: db.ProfileRow = { ...PROFILE, displayName: '', profileVersion: 0 };

  beforeEach(() => {
    keychain.clear();
  });

  async function renderWith(
    props: { profile?: db.ProfileRow; onOpenAppLock?: () => void } = {},
  ): Promise<ReactTestRenderer.ReactTestRenderer> {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(
        <ChatListScreen
          profile={props.profile ?? PROFILE}
          onOpenChat={jest.fn()}
          onOpenProfile={jest.fn()}
          onStartChat={jest.fn()}
          {...(props.onOpenAppLock ? { onOpenAppLock: props.onOpenAppLock } : {})}
        />,
      );
    });
    await ReactTestRenderer.act(async () => {});
    return tree;
  }

  test('with the lock off and nothing answered, the list asks once, in one row with one line', async () => {
    const tree = await renderWith();
    expect(has(tree, 'lock-nudge')).toBe(true);
    expect(texts(tree)).toContain('Add a lock code');
    expect(texts(tree)).toContain('Asked for whenever Tacendum opens.');
    // The longer explanation is for where the code is set up, not the list.
    expect(texts(tree)).not.toContain('only as private as its lock');
    expect(has(tree, 'lock-nudge-info')).toBe(false);
    // The row leads with the family's lock icon.
    const nudge = byId(tree, 'lock-nudge')[0]!;
    expect(nudge.findAllByType(Icon).map(i => i.props.name)).toContain(
      'lock-closed-outline',
    );
    // Not now is a close control: an icon, its name in the label.
    const skip = control(tree, 'lock-nudge-skip');
    expect(skip.props.accessibilityLabel).toBe('Not now');
    expect(skip.props.accessibilityRole).toBe('button');
    expect(skip.findAllByType(Icon).map(i => i.props.name)).toEqual(['close']);
    // No route into Settings was handed in: no action claims one. The body
    // still says where the lock lives, by its full path.
    expect(has(tree, 'lock-nudge-open')).toBe(false);
    expect(texts(tree)).toContain('Settings › Privacy and security › App Lock');
    await unmount(tree);
  });

  test('an empty list does not carry it: the first chat does', async () => {
    chatRows.rows = [];
    const tree = await renderWith();
    expect(has(tree, 'chat-' + SAM)).toBe(false);
    expect(has(tree, 'lock-nudge')).toBe(false);
    // Not settled by being withheld: it is still owed.
    expect(keychain.get(DISMISSED)).toBeUndefined();
    await unmount(tree);

    chatRows.rows = [chatRow(SAM, 'Sam', T0)];
    const later = await renderWith();
    expect(has(later, 'lock-nudge')).toBe(true);
    await unmount(later);
  });

  test('never in a duress session', async () => {
    session.setMode('duress');
    try {
      const tree = await renderWith();
      expect(has(tree, 'chat-' + SAM)).toBe(true);
      expect(has(tree, 'lock-nudge')).toBe(false);
      expect(keychain.get(DISMISSED)).toBeUndefined();
      await unmount(tree);
    } finally {
      session.setMode('real');
    }
  });

  test('Not now settles it durably: gone now, gone on the next mount', async () => {
    const tree = await renderWith();
    await press(tree, 'lock-nudge-skip');
    expect(has(tree, 'lock-nudge')).toBe(false);
    expect(keychain.get(DISMISSED)).toBe('1');
    await unmount(tree);

    const again = await renderWith();
    expect(has(again, 'lock-nudge')).toBe(false);
    await unmount(again);
  });

  test('Set up is the route in when one is wired, and counts as the one showing', async () => {
    const onOpenAppLock = jest.fn();
    const tree = await renderWith({ onOpenAppLock });
    expect(control(tree, 'lock-nudge-open').props.label).toBe('Set up');
    await press(tree, 'lock-nudge-open');
    expect(onOpenAppLock).toHaveBeenCalledTimes(1);
    expect(has(tree, 'lock-nudge')).toBe(false);
    expect(keychain.get(DISMISSED)).toBe('1');
    await unmount(tree);
  });

  test('never while App Lock is on', async () => {
    keychain.set(LOCK_ENABLED, '1');
    const tree = await renderWith();
    expect(has(tree, 'lock-nudge')).toBe(false);
    expect(keychain.get(DISMISSED)).toBeUndefined();
    await unmount(tree);
  });

  test('never a second time once dismissed, even with the lock still off', async () => {
    keychain.set(DISMISSED, '1');
    const tree = await renderWith();
    expect(has(tree, 'lock-nudge')).toBe(false);
    await unmount(tree);
  });

  test('it sits under the Search field, not above it', async () => {
    const tree = await renderWith({ onOpenAppLock: jest.fn() });
    const order = tree.root
      .findAll(
        n =>
          typeof n.type === 'string' &&
          (n.props.testID === 'chat-filter' || n.props.testID === 'lock-nudge'),
      )
      .map(n => String(n.props.testID));
    expect(order).toEqual(['chat-filter', 'lock-nudge']);
    await unmount(tree);
  });

  test('the naming nudge goes first; the lock nudge follows its answer', async () => {
    const tree = await renderWith({ profile: NAMELESS });
    expect(has(tree, 'naming-nudge')).toBe(true);
    expect(has(tree, 'lock-nudge')).toBe(false);

    await press(tree, 'naming-nudge-skip');
    expect(has(tree, 'naming-nudge')).toBe(false);
    expect(has(tree, 'lock-nudge')).toBe(true);
    await unmount(tree);
  });
});


test('opening a conversation leaves the prior unread stamp for the thread to capture', async () => {
  const mark = jest.spyOn(db, 'markChatOpened').mockResolvedValue();
  const sync = jest.spyOn(messaging, 'syncThreadRead').mockResolvedValue();
  const tree = await renderList();
  await press(tree, `chat-${SAM}`);
  expect(mark).not.toHaveBeenCalled();
  expect(sync).not.toHaveBeenCalled();
  await unmount(tree);
});

/**
 * How the list is drawn: the rows the messengers people know draw, in the
 * roles and table sizes every look shares, and the shared row kinds and
 * recipes for everything around the chats.
 */
describe('chat list — the drawing', () => {
  const recipes = jest.requireActual('../src/ui/recipes') as typeof import('../src/ui/recipes');
  const { ThemeProvider, themeTokens } = jest.requireActual(
    '../src/theme',
  ) as typeof import('../src/theme');
  const NAMELESS: db.ProfileRow = { ...PROFILE, displayName: '', profileVersion: 0 };

  beforeEach(() => {
    keychain.clear();
  });

  async function renderIn(
    mode: 'light' | 'dark',
    props: { profile?: db.ProfileRow; selectedPeerId?: string; onOpenAppLock?: () => void } = {},
  ): Promise<ReactTestRenderer.ReactTestRenderer> {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(
        <ThemeProvider mode={mode}>
          <ChatListScreen
            profile={props.profile ?? PROFILE}
            onOpenChat={jest.fn()}
            onOpenProfile={jest.fn()}
            onStartChat={jest.fn()}
            {...(props.selectedPeerId ? { selectedPeerId: props.selectedPeerId } : {})}
            {...(props.onOpenAppLock ? { onOpenAppLock: props.onOpenAppLock } : {})}
          />
        </ThemeProvider>,
      );
    });
    await ReactTestRenderer.act(async () => {});
    return tree;
  }

  type Style = Record<string, unknown>;
  const flat = (style: unknown): Style =>
    (StyleSheet.flatten(
      typeof style === 'function' ? (style as (s: { pressed: boolean }) => unknown)({ pressed: false }) : style,
    ) ?? {}) as Style;

  /** The Text in a row that shows exactly these words. */
  function textIn(node: ReactTestRenderer.ReactTestInstance, words: string) {
    const hit = node
      .findAllByType(Text)
      .find(n => [n.props.children].flat().join('') === words);
    expect(hit).toBeDefined();
    return hit!;
  }

  /** A type role's own keys, as the drawn style must carry them. */
  function expectRole(style: Style, role: Style) {
    for (const [key, value] of Object.entries(role)) {
      expect([key, style[key]]).toEqual([key, value]);
    }
  }

  test.each(['light', 'dark'] as const)(
    'in %s, a read row is the chat row: its height, the row circle, the name in rowTitle, the time in rowMeta, the preview in secondary',
    async mode => {
      const t = themeTokens(mode);
      const tree = await renderIn(mode);
      const row = control(tree, `chat-${SAM}`);
      const frame = flat(row.props.style);
      expect(frame.minHeight).toBe(t.layout.chatRowHeight);
      expect(frame.height).toBeUndefined();
      expect(frame.marginHorizontal).toBe(t.space.s4);
      expect(frame.paddingHorizontal).toBe(t.space.s5);

      const circle = row.findAll(n => n.type === AvatarMock);
      expect(circle).toHaveLength(1);
      expect(circle[0]!.props.size).toBe(t.layout.avatar.row);

      const name = textIn(row, 'Sam');
      expectRole(flat(name.props.style), t.type.rowTitle);
      expect(flat(name.props.style).color).toBe(t.color.inkStrong);
      expect(name.props.numberOfLines).toBe(1);

      const time = row
        .findAllByType(Text)
        .find(n => flat(n.props.style).fontSize === t.type.rowMeta.fontSize)!;
      expectRole(flat(time.props.style), t.type.rowMeta);
      expect(flat(time.props.style).color).toBe(t.color.inkMuted);
      expect(time.props.numberOfLines).toBe(1);

      const preview = textIn(row, 'see you');
      expectRole(flat(preview.props.style), t.type.secondary);
      expect(flat(preview.props.style).color).toBe(t.color.inkMuted);
      expect(preview.props.numberOfLines).toBe(1);

      // The words keep the shared gap between the circle and the title.
      const gap = row
        .findAll(n => typeof n.type === 'string')
        .map(n => flat(n.props.style))
        .filter(s => s.width === t.layout.separatorInset - t.layout.gutter - t.layout.avatar.row);
      expect(gap).toHaveLength(1);
      expect(t.layout.gutter + t.layout.avatar.row + (gap[0]!.width as number)).toBe(
        t.layout.separatorInset,
      );
      await unmount(tree);
    },
  );

  test.each(['light', 'dark'] as const)(
    'in %s, an unread row has its time in pine, its preview in the strong ink, and the count in a pine pill with onPine digits',
    async mode => {
      const t = themeTokens(mode);
      unreadRows.rows = [{ peerId: SAM, n: 3 }];
      const tree = await renderIn(mode);
      const row = control(tree, `chat-${SAM}`);
      expect(flat(row.props.style)).toMatchObject({
        backgroundColor: t.color.paperSheet,
        borderRadius: t.radius.bubble,
      });

      const time = row
        .findAllByType(Text)
        .find(n => flat(n.props.style).fontSize === t.type.rowMeta.fontSize)!;
      expect(flat(time.props.style).color).toBe(t.color.pine);
      const preview = textIn(row, 'see you');
      expectRole(flat(preview.props.style), t.type.secondary);
      expect(flat(preview.props.style).color).toBe(t.color.inkStrong);

      const pill = byId(tree, `unread-badge-${SAM}`).find(n => typeof n.type === 'string')!;
      expect(flat(pill.props.style)).toMatchObject({
        backgroundColor: t.color.pine,
        borderRadius: t.radius.circle,
        minWidth: t.type.tabBadge.lineHeight,
        minHeight: t.type.tabBadge.lineHeight,
      });
      const digits = textIn(pill, '3');
      expectRole(flat(digits.props.style), t.type.tabBadge);
      expect(flat(digits.props.style).color).toBe(t.color.onPine);
      await unmount(tree);
    },
  );

  test.each(['light', 'dark'] as const)(
    'in %s, thin dividers start at the text column between read chats only',
    async mode => {
      const t = themeTokens(mode);
      chatRows.rows = [
        chatRow(SAM, 'Sam', T0),
        chatRow(KIM, 'Kim', T0 - 1),
        chatRow(NOBODY_TOO, 'Ada', T0 - 2),
      ];
      const tree = await renderIn(mode);
      expect(tree.root.findByType(FlatList).props.ItemSeparatorComponent).toBeUndefined();
      const lines = tree.root
        .findAll(n => typeof n.type === 'string')
        .map(n => flat(n.props.style))
        .filter(
          s =>
            s.height === t.hairline ||
            s.borderBottomWidth === t.hairline ||
            s.borderTopWidth === t.hairline,
        );
      expect(lines).toHaveLength(2);
      expect(has(tree, `chat-divider-${NOBODY_TOO}`)).toBe(false);
      for (const line of lines) {
        expect(line).toMatchObject({
          height: t.hairline,
          left: t.space.s5 + t.layout.separatorInset - t.layout.gutter,
          backgroundColor: t.color.lineSoft,
        });
      }
      // Each row still stands at the row height, its words at the text inset.
      for (const id of [SAM, KIM, NOBODY_TOO]) {
        expect(flat(control(tree, `chat-${id}`).props.style).minHeight).toBe(
          t.layout.chatRowHeight,
        );
      }
      await unmount(tree);
    },
  );

  test('the wide window’s chosen row keeps the pressed wash, and the others none', async () => {
    const t = themeTokens('light');
    chatRows.rows = [chatRow(SAM, 'Sam', T0), chatRow(KIM, 'Kim', T0 - 1)];
    const tree = await renderIn('light', { selectedPeerId: KIM });
    expect(flat(control(tree, `chat-${KIM}`).props.style).backgroundColor).toBe(
      t.color.pineWash,
    );
    expect(flat(control(tree, `chat-${SAM}`).props.style).backgroundColor).toBe(
      'transparent',
    );
    await unmount(tree);
  });

  test('Search uses the shared glyph, input and touch targets on a bordered opaque layer', async () => {
    const t = themeTokens('light');
    const tree = await renderIn('light');
    const input = tree.root.find(
      n => n.props.testID === 'chat-filter' && typeof n.props.onChangeText === 'function',
    );
    expect(input.props.placeholder).toBe('Search chats');
    expect(input.props.placeholderTextColor).toBe(recipes.placeholderColor(t));
    const typed = flat(input.props.style);
    expect(typed).toMatchObject(recipes.searchInput(t));
    expect(typed.minHeight).toBe(t.layout.touchTarget);
    expect(typed.marginVertical).toBe(-(t.layout.touchTarget - t.layout.searchHeight) / 2);

    // The box separates the input from the mountain behind it.
    const box = tree.root
      .findAll(n => typeof n.type === 'string')
      .filter(n => n.findAll(m => m === input).length > 0)
      .map(n => flat(n.props.style))
      .find(s => s.minHeight === t.layout.searchHeight)!;
    expect(box).toEqual({
      ...flat(recipes.searchField(t)),
      backgroundColor: t.color.paperLayer,
      borderWidth: 1,
      borderColor: t.color.lineInput,
      borderRadius: t.radius.bubble,
    });
    const glyph = tree.root.findAllByType(Icon).find(i => i.props.name === 'search-outline')!;
    expect(glyph.props).toMatchObject(recipes.searchGlyph(t));
    await unmount(tree);
  });

  test('a long press opens a grouped list: settings rows in one cell, Delete alone in danger, then Close', async () => {
    const t = themeTokens('light');
    const tree = await renderIn('light');
    await longPress(tree, SAM);
    const drawer = byId(tree, `chat-drawer-${SAM}`).find(n => typeof n.type === 'string')!;
    expect(flat(drawer.props.style).backgroundColor).toBe(t.color.groupedGround);

    // Three cells, each exactly the recipe's.
    const cellStyle = JSON.stringify(flat(recipes.groupedCell(t)));
    const cells = drawer.findAll(
      n => typeof n.type === 'string' && JSON.stringify(flat(n.props.style)) === cellStyle,
    );
    expect(cells).toHaveLength(3);
    const idsIn = (cell: ReactTestRenderer.ReactTestInstance) =>
      cell
        .findAll(n => typeof n.props.onPress === 'function' && /^chat-/.test(String(n.props.testID)))
        .map(n => String(n.props.testID));
    // Mark unread stands between Pin and Block when this chat has anything
    // inbound; the filing actions share the first cell either way.
    const first = idsIn(cells[0]!).filter(id => id !== `chat-markunread-${SAM}`);
    expect(first).toEqual([`chat-pin-${SAM}`, `chat-block-${SAM}`]);
    expect(idsIn(cells[1]!)).toEqual([`chat-delete-${SAM}`]);
    expect(idsIn(cells[2]!)).toEqual([`chat-drawer-close-${SAM}`]);

    for (const id of [`chat-pin-${SAM}`, `chat-block-${SAM}`, `chat-drawer-close-${SAM}`]) {
      const row = control(tree, id);
      expect(flat(row.props.style).minHeight).toBe(flat(recipes.groupedRow(t)).minHeight);
      expect((flat(row.props.style).minHeight as number) >= 52).toBe(true);
      const icon = row.findByType(Icon);
      expect(icon.props.size).toBe(t.layout.icon.row);
      expect(icon.props.color).toBe(t.color.pine);
      const label = row.findByType(Text);
      expectRole(flat(label.props.style), t.type.body);
      expect(flat(label.props.style).color).toBe(t.color.inkStrong);
    }
    // A hairline between rows starts at the words: the first row draws none.
    const bodies = (id: string) =>
      control(tree, id)
        .findAll(n => typeof n.type === 'string')
        .map(n => flat(n.props.style))
        .filter(s => s.borderTopColor === t.color.lineSoft);
    expect(bodies(`chat-pin-${SAM}`)[0]!.borderTopWidth).toBe(0);
    expect(bodies(`chat-block-${SAM}`)[0]!.borderTopWidth).toBe(t.hairline);

    const del = control(tree, `chat-delete-${SAM}`);
    expect(del.findByType(Icon).props.color).toBe(t.color.danger);
    expect(flat(del.findByType(Text).props.style).color).toBe(t.color.danger);
    expect(del.findAllByType(Icon).map(i => i.props.name)).not.toContain('chevron-forward');
    await unmount(tree);
  });

  test('the lock invitation is a settings row: the pine glyph with no tile, its words in body and secondary where the names start, and no line under it', async () => {
    const t = themeTokens('light');
    const tree = await renderIn('light', { onOpenAppLock: jest.fn() });
    const nudge = byId(tree, 'lock-nudge').find(n => typeof n.type === 'string')!;
    const glyph = nudge.findAllByType(Icon).find(i => i.props.name === 'lock-closed-outline')!;
    expect(glyph.props.size).toBe(t.layout.icon.row);
    expect(glyph.props.color).toBe(t.color.pine);
    // No tile: nothing behind the glyph is filled.
    expect(
      nudge
        .findAll(n => typeof n.type === 'string')
        .map(n => flat(n.props.style).backgroundColor)
        .filter(c => c !== undefined && c !== 'transparent'),
    ).toEqual([]);
    expectRole(flat(textIn(nudge, 'Add a lock code').props.style), t.type.body);
    const second = textIn(nudge, 'Asked for whenever Tacendum opens.');
    expectRole(flat(second.props.style), t.type.secondary);
    expect(flat(second.props.style).color).toBe(t.color.inkMuted);
    const rest = byId(tree, 'lock-nudge-rest').find(n => typeof n.type === 'string')!;
    expect(flat(rest.props.style)).toMatchObject({
      marginLeft: t.layout.separatorInset - t.layout.gutter - t.layout.avatar.row,
    });
    expect(flat(rest.props.style).borderBottomWidth).toBeUndefined();
    expect(flat(nudge.props.style).borderBottomWidth).toBeUndefined();
    await unmount(tree);
  });

  test('the naming nudge is a card from the recipe, its title in bodyStrong and its words in body', async () => {
    const t = themeTokens('light');
    const tree = await renderIn('light', { profile: NAMELESS });
    const nudge = byId(tree, 'naming-nudge').find(n => typeof n.type === 'string')!;
    expect(flat(nudge.props.style)).toMatchObject(flat(recipes.card(t)));
    expect(flat(nudge.props.style).borderWidth).toBeUndefined();
    const title = nudge.findAllByType(Text).find(n => n.props.accessibilityRole === 'header')!;
    expectRole(flat(title.props.style), t.type.bodyStrong);
    await unmount(tree);
  });

  test.each(['light', 'dark'] as const)(
    'in %s, the empty list: a rowTitle title, a secondary sentence, and Show my QR code as an action row',
    async mode => {
      const t = themeTokens(mode);
      chatRows.rows = [];
      const tree = await renderIn(mode);
      const title = tree.root.find(
        n => n.type === Text && n.props.accessibilityRole === 'header' && n.props.children === 'No chats yet',
      );
      expectRole(flat(title.props.style), t.type.rowTitle);
      const sentence = textIn(tree.root, 'Scan someone’s QR code or share your ID to start a chat.');
      expectRole(flat(sentence.props.style), t.type.secondary);
      expect(flat(sentence.props.style).color).toBe(t.color.inkMuted);

      const show = control(tree, 'empty-show-qr');
      expect(flat(show.props.style).minHeight).toBe(t.layout.rowHeight);
      const disc = byId(tree, 'empty-show-qr-disc').find(n => typeof n.type === 'string')!;
      expect(flat(disc.props.style)).toMatchObject({
        width: t.layout.actionDisc,
        height: t.layout.actionDisc,
        borderRadius: t.radius.circle,
        backgroundColor: t.color.accentTint,
      });
      expect(disc.findByType(Icon).props).toMatchObject({
        name: 'qr-code-outline',
        size: t.layout.icon.action,
        color: t.color.onAccentTint,
      });
      const words = textIn(show, 'Show my QR code');
      expectRole(flat(words.props.style), t.type.bodyStrong);
      expect(flat(words.props.style).color).toBe(t.color.pine);

      // Open, the ID is in the ID's own type, monospace: compared one by one.
      await press(tree, 'empty-show-qr');
      const id = tree.root.find(n => n.props.testID === 'empty-own-id' && n.type === Text);
      expectRole(flat(id.props.style), t.type.idDisplay);
      expect(flat(id.props.style).fontFamily).toBe(t.mono);
      await unmount(tree);
    },
  );

  test('the header’s filled New chat button fits inside the gutter at the full touch size', async () => {
    const t = themeTokens('light');
    const tree = await renderIn('light');
    const compose = tree.root.findAll(
      n => n.props.testID === 'new-chat-header' && typeof n.props.onPress === 'function',
    );
    // The header button stands on iOS; on Android the round button does.
    for (const button of compose) {
      expect(button.findByType(Icon).props.size).toBe(t.layout.icon.header);
      expect(flat(button.props.style)).toMatchObject({
        width: t.layout.touchTarget,
        height: t.layout.touchTarget,
        backgroundColor: t.color.bubbleOut,
        borderRadius: t.radius.circle,
      });
      expect(flat(button.props.style).marginRight).toBeUndefined();
    }
    await unmount(tree);
  });
});

const NOBODY_TOO = '01ADAZ3NDEKTSV4RRFFQ69G5FC';
