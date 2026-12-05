/**
 * Members a room holds as AI agents, in the room's roster.
 *
 * The rules these pin:
 *  - a member wears the neutral "AI agent" tag when the room's agent set
 *    names it — a machine this device recorded, the room's own member list
 *    classing it as an agent, or the AI marker its own messages here carried
 *    — derived from the member's id, never from any name or word a payload
 *    shared;
 *  - a person wearing an agent-shaped display name gets NO tag;
 *  - identity-pin parity: the agent's row keeps the SAME safety-state line a
 *    person's row carries — the tag adds to the member row, it replaces
 *    nothing and it is not a safety claim;
 *  - the people count leaves agents out and names them apart;
 *  - the person who runs the room can remove an agent like anyone else;
 *  - "Only the machine account that owns this room can change its
 *    membership" replaces the owner line only when one of this user's
 *    devices recorded the owner as a machine — never because the owner's
 *    messages carried the marker or because of a sharing grant, either of
 *    which can name a person.
 *
 * Harness follows GroupProfile.test.tsx / ChatThread.room.test.tsx.
 */

import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { AGENT_TAG } from '../src/agentTag';
import { messaging } from '../src/messaging';
import { GroupProfileScreen, ROOM_COPY } from '../src/screens/GroupProfileScreen';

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

const ulid = (tag: string) => (tag + '0'.repeat(26)).slice(0, 26);
const ROOM = ulid('R00MAGNT');
const ME = ulid('ME1');
const AGENT = ulid('AGENT'); // the agent member
const AGENT2 = ulid('AGENT2'); // a second agent member, when a test adds one
const BEN = ulid('BEN'); // a person with an agent-shaped display name (the spoof)
const ANA = ulid('ANA'); // a person who runs the room in some tests
const MY_DEVICE = ulid('MYPAD'); // this account's linked device
const T0 = new Date('2026-08-14T09:00:00').getTime();

const ME_PROFILE: db.ProfileRow = {
  userId: ME,
  registrationId: 7,
  displayName: 'Nat',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

const chatRow = (peerId: string, displayName: string) => ({
  peerId,
  displayName,
  localName: null,
  about: null,
  avatarB64: null,
  profileVersion: null,
  lastMessageAt: T0,
  lastMessageText: '',
  safetyCheckedAt: null,
  createdAt: T0,
  lastOpenedAt: null,
  identityChangedAt: null,
  safetyMismatchAt: null,
});

interface Setup {
  /** Who runs the room. */
  owner?: string;
  /** Extra members after the owner, me and Ben. */
  extra?: readonly string[];
  /** `machine_peers`: machines this device recorded. */
  machines?: readonly string[];
  /** `sibling_machine_peers`: machines this account's linked device recorded. */
  siblings?: readonly string[];
  /** Authors of AI-marked messages in this room. */
  markers?: readonly string[];
  /** Members the owner's roster write classes as agents. */
  classed?: readonly string[];
  /** Live sharing grants. */
  consented?: readonly string[];
}

function installDb(setup: Setup = {}) {
  const owner = setup.owner ?? ME;
  const members = [owner, ...[ME, AGENT, BEN].filter(id => id !== owner), ...(setup.extra ?? [])];
  const classed = new Set(setup.classed ?? []);
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(
    async (sql: string, params?: unknown[]) => {
      const s = String(sql);
      if (s.includes('FROM machine_peers')) {
        return { rows: (setup.machines ?? []).map(peerId => ({ peerId })) };
      }
      if (s.includes('FROM sibling_machine_peers')) {
        return {
          rows: (setup.siblings ?? []).map(agentId => ({
            agentId,
            deviceUserId: MY_DEVICE,
          })),
        };
      }
      if (s.includes('FROM agent_consent')) {
        return { rows: (setup.consented ?? []).map(peerId => ({ peerId })) };
      }
      if (s.includes('DISTINCT authorId FROM messages')) {
        return params?.[0] === ROOM
          ? { rows: (setup.markers ?? []).map(authorId => ({ authorId })) }
          : { rows: [] };
      }
      if (s.includes('SELECT groupId, ownerId, name FROM groups')) {
        return params?.[0] === ROOM
          ? { rows: [{ groupId: ROOM, ownerId: owner, name: 'Crew' }] }
          : { rows: [] };
      }
      if (s.includes('FROM group_members')) {
        return params?.[0] === ROOM
          ? {
              rows: members.map(memberId => ({
                memberId,
                writerId: owner,
                seq: 1,
                state: 'in',
                class: classed.has(memberId) ? 'integration' : null,
              })),
            }
          : { rows: [] };
      }
      if (s.includes('INSERT INTO group_counters')) {
        return { rows: [{ seq: 2 }] };
      }
      if (s.includes('FROM chats') && s.includes('ORDER BY')) {
        return {
          rows: [
            chatRow(AGENT, 'Wren · laptop'),
            chatRow(AGENT2, 'Pip · desk'),
            // The spoof: a person whose shared name wears the agent shape.
            chatRow(BEN, 'Wren — AI agent'),
            chatRow(ANA, 'Ana'),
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

async function mount(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <GroupProfileScreen
        groupId={ROOM}
        me={ME_PROFILE}
        onBack={jest.fn()}
        onOpenMember={jest.fn()}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

const has = (tree: ReactTestRenderer.ReactTestRenderer, testID: string): boolean =>
  tree.root.findAllByProps({ testID }).length > 0;

const textOf = (tree: ReactTestRenderer.ReactTestRenderer, testID: string): string =>
  tree.root
    .findByProps({ testID })
    .findAllByType(Text)
    .map(n => String(n.props.children ?? ''))
    .join('');

async function openRosterInfo(tree: ReactTestRenderer.ReactTestRenderer): Promise<string> {
  const info = tree.root.findAll(
    n =>
      n.props?.testID === 'room-roster-info' &&
      typeof n.props?.onPress === 'function',
  )[0]!;
  await ReactTestRenderer.act(async () => info.props.onPress());
  return tree.root
    .findAllByType(Text)
    .map(n => String(n.props.children ?? ''))
    .join('\n');
}

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  // A number exists for every member, so the state line is 'unchecked' — the
  // realistic resting state — for person and agent alike.
  jest
    .spyOn(messaging, 'getSafetyNumber')
    .mockResolvedValue('1234567890'.repeat(6));
});

afterEach(async () => {
  jest.restoreAllMocks();
  await db.close();
});

describe.each([
  ['a machine this device recorded', { machines: [AGENT] }],
  ['the room’s member list classes it as an agent', { classed: [AGENT] }],
  ['its own messages here carried the AI marker', { markers: [AGENT] }],
] as const)('a member the room holds as an agent (%s)', (_label, signal) => {
  test('wears the AI agent tag; a person with an agent-shaped name and I do not', async () => {
    installDb({ ...signal });
    const tree = await mount();
    expect(has(tree, `agent-badge-${AGENT}`)).toBe(true);
    expect(has(tree, `agent-badge-${BEN}`)).toBe(false);
    expect(has(tree, `agent-badge-${ME}`)).toBe(false);
  });

  test('is spoken as the name and the neutral tag', async () => {
    installDb({ ...signal });
    const tree = await mount();
    const label = String(
      tree.root.findByProps({ testID: `member-open-${AGENT}` }).props.accessibilityLabel,
    );
    expect(label.startsWith(`Wren · laptop, ${AGENT_TAG.spokenClause}.`)).toBe(true);
    expect(label).not.toContain('your AI agent');
    // The person's shared name may say what it likes, but the screen adds
    // no tag of its own to it.
    const human = String(
      tree.root.findByProps({ testID: `member-open-${BEN}` }).props.accessibilityLabel,
    );
    expect(human).not.toContain(`, ${AGENT_TAG.spokenClause}.`);
  });

  test('is counted apart from the people', async () => {
    installDb({ ...signal });
    const tree = await mount();
    expect(textOf(tree, 'room-people-line')).toBe('2 people · 1 AI agent');
  });
});

test('identity-pin parity: the agent’s row keeps the safety-state line a person’s row carries — the tag is not a safety claim', async () => {
  installDb({ machines: [AGENT] });
  const tree = await mount();
  expect(has(tree, `member-state-${AGENT}`)).toBe(true);
  expect(has(tree, `member-state-${BEN}`)).toBe(true);
  const badge = tree.root.findByProps({ testID: `agent-badge-${AGENT}` });
  const badgeText = badge
    .findAllByType(Text)
    .concat(badge.type === Text ? [badge] : [])
    .map(n => String(n.props.children))
    .join('');
  expect(badgeText.toLowerCase()).not.toContain('verified');
  expect(badgeText).toBe(AGENT_TAG.rosterBadge);
});

test('the people count names several agents, and a room without any counts only people', async () => {
  installDb({ machines: [AGENT, AGENT2], extra: [AGENT2] });
  expect(textOf(await mount(), 'room-people-line')).toBe('2 people · 2 AI agents');
  installDb({});
  expect(textOf(await mount(), 'room-people-line')).toBe('3 people');
});

test('the roster ⓘ’s tag line holds whoever runs the room: a person, or a machine account', async () => {
  const sentence =
    'The AI agent tag marks a member that took part as an AI agent. Tacendum no longer works with AI agents. The account that runs the room can remove it.';
  expect(AGENT_TAG.rosterInfo).toBe(sentence);
  // I run it.
  installDb({ classed: [AGENT] });
  expect(await openRosterInfo(await mount())).toContain(sentence);
  // A machine account one of my devices recorded runs it.
  installDb({ owner: ANA, machines: [ANA], classed: [AGENT] });
  const machineRun = await mount();
  expect(textOf(machineRun, 'room-owner-line')).toBe(ROOM_COPY.machineOwns);
  expect(await openRosterInfo(machineRun)).toContain(sentence);
});

test('the roster ⓘ teaches the tag only when an agent is present', async () => {
  installDb({ classed: [AGENT] });
  expect(await openRosterInfo(await mount())).toContain(AGENT_TAG.rosterInfo);
  installDb({});
  expect(await openRosterInfo(await mount())).not.toContain(AGENT_TAG.rosterInfo);
});

test('the person who runs the room can remove an agent: the question, then one roster write', async () => {
  installDb({ machines: [AGENT] });
  const fanOut = jest
    .spyOn(messaging, 'fanOutMembership')
    .mockResolvedValue(undefined as never);
  const tree = await mount();
  const remove = tree.root.findAll(
    n =>
      n.props?.testID === `member-remove-${AGENT}` &&
      typeof n.props?.onPress === 'function',
  )[0]!;
  await ReactTestRenderer.act(async () => remove.props.onPress());
  expect(has(tree, `member-remove-question-${AGENT}`)).toBe(true);
  expect(fanOut).not.toHaveBeenCalled();
  const confirm = tree.root.findAll(
    n =>
      n.props?.testID === `member-remove-confirm-${AGENT}` &&
      typeof n.props?.onPress === 'function',
  )[0]!;
  await ReactTestRenderer.act(async () => confirm.props.onPress());
  await ReactTestRenderer.act(async () => {});
  expect(fanOut).toHaveBeenCalledTimes(1);
  expect(fanOut.mock.calls[0]![1]).toMatchObject({
    tcm: 'grp.roster',
    g: ROOM,
    m: AGENT,
    s: 'out',
  });
});

describe('the owner line', () => {
  test.each([
    ['this device recorded', { machines: [ANA] }],
    ['this account’s linked device recorded', { siblings: [ANA] }],
  ] as const)(
    'an owner that is a machine %s: the room says only that machine account can change who is in it, and Leave stays',
    async (_label, records) => {
      installDb({ owner: ANA, ...records });
      const tree = await mount();
      expect(textOf(tree, 'room-owner-line')).toBe(
        'Only the machine account that owns this room can change its membership. You can leave or start a new room.',
      );
      expect(ROOM_COPY.machineOwns).toBe(textOf(tree, 'room-owner-line'));
      expect(has(tree, 'room-leave')).toBe(true);
      // Nothing about the history changes: the members are all still listed.
      expect(has(tree, `member-${AGENT}`)).toBe(true);
    },
  );

  test.each([
    ['whose messages carried the AI marker', { markers: [ANA] }],
    ['the user shares with', { consented: [ANA] }],
    ['the room classes as an agent', { classed: [ANA] }],
  ] as const)(
    'an owner %s still runs the room, as far as this device knows',
    async (_label, signal) => {
      installDb({ owner: ANA, ...signal });
      const tree = await mount();
      expect(textOf(tree, 'room-owner-line')).toBe(ROOM_COPY.runBy('Ana'));
    },
  );

  test('my own room says I run it, whatever the records say', async () => {
    installDb({ machines: [AGENT] });
    const tree = await mount();
    expect(textOf(tree, 'room-owner-line')).toBe(ROOM_COPY.youRunIt);
  });
});
