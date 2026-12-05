/**
 * Typing @ in a room never offers one of the room's AI agents: a member the
 * owner's roster classes as an agent, a machine this phone recorded, or a
 * member whose own messages here carried the AI marker. People are offered
 * as before. A mention is words aimed at someone; nothing new is aimed at an
 * agent.
 *
 * Harness copied from ChatThread.mentions.test.tsx.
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
const ANA = ulid('ANA'); // the owner, a person
const BEN = ulid('BEN'); // a person
const AGENT = ulid('AGENT'); // the room's agent, by whichever record the case sets
const ME = ulid('ME1');

const NAME_ROWS = [
  { peerId: ANA, displayName: 'Ana', localName: null },
  { peerId: BEN, displayName: 'Ben', localName: null },
  { peerId: AGENT, displayName: 'Agent', localName: null },
];

type Row = Record<string, unknown>;

function installRoomDb(opts: {
  classed?: boolean;
  machine?: boolean;
  marked?: boolean;
  /** The room's AI-marked authors cannot be read. */
  unreadable?: boolean;
}) {
  const slots: RosterSlot[] = [
    { memberId: ANA, writerId: ANA, seq: 1, state: 'in' },
    { memberId: ME, writerId: ANA, seq: 1, state: 'in' },
    { memberId: BEN, writerId: ANA, seq: 2, state: 'in' },
    {
      memberId: AGENT,
      writerId: ANA,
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
      if (s.includes('FROM messages')) return { rows: [] as Row[] };
      if (s.includes('FROM machine_peers')) {
        return { rows: opts.machine ? [{ peerId: AGENT }] : [] };
      }
      if (s.includes('SELECT groupId, ownerId, name FROM groups')) {
        return params?.[0] === ROOM
          ? { rows: [{ groupId: ROOM, ownerId: ANA, name: 'Kitchen' }] }
          : { rows: [] };
      }
      if (s.includes('FROM group_members')) {
        return params?.[0] === ROOM ? { rows: slots } : { rows: [] };
      }
      if (s.includes('FROM chats') && s.includes('ORDER BY')) {
        return { rows: NAME_ROWS };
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

async function renderThread(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ChatThreadScreen
        peerId={ROOM}
        onBack={jest.fn()}
        onOpenPeerProfile={jest.fn()}
        onOpenPhoto={jest.fn()}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

async function type(
  tree: ReactTestRenderer.ReactTestRenderer,
  text: string,
): Promise<void> {
  await ReactTestRenderer.act(async () =>
    tree.root
      .findByProps({ testID: 'composer-input' })
      .props.onChangeText(text),
  );
}
const has = (
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): boolean => tree.root.findAllByProps({ testID }).length > 0;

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
  'an agent known from %s is never offered; the people are',
  async (_label, opts) => {
    installRoomDb(opts);
    const tree = await renderThread();
    await type(tree, '@');
    expect(has(tree, 'mention-picker')).toBe(true);
    expect(has(tree, `mention-pick-${ANA}`)).toBe(true);
    expect(has(tree, `mention-pick-${BEN}`)).toBe(true);
    expect(has(tree, `mention-pick-${AGENT}`)).toBe(false);

    // Typing its name does not bring it back.
    await type(tree, '@age');
    expect(has(tree, `mention-pick-${AGENT}`)).toBe(false);
  },
);

test('a member with no such record is a person and is offered', async () => {
  installRoomDb({});
  const tree = await renderThread();
  await type(tree, '@');
  expect(has(tree, `mention-pick-${AGENT}`)).toBe(true);
});

test('when the room’s agents cannot be read, nobody is offered: a failed read is not "no agents"', async () => {
  installRoomDb({ marked: true, unreadable: true });
  const tree = await renderThread();
  await type(tree, '@');
  expect(has(tree, `mention-pick-${AGENT}`)).toBe(false);
  expect(has(tree, `mention-pick-${ANA}`)).toBe(false);
  expect(has(tree, `mention-pick-${BEN}`)).toBe(false);
});
