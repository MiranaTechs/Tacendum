import React from 'react';
import { FlatList, Image, I18nManager, StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';
import { ThemeProvider, themeTokens, type Look, type Theme } from '../src/theme';
import { clockLabel, dayLabel } from '../src/time';
import { Icon } from '../src/ui/Icon';
import { MessageMeta } from '../src/thread/MessageMeta';
import { TickGlyph } from '../src/ui/TickGlyph';

const { act } = ReactTestRenderer;
const { __sqlite: sqlite } = jest.requireMock('@op-engineering/op-sqlite');
const PEER = 'peer-meta';
const TIME = new Date('2025-08-08T12:34:00').getTime();
const blob = { att: 'attachment', key: 'local-test-key' };
const photo = { tcm: 'image', ...blob, w: 160, h: 120 };
const cases = [
  ['one word', 'Here'],
  ['emoji', '👋🏽'],
  ['reply', JSON.stringify({ tcm: 'reply', ref: 'original', ofs: false, text: 'Yes' })],
  ['voice', JSON.stringify({ tcm: 'voice', ...blob, dur: 3 })],
  ['file', JSON.stringify({ tcm: 'file', ...blob, name: 'notes.pdf', size: 512, mime: 'application/pdf' })],
  ['location', JSON.stringify({ tcm: 'loc', lat: 16, lng: -17 })],
  ['photo', JSON.stringify(photo)],
  ['unsupported message', JSON.stringify({ tcm: 'unrecognized' })],
] as const;

type Row = {
  msgId: string;
  direction: 'in' | 'out';
  status: string;
  body: string;
  deletedAt?: number;
  ts?: number;
};

let tree: ReactTestRenderer.ReactTestRenderer | undefined;

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
});

afterEach(async () => {
  await act(() => tree?.unmount());
  tree = undefined;
  await db.close();
});

async function render(
  rows: Row[],
  photoState: 'ready' | 'pending' | 'failed' = 'ready',
  mode: Theme['scheme'] = 'light',
  look: Look = 'blue',
) {
  const { execute } = sqlite.instances.get('tacendum.sqlite');
  const base = execute.getMockImplementation();
  execute.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (sql.includes('FROM messages') && sql.includes('ORDER BY ts, msgId')) {
      return { rows: rows.map(row => ({ peerId: PEER, ts: TIME, ...row })) };
    }
    if (sql.includes('FROM attachments')) {
      return {
        rows: rows.filter(row => row.body === JSON.stringify(photo))
          .map(({ msgId, direction }) => ({ msgId, direction, state: photoState, dataB64: 'eA==' })),
      };
    }
    return base(sql, params);
  });
  await act(async () => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode} look={look}>
        <ChatThreadScreen peerId={PEER} onBack={jest.fn()} onOpenPeerProfile={jest.fn()} onOpenPhoto={jest.fn()} />
      </ThemeProvider>,
    );
  });
}

function byId(root: ReactTestRenderer.ReactTestInstance, testID: string) {
  return root.findAll(n => n.props.testID === testID && typeof n.type === 'string')[0]!;
}

function textById(root: ReactTestRenderer.ReactTestInstance, testID: string) {
  return root.findAllByType(Text).find(n => n.props.testID === testID)!;
}

test.each(cases)('%s has its timestamp inside each bubble and an outgoing delivery mark', async (_kind, body) => {
  await render([
    { msgId: 'theirs', direction: 'in', status: 'received', body },
    { msgId: 'mine', direction: 'out', status: 'delivered', body },
  ]);
  const theirs = byId(tree!.root, 'msg-theirs');
  const mine = byId(tree!.root, 'msg-mine');
  expect(textById(theirs, 'message-time-theirs').props.children).toBe(clockLabel(TIME));
  expect(textById(mine, 'message-time-mine').props.children).toBe(clockLabel(TIME));
  expect(theirs.findAllByType(TickGlyph)).toHaveLength(0);
  expect(byId(mine, 'status-mine-delivered').findByType(TickGlyph).props.status).toBe('delivered');
  if (body === JSON.stringify(photo)) {
    const scrim = byId(mine, 'message-meta-mine');
    expect(StyleSheet.flatten(scrim.props.style)).toMatchObject({
      position: 'absolute',
      backgroundColor: themeTokens().color.mediaHud,
    });
    expect(StyleSheet.flatten(textById(scrim, 'message-time-mine').props.style).color).toBe(themeTokens().color.mediaInk);
  }
});

test.each(['pending', 'failed'] as const)('a %s photo has a regular timestamp rather than covering its placeholder', async photoState => {
  await render([{ msgId: 'photo', direction: 'out', status: 'sent', body: JSON.stringify(photo) }], photoState);
  const bubble = byId(tree!.root, 'msg-photo');
  const meta = byId(bubble, 'message-meta-photo');
  expect(StyleSheet.flatten(meta.props.style).position).not.toBe('absolute');
  expect(textById(meta, 'message-time-photo').props.children).toBe(clockLabel(TIME));
  expect(byId(meta, 'status-photo-sent').findByType(TickGlyph).props.status).toBe('sent');
  if (photoState === 'failed') {
    expect(bubble.findAll(n => n.props.accessibilityRole === 'button' && typeof n.props.onPress === 'function').length).toBeGreaterThan(0);
  }
});

test.each([
  ['pending', 'Sending'],
  ['sent', 'Sent'],
  ['delivered', 'Delivered'],
  ['read', 'Read'],
])('an outgoing %s message puts its mark after the time and still speaks who, what, when and state', async (status, spoken) => {
  await render([{ msgId: 'one', direction: 'out', status, body: 'Hello' }]);
  const bubble = byId(tree!.root, 'msg-one');
  const meta = byId(bubble, 'message-meta-one');
  expect(meta.findAll(n => typeof n.type === 'string' && n.props.testID?.startsWith('message-time-'))[0]).toBeDefined();
  expect(byId(meta, `status-one-${status}`).findByType(TickGlyph).props.status).toBe(status);
  expect(bubble.props.accessibilityLabel).toBe(`You, said: Hello, ${clockLabel(TIME)}, ${spoken}`);
});

test('a failed outgoing bubble keeps its timestamp, failure and retry without a sending mark', async () => {
  await render([{ msgId: 'one', direction: 'out', status: 'error', body: 'Hello' }]);
  const failure = byId(tree!.root, 'error-one');
  const bubble = byId(failure, 'failed-bubble-one');
  expect(textById(bubble, 'message-time-one').props.children).toBe(clockLabel(TIME));
  expect(failure.findAllByType(TickGlyph)).toHaveLength(0);
  expect(failure.findAllByType(Text).map(n => n.props.children)).toEqual(expect.arrayContaining(['Not sent.', 'Try again', 'Remove']));
  expect(typeof byId(failure, 'retry-one').props.onClick).toBe('function');
});

test('a removed message keeps its timestamp within the replacement bubble', async () => {
  await render([{ msgId: 'one', direction: 'out', status: 'sent', body: 'Hello', deletedAt: TIME }]);
  const bubble = byId(tree!.root, 'tombstone-one');
  expect(textById(bubble, 'message-time-one').props.children).toBe(clockLabel(TIME));
});

test.each([
  ['one short word', false, 'Hi', 66, 44, [{ x: 0, width: 12, height: 20 }], true],
  ['a wrapped message with room', false, 'First line\nLast line', 180, 59, [{ x: 0, width: 176, height: 20 }, { x: 0, width: 63, height: 20 }], true],
  ['a full last line', false, 'First line\nLast line', 180, 59, [{ x: 0, width: 173, height: 20 }, { x: 0, width: 140, height: 20 }], false],
  ['right-to-left text and layout', true, 'أهلا', 180, 59, [{ x: 113, width: 67, height: 20 }], true],
  ['right-to-left text against the trailing edge', false, 'أهلا', 180, 59, [{ x: 113, width: 67, height: 20 }], false],
  ['large text with a wide timestamp', false, 'Hello again', 180, 116, [{ x: 0, width: 98, height: 46 }], false],
] as const)('native measurement places %s without covering its text', async (_case, rtl, body, width, metaWidth, lines, inline) => {
  const prior = I18nManager.isRTL;
  I18nManager.isRTL = rtl;
  try {
    await render([{ msgId: 'one', direction: 'out', status: 'sent', body }]);
    await act(() => {
      textById(tree!.root, 'message-words-one').props.onTextLayout({ nativeEvent: { lines } });
      textById(tree!.root, 'message-words-one').props.onLayout({ nativeEvent: { layout: { width } } });
      byId(tree!.root, 'message-meta-one').props.onLayout({ nativeEvent: { layout: { width: metaWidth, height: 16 } } });
    });
    expect(StyleSheet.flatten(byId(tree!.root, 'message-meta-one').props.style).position === 'absolute').toBe(inline);
    expect(textById(tree!.root, 'message-time-one').props.allowFontScaling).not.toBe(false);
  } finally {
    I18nManager.isRTL = prior;
  }
});


const palettes = [['light', 'blue'], ['dark', 'blue'], ['light', 'green'], ['dark', 'green']] as const;

test.each(palettes)('in %s %s, an unreadable message is a warning without rules with local Remove', async (mode, look) => {
  const t = themeTokens(mode, look);
  await render([{ msgId: 'unreadable', direction: 'in', status: 'error', body: 'opaque payload' }], 'ready', mode, look);
  const warning = byId(tree!.root, 'error-unreadable');
  expect(StyleSheet.flatten(warning.props.style).borderTopWidth).toBeUndefined();
  expect(StyleSheet.flatten(warning.props.style).borderBottomWidth).toBeUndefined();
  const line = warning.findByProps({ testID: 'error-unreadable-control' });
  expect(StyleSheet.flatten(line.findByType(Text).props.style)).toMatchObject({ color: t.color.danger, textAlign: 'center' });
  expect(line.props.accessibilityLabel).not.toContain('opaque payload');
  expect(line.props.accessibilityActions).toEqual([{ name: 'remove', label: 'Remove this message' }]);
  expect(tree!.root.findAllByProps({ testID: 'remove-unreadable' })).toHaveLength(0);
  await act(() => line.props.onLongPress());
  expect(tree!.root.findByProps({ testID: 'remove-unreadable' }).props.accessibilityLabel).toBe('Remove this message');
});

test.each(palettes)('in %s %s, date chips keep centered system text and their reading order on the incoming fill', async (mode, look) => {
  const t = themeTokens(mode, look);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12).getTime();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12).getTime();
  await render([
    { msgId: 'older', direction: 'in', status: 'received', body: 'Good to see you' },
    { msgId: 'previous', direction: 'in', status: 'received', body: 'See you tomorrow', ts: yesterday },
    { msgId: 'current', direction: 'in', status: 'received', body: 'Hi again', ts: today },
  ], 'ready', mode, look);
  const chips = tree!.root.findAllByType(Text).filter(n => n.props.testID?.startsWith('thread-date-'));
  expect(chips.map(chip => chip.props.children)).toEqual([dayLabel(TIME), 'Yesterday', 'Today']);
  for (const chip of chips) {
    expect(chip.props.accessibilityRole).toBeUndefined();
    expect(StyleSheet.flatten(chip.props.style)).toMatchObject({
      alignSelf: 'center',
      textAlign: 'center',
      ...t.type.compactStrong,
      color: t.color.bubbleInMeta,
      borderRadius: t.radius.circle,
      backgroundColor: t.color.bubbleIn,
    });
    expect(StyleSheet.flatten(chip.props.style)).not.toHaveProperty('fontFamily');
  }
});

test.each(palettes)('in %s %s, the timeline and tray share a background and the header describes encryption', async (mode, look) => {
  const t = themeTokens(mode, look);
  await render([{ msgId: 'one', direction: 'in', status: 'received', body: 'Hello' }], 'ready', mode, look);
  const timeline = byId(tree!.root, 'thread-timeline');
  expect(StyleSheet.flatten(timeline.props.style)).toMatchObject({ backgroundColor: t.color.chatBackground });
  const list = timeline.findByType(FlatList);
  expect(StyleSheet.flatten(list.props.style)?.backgroundColor).toBeUndefined();
  const header = tree!.root.findByProps({ testID: 'thread-peer-header' });
  const text = textById(header, 'thread-encryption-subtitle');
  expect(text.props.children).toBe('End-to-end encrypted');
  expect(StyleSheet.flatten(text.props.style)).toMatchObject({
    ...t.type.compactBody, color: t.color.inkMuted,
  });
  expect(header.props.accessibilityValue.text).toBe('Messages in this chat are end-to-end encrypted.');
  expect(header.findAllByType(Icon).filter(icon => icon.props.name === 'lock-closed-outline')).toHaveLength(1);
  expect(tree!.root.findAllByProps({ testID: 'thread-encryption-chip' })).toHaveLength(0);
});

test.each(palettes)('in %s %s, a run tightens the facing corners and keeps more space between senders', async (mode, look) => {
  const t = themeTokens(mode, look);
  await render([
    { msgId: 'first', direction: 'out', status: 'sent', body: 'First' },
    { msgId: 'next', direction: 'out', status: 'sent', body: 'Next', ts: TIME + 1 },
    { msgId: 'other', direction: 'in', status: 'received', body: 'Other', ts: TIME + 2 },
  ], 'ready', mode, look);
  const first = byId(tree!.root, 'msg-first');
  const next = byId(tree!.root, 'msg-next');
  const other = byId(tree!.root, 'msg-other');
  expect(StyleSheet.flatten(first.props.style)).toMatchObject({
    borderRadius: t.radius.bubble, borderBottomRightRadius: t.radius.tail,
    borderTopRightRadius: t.radius.bubble, maxWidth: t.layout.bubbleMaxWidth,
  });
  expect(StyleSheet.flatten(next.props.style)).toMatchObject({
    borderTopRightRadius: t.radius.tail, borderBottomRightRadius: t.radius.tail,
  });
  expect(StyleSheet.flatten(other.props.style)).toMatchObject({
    borderTopLeftRadius: t.radius.bubble, borderBottomLeftRadius: t.radius.tail,
  });
  for (const [bubble, gap] of [[next, t.space.s1], [other, t.space.s5]] as const) {
    let parent = bubble.parent;
    while (parent && StyleSheet.flatten(parent.props.style)?.marginTop === undefined) parent = parent.parent;
    expect(StyleSheet.flatten(parent?.props.style)?.marginTop).toBe(gap);
  }
  expect(StyleSheet.flatten(textById(first, 'message-words-first').props.style)).toMatchObject(t.type.message);
  const meta = byId(first, 'message-meta-first');
  expect(StyleSheet.flatten(meta.props.style).alignSelf).toBe('flex-end');
  expect(meta.findAllByType(Text)[0]?.props.testID).toBe('message-time-first');
  expect(StyleSheet.flatten(textById(meta, 'message-time-first').props.style)).toMatchObject(t.type.timeStatus);
});

test('a ready photo takes its bubble’s corners from the table and places its clock on a trailing scrim', async () => {
  const t = themeTokens();
  await render([{ msgId: 'photo', direction: 'out', status: 'read', body: JSON.stringify(photo) }]);
  const bubble = byId(tree!.root, 'msg-photo');
  expect(StyleSheet.flatten(bubble.findByType(Image).props.style)).toMatchObject({
    borderTopLeftRadius: t.radius.bubble, borderTopRightRadius: t.radius.bubble,
    borderBottomLeftRadius: t.radius.bubble, borderBottomRightRadius: t.radius.bubble,
  });
  const meta = byId(bubble, 'message-meta-photo');
  expect(StyleSheet.flatten(meta.props.style)).toMatchObject({
    end: t.space.s3, bottom: t.space.s3, backgroundColor: t.color.mediaHud,
  });
  expect(StyleSheet.flatten(textById(meta, 'message-time-photo').props.style)).toMatchObject(t.type.timeStatus);
});

describe.each(palettes)('delivery marks in %s %s', (mode, look) => {
  test.each(['below', 'inline', 'media'] as const)('use the inks of their %s placement', async placement => {
    const t = themeTokens(mode, look);
    const media = placement === 'media';
    const muted = media ? t.color.mediaInkMuted : t.color.onBubbleOutTick;
    const read = media ? t.color.mediaInk : t.color.bubbleOutReadTick;
    await act(() => {
      tree = ReactTestRenderer.create(
        <>
          {(['pending', 'sent', 'delivered', 'read'] as const).map(status => (
            <MessageMeta key={status} theme={t} msgId={status} clock="9:00" status={status} out placement={placement} />
          ))}
        </>,
      );
    });
    for (const status of ['pending', 'sent', 'delivered', 'read']) {
      const tick = tree!.root.findAllByType(TickGlyph).find(n => n.props.status === status)!;
      expect(tick.findByType(Icon).props).toMatchObject({
        color: status === 'read' ? read : muted,
        size: t.type.compactBody.fontSize,
      });
    }
  });
});

test('the delivery glyph follows the compact text scale', async () => {
  const t = themeTokens();
  const compactBody = { ...t.type.compactBody, fontSize: t.type.body.fontSize };
  await act(() => {
    tree = ReactTestRenderer.create(
      <MessageMeta theme={{ ...t, type: { ...t.type, compactBody } }} msgId="sent" clock="9:00" status="sent" out />,
    );
  });
  expect(tree!.root.findByType(Icon).props.size).toBe(compactBody.fontSize);
});
