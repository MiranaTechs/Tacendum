/**
 * What the conversation draws at its foot and inside its bubbles, read from
 * the theme's tables in both modes and both colour themes.
 *
 * The rules pinned here:
 *  - the conversation backdrop continues beneath the floating composer
 *    and home indicator. Photo review paints its own opaque tray instead.
 *    Neither background intercepts touches or reaches screen readers.
 *    Both end at the keyboard when it is docked.
 *  - the quoted line inside a reply, sent or received, is one line at the
 *    compact size cut at its end, never shrunk to fit the whole message on
 *    that line; the name over it keeps its own fit, and the reply chip over
 *    the composer is not shrunk either.
 *  - a voice message draws its play control beside the progress line and,
 *    under it, the duration and the label on one line; the column holding
 *    them takes the width of what it holds, so every layout pass measures it
 *    at one width and its height is the height the row makes room for. The
 *    label may wrap at the largest text sizes, its type never scaled down;
 *    the time and ticks stand on their own line under it, at the bubble's
 *    trailing edge.
 *  - a photo, sent or received, alone or in a run, takes its bubble's
 *    corners, and so does what stands in for it while it loads or after it
 *    failed, so no fill of the bubble shows beside it; the bubble keeps its
 *    fill, the time keeps its plate on the photo and its place under the
 *    stand-in.
 */

import React from 'react';
import { Image, StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as db from '../src/db';
import * as media from '../src/media';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';
import { ThemeProvider, themeTokens, type Look } from '../src/theme';

// The live module object, so the spy lands on the binding the keyboard
// mechanism calls.
const RN: typeof import('react-native') = require('react-native');

const { act } = ReactTestRenderer;
const { __sqlite: sqlite } = jest.requireMock('@op-engineering/op-sqlite');
const PEER = 'peer-drawn';
const TIME = new Date('2025-08-08T12:34:00').getTime();
/** The home indicator's inset on a phone that has one. */
const HOME_INDICATOR = 34;

type Row = {
  msgId: string;
  direction: 'in' | 'out';
  status: string;
  body: string;
  ts?: number;
  /** Where a voice note's or a photo's bytes stand; ready when not given. */
  attachment?: 'ready' | 'pending' | 'failed';
};

const palettes = [
  ['light', 'blue'],
  ['dark', 'blue'],
  ['light', 'green'],
  ['dark', 'green'],
] as const;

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
  jest.restoreAllMocks();
  await db.close();
});

async function render(
  rows: Row[],
  {
    mode = 'light',
    look = 'blue',
    bottom = HOME_INDICATOR,
  }: { mode?: 'light' | 'dark'; look?: Look; bottom?: number } = {},
) {
  const { execute } = sqlite.instances.get('tacendum.sqlite');
  const base = execute.getMockImplementation();
  execute.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (sql.includes('FROM messages') && sql.includes('ORDER BY ts, msgId')) {
      return {
        rows: rows.map(({ attachment: _bytes, ...row }) => ({ peerId: PEER, ts: TIME, ...row })),
      };
    }
    if (sql.includes('FROM attachments')) {
      // Every voice note and photo has its bytes on this device.
      return {
        rows: rows
          .filter(row => /"tcm":"(voice|image)"/.test(row.body))
          .map(({ msgId, direction, attachment = 'ready' }) => ({
            msgId,
            direction,
            state: attachment,
            dataB64: 'eA==',
          })),
      };
    }
    return base(sql, params);
  });
  const metrics = {
    frame: { x: 0, y: 0, width: 390, height: 844 },
    insets: { top: 47, left: 0, right: 0, bottom },
  };
  await act(async () => {
    tree = ReactTestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <ThemeProvider mode={mode} look={look}>
          <ChatThreadScreen
            peerId={PEER}
            onBack={jest.fn()}
            onOpenPeerProfile={jest.fn()}
            onOpenPhoto={jest.fn()}
          />
        </ThemeProvider>
      </SafeAreaProvider>,
    );
  });
  await act(async () => {});
}

function hosts(root: ReactTestRenderer.ReactTestInstance, testID: string) {
  return root.findAll(n => n.props.testID === testID && typeof n.type === 'string');
}

function byId(root: ReactTestRenderer.ReactTestInstance, testID: string) {
  return hosts(root, testID)[0]!;
}

function press(testID: string) {
  const node = tree!.root.findAll(n => n.props.testID === testID && n.props.onPress)[0];
  if (!node) throw new Error(`no pressable ${testID}`);
  return act(async () => {
    node.props.onPress();
  });
}

/** Every registered handler for the event, invoked. */
function emitKeyboard(event: string, payload: unknown) {
  const calls = (RN.Keyboard.addListener as unknown as jest.Mock).mock.calls;
  for (const [name, handler] of calls) {
    if (name === event) act(() => handler(payload));
  }
}

const HELLO: Row = { msgId: 'hello', direction: 'in', status: 'received', body: 'Hello' };

describe.each(palettes)('in %s %s, the foot of the conversation', (mode, look) => {
  const t = themeTokens(mode, look);

  function expectTrayGround(trayId: string) {
    const tray = byId(tree!.root, trayId);
    const strips = hosts(tree!.root, 'tray-inset-ground');
    expect(strips).toHaveLength(1);
    const strip = strips[0]!;
    // Drawn by the tray itself, so it is as wide as the tray: the
    // conversation's pane in a wide window, never the list beside it.
    expect(tray.findAll(n => n === strip)).toHaveLength(1);
    const ground = StyleSheet.flatten(tray.props.style).backgroundColor;
    expect(ground).toBe(t.color.chatBackground);
    expect(StyleSheet.flatten(strip.props.style)).toEqual({
      position: 'absolute',
      left: t.space.s0,
      right: t.space.s0,
      bottom: -HOME_INDICATOR,
      height: HOME_INDICATOR,
      backgroundColor: ground,
    });
    // A drawing only: no touches, nothing for a screen reader.
    expect(strip.props.pointerEvents).toBe('none');
    expect(strip.props.accessibilityElementsHidden).toBe(true);
    expect(strip.props.importantForAccessibility).toBe('no-hide-descendants');
  }

  test('the backdrop continues behind the composer and home indicator', async () => {
    await render([HELLO], { mode, look });
    const timeline = byId(tree!.root, 'thread-timeline');
    const backdrop = byId(timeline, 'thread-backdrop');
    expect(StyleSheet.flatten(backdrop.props.style)).toMatchObject({
      position: 'absolute', top: 0, left: 0, right: 0,
      bottom: -HOME_INDICATOR, backgroundColor: t.color.chatBackground,
    });
    expect(backdrop.props.pointerEvents).toBe('none');
    expect(backdrop.props.accessibilityElementsHidden).toBe(true);
    expect(backdrop.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(StyleSheet.flatten(byId(timeline, 'composer-tray').props.style).backgroundColor).toBe('transparent');
    expect(hosts(timeline, 'tray-inset-ground')).toHaveLength(0);
  });

  test('the photo review in the composer’s place paints the same strip', async () => {
    jest
      .spyOn(media, 'pickImage')
      .mockResolvedValue({ base64: 'A'.repeat(64), width: 1200, height: 900 });
    await render([HELLO], { mode, look });
    await press('composer-attach');
    await press('attach-library');
    await act(async () => {});
    expect(hosts(tree!.root, 'composer-tray')).toHaveLength(0);
    expectTrayGround('photo-review');
  });
});

describe('the backdrop extension below the composer', () => {
  const bottom = () => StyleSheet.flatten(byId(tree!.root, 'thread-backdrop').props.style).bottom;

  test('is not drawn on a screen with no bottom inset', async () => {
    await render([HELLO], { bottom: 0 });
    expect(hosts(tree!.root, 'composer-tray')).toHaveLength(1);
    expect(bottom()).toBe(0);
  });

  test('is not drawn while a keyboard is docked over the conversation, and returns when it hides', async () => {
    jest.spyOn(RN.Keyboard, 'addListener');
    await render([HELLO]);
    expect(bottom()).toBe(-HOME_INDICATOR);
    const { width, height } = RN.Dimensions.get('window');
    const cover = height / 2;
    emitKeyboard('keyboardWillChangeFrame', {
      endCoordinates: { screenX: 0, screenY: height - cover, width, height: cover },
    });
    expect(bottom()).toBe(0);
    emitKeyboard('keyboardWillHide', undefined);
    expect(bottom()).toBe(-HOME_INDICATOR);
  });
});

const LONG =
  'Honestly the last stretch was the hardest part of the whole trip. The path turns to loose stones for about a kilometre and there is nothing to hold on to.';
const REPLIES: Row[] = [
  { msgId: 'theirs', direction: 'in', status: 'received', body: LONG, ts: TIME },
  { msgId: 'mine', direction: 'out', status: 'sent', body: LONG, ts: TIME + 1 },
  {
    msgId: 'replyout',
    direction: 'out',
    status: 'sent',
    body: JSON.stringify({ tcm: 'reply', ref: 'theirs', ofs: false, text: 'Save me a seat' }),
    ts: TIME + 2,
  },
  {
    msgId: 'replyin',
    direction: 'in',
    status: 'received',
    body: JSON.stringify({ tcm: 'reply', ref: 'mine', ofs: false, text: 'Will do' }),
    ts: TIME + 3,
  },
];

describe.each(palettes)('in %s %s, a reply', (mode, look) => {
  const t = themeTokens(mode, look);

  test.each([
    ['sent', 'replyout', true],
    ['received', 'replyin', false],
  ] as const)('that was %s keeps its quoted line readable: one compact line cut at its end', async (_kind, msgId, out) => {
    await render(REPLIES, { mode, look });
    const quote = byId(tree!.root, `quote-${msgId}`);
    const quoteStyle = StyleSheet.flatten(quote.props.style);
    expect(quoteStyle.borderStartWidth).toBeGreaterThan(0);
    expect(quoteStyle.borderStartColor).toBe(out ? t.color.onBubbleOutTick : t.color.pine);
    expect(quoteStyle.backgroundColor).toBeUndefined();
    const author = quote.findAllByType(Text).find(n => n.props.testID === `quote-author-${msgId}`)!;
    const lines = quote.findAllByType(Text).filter(n => n !== author);
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line.props.children).toBe(LONG);
    // One line, cut with an ellipsis at its end: never scaled down until the
    // whole message fits on it.
    expect(line.props.numberOfLines).toBe(1);
    expect(line.props.ellipsizeMode ?? 'tail').toBe('tail');
    expect(line.props.adjustsFontSizeToFit).toBeFalsy();
    expect(line.props.minimumFontScale).toBeUndefined();
    expect(StyleSheet.flatten(line.props.style)).toMatchObject({
      ...t.type.compactBody,
      color: out ? t.color.onBubbleOutMuted : t.color.inkMuted,
    });
    // The name over it stays one line that fits its width.
    expect(author.props.numberOfLines).toBe(1);
    expect(author.props.adjustsFontSizeToFit).toBe(true);
    expect(StyleSheet.flatten(author.props.style)).toMatchObject({
      ...t.type.compactStrong,
      color: out ? t.color.onBubbleOut : t.color.pine,
    });
  });

  test('being written shows the quoted message in the chip over the composer without shrinking it', async () => {
    await render(REPLIES, { mode, look });
    const bubble = tree!.root.findAll(n => n.props.testID === 'msg-theirs' && n.props.onLongPress)[0]!;
    await act(async () => {
      bubble.props.onLongPress();
    });
    await press('reply-theirs');
    const chip = byId(tree!.root, 'composer-chip');
    const texts = chip.findAllByType(Text);
    expect(texts.map(n => n.props.children)).toContain(LONG);
    for (const text of texts) {
      expect(text.props.adjustsFontSizeToFit).toBeFalsy();
      expect(text.props.minimumFontScale).toBeUndefined();
    }
  });
});

/** The nearest host view above a node. */
function hostParent(node: ReactTestRenderer.ReactTestInstance) {
  let parent = node.parent;
  while (parent && typeof parent.type !== 'string') parent = parent.parent;
  return parent!;
}

const VOICES: Row[] = [
  {
    msgId: 'voiceout',
    direction: 'out',
    status: 'read',
    body: JSON.stringify({ tcm: 'voice', att: 'blob-1', key: 'a2V5', dur: 4 }),
  },
  {
    msgId: 'voicein',
    direction: 'in',
    status: 'received',
    body: JSON.stringify({ tcm: 'voice', att: 'blob-2', key: 'a2V5', dur: 95 }),
    ts: TIME + 1,
  },
];

describe.each(palettes)('in %s %s, a voice message', (mode, look) => {
  const t = themeTokens(mode, look);

  test.each([
    ['sent', 'voiceout', 'out', '0:04'],
    ['received', 'voicein', 'in', '1:35'],
  ] as const)('%s keeps its play control, duration, label, time and ticks apart', async (_kind, msgId, direction, duration) => {
    await render(VOICES, { mode, look });
    const out = direction === 'out';
    const bubble = byId(tree!.root, `msg-${msgId}`);
    const control = byId(bubble, `voice-${msgId}-${direction}`);
    expect(StyleSheet.flatten(control.props.style)).toMatchObject({
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: t.layout.touchTarget,
    });

    // The duration and the label share one line, in that order.
    const texts = control.findAllByType(Text);
    const time = texts.find(n => n.props.children === duration)!;
    const label = texts.find(n => n.props.children === 'Voice message')!;
    const row = hostParent(label);
    expect(hostParent(time)).toBe(row);
    expect(StyleSheet.flatten(row.props.style)).toMatchObject({
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: t.space.s4,
    });
    expect(StyleSheet.flatten(time.props.style)).toMatchObject({
      ...t.type.compactStrong,
      color: out ? t.color.bubbleOutText : t.color.bubbleInText,
    });
    // The label wraps within the width left to it when it must: its type is
    // never scaled down and its words are never cut.
    expect(StyleSheet.flatten(label.props.style)).toMatchObject({
      ...t.type.secondary,
      flexShrink: 1,
      color: out ? t.color.onBubbleOutMuted : t.color.inkMuted,
    });
    expect(label.props.numberOfLines).toBeUndefined();
    expect(label.props.adjustsFontSizeToFit).toBeFalsy();

    // The column of progress line and that row sits beside the play
    // control and takes the width of what it holds: no zero basis and no
    // growth, which made one layout pass measure it wider than the next laid
    // it out, so the row stood shorter than the lines it holds.
    const column = hostParent(row);
    expect(hostParent(column)).toBe(control);
    const columnStyle = StyleSheet.flatten(column.props.style);
    expect(columnStyle.flex).toBeUndefined();
    expect(columnStyle.flexGrow).toBeUndefined();
    expect(columnStyle.flexBasis).toBeUndefined();
    expect(columnStyle.flexShrink).toBe(1);
    expect(columnStyle.gap).toBe(t.space.s2);

    // The time and ticks: their own line under the control, at the bubble's
    // trailing edge, in the flow of the bubble rather than over it.
    const meta = byId(bubble, `message-meta-${msgId}`);
    expect(control.findAll(n => n === meta)).toHaveLength(0);
    const children = bubble.findAll(n => n === control || n === meta);
    expect(children).toEqual([control, meta]);
    const metaStyle = StyleSheet.flatten(meta.props.style);
    expect(metaStyle.position).toBeUndefined();
    expect(metaStyle.alignSelf).toBe('flex-end');
  });
});

const photoBody = (w: number, h: number) =>
  JSON.stringify({ tcm: 'image', att: 'attachment', key: 'local-test-key', w, h });
const PHOTOS: Row[] = [
  // A run of two sent photos: the corners where they meet are the tight ones.
  { msgId: 'first', direction: 'out', status: 'read', body: photoBody(160, 120) },
  // Taller than the bubble lets a photo stand: drawn through a clipping frame.
  { msgId: 'tall', direction: 'out', status: 'read', body: photoBody(160, 2000), ts: TIME + 1 },
  { msgId: 'theirs', direction: 'in', status: 'received', body: photoBody(160, 120), ts: TIME + 2 },
];

/** A view's four corners, as its flattened style draws them. */
function cornersOf(style: unknown) {
  const flat = StyleSheet.flatten(style as never) as Record<string, unknown>;
  return {
    borderTopLeftRadius: flat.borderTopLeftRadius,
    borderTopRightRadius: flat.borderTopRightRadius,
    borderBottomLeftRadius: flat.borderBottomLeftRadius,
    borderBottomRightRadius: flat.borderBottomRightRadius,
  };
}

describe.each(palettes)('in %s %s, a photo', (mode, look) => {
  const t = themeTokens(mode, look);
  const { bubble: round, tail } = t.radius;

  test.each([
    // Sent, first of a run: its corner facing the next photo is the tight one.
    ['first', 'out', { borderTopLeftRadius: round, borderBottomLeftRadius: round, borderTopRightRadius: round, borderBottomRightRadius: tail }],
    // Sent, last of the run: the corner facing the photo above it is tight.
    ['tall', 'out', { borderTopLeftRadius: round, borderBottomLeftRadius: round, borderTopRightRadius: tail, borderBottomRightRadius: round }],
    // Received, alone.
    ['theirs', 'in', { borderTopLeftRadius: round, borderBottomLeftRadius: round, borderTopRightRadius: round, borderBottomRightRadius: round }],
  ] as const)('%s takes its bubble’s corners, so no fill of the bubble shows beside it', async (msgId, direction, expected) => {
    await render(PHOTOS, { mode, look });
    const bubble = byId(tree!.root, `msg-${msgId}`);
    expect(cornersOf(bubble.props.style)).toEqual(expected);
    // The bubble keeps its fill: what changes is the photo's shape.
    expect(StyleSheet.flatten(bubble.props.style).backgroundColor).toBe(
      direction === 'out' ? t.color.bubbleOut : t.color.bubbleIn,
    );
    const image = bubble.findByType(Image);
    if (msgId === 'tall') {
      // The clipping frame carries the corners; the photo inside it is
      // anchored at the top and taller than the frame.
      const frame = hostParent(image);
      expect(StyleSheet.flatten(frame.props.style).overflow).toBe('hidden');
      expect(cornersOf(frame.props.style)).toEqual(expected);
    } else {
      expect(cornersOf(image.props.style)).toEqual(expected);
    }
    // The time keeps its plate on the photo.
    expect(StyleSheet.flatten(byId(bubble, `message-meta-${msgId}`).props.style)).toMatchObject({
      position: 'absolute',
      end: t.space.s3,
      bottom: t.space.s3,
      backgroundColor: t.color.mediaHud,
    });
  });

  test.each(['pending', 'failed'] as const)('that is %s stands in with its bubble’s corners and keeps the time under it', async attachment => {
    await render(
      [{ msgId: 'first', direction: 'out', status: 'sent', body: photoBody(160, 120), attachment }],
      { mode, look },
    );
    const bubble = byId(tree!.root, 'msg-first');
    const meta = byId(bubble, 'message-meta-first');
    const standIn = hostParent(meta).findAll(
      n => typeof n.type === 'string' && StyleSheet.flatten(n.props.style)?.backgroundColor === t.color.paperSheet,
    )[0]!;
    expect(cornersOf(standIn.props.style)).toEqual(cornersOf(bubble.props.style));
    expect(StyleSheet.flatten(meta.props.style).position).toBeUndefined();
  });
});
