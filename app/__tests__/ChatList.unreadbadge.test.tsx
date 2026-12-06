/**
 * Unread shows where people look for it.
 *
 * A chat with messages that arrived since it was last opened carries, at the
 * right of its row under the time, a filled badge in the accent with the
 * number in the on-accent ink ("99+" past 99), its time turns to the accent,
 * and the row's label says the number. Nothing sits at the edge of the name
 * circle any more. The count is the one the list already reads
 * (`db.unreadCounts`), from the workspace that is open, so the decoy's list
 * shows the decoy's counts and the real list the real ones, drawn the same
 * way.
 *
 * Harness: the recorded op-sqlite fake, answering the unread statement from
 * a per-workspace table.
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { ChatListScreen } from '../src/screens/ChatListScreen';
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
const keychain = (
  jest.requireMock('tacendum-crypto') as { __keychain: Map<string, string> }
).__keychain;

const theme = themeTokens();
const T0 = new Date('2026-09-01T09:00:00').getTime();
const SAM = '01SAMZ3NDEKTSV4RRFFQ69G5FA';
const KIM = '01KIMZ3NDEKTSV4RRFFQ69G5FB';

const PROFILE: db.ProfileRow = {
  userId: '01BDGDBSSDJSPC9J0E5N2AWMJ5',
  registrationId: 7,
  displayName: 'Nat',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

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

/** What each workspace's file answers: its chats and its unread counts. */
const files: Record<
  db.Workspace,
  { chats: ReturnType<typeof chatRow>[]; unread: { peerId: string; n: number }[] }
> = {
  real: { chats: [], unread: [] },
  decoy: { chats: [], unread: [] },
};

async function open(workspace: db.Workspace): Promise<void> {
  await db.close();
  db.setWorkspace(workspace);
  await db.initDb();
  const name = workspace === 'real' ? 'tacendum.sqlite' : 'tacendum-decoy.sqlite';
  const instance = sqlite.instances.get(name)!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown[]) => {
    const s = String(sql);
    if (s.includes('FROM chats ORDER BY')) return { rows: files[workspace].chats };
    if (s.includes('COUNT(*) AS n')) return { rows: files[workspace].unread };
    return base(s, params);
  });
}

beforeEach(async () => {
  sqlite.reset();
  keychain.set('lockNudge.dismissed', '1');
  files.real = { chats: [chatRow(SAM, 'Sam'), chatRow(KIM, 'Kim')], unread: [] };
  files.decoy = { chats: [chatRow(SAM, 'Sam'), chatRow(KIM, 'Kim')], unread: [] };
  await open('real');
});

afterEach(async () => {
  keychain.clear();
  jest.restoreAllMocks();
  await db.close();
  db.setWorkspace('real');
});

async function renderList(): Promise<ReactTestRenderer.ReactTestRenderer> {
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

function byId(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(n => n.props.testID === id);
}

/** The host view of a row's badge, or undefined when it has none. */
function badge(tree: ReactTestRenderer.ReactTestRenderer, peerId: string) {
  return byId(tree, `unread-badge-${peerId}`).find(n => typeof n.type === 'string');
}
function badgeText(tree: ReactTestRenderer.ReactTestRenderer, peerId: string) {
  const host = badge(tree, peerId);
  return host === undefined
    ? undefined
    : host.findAllByType(Text).map(n => String(n.props.children)).join('');
}
function rowLabel(tree: ReactTestRenderer.ReactTestRenderer, peerId: string) {
  return String(byId(tree, `chat-${peerId}`)[0]!.props.accessibilityLabel);
}
/** The colour the row's time is drawn in. */
function timeColour(tree: ReactTestRenderer.ReactTestRenderer, peerId: string) {
  const row = byId(tree, `chat-${peerId}`)[0]!;
  const texts = row.findAllByType(Text).filter(n => {
    const style = StyleSheet.flatten(n.props.style) as { fontVariant?: string[] };
    return style?.fontVariant?.includes('tabular-nums') === true;
  });
  return (StyleSheet.flatten(texts[0]!.props.style) as { color?: string }).color;
}

describe('the unread badge', () => {
  test('a chat with unread messages carries the count in a filled accent badge, and a read one carries none', async () => {
    files.real.unread = [{ peerId: SAM, n: 3 }];
    const tree = await renderList();

    expect(badgeText(tree, SAM)).toBe('3');
    const style = StyleSheet.flatten(badge(tree, SAM)!.props.style) as Record<string, unknown>;
    expect(style.backgroundColor).toBe(theme.color.pine);
    const ink = StyleSheet.flatten(
      badge(tree, SAM)!.findAllByType(Text)[0]!.props.style,
    ) as { color?: string };
    expect(ink.color).toBe(theme.color.onPine);
    // Drawn, not spoken: the row's label carries the number.
    expect(badge(tree, SAM)!.props.accessibilityElementsHidden).toBe(true);
    expect(rowLabel(tree, SAM)).toBe('Sam, 3 new messages, see you');

    expect(badge(tree, KIM)).toBeUndefined();

    ReactTestRenderer.act(() => tree.unmount());
  });

  test('one message is said in the singular', async () => {
    files.real.unread = [{ peerId: SAM, n: 1 }];
    const tree = await renderList();
    expect(badgeText(tree, SAM)).toBe('1');
    expect(rowLabel(tree, SAM)).toBe('Sam, 1 new message, see you');
    ReactTestRenderer.act(() => tree.unmount());
  });

  test('past 99 the badge reads 99+, and the label keeps the exact number', async () => {
    files.real.unread = [
      { peerId: SAM, n: 100 },
      { peerId: KIM, n: 99 },
    ];
    const tree = await renderList();
    expect(badgeText(tree, SAM)).toBe('99+');
    expect(rowLabel(tree, SAM)).toContain('Sam, 100 new messages');
    expect(badgeText(tree, KIM)).toBe('99');
    ReactTestRenderer.act(() => tree.unmount());
  });

  test("the time of a chat with news is in the accent; a read chat's stays muted", async () => {
    files.real.unread = [{ peerId: SAM, n: 2 }];
    const tree = await renderList();
    expect(timeColour(tree, SAM)).toBe(theme.color.pine);
    expect(timeColour(tree, KIM)).toBe(theme.color.inkMuted);
    ReactTestRenderer.act(() => tree.unmount());
  });

  test('the badge sits at the right of the line under the name and time, not beside the circle', async () => {
    files.real.unread = [{ peerId: SAM, n: 2 }];
    const tree = await renderList();

    // The preview line: the preview text first, the badge last.
    const host = badge(tree, SAM)!;
    const line = host.parent!;
    const children = line.children.filter(
      (c): c is ReactTestRenderer.ReactTestInstance => typeof c !== 'string',
    );
    expect(children[children.length - 1]).toBe(host);
    // Nothing small and round is left at the circle's edge: the old 6pt dot.
    const row = byId(tree, `chat-${SAM}`)[0]!;
    const dots = row
      .findAll(n => typeof n.type === 'string')
      .map(n => StyleSheet.flatten(n.props.style) as Record<string, unknown> | undefined)
      .filter(s => s?.width === 6 && s?.height === 6);
    expect(dots).toEqual([]);

    ReactTestRenderer.act(() => tree.unmount());
  });

  test('each workspace shows its own counts, drawn the same way', async () => {
    // Distinct sentinels: the real file says Sam has 5, the decoy file says
    // Kim has 2. Neither list may show the other's number or row.
    files.real.unread = [{ peerId: SAM, n: 5 }];
    files.decoy.unread = [{ peerId: KIM, n: 2 }];

    const real = await renderList();
    expect(badgeText(real, SAM)).toBe('5');
    expect(badge(real, KIM)).toBeUndefined();
    const realStyle = StyleSheet.flatten(badge(real, SAM)!.props.style);
    ReactTestRenderer.act(() => real.unmount());

    await open('decoy');
    const decoy = await renderList();
    expect(badgeText(decoy, KIM)).toBe('2');
    expect(badge(decoy, SAM)).toBeUndefined();
    expect(
      decoy.root.findAllByType(Text).map(n => String(n.props.children)),
    ).not.toContain('5');
    // Same component, same drawing: only the number differs.
    expect(StyleSheet.flatten(badge(decoy, KIM)!.props.style)).toEqual(realStyle);
    ReactTestRenderer.act(() => decoy.unmount());
  });
});

test.each(['unmount', 'reopening', 'replacement workspace'] as const)(
  'a late unread result cannot reach the Chats tab after %s',
  async ending => {
    files.real.unread = [{ peerId: SAM, n: 5 }];
    let deliver!: () => void;
    const held = new Promise<void>(resolve => { deliver = resolve; });
    const unreadCounts = db.unreadCounts;
    const read = jest.spyOn(db, 'unreadCounts').mockImplementationOnce(async () => {
      const counts = await unreadCounts();
      await held;
      return counts;
    });
    const first = await renderList();
    const late = read.mock.results[0]!.value;
    if (ending !== 'reopening') ReactTestRenderer.act(() => first.unmount());
    files.real.unread = [];
    if (ending !== 'unmount') session.advanceEpoch();
    if (ending === 'replacement workspace') await open('decoy');

    const published = jest.fn();
    function Rail() {
      const [total, setTotal] = React.useState(-1);
      React.useEffect(() => ChatListScreen.subscribeUnread(counts => {
        published(counts);
        setTotal(Object.values(counts).filter(n => n > 0).length);
      }), []);
      return <TabBar active="chats" onSelect={jest.fn()} unreadChats={total} />;
    }
    let rail!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      rail = ReactTestRenderer.create(<Rail />);
    });
    const replacement = await renderList();
    expect(published.mock.calls).toEqual([[{}]]);
    expect(byId(rail, 'tab-chats')[0]!.props.accessibilityLabel).toBe('Chats');

    await ReactTestRenderer.act(async () => {
      deliver();
      expect(await late).toEqual({ [SAM]: 5 });
    });

    expect(byId(rail, 'tab-chats')[0]!.props.accessibilityLabel).toBe('Chats');
    expect(byId(rail, 'tab-badge-chats')).toHaveLength(0);
    expect(published.mock.calls).toEqual([[{}]]);
    ReactTestRenderer.act(() => {
      rail.unmount();
      replacement.unmount();
      if (ending === 'reopening') first.unmount();
    });
  },
);

describe('a row at the largest text sizes', () => {
  test('the time and the badge stop growing at 1.6x on one line, so the name keeps the width', async () => {
    files.real.unread = [{ peerId: SAM, n: 3 }];
    const tree = await renderList();
    const row = byId(tree, `chat-${SAM}`)[0]!;
    const time = row.findAllByType(Text).filter(n => {
      const style = StyleSheet.flatten(n.props.style) as { fontVariant?: string[] };
      return style?.fontVariant?.includes('tabular-nums') === true;
    })[0]!;
    expect(time.props.numberOfLines).toBe(1);
    expect(time.props.maxFontSizeMultiplier).toBe(1.6);
    const count = badge(tree, SAM)!.findAllByType(Text)[0]!;
    expect(count.props.numberOfLines).toBe(1);
    expect(count.props.maxFontSizeMultiplier).toBe(1.6);
    // The name is list text: one line, shortened at its end, and it scales.
    const name = row.findAllByType(Text).find(n => n.props.children === 'Sam')!;
    expect(name.props.numberOfLines).toBe(1);
    expect(name.props.maxFontSizeMultiplier).toBeUndefined();
    ReactTestRenderer.act(() => tree.unmount());
  });
});
