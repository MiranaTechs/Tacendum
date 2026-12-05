/**
 * Older agents could send a message's words together with a full answer in
 * the same message (a text or a reply carrying `d`). Those messages stay in
 * people's threads. The full answer is shown under the words, in full and
 * selectable, with nothing to open; a full answer that does not parse costs
 * itself and never the words; and such a message can still be answered.
 *
 * Harness: the recording fake sqlite answering the thread's own reads.
 */
import React from 'react';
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

const T0 = new Date('2026-09-02T12:00:00').getTime();
const PEER = 'peer-1';

const row = (msgId: string, body: string, over: Record<string, unknown> = {}) => ({
  msgId,
  peerId: PEER,
  direction: 'in',
  body,
  ts: T0,
  status: 'received',
  editedAt: null,
  deletedAt: null,
  ...over,
});

const MINE = row('01MINE', 'what changed?', { direction: 'out', status: 'sent' });
/** An older agent's text with a full answer. */
const TEXT_WITH_DETAIL = row(
  '01AGENTTEXT',
  JSON.stringify({ tcm: 'msg', text: 'Done.', d: 'Three files changed.', ai: true }),
  { ts: T0 + 60_000, ai: 1 },
);
/** An older agent's reply with a full answer. */
const REPLY_WITH_DETAIL = row(
  '01AGENTREPLY',
  JSON.stringify({
    tcm: 'reply',
    ref: '01MINE',
    ofs: false,
    text: 'Two findings.',
    d: 'The first is the cursor guard.',
  }),
  { ts: T0 + 120_000, ai: 1 },
);
/** A full answer that is not a string: it costs itself, never the words. */
const MALFORMED_DETAIL = row(
  '01AGENTBAD',
  JSON.stringify({ tcm: 'msg', text: 'Short answer.', d: 42, ai: true }),
  { ts: T0 + 180_000, ai: 1 },
);

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    const s = String(sql);
    if (s.includes('FROM messages')) {
      return {
        rows: [MINE, TEXT_WITH_DETAIL, REPLY_WITH_DETAIL, MALFORMED_DETAIL].map(r => ({
          ...r,
        })),
      };
    }
    if (s.includes('FROM chats')) {
      return {
        rows: [
          { peerId: PEER, displayName: 'Example Agent', localName: null, lastOpenedAt: T0 + 300_000 },
        ],
      };
    }
    return base(sql, params);
  });
});

afterEach(async () => {
  jest.restoreAllMocks();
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
  await ReactTestRenderer.act(async () => {});
  return tree;
}

/** The host Text drawing a row's full answer, if any. */
function detailOf(tree: ReactTestRenderer.ReactTestRenderer, msgId: string) {
  return tree.root.findAll(
    n => typeof n.type === 'string' && n.props.testID === `detail-body-${msgId}`,
  );
}

/** Every string drawn inside one bubble, in order. */
function textIn(tree: ReactTestRenderer.ReactTestRenderer, msgId: string): string {
  const bubble = tree.root.findAll(n => n.props.testID === `msg-${msgId}`)[0]!;
  const out: string[] = [];
  const walk = (node: ReactTestRenderer.ReactTestInstance | string): void => {
    if (typeof node === 'string') {
      out.push(node);
      return;
    }
    for (const child of node.children) walk(child);
  };
  walk(bubble);
  return out.join('');
}

test('an older agent’s text with a full answer shows both, the words first, with nothing to open', async () => {
  const tree = await renderThread();
  const detail = detailOf(tree, '01AGENTTEXT');
  expect(detail).toHaveLength(1);
  expect(detail[0]!.props.selectable).toBe(true);
  expect(detail[0]!.props.children).toBe('Three files changed.');
  const drawn = textIn(tree, '01AGENTTEXT');
  expect(drawn.indexOf('Done.')).toBeGreaterThanOrEqual(0);
  expect(drawn.indexOf('Done.')).toBeLessThan(drawn.indexOf('Three files changed.'));
  expect(tree.root.findAll(n => n.props.testID === 'detail-01AGENTTEXT')).toHaveLength(0);
  await ReactTestRenderer.act(() => tree.unmount());
});

test('an older agent’s reply with a full answer shows its quote, its words and the full answer', async () => {
  const tree = await renderThread();
  expect(tree.root.findAll(n => n.props.testID === 'quote-01AGENTREPLY').length).toBeGreaterThan(0);
  const drawn = textIn(tree, '01AGENTREPLY');
  expect(drawn).toContain('Two findings.');
  expect(drawn).toContain('The first is the cursor guard.');
  expect(detailOf(tree, '01AGENTREPLY')).toHaveLength(1);
  await ReactTestRenderer.act(() => tree.unmount());
});

test('a full answer that does not parse costs itself: the words show alone', async () => {
  const tree = await renderThread();
  expect(detailOf(tree, '01AGENTBAD')).toHaveLength(0);
  expect(textIn(tree, '01AGENTBAD')).toContain('Short answer.');
  await ReactTestRenderer.act(() => tree.unmount());
});

test('a message carrying a full answer can still be answered', async () => {
  const sendReply = jest.spyOn(messaging, 'sendReply').mockResolvedValue();
  const tree = await renderThread();
  await ReactTestRenderer.act(async () => {
    tree.root.findAll(n => n.props.testID === 'msg-01AGENTREPLY')[0]!.props.onLongPress();
  });
  await ReactTestRenderer.act(async () => {
    tree.root.findAll(n => n.props.testID === 'reply-01AGENTREPLY')[0]!.props.onPress();
  });
  await ReactTestRenderer.act(async () => {
    tree.root.findAll(n => n.props.testID === 'composer-input')[0]!.props.onChangeText('thanks');
  });
  await ReactTestRenderer.act(async () => {
    tree.root.findAll(n => n.props.testID === 'composer-send')[0]!.props.onPress();
  });
  expect(sendReply).toHaveBeenCalledWith(PEER, '01AGENTREPLY', 'in', 'thanks');
  await ReactTestRenderer.act(() => tree.unmount());
});
