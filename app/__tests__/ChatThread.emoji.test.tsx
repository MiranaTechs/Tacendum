/** Emoji-only messages keep their display size and the same bubble and
 * delivery treatments as messages with words. */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { StyleSheet, Text } from 'react-native';
import * as db from '../src/db';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';
import { TickGlyph } from '../src/ui/TickGlyph';
import { themeTokens } from '../src/theme';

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

const T0 = new Date('2026-09-02T12:00:00').getTime();

type Row = Record<string, unknown>;
const row = (r: Row): Row => ({
  peerId: 'peer-1',
  direction: 'in',
  status: 'received',
  editedAt: null,
  deletedAt: null,
  ...r,
});

const ONE = row({ msgId: '01ONE', body: '👍', ts: T0 });
const THREE = row({ msgId: '01THREE', body: '😂🔥❤️', ts: T0 + 1 });
const FLAG = row({ msgId: '01FLAG', body: '🇪🇹', ts: T0 + 2 });
const TONED = row({ msgId: '01TONED', body: '👋🏽 👨‍👩‍👧', ts: T0 + 3 });
const MINE = row({
  msgId: '01MINE',
  direction: 'out',
  status: 'delivered',
  body: '🙏',
  ts: T0 + 4,
});
const MINE_EDITED = row({
  msgId: '01MINEEDIT',
  direction: 'out',
  status: 'read',
  body: '🎉',
  ts: T0 + 4.5,
  editedAt: T0 + 5,
});
const MINE_WORDS = row({
  msgId: '01MINEWORDS',
  direction: 'out',
  status: 'sent',
  body: 'on my way',
  ts: T0 + 4.75,
  editedAt: T0 + 5,
});
const WORDS = row({ msgId: '01WORDS', body: 'hi 👍', ts: T0 + 5 });
const FOUR = row({ msgId: '01FOUR', body: '👍👍👍👍', ts: T0 + 6 });
const PLAIN = row({ msgId: '01PLAIN', body: 'see you', ts: T0 + 7 });

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    if (String(sql).includes('FROM messages')) {
      return {
        rows: [
          ONE,
          THREE,
          FLAG,
          TONED,
          MINE,
          MINE_EDITED,
          MINE_WORDS,
          WORDS,
          FOUR,
          PLAIN,
        ],
      };
    }
    return base(sql, params);
  });
});

afterEach(async () => {
  await db.close();
});

async function renderThread(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ChatThreadScreen
        peerId="peer-1"
        onBack={jest.fn()}
        onOpenPeerProfile={jest.fn()}
        onOpenPhoto={jest.fn()}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

/** The bubble host view and the Text carrying the message's words. */
function bubble(tree: ReactTestRenderer.ReactTestRenderer, msgId: string, words: string) {
  const host = tree.root
    .findAll(n => n.props.testID === `msg-${msgId}`)
    .find(n => typeof n.type === 'string')!;
  const text = host
    .findAllByType(Text)
    .find(n => {
      const c = n.props.children;
      return c === words || (Array.isArray(c) && c.join('') === words);
    })!;
  return {
    surface: StyleSheet.flatten(host.props.style),
    type: StyleSheet.flatten(text.props.style),
  };
}

const t = themeTokens();

test('one to three emoji alone: display size on a filled bubble without an edge', async () => {
  const tree = await renderThread();
  for (const [id, words] of [
    ['01ONE', '👍'],
    ['01THREE', '😂🔥❤️'],
    ['01FLAG', '🇪🇹'],
    ['01TONED', '👋🏽 👨‍👩‍👧'],
    ['01MINE', '🙏'],
  ] as const) {
    const b = bubble(tree, id, words);
    expect(b.type.fontSize).toBe(t.type.display.fontSize);
    expect(b.surface.backgroundColor).toBe(id === '01MINE' ? t.color.bubbleOut : t.color.bubbleIn);
    expect(b.surface.borderWidth).toBe(0);
  }
  await ReactTestRenderer.act(() => tree.unmount());
});

test('words beside an emoji, or four emoji, keep the ordinary bubble', async () => {
  const tree = await renderThread();
  for (const [id, words] of [
    ['01WORDS', 'hi 👍'],
    ['01FOUR', '👍👍👍👍'],
    ['01PLAIN', 'see you'],
  ] as const) {
    const b = bubble(tree, id, words);
    expect(b.type.fontSize).toBe(t.type.message.fontSize);
    expect(b.surface.backgroundColor).toBe(t.color.bubbleIn);
  }
  await ReactTestRenderer.act(() => tree.unmount());
});

test('the delivery tick still rides an outbound jumbo row', async () => {
  const tree = await renderThread();
  expect(
    tree.root.findAll(n => n.props.testID === 'status-01MINE-delivered').length,
  ).toBeGreaterThan(0);
  await ReactTestRenderer.act(() => tree.unmount());
});

test('an outbound emoji-only row inks its tick for its filled bubble', async () => {
  const tree = await renderThread();
  const status = tree.root
    .findAll(n => n.props.testID === 'status-01MINE-delivered')
    .find(n => typeof n.type !== 'string')!;
  const tick = status.findByType(TickGlyph);
  expect(tick.props.color).toBe(t.color.onBubbleOutTick);
  expect(tick.props.readColor).toBe(t.color.bubbleOutReadTick);

  // The ordinary pine bubble is untouched: on pine the inks must stay on-pine.
  const plain = tree.root
    .findAll(n => n.props.testID === 'status-01PLAIN-received')
    .find(n => typeof n.type !== 'string');
  expect(plain).toBeUndefined(); // inbound rows draw no tick
  await ReactTestRenderer.act(() => tree.unmount());
});

test('the edited mark on an emoji-only send uses the outgoing secondary ink', async () => {
  const tree = await renderThread();
  const mark = tree.root
    .findAll(n => n.props.testID === 'edited-01MINEEDIT')
    .find(n => typeof n.type === 'string')!;
  expect(StyleSheet.flatten(mark.props.style).color).toBe(t.color.onBubbleOutMuted);
  await ReactTestRenderer.act(() => tree.unmount());
});

test('an ordinary outbound bubble still inks its tick and mark for pine', async () => {
  const tree = await renderThread();
  const status = tree.root
    .findAll(n => n.props.testID === 'status-01MINEWORDS-sent')
    .find(n => typeof n.type !== 'string')!;
  const tick = status.findByType(TickGlyph);
  // Read uses its own ink in the same bubble.
  expect(tick.props.color).toBe(t.color.onBubbleOutTick);
  expect(tick.props.readColor).toBe(t.color.bubbleOutReadTick);
  expect(tick.props.color).not.toBe(tick.props.readColor);
  const mark = tree.root
    .findAll(n => n.props.testID === 'edited-01MINEWORDS')
    .find(n => typeof n.type === 'string')!;
  expect(StyleSheet.flatten(mark.props.style).color).toBe(t.color.onBubbleOutMuted);
  await ReactTestRenderer.act(() => tree.unmount());
});
