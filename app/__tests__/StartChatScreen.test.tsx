import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import * as usernameUi from '../src/usernameUi';
import { StartChatScreen } from '../src/screens/StartChatScreen';
import { session } from '../src/session';
import { Icon } from '../src/ui/Icon';
import { Avatar } from '../src/ui/Avatar';
import { TextAction } from '../src/ui/primitives';
import * as recipes from '../src/ui/recipes';
import { ThemeProvider, themeTokens } from '../src/theme';

jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));

const sqlite = (
  jest.requireMock('@op-engineering/op-sqlite') as {
    __sqlite: {
      reset: () => void;
      instances: Map<string, { execute: jest.Mock }>;
    };
  }
).__sqlite;

const PROFILE: db.ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: '',
  about: '',
  avatarB64: '',
  profileVersion: 0,
};

const PEER_ID = '01BX5ZZKBKACTAV9WEVGEMMVRZ';

/** Every `INSERT INTO chats` the screen has actually issued. */
function chatWrites(): string[] {
  const out: string[] = [];
  for (const inst of sqlite.instances.values()) {
    for (const call of inst.execute.mock.calls) {
      const sql = String(call[0]);
      if (sql.includes('INSERT INTO chats')) out.push(sql);
    }
  }
  return out;
}

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
});

afterEach(async () => {
  jest.restoreAllMocks();
  session.setMode('real');
  await db.close();
});

async function render(props: Partial<React.ComponentProps<typeof StartChatScreen>> = {}, mode: 'light' | 'dark' = 'light'): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode}>
        <StartChatScreen
          profile={PROFILE}
          onBack={jest.fn()}
          onOpenChat={jest.fn()}
          onOpenAccountEmail={jest.fn()}
          {...props}
        />
      </ThemeProvider>,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

/** Host nodes only — a testID on a composite also lands on the host it renders. */
function hosts(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(
    n => n.props.testID === id && typeof n.type === 'string',
  );
}

function has(tree: ReactTestRenderer.ReactTestRenderer, id: string): boolean {
  return hosts(tree, id).length > 0;
}

/** The control itself: a Pressable's host View carries no `onPress`. */
function control(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(
    n => n.props.testID === id && typeof n.props.onPress === 'function',
  )[0]!;
}

async function press(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  await ReactTestRenderer.act(async () => {
    control(tree, id).props.onPress();
  });
}

async function type(tree: ReactTestRenderer.ReactTestRenderer, text: string) {
  await ReactTestRenderer.act(async () => {
    tree.root
      .findAll(
        n =>
          n.props.testID === 'new-peer-input' &&
          typeof n.props.onChangeText === 'function',
      )[0]!
      .props.onChangeText(text);
  });
}

/** The page's controls in the order they are laid out. */
function order(tree: ReactTestRenderer.ReactTestRenderer, ids: string[]) {
  return tree.root
    .findAll(n => typeof n.type === 'string' && ids.includes(n.props.testID))
    .map(n => n.props.testID as string);
}

async function unmount(tree: ReactTestRenderer.ReactTestRenderer) {
  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
}

test.each([true, false])('New chat labels the field for the enabled identifiers (usernames: %s)', async handlesLive => {
  const previous = usernameUi.USERNAME_UI_ENABLED;
  Object.defineProperty(usernameUi, 'USERNAME_UI_ENABLED', { value: handlesLive });
  try {
    const onBack = jest.fn();
    const tree = await render({ onBack });
    const text = tree.root.findAllByType(Text).map(node => node.props.children);
    const input = tree.root.findAll(node => node.props.testID === 'new-peer-input')[0]!;
    const label = handlesLive ? 'Username, ID or email' : 'ID or email';
    expect(text).toContain('New chat');
    expect(text).toContain('Type it exactly as they gave it to you.');
    expect(input.props.accessibilityLabel).toBe(label);
    expect(input.props.placeholder).toBe(label);
    expect(input.props.autoFocus).toBeFalsy();
    expect(hosts(tree, 'start-chat-back')[0]!.props.accessibilityLabel).toBe('Cancel');
    await press(tree, 'start-chat-back');
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(has(tree, 'start-chat')).toBe(false);
    expect(has(tree, 'discovery-search')).toBe(false);
    await unmount(tree);
  } finally {
    Object.defineProperty(usernameUi, 'USERNAME_UI_ENABLED', { value: previous });
  }
});

test('Cancel is the shared text action at its natural width, and the photo scanner is a standard row', async () => {
  const tree = await render();
  const cancel = tree.root.findAllByType(TextAction).find(n => n.props.testID === 'start-chat-back')!;
  expect(cancel.props.label).toBe('Cancel');
  const label = cancel.findAllByType(Text).find(node => node.props.children === 'Cancel')!;
  expect(label.props.maxFontSizeMultiplier).toBe(1.6);
  // Both sides of the bar take Cancel's measured width: the label is never
  // squeezed into a second line, and the title stays centred between the
  // screen's edges.
  const measured = hosts(tree, 'start-chat-bar-start')[0]!.findAll(
    n => typeof n.type === 'string' && typeof n.props.onLayout === 'function',
  )[0]!;
  expect(measured.findAllByType(TextAction)).toHaveLength(1);
  await ReactTestRenderer.act(async () => {
    measured.props.onLayout({ nativeEvent: { layout: { width: 97, height: 44, x: 0, y: 0 } } });
  });
  for (const side of ['start-chat-bar-start', 'start-chat-bar-end']) {
    expect([side, StyleSheet.flatten(hosts(tree, side)[0]!.props.style).minWidth]).toEqual([side, 97]);
  }
  const photo = hosts(tree, 'scan-qr-photo')[0]!;
  expect(photo.props).toMatchObject({ accessibilityLabel: 'Scan from a photo', accessibilityRole: 'button' });
  expect(photo.findAllByType(Icon).map(node => node.props.name)).toEqual(['image-outline']);
  expect(order(tree, ['scan-qr-camera', 'scan-qr-photo', 'show-self-id'])).toEqual(
    ['scan-qr-camera', 'scan-qr-photo', 'show-self-id'],
  );
  await unmount(tree);
});

test('an unnamed person has an ID tail in the system face and a person icon', async () => {
  seedPeople('real', [{ peerId: PEER_ID }]);
  const tree = await render();
  const person = hosts(tree, 'start-chat-person')[0]!;
  const tail = person.findAllByType(Text).find(node => node.props.children === `…${PEER_ID.slice(-8)}`)!;
  expect(StyleSheet.flatten(tail.props.style).fontFamily).toBeUndefined();
  expect(person.findAllByType(Icon).map(node => node.props.name)).toContain('person-outline');
  await unmount(tree);
});

test('New group is offered only when the chat list has a chat and opens group creation on press', async () => {
  const onStartRoom = jest.fn();
  const empty = await render({ onStartRoom });
  expect(has(empty, 'new-room')).toBe(false);
  await unmount(empty);

  const execute = sqlite.instances.get('tacendum.sqlite')!.execute;
  const base = execute.getMockImplementation()!;
  execute.mockImplementation((sql, params) =>
    String(sql).includes('FROM chats ORDER BY') ? { rows: [{ peerId: PEER_ID }] } : base(sql, params),
  );
  const tree = await render({ onStartRoom });
  const ids = ['new-peer-input', 'new-room', 'scan-qr-camera', 'scan-qr-photo', 'show-self-id'];
  expect(order(tree, ids)).toEqual(ids);
  expect(onStartRoom).not.toHaveBeenCalled();
  await press(tree, 'new-room');
  expect(onStartRoom).toHaveBeenCalledTimes(1);
  await unmount(tree);
});

test('your own ID waits behind My ID, and the door says which way it is', async () => {
  const tree = await render();
  for (const id of ['self-user-id', 'copy-self-id', 'share-self-id', 'self-qr-image']) {
    expect(has(tree, id)).toBe(false);
  }
  expect(hosts(tree, 'show-self-id')[0]!.props.accessibilityState.expanded).toBe(false);

  await press(tree, 'show-self-id');
  for (const id of ['self-user-id', 'copy-self-id', 'share-self-id', 'self-qr-image']) {
    expect(has(tree, id)).toBe(true);
  }
  expect(hosts(tree, 'show-self-id')[0]!.props.accessibilityState.expanded).toBe(true);

  await press(tree, 'show-self-id');
  expect(has(tree, 'self-user-id')).toBe(false);
  expect(has(tree, 'self-qr-image')).toBe(false);
  await unmount(tree);
});

function seedPeople(
  workspace: db.Workspace,
  chats: Array<Partial<db.ChatRow>>,
  {
    groupIds = [],
    blockedIds = [],
    agentIds = [],
    failGroups = false,
  }: { groupIds?: string[]; blockedIds?: string[]; agentIds?: string[]; failGroups?: boolean } = {},
) {
  const file = workspace === 'real' ? 'tacendum.sqlite' : 'tacendum-decoy.sqlite';
  const execute = sqlite.instances.get(file)!.execute;
  const base = execute.getMockImplementation()!;
  execute.mockImplementation((query, params) => {
    const sql = String(query);
    if (sql.includes('FROM chats ORDER BY')) return { rows: chats };
    if (sql.includes('FROM groups') && !params?.length) {
      if (failGroups) throw new Error();
      return { rows: groupIds.map(groupId => ({ groupId })) };
    }
    if (sql === 'SELECT peerId FROM blocked_peers') return { rows: blockedIds.map(peerId => ({ peerId })) };
    if (sql === 'SELECT peerId FROM machine_peers ORDER BY peerId') return { rows: agentIds.map(peerId => ({ peerId })) };
    return base(query, params);
  });
}

function peopleNames(tree: ReactTestRenderer.ReactTestRenderer) {
  return hosts(tree, 'start-chat-person').map(node => node.props.accessibilityLabel);
}

test('People in your chats sorts writable direct chats by display name and opens one without writing', async () => {
  const onOpenChat = jest.fn();
  seedPeople('real', [
    { peerId: 'a', displayName: 'Zoe', avatarB64: 'cGhvdG8=', lastMessageAt: 1 },
    { peerId: 'empty', displayName: 'Eli', lastMessageAt: null },
    { peerId: 'b', displayName: 'Zuri', localName: 'Ana' },
    { peerId: 'group', displayName: 'Group' },
    { peerId: 'blocked', displayName: 'Blocked' },
    { peerId: 'changed', displayName: 'Changed', identityChangedAt: 1 },
    { peerId: 'agent', displayName: 'Agent' },
  ], { groupIds: ['group'], blockedIds: ['blocked'], agentIds: ['agent'] });
  const tree = await render({ onOpenChat });
  expect(hosts(tree, 'start-chat-people-heading')[0]!.props.children).toBe('People in your chats');
  expect(peopleNames(tree)).toEqual(['Ana', 'Eli', 'Zoe']);
  expect(tree.root.findAllByType(Avatar).map(node => [node.props.peerId, node.props.photoB64]))
    .toEqual([['b', undefined], ['empty', undefined], ['a', 'cGhvdG8=']]);
  const ids = ['show-self-id', 'start-chat-people-heading', 'start-chat-person'];
  expect(order(tree, ids)).toEqual(['show-self-id', 'start-chat-people-heading', 'start-chat-person', 'start-chat-person', 'start-chat-person']);
  expect(onOpenChat).not.toHaveBeenCalled();
  await press(tree, 'start-chat-person');
  expect(onOpenChat).toHaveBeenCalledWith('b');
  expect(chatWrites()).toHaveLength(0);
});

test('People in your chats reads only the open workspace and does not request the network', async () => {
  const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error());
  seedPeople('real', [{ peerId: 'real-contact', displayName: 'Real contact' }]);
  const real = await render();
  expect(peopleNames(real)).toEqual(['Real contact']);
  await unmount(real);

  await db.close();
  session.setMode('duress');
  db.setWorkspace('decoy');
  await db.initDb();
  const realRead = sqlite.instances.get('tacendum.sqlite')!.execute;
  realRead.mockClear();
  seedPeople('decoy', [{ peerId: 'decoy-contact', displayName: 'Other contact' }]);
  const onOpenChat = jest.fn();
  const decoy = await render({ onOpenChat });
  expect(peopleNames(decoy)).toEqual(['Other contact']);
  await press(decoy, 'start-chat-person');
  expect(onOpenChat).toHaveBeenCalledWith('decoy-contact');
  expect(realRead).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test('People in your chats has no heading when there are no writable chats or a read fails', async () => {
  seedPeople('real', [{ peerId: 'a', displayName: 'Ana' }], { blockedIds: ['a'] });
  const none = await render();
  expect(has(none, 'start-chat-people-heading')).toBe(false);
  await unmount(none);

  seedPeople('real', [{ peerId: 'a', displayName: 'Ana' }], { failGroups: true });
  const failure = await render();
  expect(has(failure, 'start-chat-people-heading')).toBe(false);
});

test('an ID is reviewed first and Message opens the chat without a naming stop', async () => {
  const onOpenChat = jest.fn();
  const tree = await render({ onOpenChat });
  await type(tree, PEER_ID);
  expect(chatWrites()).toHaveLength(0);
  expect(onOpenChat).not.toHaveBeenCalled();

  await press(tree, 'start-chat');
  expect(chatWrites()).toHaveLength(1);
  expect(onOpenChat).toHaveBeenCalledTimes(1);
  expect(onOpenChat).toHaveBeenCalledWith(PEER_ID);
  expect(has(tree, 'peer-nickname-input')).toBe(false);
  await unmount(tree);
});

/* ── how the screen is drawn ─────────────────────────────────────────── */

describe('New chat drawn as the messengers people know draw it', () => {
  const t = themeTokens('light');
  const styleOf = (node: { props: { style?: unknown } }) =>
    StyleSheet.flatten(node.props.style as never) as Record<string, unknown>;
  const words = (tree: ReactTestRenderer.ReactTestRenderer, text: string) =>
    tree.root.findAllByType(Text).find(n => n.props.children === text)!;

  test.each(['light', 'dark'] as const)('in %s, the bar stands on the page without a rule and keeps the pushed title role', async mode => {
    const tokens = themeTokens(mode);
    const tree = await render({}, mode);
    const screen = tree.root.findAll(n => typeof n.type === 'string')[0]!;
    expect(styleOf(screen).backgroundColor).toBe(tokens.color.paperGround);
    expect(styleOf(hosts(tree, 'start-chat-bar')[0]!)).toMatchObject({
      minHeight: tokens.layout.headerHeight,
    });
    expect(styleOf(hosts(tree, 'start-chat-bar')[0]!).borderBottomWidth).toBeUndefined();
    const title = hosts(tree, 'start-chat-heading')[0]!;
    expect(title.props.accessibilityRole).toBe('header');
    expect(styleOf(title)).toMatchObject({
      ...tokens.type.screenTitle,
      color: tokens.color.inkStrong,
      textAlign: 'center',
    });
    await unmount(tree);
  });

  test('the field is the shared search field with its glyph, and takes the pine outline while focused; the hint under it is a muted second line', async () => {
    const tree = await render();
    const field = () => hosts(tree, 'new-peer-field')[0]!;
    expect(styleOf(field())).toMatchObject(recipes.searchField(t));
    expect(styleOf(field()).borderWidth).toBeUndefined();
    expect(field().findAllByType(Icon)[0]!.props).toMatchObject(recipes.searchGlyph(t));
    const input = tree.root.findAll(
      n => n.props.testID === 'new-peer-input' && typeof n.props.onFocus === 'function',
    )[0]!;
    expect(input.props.placeholderTextColor).toBe(recipes.placeholderColor(t));
    expect(styleOf(hosts(tree, 'new-peer-input')[0]!)).toMatchObject(recipes.searchInput(t));
    await ReactTestRenderer.act(async () => {
      input.props.onFocus();
    });
    expect(styleOf(field())).toMatchObject({ ...recipes.searchField(t), ...recipes.fieldFocused(t) });
    expect(styleOf(hosts(tree, 'start-chat-field-hint')[0]!)).toMatchObject({
      ...t.type.secondary,
      color: t.color.inkMuted,
    });
    await unmount(tree);
  });

  test('Clear reaches the 44-point target above and below the shorter search field', async () => {
    const tree = await render();
    await type(tree, 'mira@x.com');
    const clear = control(tree, 'new-peer-clear');
    const slop = clear.props.hitSlop as { top: number; bottom: number };
    expect(t.layout.searchHeight + slop.top + slop.bottom).toBeGreaterThanOrEqual(t.layout.touchTarget);
    await unmount(tree);
  });

  test.each(['light', 'dark'] as const)('in %s, each action is an action row: a pale accent disc with its glyph, the label emphasised in pine, hairlines from the label’s edge between rows', async mode => {
    const tokens = themeTokens(mode);
    const tree = await render({}, mode);
    for (const [id, glyph] of [
      ['scan-qr-camera', 'scan-outline'],
      ['scan-qr-photo', 'image-outline'],
      ['show-self-id', 'qr-code-outline'],
    ] as const) {
      const row = hosts(tree, id)[0]!;
      expect([id, styleOf(row).minHeight]).toEqual([id, tokens.layout.rowHeight]);
      expect(styleOf(row).paddingLeft).toBe(recipes.groupedRow(tokens).paddingLeft);
      const icon = row.findAllByType(Icon)[0]!;
      expect(icon.props).toMatchObject({ name: glyph, size: tokens.layout.icon.action, color: tokens.color.onAccentTint });
      const disc = icon.parent!;
      expect(styleOf(disc)).toMatchObject({
        width: tokens.layout.actionDisc,
        height: tokens.layout.actionDisc,
        borderRadius: tokens.radius.circle,
        backgroundColor: tokens.color.accentTint,
      });
      const label = row.findAllByType(Text)[0]!;
      expect(styleOf(label)).toMatchObject({ ...tokens.type.bodyStrong, color: tokens.color.pine });
    }
    // The first row of the list has no hairline above it; every later row
    // draws one on its text side, so it starts at the label's left edge.
    expect(styleOf(hosts(tree, 'scan-qr-camera-text')[0]!)).toMatchObject(
      recipes.groupedRowBody(tokens, true),
    );
    for (const id of ['scan-qr-photo-text', 'show-self-id-text']) {
      expect(styleOf(hosts(tree, id)[0]!)).toMatchObject({
        ...recipes.groupedRowBody(tokens, false),
        borderTopColor: tokens.color.lineSoft,
      });
    }
    expect(styleOf(words(tree, 'So someone can add you'))).toMatchObject({
      ...tokens.type.secondary,
      color: tokens.color.inkMuted,
    });
    await unmount(tree);
  });

  test('the people sit under a group heading as person rows: their circle, the name in body, hairlines from the name’s edge', async () => {
    seedPeople('real', [
      { peerId: '01BX5ZZKBKACTAV9WEVGEMMVR1', displayName: 'Ada' },
      { peerId: '01BX5ZZKBKACTAV9WEVGEMMVR2', displayName: 'Ben' },
    ]);
    const tree = await render();
    expect(styleOf(hosts(tree, 'start-chat-people-heading')[0]!)).toMatchObject({
      ...t.type.sectionTitle,
      color: t.color.inkMuted,
      marginHorizontal: 0,
    });
    const rows = hosts(tree, 'start-chat-person');
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(styleOf(row).minHeight).toBe(t.layout.rowHeight);
      expect(styleOf(row).paddingLeft).toBe(recipes.groupedRow(t).paddingLeft);
      expect(row.findAllByType(Avatar)[0]!.props.size).toBe(t.layout.avatar.person);
      expect(styleOf(row.findAllByType(Text).find(n => /Ada|Ben/.test(String(n.props.children)))!))
        .toMatchObject({ ...t.type.body, color: t.color.inkStrong });
    }
    const sides = hosts(tree, 'start-chat-person-text').map(n => styleOf(n).borderTopWidth);
    expect(sides).toEqual([0, t.hairline]);
    await unmount(tree);
  });
});
