/**
 * The room header's call button never dials one of the room's AI agents: a
 * member the owner's roster classes as an agent, a machine this phone
 * recorded, or a member whose own messages here carried the AI marker. The
 * people in the room are dialled as before.
 *
 * Harness copied from ChatThread.groupcall.test.tsx.
 */

import { type RosterSlot } from '@tacendum/shared/group-fold';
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
    __sqlite: { instances: Map<string, FakeDb>; reset: () => void };
  }
).__sqlite;

/** Valid Crockford ULIDs (no I, L, O, U), 26 chars, distinct tails. */
const ulid = (tag: string) => (tag + '0'.repeat(26)).slice(0, 26);
const ROOM = ulid('R00MK7CHN');
const ME = ulid('ME1');
const OWNER = ulid('ANA');
const BEN = ulid('BEN');
const AGENT = ulid('AGENT');

function installDb(opts: {
  classed?: boolean;
  machine?: boolean;
  marked?: boolean;
  /** The room's AI-marked authors cannot be read. */
  unreadable?: boolean;
}) {
  const slots: RosterSlot[] = [
    { memberId: OWNER, writerId: OWNER, seq: 1, state: 'in' },
    { memberId: ME, writerId: OWNER, seq: 1, state: 'in' },
    { memberId: BEN, writerId: OWNER, seq: 2, state: 'in' },
    {
      memberId: AGENT,
      writerId: OWNER,
      seq: 3,
      state: 'in',
      ...(opts.classed ? { class: 'integration' as const } : {}),
    },
  ];
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(
    async (sql: string, params?: unknown[]) => {
      const s = String(sql);
      if (s.includes('SELECT DISTINCT authorId FROM messages')) {
        if (opts.unreadable) throw new Error('records unreadable');
        return { rows: opts.marked ? [{ authorId: AGENT }] : [] };
      }
      if (s.includes('FROM messages')) return { rows: [] };
      if (s.includes('FROM machine_peers')) {
        return { rows: opts.machine ? [{ peerId: AGENT }] : [] };
      }
      if (s.includes('SELECT groupId, ownerId, name FROM groups')) {
        return params?.[0] === ROOM
          ? { rows: [{ groupId: ROOM, ownerId: OWNER, name: 'Kitchen' }] }
          : { rows: [] };
      }
      if (s.includes('FROM group_members')) {
        return params?.[0] === ROOM ? { rows: slots } : { rows: [] };
      }
      if (s.includes('FROM chats') && s.includes('ORDER BY')) {
        return {
          rows: [
            { peerId: OWNER, displayName: 'Ana', localName: null },
            { peerId: BEN, displayName: 'Ben', localName: null },
            { peerId: AGENT, displayName: 'Agent', localName: null },
          ],
        };
      }
      if (s.includes('FROM profile')) {
        return {
          rows: [
            { key: 'userId', value: ME },
            { key: 'registrationId', value: '7' },
          ],
        };
      }
      return base(sql, params);
    },
  );
}

async function renderThread(
  onStartRoomCall: jest.Mock,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ChatThreadScreen
        peerId={ROOM}
        onBack={jest.fn()}
        onOpenPeerProfile={jest.fn()}
        onOpenPhoto={jest.fn()}
        onStartRoomCall={onStartRoomCall}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
});

afterEach(async () => {
  jest.restoreAllMocks();
  await db.close();
});

test.each([
  ["the owner's roster class", { classed: true }],
  ['a machine this phone recorded', { machine: true }],
  ['the AI marker on its own messages here', { marked: true }],
] as const)(
  'an agent known from %s is not dialled; the people are',
  async (_label, opts) => {
    installDb(opts);
    const onStartRoomCall = jest.fn();
    const tree = await renderThread(onStartRoomCall);
    await ReactTestRenderer.act(() => {
      tree.root.findByProps({ testID: 'start-call-audio' }).props.onPress();
    });
    expect(onStartRoomCall).toHaveBeenCalledTimes(1);
    const [others, kind] = onStartRoomCall.mock.calls[0]!;
    expect(kind).toBe('audio');
    expect([...others].sort()).toEqual([OWNER, BEN].sort());
  },
);

test('a member with no such record is a person and is dialled', async () => {
  installDb({});
  const onStartRoomCall = jest.fn();
  const tree = await renderThread(onStartRoomCall);
  await ReactTestRenderer.act(() => {
    tree.root.findByProps({ testID: 'start-call-audio' }).props.onPress();
  });
  expect([...onStartRoomCall.mock.calls[0]![0]].sort()).toEqual(
    [OWNER, BEN, AGENT].sort(),
  );
});

test('when the room’s agents cannot be read, no room call is offered: a failed read is not "no agents"', async () => {
  installDb({ marked: true, unreadable: true });
  const onStartRoomCall = jest.fn();
  const tree = await renderThread(onStartRoomCall);
  // The room itself was read: its header is there.
  expect(tree.root.findAllByProps({ testID: 'thread-room-header' }).length).toBeGreaterThan(0);
  expect(tree.root.findAllByProps({ testID: 'start-call-audio' })).toHaveLength(0);
  expect(tree.root.findAllByProps({ testID: 'start-call' })).toHaveLength(0);
  expect(onStartRoomCall).not.toHaveBeenCalled();
});
