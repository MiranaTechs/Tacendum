/**
 * An empty thread shows its welcome — the QuietRoom and "This room is
 * ready." — as soon as its message list answers empty, and on nothing else.
 *
 * The welcome once also waited for a second store read the thread made
 * beside the message list. When that read was slow, failed, or found rows
 * of its own, an empty conversation never showed its welcome at all. The
 * thread now decides emptiness from its messages alone: every other read it
 * makes is held open here, and the welcome still arrives.
 *
 * Harness from ChatThread.emptystate.test.tsx: the message-list query is
 * parked so the test decides when it answers.
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';
import { QuietRoom } from '../src/ui/QuietRoom';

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

const READY = 'This room is ready.';
const PEER = 'peer-empty';

/** Every pending answer to the thread's message-list query. */
let pendingLists: Array<(rows: unknown[]) => void> = [];
/** Every other read the thread makes about this conversation, held open for
 * the whole test: none of them may stand between an empty list and its
 * welcome. */
let heldReads = 0;

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  pendingLists = [];
  heldReads = 0;
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    const s = String(sql);
    if (s.includes('FROM messages') && s.includes('ORDER BY ts, msgId')) {
      return new Promise(resolve => {
        pendingLists.push(rows => resolve({ rows }));
      });
    }
    // The call log and the approvals table an earlier build kept: a read of
    // either never answers in this test.
    if (/FROM (call_log|approvals)\b/.test(s) && /^\s*SELECT/i.test(s)) {
      heldReads += 1;
      return new Promise(() => {});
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
        peerId={PEER}
        onBack={jest.fn()}
        onOpenPeerProfile={jest.fn()}
        onOpenPhoto={jest.fn()}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

async function answerLists(rows: unknown[]): Promise<void> {
  await ReactTestRenderer.act(async () => {
    for (const answer of pendingLists.splice(0)) answer(rows);
  });
  await ReactTestRenderer.act(async () => {});
}

function readyHeaders(tree: ReactTestRenderer.ReactTestRenderer) {
  return tree.root.findAll(
    n => n.props.accessibilityRole === 'header' && n.props.children === READY,
  );
}

test('an empty thread shows the QuietRoom once its rows load, while every other read is still open', async () => {
  const tree = await renderThread();
  expect(pendingLists.length).toBeGreaterThan(0);
  // The call-log read really was made and really is held.
  expect(heldReads).toBeGreaterThan(0);
  expect(tree.root.findAllByType(QuietRoom)).toHaveLength(0);

  await answerLists([]);

  expect(tree.root.findAllByType(QuietRoom)).toHaveLength(1);
  expect(readyHeaders(tree).length).toBeGreaterThan(0);

  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
});

test('the thread makes no read of the approvals table an earlier build kept', async () => {
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const before = instance.execute.mock.calls.length;
  const tree = await renderThread();
  await answerLists([]);

  const statements = instance.execute.mock.calls
    .slice(before)
    .map(call => String(call[0]).replace(/\s+/g, ' ').trim());
  const naming = statements.filter(s => /\bapprovals\b/.test(s));
  // Nothing reads the table. The one statement that may name it is the
  // expiry sweep's age-out of rows an earlier build stored.
  expect(naming.filter(s => /^SELECT/i.test(s))).toEqual([]);
  for (const s of naming) {
    expect(s).toMatch(/^DELETE FROM approvals WHERE \? - COALESCE\(settledAt, arrivedAt\) >= \d+$/);
  }

  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
});
