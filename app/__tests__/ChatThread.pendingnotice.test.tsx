/**
 * A line whose change is still on its way offers no Remove.
 *
 * The line this app writes for an outgoing change is also what the queued
 * delivery of that change hangs off, and the store refuses to remove it
 * until the change is delivered or has failed for good. The conversation
 * says the same thing the store does: while my line is still sending, it
 * offers Remove neither by touch (no action strip on a long press) nor as a
 * screen-reader action. Once sent, or once failed, the line keeps the
 * actions it has always had, and a message that was not sent keeps its
 * visible "Try again" and "Remove".
 *
 * Harness copied from ChatThread.vault.test.tsx.
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';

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

const T0 = new Date('2026-07-25T12:00:00').getTime();
const ITEM = '01WFXZ3NDEKTSV4RRFFQ69G5AB';

const line = (msgId: string, body: object, offset: number, status: string, direction = 'out') => ({
  msgId,
  peerId: 'peer-1',
  direction,
  body: JSON.stringify(body),
  ts: T0 + offset,
  status,
});

const VAULT_SENDING = line('01VAULTSENDING', { tcm: 'vault', op: 'del', id: ITEM, n: 2, k: 0 }, 10_000, 'pending');
const TIMER_SENDING = line('01TIMERSENDING', { tcm: 'timer', s: 3600, v: 1 }, 20_000, 'pending');
const SHOT_SENDING = line('01SHOTSENDING', { tcm: 'shot' }, 30_000, 'pending');
const VAULT_SENT = line('01VAULTSENT', { tcm: 'vault', op: 'del', id: ITEM, n: 1, k: 0 }, 40_000, 'sent');
const VAULT_FAILED = line('01VAULTFAILED', { tcm: 'vault', op: 'del', id: ITEM, n: 3, k: 0 }, 50_000, 'error');
const VAULT_THEIRS = line('01VAULTTHEIRS', { tcm: 'vault', op: 'del', id: ITEM, n: 1, k: 1 }, 60_000, 'received', 'in');
const TEXT_FAILED = {
  msgId: '01TEXTFAILED',
  peerId: 'peer-1',
  direction: 'out',
  body: 'did not go',
  ts: T0 + 70_000,
  status: 'error',
};

const SENDING = ['01VAULTSENDING', '01TIMERSENDING', '01SHOTSENDING'];
const SETTLED = ['01VAULTSENT', '01VAULTFAILED', '01VAULTTHEIRS'];
const PREFIX: Record<string, string> = {
  '01VAULTSENDING': 'vault',
  '01TIMERSENDING': 'timer',
  '01SHOTSENDING': 'shot',
  '01VAULTSENT': 'vault',
  '01VAULTFAILED': 'vault',
  '01VAULTTHEIRS': 'vault',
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
      return {
        rows: [VAULT_SENDING, TIMER_SENDING, SHOT_SENDING, VAULT_SENT, VAULT_FAILED, VAULT_THEIRS, TEXT_FAILED],
      };
    }
    return base(sql, params);
  });
});

afterEach(async () => {
  await db.close();
  jest.restoreAllMocks();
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

const control = (tree: ReactTestRenderer.ReactTestRenderer, id: string) =>
  tree.root.findByProps({ testID: `${PREFIX[id]}-${id}-control` });

test('a line still sending has no Remove as a screen-reader action', async () => {
  const tree = await renderThread();
  for (const id of SENDING) {
    const target = control(tree, id);
    expect(target.props.accessibilityActions ?? []).toEqual([]);
  }
  await ReactTestRenderer.act(() => tree.unmount());
});

test('a long press on a line still sending opens no strip with Remove', async () => {
  const tree = await renderThread();
  for (const id of SENDING) {
    const target = control(tree, id);
    if (target.props.onLongPress) {
      await ReactTestRenderer.act(() => target.props.onLongPress());
    }
    expect(tree.root.findAllByProps({ testID: `message-action-strip-${id}` })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: `remove-${id}` })).toHaveLength(0);
  }
  await ReactTestRenderer.act(() => tree.unmount());
});

test('a screen-reader Remove reaching a line still sending removes nothing', async () => {
  const remove = jest.spyOn(db, 'deleteMessage');
  const tree = await renderThread();
  for (const id of SENDING) {
    const target = control(tree, id);
    await ReactTestRenderer.act(async () => {
      target.props.onAccessibilityAction?.({ nativeEvent: { actionName: 'remove' } });
    });
  }
  expect(remove).not.toHaveBeenCalled();
  await ReactTestRenderer.act(() => tree.unmount());
});

test('a sent, failed or received line keeps Remove by touch and as a screen-reader action', async () => {
  const tree = await renderThread();
  for (const id of SETTLED) {
    const target = control(tree, id);
    expect(target.props.accessibilityActions).toEqual([{ name: 'remove', label: 'Remove this notice' }]);
    await ReactTestRenderer.act(() => target.props.onLongPress());
    expect(
      tree.root.findAll(n => n.props.testID === `remove-${id}` && typeof n.props.onPress === 'function'),
    ).toHaveLength(1);
    await ReactTestRenderer.act(() => target.props.onLongPress());
  }
  await ReactTestRenderer.act(() => tree.unmount());
});

test('a message that was not sent keeps its visible Try again and Remove', async () => {
  const tree = await renderThread();
  expect(tree.root.findAllByProps({ testID: 'retry-01TEXTFAILED' }).length).toBeGreaterThan(0);
  const remove = tree.root.findAll(
    n => n.props.testID === 'remove-01TEXTFAILED' && typeof n.props.onPress === 'function',
  );
  expect(remove).toHaveLength(1);
  expect(remove[0]!.props.accessibilityLabel).toBe('Remove this message');
  await ReactTestRenderer.act(() => tree.unmount());
});
