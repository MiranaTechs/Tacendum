/**
 * The Add sheet of a live room call never offers one of the room's AI
 * agents: a member the owner's roster classes as an agent, or a machine this
 * phone recorded. The people of the room who are not on the call yet are
 * offered as before. (The dial boundary behind the sheet refuses an agent on
 * its own: call.group.roomMembers.test.ts.)
 *
 * Harness from App.relockcall.test.tsx: the real App, unlocked with its
 * passcode, a room call started through the real coordinator.
 */

jest.mock('../src/ws', () => {
  const handlers: {
    frame?: (f: unknown) => void;
    state?: (s: string) => void;
  } = {};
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
    suspend() {
      calls.stop();
    }
    send(frame: unknown) {
      return calls.send(frame) as boolean;
    }
    get isOpen() {
      return false;
    }
  }
  return { WsClient, __ws: { handlers, calls } };
});

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { AppState } from 'react-native';
import App from '../App';
import * as api from '../src/api';
import * as calling from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { session } from '../src/session';

/** Real Crockford ULIDs — the shipped schemas validate every id. */
const SELF = '01HQ5E1F00000000000000000A';
const OWNER = '01HQ0WNER00000000000000000';
const BEN = '01HQBBBB00000000000000000A';
const AGENT = '01HQAGENT00000000000000000';
const ROOM = '01HQR00M00000000000000000A';

const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
  hasIdentity: jest.Mock;
};
interface FakeDb {
  execute: jest.Mock;
  close: jest.Mock;
}
const sqlite = (
  jest.requireMock('@op-engineering/op-sqlite') as {
    __sqlite: { reset: () => void; instances: Map<string, FakeDb> };
  }
).__sqlite;

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

async function press(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    tree.root.findByProps({ testID }).props.onPress();
  });
}

function answerWith(match: RegExp, rows: unknown[]): void {
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: unknown, params: unknown) => {
    if (match.test(String(sql))) return { rows };
    return base(sql, params);
  });
}

/** A room OWNER runs with this phone, BEN and AGENT in it. */
function withRoom(opts: { classed?: boolean; machine?: boolean }): void {
  answerWith(/SELECT groupId, ownerId, name FROM groups/, [
    { groupId: ROOM, ownerId: OWNER, name: 'Kitchen' },
  ]);
  answerWith(/FROM group_members/, [
    { memberId: OWNER, writerId: OWNER, seq: 1, state: 'in' },
    { memberId: SELF, writerId: OWNER, seq: 1, state: 'in' },
    { memberId: BEN, writerId: OWNER, seq: 2, state: 'in' },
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

beforeEach(async () => {
  calling.resetCallingForTests();
  messaging.stop();
  await db.close();
  db.setWorkspace('real');
  session.setMode('real');
  crypto.__keychain.clear();
  crypto.hasIdentity.mockResolvedValue(true);
  sqlite.reset();
  jest.clearAllMocks();
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((() => ({
      remove: jest.fn(),
    })) as unknown as typeof AppState.addEventListener);
  jest.spyOn(messaging, 'sendCallEnvelope').mockResolvedValue(undefined);
  jest.spyOn(messaging, 'sendGroupCallEnvelope').mockResolvedValue(undefined);
  jest.spyOn(messaging, 'isBlockedLocally').mockReturnValue(false);
  jest.spyOn(messaging, 'isPeerBlocked').mockReturnValue(false);
  jest
    .spyOn(api, 'apiTurnCredentials')
    .mockRejectedValue(new Error('no relay in tests'));
  crypto.__keychain.set('lock.enabled', '1');
  crypto.__keychain.set('lock.passcode', '123456');
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    while (mounted.length) mounted.pop()!.unmount();
  });
  calling.setSelfAccountId(null);
  calling.resetCallingForTests();
  jest.restoreAllMocks();
  crypto.hasIdentity.mockResolvedValue(false);
  await db.close();
});

async function openAddSheet(opts: {
  classed?: boolean;
  machine?: boolean;
}): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  mounted.push(tree);
  for (const key of ['1', '2', '3', '4', '5', '6']) {
    await press(tree, `pin-key-${key}`);
  }
  await press(tree, 'pin-submit');
  await ReactTestRenderer.act(flush);

  withRoom(opts);
  calling.setSelfAccountId(SELF);
  await ReactTestRenderer.act(async () => {
    await calling.startGroupCall([OWNER], false, ROOM);
    await calling.groupCall().whenIdle();
    await flush();
  });
  await press(tree, 'group-call-add');
  await ReactTestRenderer.act(flush);
  return tree;
}

const offered = (
  tree: ReactTestRenderer.ReactTestRenderer,
  id: string,
): boolean =>
  tree.root.findAllByProps({ testID: `call-picker-row-${id}` }).length > 0;

test.each([
  ["the owner's roster class", { classed: true }],
  ['a machine this phone recorded', { machine: true }],
] as const)(
  'an agent known from %s is not offered; the person is',
  async (_label, opts) => {
    const tree = await openAddSheet(opts);
    expect(
      tree.root.findAllByProps({ testID: 'call-picker' }).length,
    ).toBeGreaterThan(0);
    expect(offered(tree, BEN)).toBe(true);
    expect(offered(tree, AGENT)).toBe(false);
  },
);

test('a member with no such record is a person and is offered', async () => {
  const tree = await openAddSheet({});
  expect(offered(tree, BEN)).toBe(true);
  expect(offered(tree, AGENT)).toBe(true);
});
