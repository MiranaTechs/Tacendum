/**
 * Where a conversation opens.
 *
 * One rule, in the real workspace and the decoy alike: a conversation the
 * chat list shows as unread opens at its first unread message, under the
 * "N new messages" line; any other conversation opens at its newest
 * message. The list's count is the judge, so a chat whose inbound rows carry
 * no arrival time (the list cannot count them) does not open on a line that
 * says there is news, and a count that cannot be read claims none.
 *
 * Harness: the recorded op-sqlite fake per workspace, with the list's unread
 * statement answered by the list's own rule (an arrival after the stored
 * stamp), and FlatList's two scroll calls observed.
 */

import React from 'react';
import { FlatList } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';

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

const PEER = 'peer-open';
const MIN = 60_000;

type Row = Record<string, unknown>;
const message = (r: Row): Row => ({
  peerId: PEER,
  direction: 'in',
  status: 'received',
  editedAt: null,
  deletedAt: null,
  ...r,
});

let rows: Row[] = [];
let lastOpenedAt: number | null = null;
let countFails = false;
let scrollToEnd: jest.SpyInstance;
let scrollToIndex: jest.SpyInstance;

async function open(workspace: db.Workspace): Promise<void> {
  await db.close();
  sqlite.reset();
  db.setWorkspace(workspace);
  await db.initDb();
  const name = workspace === 'real' ? 'tacendum.sqlite' : 'tacendum-decoy.sqlite';
  const instance = sqlite.instances.get(name)!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    const s = String(sql).replace(/\s+/g, ' ');
    if (s.includes('COUNT(*) AS n')) {
      if (countFails) throw new Error('database busy');
      const since = lastOpenedAt ?? 0;
      const n = rows.filter(
        r => r.direction === 'in' && typeof r.arrivedAt === 'number' && r.arrivedAt > since,
      ).length;
      return { rows: n > 0 ? [{ peerId: PEER, n }] : [] };
    }
    if (s.includes('FROM messages')) return { rows };
    if (s.includes('FROM chats')) {
      return { rows: [{ peerId: PEER, displayName: 'Dawit', localName: null, lastOpenedAt }] };
    }
    return base(sql, params);
  });
}

beforeEach(() => {
  countFails = false;
  jest.spyOn(messaging, 'subscribe').mockImplementation(() => () => {});
  scrollToEnd = jest.spyOn(FlatList.prototype, 'scrollToEnd').mockImplementation(() => {});
  scrollToIndex = jest.spyOn(FlatList.prototype, 'scrollToIndex').mockImplementation(() => {});
});

afterEach(async () => {
  jest.restoreAllMocks();
  await db.close();
  db.setWorkspace('real');
});

async function renderThread(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ChatThreadScreen
        peerId={PEER}
        onBack={jest.fn()}
        onOpenPeerProfile={jest.fn()}
        onOpenPhoto={jest.fn()}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function list(tree: ReactTestRenderer.ReactTestRenderer) {
  return tree.root.findAll(
    n => n.props.testID === 'thread-list' && typeof n.props.onContentSizeChange === 'function',
  )[0]!;
}

function keys(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const l = list(tree);
  return (l.props.data as unknown[]).map((item, i) =>
    (l.props.keyExtractor as (it: unknown, ix: number) => string)(item, i),
  );
}

/** The first layout of the list: where the conversation lands. */
async function firstLayout(tree: ReactTestRenderer.ReactTestRenderer): Promise<void> {
  scrollToEnd.mockClear();
  scrollToIndex.mockClear();
  await ReactTestRenderer.act(async () => {
    list(tree).props.onContentSizeChange(390, 2000);
  });
}

describe.each(['real', 'decoy'] as const)('in the %s workspace', workspace => {
  test('a chat the list shows as read opens at its newest, even when its inbound rows carry no arrival time', async () => {
    const now = Date.now();
    // Inbound rows with no arrival time, never opened: the list counts none.
    rows = [
      message({ msgId: '01A', body: 'first', ts: now - 30 * MIN, arrivedAt: null }),
      message({ msgId: '01B', direction: 'out', status: 'sent', body: 'reply', ts: now - 20 * MIN }),
      message({ msgId: '01C', body: 'last', ts: now - 10 * MIN, arrivedAt: null }),
    ];
    lastOpenedAt = null;
    await open(workspace);
    const tree = await renderThread();

    expect(keys(tree)).not.toContain('unread-divider');
    await firstLayout(tree);
    expect(scrollToEnd).toHaveBeenCalled();
    expect(scrollToIndex).not.toHaveBeenCalled();

    ReactTestRenderer.act(() => tree.unmount());
  });

  test('a chat the list shows as unread opens at its first unread message', async () => {
    const now = Date.now();
    lastOpenedAt = now - 60 * MIN;
    rows = [
      message({ msgId: '01A', body: 'read', ts: now - 90 * MIN, arrivedAt: now - 90 * MIN }),
      message({ msgId: '01B', body: 'new one', ts: now - 30 * MIN, arrivedAt: now - 30 * MIN }),
      message({ msgId: '01C', body: 'new two', ts: now - 20 * MIN, arrivedAt: now - 20 * MIN }),
    ];
    await open(workspace);
    const tree = await renderThread();

    const at = keys(tree).indexOf('unread-divider');
    expect(at).toBe(1);
    await firstLayout(tree);
    expect(scrollToIndex).toHaveBeenCalledWith(
      expect.objectContaining({ index: at, viewPosition: 0, animated: false }),
    );
    expect(scrollToEnd).not.toHaveBeenCalled();

    ReactTestRenderer.act(() => tree.unmount());
  });

  test('a count that cannot be read claims nothing new: the chat opens at its newest', async () => {
    const now = Date.now();
    lastOpenedAt = now - 60 * MIN;
    rows = [message({ msgId: '01B', body: 'new', ts: now - 30 * MIN, arrivedAt: now - 30 * MIN })];
    countFails = true;
    await open(workspace);
    const tree = await renderThread();

    expect(keys(tree)).not.toContain('unread-divider');
    await firstLayout(tree);
    expect(scrollToEnd).toHaveBeenCalled();
    expect(scrollToIndex).not.toHaveBeenCalled();

    ReactTestRenderer.act(() => tree.unmount());
  });
});
