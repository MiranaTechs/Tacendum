/**
 * The conversation header at the largest text sizes.
 *
 * The name stays on one line and can shrink to fit, and the line
 * under it (a group's head count, typing, or the safety check) likewise; both
 * stop growing at 1.6x, the ceiling for a header title, so they never grow
 * into the call buttons beside them. A person who has shared no name is the
 * tail of their ID, drawn in the face a name has.
 */
import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';
import { Avatar } from '../src/ui/Avatar';
import { Icon } from '../src/ui/Icon';
import { RoomMark } from '../src/ui/RoomMark';
import { ScreenHeader } from '../src/ui/primitives';
import { ThemeProvider, themeTokens, type Look, type Theme } from '../src/theme';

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

const ulid = (tag: string) => (tag + '0'.repeat(26)).slice(0, 26);
const ROOM = ulid('R00MK7CHN');
const ANA = ulid('ANA');
const ME = ulid('ME1');
const PEER = ulid('PEER1');
/** A person who has shared no name. */
const NOBODY = '01N0B0DYZ3NDEKTSV4RRFFQ69G';
const LONG = 'Alexandria Montgomery-Fitzgerald';

function install(): void {
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown[]) => {
    const s = String(sql);
    if (s.includes('FROM messages')) return { rows: [] };
    if (s.includes('SELECT groupId, ownerId, name FROM groups')) {
      return params?.[0] === ROOM
        ? { rows: [{ groupId: ROOM, ownerId: ANA, name: 'Saturday football and barbecue planning committee' }] }
        : { rows: [] };
    }
    if (s.includes('FROM group_members')) {
      return params?.[0] === ROOM
        ? {
            rows: [
              { memberId: ANA, writerId: ANA, seq: 1, state: 'in' },
              { memberId: ME, writerId: ANA, seq: 1, state: 'in' },
            ],
          }
        : { rows: [] };
    }
    if (s.includes('FROM chats WHERE peerId = ?')) {
      return {
        rows: [{
          peerId: params?.[0],
          displayName: params?.[0] === NOBODY ? null : LONG,
          safetyCheckedAt: 1,
        }],
      };
    }
    if (s.includes('FROM peer_devices WHERE anchorId = ?')) return { rows: [] };
    if (s.includes('FROM chats') && s.includes('ORDER BY')) {
      return { rows: [{ peerId: ANA, displayName: 'Ana', localName: null }] };
    }
    if (s.includes('FROM profile')) {
      return { rows: [{ key: 'userId', value: ME }, { key: 'registrationId', value: '7' }] };
    }
    return base(sql, params);
  });
}

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  install();
  jest.spyOn(messaging, 'getSafetyNumber').mockResolvedValue('0123456789'.repeat(6));
});

afterEach(async () => {
  jest.restoreAllMocks();
  await db.close();
});

async function renderThread(
  peerId: string, mode: Theme['scheme'] = 'light', look: Look = 'blue',
) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode} look={look}>
        <ChatThreadScreen
          peerId={peerId}
          onBack={jest.fn()}
          onOpenPeerProfile={jest.fn()}
          onOpenGroupProfile={jest.fn()}
          onOpenPhoto={jest.fn()}
          onStartCall={jest.fn()}
        />
      </ThemeProvider>,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

/** Every Text in the header's title control, outside its circle, as
 * [text, lines, cap]. */
function headerTexts(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  const control = tree.root.findByProps({ testID: id });
  const inCircle = new Set(
    control.findAllByType(Avatar).flatMap(a => a.findAllByType(Text)),
  );
  return control
    .findAllByType(Text)
    .filter(n => !inCircle.has(n))
    .map(n => [
      React.Children.toArray(n.props.children).join(''),
      n.props.numberOfLines,
      n.props.maxFontSizeMultiplier,
    ]);
}

test("a person's name and the safety line under it each keep one line and stop growing at 1.6x", async () => {
  const tree = await renderThread(PEER);
  expect(headerTexts(tree, 'thread-peer-header')).toEqual([
    [LONG, 1, 1.6],
    ['Safety number checked', 1, 1.6],
  ]);
  ReactTestRenderer.act(() => tree.unmount());
});

test("a group's name and its head count each keep one line and stop growing at 1.6x", async () => {
  const tree = await renderThread(ROOM);
  const texts = headerTexts(tree, 'thread-room-header');
  expect(texts).toHaveLength(2);
  expect(texts[0]).toEqual(['Saturday football and barbecue planning committee', 1, 1.6]);
  expect(String(texts[1]![0])).toMatch(/^Group/);
  expect(texts[1]!.slice(1)).toEqual([1, 1.6]);
  ReactTestRenderer.act(() => tree.unmount());
});

test('a person with no name is drawn in the face a name has, with the same text and the same spoken label', async () => {
  /** The header's name line, its flattened style, and the control's label. */
  const header = async (peerId: string) => {
    const tree = await renderThread(peerId);
    const control = tree.root.findByProps({ testID: 'thread-peer-header' });
    const inCircle = new Set(
      control.findAllByType(Avatar).flatMap(a => a.findAllByType(Text)),
    );
    const line = control.findAllByType(Text).filter(n => !inCircle.has(n))[0]!;
    const shown = {
      text: React.Children.toArray(line.props.children).join(''),
      style: StyleSheet.flatten(line.props.style) as Record<string, unknown>,
      spoken: String(control.props.accessibilityLabel),
    };
    ReactTestRenderer.act(() => tree.unmount());
    return shown;
  };
  const unnamed = await header(NOBODY);
  const named = await header(PEER);

  // The text is the tail of the ID, as before.
  expect(unnamed.text).toBe(`…${NOBODY.slice(-8)}`);
  // The system face, not the monospace one kept for IDs compared character
  // by character, at the size and weight a name has.
  expect(unnamed.style.fontFamily).toBeUndefined();
  expect(unnamed.style.fontSize).toBe(named.style.fontSize);
  expect(unnamed.style.fontWeight).toBe(named.style.fontWeight);
  // What is spoken does not change.
  expect(unnamed.spoken).toBe('Open their profile, Safety number checked');
  expect(named.spoken).toBe(`Open ${LONG}’s profile, Safety number checked`);
});

test.each([
  [PEER, 'thread-peer-header', 'Safety number checked'],
  [ROOM, 'thread-room-header', 'Group'],
])('the header keeps its name and status beside the circle at %s', async (id, testID, status) => {
  const t = themeTokens();
  const tree = await renderThread(id);
  const header = tree.root.findByType(ScreenHeader);
  const frame = header.children[0] as ReactTestRenderer.ReactTestInstance;
  expect(StyleSheet.flatten(frame.props.style)).toMatchObject({
    minHeight: t.layout.headerHeight,
  });
  const title = header.findByProps({ testID });
  const circle = id === ROOM ? title.findByType(RoomMark) : title.findByType(Avatar);
  expect(circle.props.size).toBe(t.layout.avatar.header);
  const [name, subtitle] = title.findAllByType(Text).filter(n => !circle.findAllByType(Text).includes(n));
  expect(StyleSheet.flatten(name!.props.style)).toMatchObject(t.type.rowTitle);
  expect(String(subtitle!.props.children)).toContain(status);
  expect(StyleSheet.flatten(subtitle!.props.style)).toMatchObject({
    ...t.type.compactBody,
    color: t.color.inkMuted,
  });
  for (const line of [name!, subtitle!]) {
    expect(line.props).toMatchObject({
      numberOfLines: 1,
      maxFontSizeMultiplier: 1.6,
      adjustsFontSizeToFit: true,
      minimumFontScale: 0.7,
    });
  }
  if (id === PEER) {
    expect(title.findByType(Icon).props).toMatchObject({
      name: 'shield-checkmark-outline',
      size: t.layout.icon.chevron,
      color: t.color.inkMuted,
    });
  }
  ReactTestRenderer.act(() => tree.unmount());
});

const palettes = [['light', 'blue'], ['dark', 'blue'], ['light', 'green'], ['dark', 'green']] as const;

test.each(palettes)('in %s %s, one screen-owned edge follows the header and Find', async (mode, look) => {
  const t = themeTokens(mode, look);
  const tree = await renderThread(PEER, mode, look);
  const get = (id: string) => tree.root.findByProps({ testID: id });
  const assertEdge = (bar: ReactTestRenderer.ReactTestInstance) => {
    const edge = get('thread-header-edge');
    expect(StyleSheet.flatten(edge.props.style)).toMatchObject({ backgroundColor: t.color.barLine, height: t.hairline });
    expect(StyleSheet.flatten(edge.parent?.props.style).backgroundColor).toBe(t.color.paperGround);
    expect(edge.parent?.children.indexOf(edge)).toBe(edge.parent!.children.indexOf(bar) + 1);
    expect(edge.props.pointerEvents).toBe('none');
  };
  assertEdge(tree.root.findByType(ScreenHeader));

  const find = tree.root.findAllByProps({ testID: 'thread-find' }).find(n => n.props.onPress)!;
  await ReactTestRenderer.act(() => find.props.onPress());
  const bar = get('thread-find-bar');
  const replacement = bar.parent!;
  expect(StyleSheet.flatten(bar.props.style).borderBottomWidth).toBeUndefined();
  assertEdge(replacement);
  await ReactTestRenderer.act(() => tree.unmount());
});

test.each(palettes)('in %s %s, the call and find actions keep a full target without squeezing the title', async (mode, look) => {
  const t = themeTokens(mode, look);
  const tree = await renderThread(PEER, mode, look);
  const header = tree.root.findByType(ScreenHeader);
  for (const id of ['thread-find', 'start-call-audio', 'start-call']) {
    const control = header.findAll(node => node.props.testID === id).find(node => node.props.style)!;
    const style = typeof control.props.style === 'function'
      ? control.props.style({ pressed: false }) : control.props.style;
    expect(StyleSheet.flatten(style)).toMatchObject({
      width: t.layout.touchTarget,
      minHeight: t.layout.touchTarget,
    });
    const glyphName = id === 'thread-find' ? 'search-outline' : id === 'start-call' ? 'videocam-outline' : 'call-outline';
    const glyph = header.findAllByType(Icon).find(n => n.props.name === glyphName);
    expect(glyph?.props).toMatchObject({ size: t.layout.icon.header, color: t.color.pine });
  }
  ReactTestRenderer.act(() => tree.unmount());
});
