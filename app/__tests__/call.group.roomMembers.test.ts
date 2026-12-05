/**
 * The dial boundary of a room call never admits one of the room's AI agents.
 *
 * `addParticipant` folds the room again at dial time through the app's real
 * `roomMembers` dependency (src/call/index.ts), because a picker is a screen
 * and can be stale. That dependency leaves out the room's AI agents — a
 * member the owner's roster classes as an agent, or a machine this phone
 * recorded — so adding one is refused with `not_member`, and nothing is
 * dialled. A person in the room is added as before.
 *
 * Harness from call.wiring.test.ts: the real coordinator and wiring, the
 * native call module and the store mocked.
 */

import * as calling from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';

/** Real 26-character Crockford ULIDs (no I, L, O or U). */
const SELF = '01HQ5E1F00000000000000000A';
const OWNER = '01HQ0WNER00000000000000000';
const B = '01HQBBBB00000000000000000A';
const AGENT = '01HQAGENT00000000000000000';
const ROOM = '01HQR00M00000000000000000A';

const sqlite = (
  jest.requireMock('@op-engineering/op-sqlite') as {
    __sqlite: {
      instances: Map<string, { execute: jest.Mock }>;
      reset: () => void;
    };
  }
).__sqlite;

function answerWith(match: RegExp, rows: unknown[]): void {
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: unknown, params: unknown) => {
    if (match.test(String(sql))) return { rows };
    return base(sql, params);
  });
}

function withProfile(): void {
  answerWith(/SELECT key, value FROM profile/, [
    { key: 'userId', value: SELF },
    { key: 'registrationId', value: '42' },
  ]);
  answerWith(/SELECT value FROM profile WHERE key = 'userId'/, [
    { value: SELF },
  ]);
}

/** A room OWNER runs with this phone, B and AGENT in it. */
function withRoom(opts: { classed?: boolean; machine?: boolean }): void {
  answerWith(/SELECT groupId, ownerId, name FROM groups/, [
    { groupId: ROOM, ownerId: OWNER, name: 'Kitchen' },
  ]);
  answerWith(/FROM group_members/, [
    { memberId: OWNER, writerId: OWNER, seq: 1, state: 'in' },
    { memberId: SELF, writerId: OWNER, seq: 1, state: 'in' },
    { memberId: B, writerId: OWNER, seq: 2, state: 'in' },
    {
      memberId: AGENT,
      writerId: OWNER,
      seq: 3,
      state: 'in',
      ...(opts.classed ? { class: 'integration' } : {}),
    },
  ]);
  answerWith(/FROM machine_peers/, opts.machine ? [{ peerId: AGENT }] : []);
  answerWith(/SELECT DISTINCT authorId FROM messages/, []);
}

let teardown: (() => void) | undefined;

beforeEach(async () => {
  calling.resetCallingForTests();
  jest.clearAllMocks();
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  jest.spyOn(messaging, 'sendCallEnvelope').mockResolvedValue(undefined);
  jest.spyOn(messaging, 'sendGroupCallEnvelope').mockResolvedValue(undefined);
  jest.spyOn(messaging, 'isBlockedLocally').mockReturnValue(false);
  jest.spyOn(messaging, 'isPeerBlocked').mockReturnValue(false);
});

afterEach(async () => {
  teardown?.();
  teardown = undefined;
  calling.resetCallingForTests();
  jest.restoreAllMocks();
  await db.close();
});

async function roomCall(): Promise<void> {
  withProfile();
  teardown = await calling.startCalling();
  await calling.adoptWorkspaceForCalling();
  await calling.startGroupCall([OWNER], false, ROOM);
  await calling.groupCall().whenIdle();
  (messaging.sendGroupCallEnvelope as jest.Mock).mockClear();
}

const invitedPeers = (): string[] =>
  (messaging.sendGroupCallEnvelope as jest.Mock).mock.calls
    .filter(c => c[1]?.tcm === 'call.ginvite')
    .map(c => c[0] as string);

test.each([
  ["the owner's roster class", { classed: true }],
  ['a machine this phone recorded', { machine: true }],
] as const)(
  'adding an agent known from %s is refused as not a member, and nothing is dialled',
  async (_label, opts) => {
    withRoom(opts);
    await roomCall();
    await expect(
      calling.groupCall().addParticipant(AGENT),
    ).rejects.toMatchObject({
      name: 'GroupCallRefusedError',
      reason: 'not_member',
    });
    await calling.groupCall().whenIdle();
    expect(invitedPeers()).toEqual([]);
  },
);

test('adding a person in the room dials them', async () => {
  withRoom({ classed: true });
  await roomCall();
  await calling.groupCall().addParticipant(B);
  await calling.groupCall().whenIdle();
  expect(invitedPeers()).toEqual([B]);
});
