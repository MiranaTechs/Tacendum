/**
 * A ROOM OWNED BY A MACHINE ACCOUNT, as its room screen says and as this
 * phone still applies it.
 *
 * When the room's owner is a machine one of this user's devices recorded,
 * the screen says that only that machine account can change who is in the
 * room, and that the person can leave or start a new room. Both halves are
 * held to what this phone does: a roster change the owner's account still
 * sends (an earlier CLI can) is applied here, and a change from anyone else
 * is not.
 *
 * The rendered screen over the real receive path, on Node's real SQLite
 * engine (harness from messaging.groups.receive.test.ts).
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
import { Text } from 'react-native';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { GroupProfileScreen, ROOM_COPY } from '../src/screens/GroupProfileScreen';
import { session } from '../src/session';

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
  decryptEnvelope: jest.Mock;
  encryptText: jest.Mock;
  hasSession: jest.Mock;
};
const ws = (
  jest.requireMock('../src/ws') as {
    __ws: {
      handlers: { frame?: (f: unknown) => void };
      calls: { send: jest.Mock };
    };
  }
).__ws;

let engine: Engine;
const q = (sql: string, ...args: unknown[]): Row[] => engine.prepare(sql).all(...args);

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('ME');
const MACHINE = pad('MACH1NE');
const ANA = pad('ANA');
const EVE = pad('EVE');
const ROOM = pad('7R00M');

const ME_PROFILE: db.ProfileRow = {
  userId: ME,
  registrationId: 7,
  displayName: 'Me',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

let wireN = 0;
async function flush(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

/** Decrypts to `text` and runs the full inbound path. */
async function deliver(text: string, from: string): Promise<void> {
  crypto.decryptEnvelope.mockResolvedValue(text);
  ws.handlers.frame?.({
    type: 'msg',
    from,
    msgId: `01WIRE${String(++wireN).padStart(20, '0')}`,
    msgType: 'ciphertext',
    payload: 'AAAA',
    ts: 9_000 + wireN,
  });
  await flush();
}

const authoritySlot = (memberId: string): Row | undefined =>
  q(
    `SELECT state FROM group_members WHERE groupId = ? AND memberId = ? AND writerId = ?`,
    ROOM,
    memberId,
    MACHINE,
  )[0];

beforeEach(async () => {
  messaging.stop();
  await db.close();
  crypto.__keychain.clear();
  sqlite.__sqlite.reset();
  crypto.encryptText.mockReset().mockResolvedValue({ msgType: 'ciphertext', payload: 'AAAA' });
  crypto.decryptEnvelope.mockReset();
  crypto.hasSession.mockReset().mockResolvedValue(true);
  ws.calls.send.mockClear();
  session.setMode('real');
  db.setWorkspace('real');
  engine = new DatabaseSync(':memory:');
  sqlite.open({ name: 'tacendum.sqlite' }).execute.mockImplementation(
    async (sql: unknown, params?: unknown[]) => {
      const args = (params ?? []).map(p => (p === undefined ? null : p));
      const rows = engine.prepare(String(sql)).all(...args);
      const changes = engine.prepare('SELECT changes() AS c').all()[0]!.c as number;
      return { rows, rowsAffected: changes };
    },
  );
  crypto.__keychain.set('authToken', 'token-1');
  await db.initDb();
  await db.upsertChat(MACHINE, 'Build box');
  await db.upsertChat(ANA, 'Ana');
  await db.upsertChat(EVE, 'Eve');
  // A machine this device recorded when the server confirmed it.
  q(`INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, 1)`, MACHINE);
  await messaging.start(ME);
  await flush();
  // The machine's account made the room with Ana and me in it.
  await deliver(JSON.stringify({ tcm: 'grp.new', g: ROOM, nm: 'Builds', ms: [MACHINE, ME, ANA], n: 1 }), MACHINE);
});

afterEach(async () => {
  messaging.stop();
  await db.close();
  engine.close();
  session.setMode('real');
  db.setWorkspace('real');
});

async function mount(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <GroupProfileScreen groupId={ROOM} me={ME_PROFILE} onBack={jest.fn()} onOpenMember={jest.fn()} />,
    );
  });
  await ReactTestRenderer.act(async () => {
    await flush();
  });
  return tree;
}

const textOf = (tree: ReactTestRenderer.ReactTestRenderer, testID: string): string =>
  tree.root
    .findAll(n => n.props.testID === testID)[0]!
    .findAllByType(Text)
    .map(n => String(n.props.children ?? ''))
    .join('');

test('the screen says only the machine account that owns the room can change who is in it, and that the person can leave', async () => {
  const tree = await mount();
  expect(textOf(tree, 'room-owner-line')).toBe(
    'Only the machine account that created this group can change its membership. You can leave or start a new group.',
  );
  expect(ROOM_COPY.machineOwns).toBe(
    'Only the machine account that created this group can change its membership. You can leave or start a new group.',
  );
  expect(tree.root.findAll(n => n.props.testID === 'room-leave').length).toBeGreaterThan(0);
  // Nobody but the owner can add here: this phone offers no Add.
  expect(tree.root.findAll(n => n.props.testID === 'room-add')).toHaveLength(0);
  await ReactTestRenderer.act(async () => tree.unmount());
});

test('a roster change the owning machine account still sends is applied here; one from a member is not', async () => {
  // The owner adds Eve: it counts.
  await deliver(JSON.stringify({ tcm: 'grp.roster', g: ROOM, m: EVE, s: 'in', n: 2 }), MACHINE);
  expect(authoritySlot(EVE)).toEqual({ state: 'in' });
  const tree = await mount();
  expect(tree.root.findAll(n => n.props.testID === `member-${EVE}`).length).toBeGreaterThan(0);
  await ReactTestRenderer.act(async () => tree.unmount());

  // Ana is a member, not the owner: her removal of Eve changes nothing.
  await deliver(JSON.stringify({ tcm: 'grp.roster', g: ROOM, m: EVE, s: 'out', n: 1 }), ANA);
  expect(authoritySlot(EVE)).toEqual({ state: 'in' });
  expect(
    q(`SELECT 1 AS x FROM group_members WHERE groupId = ? AND writerId = ?`, ROOM, ANA),
  ).toEqual([]);

  // The owner removes Eve: that counts too.
  await deliver(JSON.stringify({ tcm: 'grp.roster', g: ROOM, m: EVE, s: 'out', n: 3 }), MACHINE);
  expect(authoritySlot(EVE)).toEqual({ state: 'out' });
});
