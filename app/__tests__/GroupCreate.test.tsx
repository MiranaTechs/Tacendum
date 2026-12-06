/**
 * ROOMS — creation.
 *
 * Same harness as messaging.groups.receive.test.ts, for the same reason: the
 * suite-wide op-sqlite mock RECORDS statements without executing them, so
 * every assertion here reads actual rows out of Node's real SQLite engine —
 * behaviour, not parameters.
 *
 * What this file proves:
 *  - `createRoom` anchors the room with THIS phone's id as owner, seeds the
 *    full roster as owner-lane `in` slots, writes the room's chats row
 *    (kind='group') and its first message row — and puts one encrypted
 *    invitation on the wire per member, none of them addressed to the room
 *    id (a room id never reaches `SendFrame.to`).
 *  - GROUP_MAX_MEMBERS binds in the COMPOSER, twice: `createRoom` refuses a
 *    13th seat before writing anything, and the screen closes unpicked rows
 *    once the room is full.
 *  - A room that would contain someone this iPhone blocks is never made —
 *    refused before any allocation (the gate order).
 *  - One member's failed invitation is LOUD (named in the result) and does
 *    not strand the others' invitations — fanOut's skip rule,
 *    applied to the invite.
 *  - The whole flow works from the SCREEN — name typed, rows picked, button
 *    pressed — so no fixture stops short of the code under test.
 */

jest.mock('../src/ws', () => {
  const handlers: {
    frame?: (f: unknown) => void;
    state?: (s: string) => void;
  } = {};
  const state = { open: true };
  const calls = {
    start: jest.fn(),
    stop: jest.fn(),
    send: jest.fn((_frame: unknown) => true),
  };
  class WsClient {
    onFrame(cb: (f: unknown) => void) {
      handlers.frame = cb;
    }
    onState(cb: (s: string) => void) {
      handlers.state = cb;
    }
    start(token: string) {
      calls.start(token);
    }
    stop() {
      calls.stop();
    }
    send(frame: unknown) {
      return calls.send(frame) as boolean;
    }
    get isOpen() {
      return state.open;
    }
  }
  return { WsClient, __ws: { handlers, calls, state } };
});

jest.mock('../src/api', () => ({
  apiUploadKeys: jest.fn().mockRejectedValue(new Error('network in test')),
  apiGetPrekeyBundle: jest.fn().mockRejectedValue(new Error('network in test')),
  apiDeleteAccount: jest.fn().mockRejectedValue(new Error('network in test')),
  apiCreateAttachment: jest.fn().mockRejectedValue(new Error('network in test')),
  apiGetAttachmentUrl: jest.fn().mockRejectedValue(new Error('network in test')),
  uploadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
  downloadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
  apiWsTicket: jest.fn().mockRejectedValue(new Error('network in test')),
}));

jest.mock('../src/decoy', () => ({
  syncDecoyProfile: jest.fn(async () => undefined),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { GROUP_MAX_MEMBERS } from '@tacendum/shared/group-envelope';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import {
  createRoom,
  GroupCreateScreen,
} from '../src/screens/GroupCreateScreen';
import { session } from '../src/session';

// The invitations drain through the born-empty bucket (~3.83 tokens/s), so
// the create tests spend real seconds — close enough to Jest's DEFAULT 5 s
// per-test deadline for worker-scheduling stalls to expire it while nothing
// is wrong. Measured, pinned to the efficiency cores: the create test times
// out mid-act and the two RENDER-ONLY tests after it cascade-fail at
// `tree.root` — three false failures from one stall. Assertion deadlines are
// bounded in polls (see waitForSent); this ceiling is only the backstop
// against a genuine hang.
jest.setTimeout(120_000);

// --- the real engine, bound under the recorded mock -------------------------

type Row = Record<string, unknown>;
interface Engine {
  prepare(sql: string): { all(...args: unknown[]): Row[] };
  close(): void;
}
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (p: string) => Engine;
};

interface FakeDb {
  name: string;
  execute: jest.Mock;
  close: jest.Mock;
}
const sqlite = jest.requireMock('@op-engineering/op-sqlite') as {
  open: (o: { name: string }) => FakeDb;
  __sqlite: { instances: Map<string, FakeDb>; reset: () => void };
};
const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
  encryptText: jest.Mock;
  hasSession: jest.Mock;
  decryptEnvelope: jest.Mock;
  randomBytes: jest.Mock;
};
const ws = (
  jest.requireMock('../src/ws') as {
    __ws: {
      handlers: { frame?: (f: unknown) => void };
      calls: { send: jest.Mock };
      state: { open: boolean };
    };
  }
).__ws;

let engine: Engine;

function bindRealEngine(): void {
  engine = new DatabaseSync(':memory:');
  const instance = sqlite.open({ name: 'tacendum.sqlite' });
  instance.execute.mockImplementation(
    async (sql: unknown, params?: unknown[]) => {
      const args = (params ?? []).map(p => (p === undefined ? null : p));
      const rows = engine.prepare(String(sql)).all(...args);
      const changes = engine.prepare('SELECT changes() AS c').all()[0]!
        .c as number;
      return { rows, rowsAffected: changes };
    },
  );
}

const q = (sql: string, ...args: unknown[]): Row[] =>
  engine.prepare(sql).all(...args);
/** A machine this device recorded (the `machine_peers` row an earlier
 * build wrote when the server confirmed it), seeded straight into the store:
 * this build writes that table only when a Disconnect is confirmed. */
const recordMachine = (id: string, at: number): void => {
  q(
    'INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, ?) ON CONFLICT(peerId) DO NOTHING',
    id,
    at,
  );
};

// --- ids --------------------------------------------------------------------

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('ME');
const BEN = pad('BEN');
const CARA = pad('CARA');
const EVE = pad('EVE');

const PROFILE: db.ProfileRow = {
  userId: ME,
  registrationId: 7,
  displayName: '',
  about: '',
  avatarB64: '',
  profileVersion: 0,
};

async function flush(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

/** Every `send`-type frame the socket saw, in order. */
function sentFrames(): { to: string; msgType: string; payload: string }[] {
  return ws.calls.send.mock.calls
    .map(c => c[0] as { type: string; to?: string; msgType?: string; payload?: string })
    .filter(f => f.type === 'send') as {
    to: string;
    msgType: string;
    payload: string;
  }[];
}

/**
 * Invitations are room-scoped fan-out LEGS now, not 1:1 sends, so they drain
 * through the pacing bucket — born empty, ~3.8 tokens/s plus jitter —
 * instead of leaving synchronously. Real timers here (this suite drives a
 * real engine through real awaits), so the drain is awaited by polling on
 * the CONDITION with the budget counted in POLLS, never wall-clock: each
 * poll is one 25 ms timer grant from the same queue the drain's own timers
 * ride, so a stalled worker delays both together instead of expiring the
 * wait (a Date.now() deadline here failed under parallel-worker load).
 * 240 polls is the old 6 s at nominal speed; on exhaustion it returns and
 * lets the caller's assertion fail loudly.
 */
async function waitForSent(n: number, maxPolls = 240): Promise<void> {
  for (let poll = 0; sentFrames().length < n; poll++) {
    if (poll >= maxPolls) return; // let the assertion fail loudly
    await new Promise<void>(resolve => setTimeout(() => resolve(), 25));
    await flush();
  }
}

/** The grp.new plaintexts handed to the ratchet, by recipient. */
function invitesComposedFor(): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const call of crypto.encryptText.mock.calls) {
    const [, peer, plaintext] = call as [string, string, string];
    try {
      const parsed = JSON.parse(plaintext) as Row;
      if (parsed.tcm === 'grp.new') out.set(peer, parsed);
    } catch {
      // profile cards etc.
    }
  }
  return out;
}

beforeEach(async () => {
  messaging.stop();
  await db.close();
  crypto.__keychain.clear();
  sqlite.__sqlite.reset();
  crypto.encryptText.mockReset();
  crypto.encryptText.mockResolvedValue({ msgType: 'ciphertext', payload: 'AAAA' });
  crypto.hasSession.mockReset();
  crypto.hasSession.mockResolvedValue(true);
  // The suite-wide randomBytes stand-in is position-deterministic, which was
  // fine while nothing here minted wire ids — but every fan-out leg's msgId
  // is 26 characters of CSPRNG, and identical draws collide on the
  // outbox PRIMARY KEY. Distinct draws, still deterministic per test.
  let draw = 0;
  crypto.randomBytes.mockImplementation(async (count: number) => {
    draw += 1;
    const out = new Uint8Array(count);
    for (let i = 0; i < count; i++) out[i] = (i * 37 + 11 + draw * 53) % 256;
    return out;
  });
  ws.calls.send.mockClear();
  ws.state.open = true;
  session.setMode('real');
  db.setWorkspace('real');
  bindRealEngine();
  crypto.__keychain.set('authToken', 'token-1');
  await db.initDb();
  await messaging.start(ME);
  await flush();
  ws.calls.send.mockClear();
});

afterEach(async () => {
  messaging.stop();
  await db.close();
  engine.close();
  session.setMode('real');
  db.setWorkspace('real');
});

// ---------------------------------------------------------------------------

describe('createRoom — the anchor, the roster, and the fan-out', () => {
  test('anchors ME as owner, seeds every seat, and invites each member — never the room id — on the wire', async () => {
    await db.upsertChat(BEN, 'Ben');
    await db.upsertChat(CARA, 'Cara');

    const { groupId, failed } = await createRoom(ME, 'Kitchen', [BEN, CARA]);
    await flush();
    await waitForSent(2); // paced legs, not synchronous 1:1 sends

    expect(failed).toEqual([]);

    // The anchor: MYSELF as owner, written once.
    expect(q(`SELECT ownerId, name FROM groups WHERE groupId = ?`, groupId))
      .toEqual([{ ownerId: ME, name: 'Kitchen' }]);

    // The roster: every seat including mine, `in`, in MY lane — the same
    // slots a member's phone derives from the grp.new it accepts.
    expect(
      q(
        `SELECT memberId, writerId, state FROM group_members
         WHERE groupId = ? ORDER BY memberId`,
        groupId,
      ),
    ).toEqual(
      [BEN, CARA, ME]
        .sort()
        .map(memberId => ({ memberId, writerId: ME, state: 'in' })),
    );

    // The conversation exists as a room, not a person.
    expect(
      q(`SELECT kind, groupName FROM chats WHERE peerId = ?`, groupId),
    ).toEqual([{ kind: 'group', groupName: 'Kitchen' }]);

    // Its first row is the attributed grp.new, previewed honestly. 'pending'
    // now, not 'sent': the row is the fan-out's parent (one row, N legs, one
    // transaction), and aggregateFanoutStatus settles it from the leg
    // ledger once every leg receipts or fails — no receipt ever arrives in
    // this harness, so pending is the truthful state.
    const rows = q(
      `SELECT direction, authorId, status FROM messages WHERE peerId = ?`,
      groupId,
    );
    expect(rows).toEqual([
      { direction: 'out', authorId: ME, status: 'pending' },
    ]);
    expect(
      q(`SELECT lastMessageText FROM chats WHERE peerId = ?`, groupId),
    ).toEqual([{ lastMessageText: 'New group' }]);

    // The wire: one encrypted frame per member; the plaintext grp.new that
    // reached the ratchet names the room, the roster and my seq for BOTH
    // members; and NO frame is addressed to the room id.
    const frames = sentFrames();
    expect(frames.map(f => f.to).sort()).toEqual([BEN, CARA].sort());
    expect(frames.every(f => f.to !== groupId)).toBe(true);
    const composed = invitesComposedFor();
    for (const member of [BEN, CARA]) {
      const invite = composed.get(member);
      expect(invite).toBeDefined();
      expect(invite!.g).toBe(groupId);
      expect(invite!.nm).toBe('Kitchen');
      expect((invite!.ms as string[]).sort()).toEqual([BEN, CARA, ME].sort());
    }
  });

  test('createRoom classes nobody: no ic on any invite, no class on any seed slot, not even for a member recorded as a machine afterwards', async () => {
    await db.upsertChat(BEN, 'Ben');
    await db.upsertChat(CARA, 'Claude · laptop');

    const { groupId, failed } = await createRoom(ME, 'Kitchen', [BEN, CARA]);
    await flush();
    await waitForSent(2);
    expect(failed).toEqual([]);
    // Recorded as a machine only after the room was made: the one way such a
    // room arises now, since a recorded machine cannot be invited. Nothing
    // the room already sent or stored gains a class from it.
    recordMachine(CARA, Date.now());

    const composed = invitesComposedFor();
    for (const member of [BEN, CARA]) {
      expect('ic' in composed.get(member)!).toBe(false);
    }
    expect(
      q(
        `SELECT memberId, class FROM group_members
         WHERE groupId = ? ORDER BY memberId`,
        groupId,
      ),
    ).toEqual([BEN, CARA, ME].sort().map(memberId => ({ memberId, class: null })));
  });

  test('a room of humans alone carries NO ic — absent is the safe default', async () => {
    await db.upsertChat(BEN, 'Ben');
    const { groupId } = await createRoom(ME, 'Humans', [BEN]);
    await flush();
    await waitForSent(1);
    expect(groupId).toBeDefined();
    const invite = invitesComposedFor().get(BEN)!;
    expect('ic' in invite).toBe(false);
  });

  test('a 13th seat is refused in the composer, before anything is written or sent', async () => {
    const many = Array.from({ length: GROUP_MAX_MEMBERS }, (_, i) =>
      pad(`X${i}Z`),
    );
    // Fixture sanity: this IS one over the cap once ME is counted.
    expect(many.length + 1).toBe(GROUP_MAX_MEMBERS + 1);

    await expect(createRoom(ME, 'Kitchen', many)).rejects.toThrow(`A group can have up to ${GROUP_MAX_MEMBERS} members, including you.`);

    expect(q(`SELECT groupId FROM groups`)).toEqual([]);
    expect(q(`SELECT groupId FROM group_members`)).toEqual([]);
    expect(q(`SELECT groupId FROM group_counters`)).toEqual([]);
    expect(q(`SELECT peerId FROM chats`)).toEqual([]);
    expect(sentFrames()).toEqual([]);
  });

  test('a room that would contain someone this iPhone blocks is never made', async () => {
    await db.upsertChat(BEN, 'Ben');
    await db.blockPeer(EVE, Date.now());

    await expect(createRoom(ME, 'Kitchen', [BEN, EVE])).rejects.toThrow();

    expect(q(`SELECT groupId FROM groups`)).toEqual([]);
    expect(q(`SELECT groupId FROM group_counters`)).toEqual([]);
    expect(sentFrames()).toEqual([]);
    // The block itself is untouched.
    expect(q(`SELECT peerId FROM blocked_peers`)).toEqual([{ peerId: EVE }]);
  });

  test('one failed invitation is named, the others still go out, and the roster keeps the seat', async () => {
    await db.upsertChat(BEN, 'Ben');
    await db.upsertChat(CARA, 'Cara');
    crypto.encryptText.mockImplementation(
      async (_self: string, peer: string) => {
        if (peer === CARA) throw new Error('ratchet said no');
        return { msgType: 'ciphertext', payload: 'AAAA' };
      },
    );

    const { groupId, failed } = await createRoom(ME, 'Kitchen', [BEN, CARA]);
    await flush();
    await waitForSent(1); // Ben's paced leg

    expect(failed.map(f => f.peerId)).toEqual([CARA]);
    // Ben's invitation still went out.
    expect(sentFrames().map(f => f.to)).toContain(BEN);
    // Cara's seat is still on the roster: the roster is the owner's claim,
    // and silently shrinking it would be the exact omission.
    expect(
      q(
        `SELECT memberId FROM group_members WHERE groupId = ? AND memberId = ?`,
        groupId,
        CARA,
      ),
    ).toEqual([{ memberId: CARA }]);
  });
});

// ---------------------------------------------------------------------------

async function render(
  element: React.ReactElement,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(element);
  });
  await ReactTestRenderer.act(async () => {
    await flush();
  });
  return tree;
}

function byId(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(n => n.props.testID === id);
}

describe('GroupCreateScreen — the composer', () => {
  test('name it, pick two people, create: the room exists and the screen hands the ULID onward', async () => {
    await db.upsertChat(BEN, 'Ben');
    await db.upsertChat(CARA, 'Cara');
    const onOpenRoom = jest.fn();

    const tree = await render(
      <GroupCreateScreen
        profile={PROFILE}
        onBack={jest.fn()}
        onOpenRoom={onOpenRoom}
      />,
    );

    // Fixture sanity: both people are pickable.
    expect(byId(tree, `room-pick-${BEN}`).length).toBeGreaterThan(0);
    expect(byId(tree, `room-pick-${CARA}`).length).toBeGreaterThan(0);

    await ReactTestRenderer.act(async () => {
      byId(tree, 'room-name-input')[0].props.onChangeText('Kitchen');
    });
    await ReactTestRenderer.act(async () => {
      byId(tree, `room-pick-${BEN}`)[0].props.onPress();
    });
    await ReactTestRenderer.act(async () => {
      byId(tree, `room-pick-${CARA}`)[0].props.onPress();
    });
    await ReactTestRenderer.act(async () => {
      byId(tree, 'room-create')[0].props.onPress();
      await flush();
    });

    expect(onOpenRoom).toHaveBeenCalledTimes(1);
    const groupId = onOpenRoom.mock.calls[0][0] as string;
    expect(groupId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(q(`SELECT ownerId FROM groups WHERE groupId = ?`, groupId)).toEqual([
      { ownerId: ME },
    ]);
    await ReactTestRenderer.act(async () => {
      await waitForSent(2); // the invitations drain through the pacing bucket
    });
    expect(sentFrames().map(f => f.to).sort()).toEqual([BEN, CARA].sort());

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('the screen closes the room at the cap: the 12th seat is the last, the next row is disabled and refuses the press', async () => {
    const people = Array.from({ length: GROUP_MAX_MEMBERS }, (_, i) =>
      pad(`P${i}Z`),
    );
    for (const id of people) await db.upsertChat(id, `P ${id.slice(1, 3)}`);

    const tree = await render(
      <GroupCreateScreen
        profile={PROFILE}
        onBack={jest.fn()}
        onOpenRoom={jest.fn()}
      />,
    );

    // Pick the first eleven: with me that is a full room of twelve.
    for (const id of people.slice(0, GROUP_MAX_MEMBERS - 1)) {
      await ReactTestRenderer.act(async () => {
        byId(tree, `room-pick-${id}`)[0].props.onPress();
      });
    }
    expect(byId(tree, 'room-cap-note').length).toBeGreaterThan(0);

    const last = people[GROUP_MAX_MEMBERS - 1];
    const lastRow = byId(tree, `room-pick-${last}`)[0];
    expect(lastRow.props.accessibilityState.disabled).toBe(true);
    // Behaviour, not the flag: even a press that slips through changes
    // nothing — the 13th seat does not exist.
    await ReactTestRenderer.act(async () => {
      lastRow.props.onPress();
    });
    expect(byId(tree, `room-picked-${last}`).length).toBe(0);
    // The eleven picked seats are still exactly eleven.
    const picked = people.filter(
      id => byId(tree, `room-picked-${id}`).length > 0,
    );
    expect(picked.length).toBe(GROUP_MAX_MEMBERS - 1);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('the honest limits sit behind the ⓘ: owner-only membership, leave-any-time, and the server line, unsoftened', async () => {
    await db.upsertChat(BEN, 'Ben');
    const tree = await render(
      <GroupCreateScreen
        profile={PROFILE}
        onBack={jest.fn()}
        onOpenRoom={jest.fn()}
      />,
    );

    // Behind the toggle, not inline.
    expect(byId(tree, 'room-about-body').length).toBe(0);
    await ReactTestRenderer.act(async () => {
      byId(tree, 'room-about')[0].props.onPress();
    });
    const texts = tree.root
      .findAllByType(require('react-native').Text)
      .map(n =>
        Array.isArray(n.props.children)
          ? n.props.children.join('')
          : String(n.props.children ?? ''),
      )
      .join('\n');
    // The reader is the creator, and the role stays with them.
    expect(texts).toContain(
      'Only you will be able to add or remove members: a group stays with its creator.',
    );
    expect(texts).toContain('Anyone can leave whenever they like');
    expect(texts).toContain('Tacendum encrypts the group name, member list and messages.');
    expect(texts).toContain('Each member gets an encrypted copy.');
    expect(texts).toContain('The server still sees where each copy goes, so someone who runs it can work out who’s in the group.');

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('the introduction says what a group is and limits messages to the time someone is a member', async () => {
    await db.upsertChat(BEN, 'Ben');
    const tree = await render(
      <GroupCreateScreen
        profile={PROFILE}
        onBack={jest.fn()}
        onOpenRoom={jest.fn()}
      />,
    );
    const { Text } = require('react-native') as typeof import('react-native');
    const texts = tree.root
      .findAllByType(Text)
      .map(n =>
        Array.isArray(n.props.children)
          ? n.props.children.join('')
          : String(n.props.children ?? ''),
      );
    expect(texts).toContain(
      'A group is a shared chat for the people you choose. Members can see messages sent while they’re in the group.',
    );

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('the header previews the room as a RoomMark: the people icon and no letters, whatever the name field holds', async () => {
    await db.upsertChat(BEN, 'Ben');
    const { StyleSheet, Text } = require('react-native') as typeof import('react-native');
    const { themeTokens } = require('../src/theme') as typeof import('../src/theme');
    const theme = themeTokens();
    const tree = await render(
      <GroupCreateScreen
        profile={PROFILE}
        onBack={jest.fn()}
        onOpenRoom={jest.fn()}
      />,
    );

    // The room's own mark at hero size, from the first paint: the circle
    // with the people icon, never a person's letters.
    // The host View: RoomMark carries the testID on itself and on the View
    // it draws, and the styles land on the View.
    const mark = () =>
      tree.root.findAll(
        n => n.props.testID === 'room-preview-mark' && typeof n.type === 'string',
      )[0]!;
    expect(mark()).toBeDefined();
    expect(StyleSheet.flatten(mark().props.style).width).toBe(
      theme.layout.avatar.hero,
    );
    const { Icon } = require('../src/ui/Icon') as typeof import('../src/ui/Icon');
    const drawn = () => ({
      icon: mark().findByType(Icon).props.name,
      letters: mark().findAllByType(Text).length,
    });

    expect(drawn()).toEqual({ icon: 'people', letters: 0 });
    await ReactTestRenderer.act(async () => {
      byId(tree, 'room-name-input')[0].props.onChangeText('Kitchen Table');
    });
    expect(drawn()).toEqual({ icon: 'people', letters: 0 });
    await ReactTestRenderer.act(async () => {
      byId(tree, 'room-name-input')[0].props.onChangeText('Book club');
    });
    expect(drawn()).toEqual({ icon: 'people', letters: 0 });

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });
});

/**
 * The composer's three quiet gaps: the picks lived only as dots down a list
 * that scrolls, a disabled Create button said nothing about why, an
 * identity-changed row sat wherever the sort put it, and people this iPhone
 * blocks vanished from the list without a word. */
describe('GroupCreateScreen — the picks, the disabled button, the review group', () => {
  const DAN = pad('DAN');
  const { Text } = require('react-native') as typeof import('react-native');

  function texts(tree: ReactTestRenderer.ReactTestRenderer): string {
    return tree.root
      .findAllByType(Text)
      .map(n => {
        const kids = n.props.children;
        return Array.isArray(kids) ? kids.join('') : String(kids ?? '');
      })
      .join('\n');
  }

  /** testIDs in tree order, deduplicated — a testID lands on a Pressable
   * and on the host View it draws. */
  function idsInOrder(
    tree: ReactTestRenderer.ReactTestRenderer,
    match: (id: string) => boolean,
  ): string[] {
    const seen: string[] = [];
    for (const n of tree.root.findAll(
      node => typeof node.props.testID === 'string' && match(node.props.testID),
    )) {
      const id = n.props.testID as string;
      if (!seen.includes(id)) seen.push(id);
    }
    return seen;
  }

  async function mount(): Promise<ReactTestRenderer.ReactTestRenderer> {
    return render(
      <GroupCreateScreen
        profile={PROFILE}
        onBack={jest.fn()}
        onOpenRoom={jest.fn()}
      />,
    );
  }

  test('accounts this phone holds a record of as AI agents are not offered', async () => {
    await db.upsertChat(BEN, 'Ben');
    await db.upsertChat(CARA, 'Recorded machine');
    await db.upsertChat(DAN, 'Shared-with agent');
    recordMachine(CARA, Date.now());
    await db.setAgentConsent(DAN, 'consented', Date.now());
    const tree = await mount();
    expect(byId(tree, `room-pick-${BEN}`).length).toBeGreaterThan(0);
    expect(byId(tree, `room-pick-${CARA}`).length).toBe(0);
    expect(byId(tree, `room-pick-${DAN}`).length).toBe(0);
  });

  test('picked people show as a chip strip under the counter, and a chip un-picks', async () => {
    await db.upsertChat(BEN, 'Ben');
    await db.upsertChat(CARA, 'Cara');
    const tree = await mount();

    // Nothing picked: no strip, and nobody blocked: no omission line.
    expect(byId(tree, 'room-picks').length).toBe(0);
    expect(byId(tree, 'room-blocked-note').length).toBe(0);

    await ReactTestRenderer.act(async () => {
      byId(tree, `room-pick-${BEN}`)[0].props.onPress();
    });
    await ReactTestRenderer.act(async () => {
      byId(tree, `room-pick-${CARA}`)[0].props.onPress();
    });
    expect(byId(tree, 'room-picks').length).toBeGreaterThan(0);
    expect(byId(tree, `room-chip-${BEN}`).length).toBeGreaterThan(0);
    expect(byId(tree, `room-chip-${CARA}`).length).toBeGreaterThan(0);
    expect(texts(tree)).toContain('Ben');
    expect(texts(tree)).toContain('Cara');

    // The chip is the removal affordance: Ben leaves the picks, his row's
    // seat empties, the strip keeps Cara.
    await ReactTestRenderer.act(async () => {
      byId(tree, `room-chip-${BEN}`)[0].props.onPress();
    });
    expect(byId(tree, `room-chip-${BEN}`).length).toBe(0);
    expect(byId(tree, `room-picked-${BEN}`).length).toBe(0);
    expect(byId(tree, `room-chip-${CARA}`).length).toBeGreaterThan(0);
    expect(byId(tree, `room-picked-${CARA}`).length).toBeGreaterThan(0);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('the disabled Create button says why, and the line leaves once it is enabled', async () => {
    await db.upsertChat(BEN, 'Ben');
    const tree = await mount();
    const hint = () => {
      const nodes = byId(tree, 'room-create-hint');
      return nodes.length === 0 ? null : (nodes[0].props.children as string);
    };

    // Both missing.
    expect(hint()).toBe('Name the group and pick at least one person.');

    // A name, nobody picked.
    await ReactTestRenderer.act(async () => {
      byId(tree, 'room-name-input')[0].props.onChangeText('Kitchen');
    });
    expect(hint()).toBe('Pick at least one person.');

    // Somebody picked, no name.
    await ReactTestRenderer.act(async () => {
      byId(tree, 'room-name-input')[0].props.onChangeText('');
    });
    await ReactTestRenderer.act(async () => {
      byId(tree, `room-pick-${BEN}`)[0].props.onPress();
    });
    expect(hint()).toBe('Give the group a name first.');

    // Both present: the button is live and the line is gone.
    await ReactTestRenderer.act(async () => {
      byId(tree, 'room-name-input')[0].props.onChangeText('Kitchen');
    });
    expect(hint()).toBeNull();

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('identity-changed rows sit last, under a "Needs review" label that exists only for them', async () => {
    await db.upsertChat(BEN, 'Ben');
    await db.upsertChat(CARA, 'Cara');
    await db.upsertChat(DAN, 'Dan');
    // Give the chat list an explicit order: relying on the three upserts'
    // Date.now() values made Cara and Dan swap whenever their inserts crossed
    // a millisecond boundary under full-suite load. Ben's latest message puts
    // him first before the stable review-group sort moves him to the end.
    await db.touchChat(BEN, 'Latest', 3000);
    await db.touchChat(CARA, 'Middle', 2000);
    await db.touchChat(DAN, 'Oldest', 1000);
    await db.setIdentityChanged(BEN, Date.now());
    const tree = await mount();

    const order = idsInOrder(
      tree,
      id => id === 'room-needs-review' || id.startsWith('room-pick-'),
    );
    expect(order).toEqual([
      `room-pick-${CARA}`,
      `room-pick-${DAN}`,
      'room-needs-review',
      `room-pick-${BEN}`,
    ]);
    // Still closed, still explained.
    expect(byId(tree, `room-pick-${BEN}`)[0].props.accessibilityState.disabled).toBe(true);
    expect(texts(tree)).toContain('Their safety number changed. Review it in your chat with them before adding them.');

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });

    // Nobody to review: no label.
    await db.setIdentityChanged(BEN, null);
    const clean = await mount();
    expect(byId(clean, 'room-needs-review').length).toBe(0);
    await ReactTestRenderer.act(() => {
      clean.unmount();
    });
  });

  test('someone this iPhone blocks is left off the list, and one line says so', async () => {
    await db.upsertChat(BEN, 'Ben');
    await db.upsertChat(EVE, 'Eve');
    await db.blockPeer(EVE, Date.now());
    const tree = await mount();

    expect(byId(tree, `room-pick-${EVE}`).length).toBe(0);
    expect(byId(tree, `room-pick-${BEN}`).length).toBeGreaterThan(0);
    expect(byId(tree, 'room-blocked-note').length).toBeGreaterThan(0);
    expect(texts(tree)).toContain('blocked');

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });
});

/**
 * Who may join is decided when the room is made, from the records as they
 * are then, not from the list the picker drew earlier: a linked device's
 * machine list, a Disconnect or a room message can record someone as an AI
 * agent in between, and a record that cannot be read decides nothing. A
 * refused room is refused before an id is minted, a sequence number
 * reserved or anything written or sent.
 */
describe('who may join is checked when the room is made', () => {
  const { Text } = require('react-native') as typeof import('react-native');
  // This file restores no spies on its own; these restore the ones below.
  const spies: jest.SpyInstance[] = [];
  const failRecognisedAgentsRead = (): void => {
    spies.push(
      jest.spyOn(db, 'listRecognisedAgents').mockRejectedValue(new Error('records unreadable')),
    );
  };
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  function texts(tree: ReactTestRenderer.ReactTestRenderer): string {
    return tree.root
      .findAllByType(Text)
      .map(n => {
        const kids = n.props.children;
        return Array.isArray(kids) ? kids.join('') : String(kids ?? '');
      })
      .join('\n');
  }

  const nothingMade = (): void => {
    expect(q(`SELECT groupId FROM groups`)).toEqual([]);
    expect(q(`SELECT groupId FROM group_members`)).toEqual([]);
    expect(q(`SELECT groupId FROM group_counters`)).toEqual([]);
    expect(q(`SELECT peerId FROM chats WHERE kind = 'group'`)).toEqual([]);
    expect(q(`SELECT msgId FROM outbox`)).toEqual([]);
    expect(sentFrames()).toEqual([]);
  };

  async function mount(): Promise<ReactTestRenderer.ReactTestRenderer> {
    return render(
      <GroupCreateScreen profile={PROFILE} onBack={jest.fn()} onOpenRoom={jest.fn()} />,
    );
  }

  async function nameAndPick(
    tree: ReactTestRenderer.ReactTestRenderer,
    ids: readonly string[],
  ): Promise<void> {
    await ReactTestRenderer.act(async () => {
      byId(tree, 'room-name-input')[0].props.onChangeText('Kitchen');
    });
    for (const id of ids) {
      await ReactTestRenderer.act(async () => {
        byId(tree, `room-pick-${id}`)[0].props.onPress();
      });
    }
  }

  async function pressCreate(tree: ReactTestRenderer.ReactTestRenderer): Promise<void> {
    await ReactTestRenderer.act(async () => {
      byId(tree, 'room-create')[0].props.onPress();
      await flush();
    });
    await ReactTestRenderer.act(async () => {
      await flush();
    });
  }

  test('createRoom refuses someone recorded as a machine, naming them, and makes nothing', async () => {
    await db.upsertChat(BEN, 'Ben');
    await db.upsertChat(CARA, 'Claude · laptop');
    recordMachine(CARA, Date.now());

    await expect(createRoom(ME, 'Kitchen', [BEN, CARA])).rejects.toMatchObject({
      name: 'RoomMemberRefusedError',
      reason: 'ai_agent',
      agentIds: [CARA],
    });
    nothingMade();
  });

  test('createRoom refuses when the records that decide it cannot be read, and makes nothing', async () => {
    await db.upsertChat(BEN, 'Ben');
    failRecognisedAgentsRead();

    await expect(createRoom(ME, 'Kitchen', [BEN])).rejects.toMatchObject({
      name: 'RoomMemberRefusedError',
      reason: 'unchecked',
    });
    nothingMade();
  });

  test('picked, then recorded as a machine before Create: the screen says why, unpicks them and makes nothing; the person picked with them can still have the room', async () => {
    await db.upsertChat(BEN, 'Ben');
    await db.upsertChat(CARA, 'Claude · laptop');
    const onOpenRoom = jest.fn();
    const tree = await render(
      <GroupCreateScreen profile={PROFILE} onBack={jest.fn()} onOpenRoom={onOpenRoom} />,
    );
    await nameAndPick(tree, [BEN, CARA]);
    // A linked device's list, or this phone, records Cara now.
    recordMachine(CARA, Date.now());
    await pressCreate(tree);

    expect(onOpenRoom).not.toHaveBeenCalled();
    nothingMade();
    expect(texts(tree)).toContain(
      'Tacendum no longer works with AI agents, so Claude · laptop can’t join. The group wasn’t created.',
    );
    expect(byId(tree, `room-chip-${CARA}`)).toHaveLength(0);
    expect(byId(tree, `room-chip-${BEN}`).length).toBeGreaterThan(0);

    // The eligible person alone: the room is made, and only Ben is invited.
    await pressCreate(tree);
    expect(onOpenRoom).toHaveBeenCalledTimes(1);
    const groupId = onOpenRoom.mock.calls[0][0] as string;
    expect(
      q(`SELECT memberId, class FROM group_members WHERE groupId = ? ORDER BY memberId`, groupId),
    ).toEqual([BEN, ME].sort().map(memberId => ({ memberId, class: null })));
    await ReactTestRenderer.act(async () => {
      await waitForSent(1);
    });
    expect(sentFrames().map(f => f.to)).toEqual([BEN]);
    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('records that cannot be read when Create is pressed: the screen says so and makes nothing', async () => {
    await db.upsertChat(BEN, 'Ben');
    const tree = await mount();
    await nameAndPick(tree, [BEN]);
    failRecognisedAgentsRead();
    await pressCreate(tree);

    nothingMade();
    expect(texts(tree)).toContain(
      'Tacendum couldn’t check who can join, so the group wasn’t created. Try again.',
    );
    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('records that cannot be read when the list is drawn: nobody is offered, and the screen says why', async () => {
    await db.upsertChat(BEN, 'Ben');
    await db.upsertChat(CARA, 'Claude · laptop');
    recordMachine(CARA, Date.now());
    failRecognisedAgentsRead();
    const tree = await mount();

    expect(byId(tree, `room-pick-${BEN}`)).toHaveLength(0);
    expect(byId(tree, `room-pick-${CARA}`)).toHaveLength(0);
    expect(texts(tree)).toContain('Tacendum couldn’t check who can join a group. Try again later.');
    expect(texts(tree)).not.toContain('A group is made from people you already talk to.');
    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });
});

describe('GroupCreateScreen — how it is drawn', () => {
  const { StyleSheet, Text, TextInput } = require('react-native') as typeof import('react-native');
  const { ThemeProvider, themeTokens } = require('../src/theme') as typeof import('../src/theme');
  const recipes = require('../src/ui/recipes') as typeof import('../src/ui/recipes');
  const { Avatar } = require('../src/ui/Avatar') as typeof import('../src/ui/Avatar');
  const { Icon } = require('../src/ui/Icon') as typeof import('../src/ui/Icon');
  const { PrimaryButton } = require('../src/ui/primitives') as typeof import('../src/ui/primitives');
  const t = themeTokens('light');
  const styleOf = (node: { props: { style?: unknown } }) =>
    (StyleSheet.flatten(node.props.style as never) ?? {}) as Record<string, unknown>;
  const host = (tree: ReactTestRenderer.ReactTestRenderer, id: string) =>
    tree.root.findAll(n => n.props.testID === id && typeof n.type === 'string');

  async function screen() {
    await db.upsertChat(BEN, 'Ben');
    await db.upsertChat(CARA, 'Cara');
    return render(
      <GroupCreateScreen profile={PROFILE} onBack={jest.fn()} onOpenRoom={jest.fn()} />,
    );
  }

  test('the circle and the labelled name field stand at the top, and what a group is follows as a muted line', async () => {
    const tree = await screen();
    const words = tree.root.findAllByType(Text).map(n => n.props.children);
    const at = (w: string) => words.indexOf(w);
    expect(at('Group name')).toBeGreaterThanOrEqual(0);
    expect(at('Group name')).toBeLessThan(
      at('A group is a shared chat for the people you choose. Members can see messages sent while they’re in the group.'),
    );
    // The mark comes before the field in the tree.
    const order = tree.root
      .findAll(
        n =>
          typeof n.type === 'string' &&
          (n.props.testID === 'room-preview-mark' || n.props.testID === 'room-name-input'),
      )
      .map(n => n.props.testID);
    expect(order).toEqual(['room-preview-mark', 'room-name-input']);
    const label = tree.root.findAllByType(Text).find(n => n.props.children === 'Group name')!;
    expect(styleOf(label)).toMatchObject({ ...t.type.secondary, color: t.color.inkMuted });
    const intro = tree.root
      .findAllByType(Text)
      .find(n => String(n.props.children).startsWith('A group is a shared chat'))!;
    expect(styleOf(intro)).toMatchObject({ ...t.type.secondary, color: t.color.inkMuted });
    const field = () => tree.root.findByType(TextInput);
    expect(styleOf(field())).toMatchObject(recipes.field(t));
    expect(field().props.placeholderTextColor).toBe(recipes.placeholderColor(t));
    await ReactTestRenderer.act(async () => {
      field().props.onFocus();
    });
    expect(styleOf(field())).toMatchObject({ ...recipes.field(t), ...recipes.fieldFocused(t) });
    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('Members is a group heading with the count of seats at its end', async () => {
    const tree = await screen();
    expect(styleOf(host(tree, 'room-members-heading')[0]!)).toMatchObject({
      ...t.type.sectionTitle,
      color: t.color.inkMuted,
      marginHorizontal: 0,
    });
    expect(styleOf(host(tree, 'room-seat-count')[0]!)).toMatchObject(t.type.rowMeta);
    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test.each(['light', 'dark'] as const)('in %s, a person without a name takes the same body face and circle as named people', async mode => {
    await db.upsertChat(BEN);
    const tokens = themeTokens(mode);
    const tree = await render(
      <ThemeProvider mode={mode}>
        <GroupCreateScreen profile={PROFILE} onBack={jest.fn()} onOpenRoom={jest.fn()} />
      </ThemeProvider>,
    );
    const row = host(tree, `room-pick-${BEN}`)[0]!;
    const label = row.findAllByType(Text).find(n => typeof n.props.children === 'string')!;
    expect(label.props.children).toBe(row.props.accessibilityLabel);
    expect(styleOf(label)).toMatchObject({ ...tokens.type.body, color: tokens.color.inkStrong });
    expect(row.findByType(Avatar).props.size).toBe(tokens.layout.avatar.person);
    await ReactTestRenderer.act(() => tree.unmount());
  });

  test('the people are person rows with a checkbox at the end: the field edge while open, pine with an onPine tick once picked', async () => {
    const tree = await screen();
    const row = () => host(tree, `room-pick-${BEN}`)[0]!;
    expect(styleOf(row()).minHeight).toBe(t.layout.rowHeight);
    expect(row().findAllByType(Avatar)[0]!.props.size).toBe(t.layout.avatar.person);
    const name = row().findAllByType(Text).find(n => n.props.children === 'Ben')!;
    expect(styleOf(name)).toMatchObject({ ...t.type.body, color: t.color.inkStrong });
    // The open seat: the last host view of the row is the empty box.
    const boxes = () =>
      row().findAll(
        n => typeof n.type === 'string' && styleOf(n).width === t.layout.checkbox,
      );
    expect(styleOf(boxes()[0]!)).toMatchObject({
      height: t.layout.checkbox,
      borderRadius: t.radius.checkbox,
      borderColor: t.color.lineField,
    });
    expect(boxes()[0]!.findAllByType(Icon)).toHaveLength(0);
    await ReactTestRenderer.act(async () => {
      byId(tree, `room-pick-${BEN}`)[0].props.onPress();
    });
    const picked = host(tree, `room-picked-${BEN}`)[0]!;
    expect(styleOf(picked)).toMatchObject({
      width: t.layout.checkbox,
      height: t.layout.checkbox,
      borderRadius: t.radius.checkbox,
      borderColor: t.color.pine,
      backgroundColor: t.color.pine,
    });
    expect(picked.findByType(Icon).props).toMatchObject({ name: 'checkmark', color: t.color.onPine });
    // A hairline from the name's left edge between two people.
    expect(styleOf(host(tree, 'room-separator')[0]!)).toMatchObject({
      marginLeft: t.layout.avatar.person + t.space.s5,
      height: t.hairline,
      backgroundColor: t.color.lineSoft,
    });
    expect(tree.root.findAllByType(PrimaryButton).map(n => n.props.testID)).toEqual(['room-create']);
    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });
});
