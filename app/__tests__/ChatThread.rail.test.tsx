/**
 * An open reaction rail is never left hidden behind the keyboard.
 *
 * The expanded cell and the list viewport supply the layouts for the
 * scroll that reveals the actions. Focusing the composer dismisses
 * message actions, including when the field already has focus.
 */

import React from 'react';
import { AccessibilityInfo, FlatList, StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';
import { ThemeProvider, themeTokens, type Theme } from '../src/theme';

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

const systemReduceMotion = AccessibilityInfo.isReduceMotionEnabled;
const T0 = new Date('2026-09-02T12:00:00').getTime();

const TEXT_IN = {
  msgId: '01TEXTIN',
  peerId: 'peer-1',
  direction: 'in',
  body: 'see the garden',
  ts: T0,
  status: 'received',
};

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    if (String(sql).includes('FROM messages')) {
      return { rows: [{ ...TEXT_IN, msgId: 'older', ts: T0 - 1000 }, TEXT_IN] };
    }
    return base(sql, params);
  });
});

afterEach(async () => {
  AccessibilityInfo.isReduceMotionEnabled = systemReduceMotion;
  jest.restoreAllMocks();
  jest.useRealTimers();
  await db.close();
});

async function renderThread(mode: Theme['scheme'] = 'light'): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode}>
        <ChatThreadScreen
          peerId="peer-1"
          onBack={jest.fn()}
          onOpenPeerProfile={jest.fn()}
          onOpenPhoto={jest.fn()}
        />
      </ThemeProvider>,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

const railOpen = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root.findAllByProps({ testID: 'react-❤️' }).length > 0;

test('focusing the composer closes an open rail', async () => {
  const tree = await renderThread();
  const bubble = tree.root
    .findAllByProps({ testID: 'msg-01TEXTIN' })
    .find(n => n.props.onLongPress);
  await ReactTestRenderer.act(async () => {
    bubble!.props.onLongPress();
  });
  expect(railOpen(tree)).toBe(true);

  const input = tree.root
    .findAllByProps({ testID: 'composer-input' })
    .find(n => n.props.onFocus);
  await ReactTestRenderer.act(async () => {
    input!.props.onFocus();
  });
  expect(railOpen(tree)).toBe(false);

  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
});

test('pressing into an already-focused composer closes it too', async () => {
  // Pressing into a focused field fires no onFocus, so the press-in path
  // must close the rail on the same terms.
  const tree = await renderThread();
  const bubble = tree.root
    .findAllByProps({ testID: 'msg-01TEXTIN' })
    .find(n => n.props.onLongPress);
  await ReactTestRenderer.act(async () => {
    bubble!.props.onLongPress();
  });
  expect(railOpen(tree)).toBe(true);

  const input = tree.root
    .findAllByProps({ testID: 'composer-input' })
    .find(n => n.props.onPressIn);
  await ReactTestRenderer.act(async () => {
    input!.props.onPressIn();
  });
  expect(railOpen(tree)).toBe(false);

  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
});

test('the reaction choices and message actions take their geometry from the same rail', async () => {
  const tree = await renderThread();
  const t = themeTokens();
  const bubble = tree.root.findAllByProps({ testID: 'msg-01TEXTIN' }).find(n => n.props.onLongPress)!;
  await ReactTestRenderer.act(() => bubble.props.onLongPress());
  const rail = tree.root.findByProps({ testID: 'message-reaction-rail-01TEXTIN' });
  const actions = tree.root.findByProps({ testID: 'message-action-strip-01TEXTIN' });
  expect(StyleSheet.flatten(rail.props.style)).toMatchObject({
    width: t.layout.railWidth, minHeight: t.layout.railHeight, maxWidth: '100%',
    backgroundColor: t.color.paperLayer, borderTopLeftRadius: t.radius.drawer,
  });
  expect(StyleSheet.flatten(actions.props.style)).toMatchObject({
    width: t.layout.railWidth, minHeight: t.layout.touchTarget, maxWidth: '100%',
    borderBottomLeftRadius: t.radius.drawer,
  });
  const heart = rail.findAllByProps({ testID: 'react-❤️' }).find(n => typeof n.props.style === 'function')!;
  expect(StyleSheet.flatten(heart.props.style({ pressed: false }))).toMatchObject({
    width: t.layout.touchTarget, minHeight: t.layout.touchTarget,
  });
  expect(StyleSheet.flatten(heart.findByType(Text).props.style)).toMatchObject(t.type.emojiChoice);
  const copy = actions.findAllByProps({ testID: 'copy-01TEXTIN' }).find(n => n.props.style)!;
  expect(StyleSheet.flatten(copy.props.style)).toMatchObject({
    minWidth: t.layout.touchTarget, minHeight: t.layout.touchTarget,
  });
  const label = copy.findByType(Text);
  expect(label.props.maxFontSizeMultiplier).toBe(1.6);
  expect(StyleSheet.flatten(label.props.style)).toMatchObject(t.type.buttonCompact);
  await ReactTestRenderer.act(() => tree.unmount());
});


const layout = (height: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width: 320, height } } });
const nextFrame = () => ReactTestRenderer.act(() => jest.advanceTimersByTime(20));

test.each([
  ['light', false],
  ['dark', true],
] as const)('in %s, the last action is revealed after layout and after the viewport shrinks', async (mode, reduced) => {
  jest.useFakeTimers();
  const toIndex = jest.spyOn(FlatList.prototype, 'scrollToIndex').mockImplementation(() => {});
  const toEnd = jest.spyOn(FlatList.prototype, 'scrollToEnd').mockImplementation(() => {});
  AccessibilityInfo.isReduceMotionEnabled = jest.fn(async () => reduced);
  const tree = await renderThread(mode);
  const list = tree.root.findByType(FlatList);
  await ReactTestRenderer.act(() => list.props.onLayout(layout(600)));

  const bubble = tree.root.findByProps({ testID: 'msg-01TEXTIN' });
  await ReactTestRenderer.act(() => bubble.props.onLongPress());
  await ReactTestRenderer.act(() => list.props.onLayout(layout(400)));
  await nextFrame();
  expect(toIndex).not.toHaveBeenCalled();
  expect(tree.root.findByProps({ testID: 'message-action-strip-01TEXTIN' })).toBeDefined();

  const cell = tree.root.findByProps({ testID: 'thread-action-cell-01TEXTIN' });
  await ReactTestRenderer.act(() => cell.props.onLayout(layout(220)));
  await nextFrame();
  const landing = { index: list.props.data.length - 1, viewPosition: 1, animated: !reduced };
  expect(toIndex).toHaveBeenCalledTimes(1);
  expect(toIndex).toHaveBeenLastCalledWith(landing);

  toEnd.mockClear();
  await ReactTestRenderer.act(() => list.props.onLayout(layout(250)));
  await nextFrame();
  expect(toIndex).toHaveBeenCalledTimes(2);
  expect(toIndex).toHaveBeenLastCalledWith(landing);
  expect(toEnd).not.toHaveBeenCalled();
  expect(railOpen(tree)).toBe(true);
  await ReactTestRenderer.act(() => tree.unmount());
});

test('a layout cannot scroll back to actions dismissed before the frame', async () => {
  jest.useFakeTimers();
  const toIndex = jest.spyOn(FlatList.prototype, 'scrollToIndex').mockImplementation(() => {});
  const tree = await renderThread();
  const bubble = tree.root.findByProps({ testID: 'msg-01TEXTIN' });
  await ReactTestRenderer.act(() => bubble.props.onLongPress());
  const cell = tree.root.findByProps({ testID: 'thread-action-cell-01TEXTIN' });
  await ReactTestRenderer.act(() => cell.props.onLayout(layout(220)));

  const input = tree.root.findByProps({ testID: 'composer-input' });
  await ReactTestRenderer.act(() => input.props.onFocus());
  await nextFrame();
  expect(railOpen(tree)).toBe(false);
  expect(toIndex).not.toHaveBeenCalled();
  await ReactTestRenderer.act(() => tree.unmount());
});
