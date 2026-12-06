/**
 * A screenshot notice renders as an event in the room — a full-width quiet
 * centered line — never as a speech bubble, and never as raw envelope JSON.
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';
import { ThemeProvider, themeTokens, type Look, type Theme } from '../src/theme';
import { clockLabel } from '../src/time';

interface FakeDb {
  name: string;
  execute: jest.Mock;
  close: jest.Mock;
}
const sqlite = (
  jest.requireMock('@op-engineering/op-sqlite') as {
    __sqlite: {
      instances: Map<string, FakeDb>;
      reset: () => void;
    };
  }
).__sqlite;

// Realistic wall-clock times: grouping and clock labels depend on them.
const T0 = new Date('2026-07-25T12:00:00').getTime();

const TEXT_IN = {
  msgId: '01TEXTIN',
  peerId: 'peer-1',
  direction: 'in',
  body: 'see the garden',
  ts: T0,
  status: 'received',
};
const SHOT_IN = {
  msgId: '01SHOTIN',
  peerId: 'peer-1',
  direction: 'in',
  body: '{"tcm":"shot"}',
  // Same clock minute and direction as TEXT_IN: the exact shape that made
  // the neighbor's clock vanish before shot rows became group-transparent.
  ts: T0 + 10_000,
  status: 'received',
};
const SHOT_OUT = {
  msgId: '01SHOTOUT',
  peerId: 'peer-1',
  direction: 'out',
  body: '{"tcm":"shot"}',
  ts: T0 + 60_000,
  status: 'sent',
};
const SHOT_ERR = {
  msgId: '01SHOTERR',
  peerId: 'peer-1',
  direction: 'out',
  body: '{"tcm":"shot"}',
  ts: T0 + 120_000,
  status: 'error',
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
      return { rows: [TEXT_IN, SHOT_IN, SHOT_OUT, SHOT_ERR] };
    }
    return base(sql, params);
  });
});

afterEach(async () => {
  await db.close();
});

async function renderThread(mode: Theme['scheme'] = 'light', look: Look = 'blue'): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode} look={look}>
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

test('screenshot notices render as system rows, not bubbles, and never leak JSON', async () => {
  const tree = await renderThread();

  expect(
    tree.root.findAll(n => n.props.testID === 'shot-01SHOTIN').length,
  ).toBeGreaterThan(0);
  expect(
    tree.root.findAll(n => n.props.testID === 'shot-01SHOTOUT').length,
  ).toBeGreaterThan(0);
  expect(tree.root.findAll(n => n.props.testID === 'msg-01SHOTIN').length).toBe(
    0,
  );
  expect(
    tree.root.findAll(n => n.props.testID === 'msg-01SHOTOUT').length,
  ).toBe(0);

  const allText = tree.root
    .findAllByType(require('react-native').Text)
    .map(n =>

      (Array.isArray(n.props.children)
        ? n.props.children.join('')
        : String(n.props.children ?? '')) as string,
    );
  expect(allText.some(s => s.includes('{"tcm"'))).toBe(false);
  expect(allText.some(s => s === 'You took a screenshot.')).toBe(true);
  // An unnamed peer's ref is the pronoun 'them' — sentence-initial it must
  // become 'They', never 'them took a screenshot.'
  expect(allText.some(s => s === 'They took a screenshot.')).toBe(true);

  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
});

test('an errored outgoing notice still renders the quiet row — no JSON, no retry', async () => {
  const tree = await renderThread();
  expect(
    tree.root.findAll(n => n.props.testID === 'shot-01SHOTERR').length,
  ).toBeGreaterThan(0);
  expect(
    tree.root.findAll(n => n.props.testID === 'error-01SHOTERR').length,
  ).toBe(0);
  expect(
    tree.root.findAll(n => n.props.testID === 'retry-01SHOTERR').length,
  ).toBe(0);
  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
});

test('a shot row is transparent to grouping: the neighbor keeps its clock', async () => {
  const tree = await renderThread();
  const texts = tree.root
    .findAllByType(require('react-native').Text)
    .map(n =>
      Array.isArray(n.props.children)
        ? n.props.children.join('')
        : String(n.props.children ?? ''),
    );
  // TEXT_IN is followed 10s later by a same-direction shot row; its own
  // clock label must still print.
  expect(texts.some(s => s.includes(clockLabel(T0)))).toBe(true);
  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
});

test('a screenshot opens just its local Remove action on long press', async () => {
  const tree = await renderThread();
  const byId = (testID: string) => tree.root.findByProps({ testID });
  expect(tree.root.findAllByProps({ testID: 'remove-01SHOTIN' })).toHaveLength(0);

  const line = byId('shot-01SHOTIN-control');
  expect(line.props.delayLongPress).toBe(themeTokens().motion.longPress);
  await ReactTestRenderer.act(() => line.props.onLongPress());
  const menu = byId('message-action-strip-01SHOTIN');
  const actions = menu.findAll(n => n.props.accessibilityRole === 'button' && !!n.props.onPress);
  expect(actions.map(n => n.props.testID)).toEqual(['remove-01SHOTIN']);

  // A second long press closes it. Opening and closing do not remove the row.
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const deleted = () => instance.execute.mock.calls.some(([sql, params]) =>
    String(sql).includes('DELETE FROM messages WHERE msgId') &&
    params?.[0] === SHOT_IN.msgId && params?.[1] === SHOT_IN.direction,
  );
  await ReactTestRenderer.act(() => line.props.onLongPress());
  expect(tree.root.findAllByProps({ testID: 'remove-01SHOTIN' })).toHaveLength(0);
  expect(deleted()).toBe(false);
  await ReactTestRenderer.act(() => line.props.onLongPress());
  await ReactTestRenderer.act(() => byId('remove-01SHOTIN').props.onPress());
  expect(deleted()).toBe(true);
  await ReactTestRenderer.act(() => tree.unmount());
});

const palettes = [['light', 'blue'], ['dark', 'blue'], ['light', 'green'], ['dark', 'green']] as const;

test.each(palettes)('in %s %s, a screenshot is a centered muted sentence with no rules or visible action', async (mode, look) => {
  const t = themeTokens(mode, look);
  const tree = await renderThread(mode, look);
  const event = tree.root.findByProps({ testID: 'shot-01SHOTIN' });
  const style = StyleSheet.flatten(event.props.style);
  expect(style.alignItems).toBe('center');
  expect(style).not.toHaveProperty('borderTopWidth');
  expect(style).not.toHaveProperty('borderBottomWidth');
  const control = event.findByProps({ testID: 'shot-01SHOTIN-control' });
  expect(control.props).toMatchObject({ accessible: true, accessibilityRole: 'text' });
  expect(StyleSheet.flatten(control.props.style).minHeight).toBe(t.layout.touchTarget);
  expect(StyleSheet.flatten(control.findByType(Text).props.style)).toMatchObject({
    ...t.type.compactBody, color: t.color.inkMuted, textAlign: 'center',
  });
  expect(event.findAllByProps({ testID: 'remove-01SHOTIN' })).toHaveLength(0);
  await ReactTestRenderer.act(() => tree.unmount());
});
