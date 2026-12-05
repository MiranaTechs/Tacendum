/**
 * TURNING OFF SHARING THAT THIS DEVICE NEVER RECORDED, through the screen.
 *
 * An earlier version could write a sharing grant on the server and fail to
 * record it here, leaving no Stop sharing to press. Settings' Old AI
 * connections therefore offers a withdrawal for every account a room here
 * names as an AI agent, and a form that takes any Tacendum ID. Both only ask
 * the server to withdraw: nothing is recorded, no room is told, nobody is
 * marked as an agent or a machine, and the server's answer is the same
 * whether or not a grant was there, so repeating it is safe.
 *
 * The rendered section, the real model and the real messaging service, on
 * Node's real SQLite engine (harness from messaging.stop-sharing.test.ts).
 * The server is a set of grant edges: the withdrawal route removes the edge
 * and answers alike either way, as the server does.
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
    send: jest.fn((_f: unknown) => true),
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

jest.mock('../src/api', () => {
  const actual = jest.requireActual('../src/api') as Record<string, unknown>;
  return {
    ApiRequestError: actual.ApiRequestError,
    apiUploadKeys: jest.fn().mockRejectedValue(new Error('network in test')),
    apiGetPrekeyBundle: jest.fn().mockRejectedValue(new Error('network in test')),
    apiDeleteAccount: jest.fn().mockRejectedValue(new Error('network in test')),
    apiCreateAttachment: jest.fn(),
    apiGetAttachmentUrl: jest.fn().mockRejectedValue(new Error('network in test')),
    uploadBlob: jest.fn(),
    downloadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
    apiWsTicket: jest.fn().mockRejectedValue(new Error('network in test')),
    apiConsentDelete: jest.fn(),
    apiIntegrationRevoke: jest.fn().mockRejectedValue(new Error('network in test')),
  };
});

jest.mock('../src/decoy', () => ({
  syncDecoyProfile: jest.fn(async () => undefined),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Text } from 'react-native';
import * as db from '../src/db';
import { WITHDRAW_COPY } from '../src/legacyAgents';
import { messaging } from '../src/messaging';
import { session } from '../src/session';
import { LegacyAgentsSection } from '../src/ui/LegacyAgentsSection';

type Row = Record<string, unknown>;
interface Engine {
  prepare(sql: string): { all(...args: unknown[]): Row[] };
  close(): void;
}
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (p: string) => Engine;
};
interface FakeDb {
  execute: jest.Mock;
}
const sqlite = jest.requireMock('@op-engineering/op-sqlite') as {
  open: (o: { name: string }) => FakeDb;
  __sqlite: { reset: () => void };
};
const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
  encryptText: jest.Mock;
  hasSession: jest.Mock;
};
const api = jest.requireMock('../src/api') as Record<string, jest.Mock>;

let engine: Engine;
const q = (sql: string, ...args: unknown[]): Row[] => engine.prepare(sql).all(...args);

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('01ME');
const AGENT = pad('01AGENT');
const UNLISTED_AGENT = pad('01NEVERNAMEDAGENT');
const PERSON = pad('01PERS0N');
const ROOM = pad('01R00MK1TCHEN');

/** The server's grant edges: who this user lets receive their messages. */
let edges: Set<string>;

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

beforeEach(async () => {
  messaging.stop();
  await db.close();
  crypto.__keychain.clear();
  sqlite.__sqlite.reset();
  crypto.encryptText.mockReset().mockResolvedValue({ msgType: 'ciphertext', payload: 'AAAA' });
  crypto.hasSession.mockReset().mockResolvedValue(true);
  edges = new Set([AGENT, UNLISTED_AGENT]);
  api.apiConsentDelete!.mockReset().mockImplementation(async (_token: string, id: string) => {
    // The same answer whether or not the edge was there.
    edges.delete(id);
  });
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
  await db.saveProfile({
    userId: ME,
    registrationId: 1,
    displayName: 'Me',
    about: '',
    avatarB64: '',
    profileVersion: 1,
  });
  await db.upsertChat(AGENT, 'Wren');
  await db.upsertChat(PERSON, 'Ana');
  // A room I run with a person and an account whose messages there carried
  // the AI label. No grant is recorded here and no machine either.
  q(`INSERT INTO groups (groupId, ownerId, name) VALUES (?, ?, 'Kitchen')`, ROOM, ME);
  let seq = 1;
  for (const memberId of [ME, PERSON, AGENT]) {
    q(
      `INSERT INTO group_members (groupId, memberId, writerId, seq, state, updatedAt)
       VALUES (?, ?, ?, ?, 'in', 1)`,
      ROOM,
      memberId,
      ME,
      seq++,
    );
  }
  await db.insertMessage({
    msgId: `${AGENT}.${pad('M1')}`,
    peerId: ROOM,
    direction: 'in',
    body: 'build finished',
    ts: 1,
    status: 'received',
    authorId: AGENT,
    ai: 1,
  });
  await messaging.start(ME);
  await flush();
  crypto.encryptText.mockClear();
});

afterEach(async () => {
  jest.restoreAllMocks();
  messaging.stop();
  session.setMode('real');
  await db.close();
  engine.close();
});

const trees: ReactTestRenderer.ReactTestRenderer[] = [];
afterEach(async () => {
  for (const tree of trees.splice(0)) {
    await ReactTestRenderer.act(async () => tree.unmount());
  }
});

async function render(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<LegacyAgentsSection />);
  });
  await ReactTestRenderer.act(async () => {
    await flush();
  });
  trees.push(tree);
  return tree;
}

function host(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  const found = tree.root.findAll(n => n.props.testID === id && typeof n.type === 'string');
  if (found.length === 0) throw new Error(`no host element ${id}`);
  return found[0]!;
}

async function press(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  await ReactTestRenderer.act(async () => {
    tree.root
      .findAll(n => n.props.testID === id && typeof n.props.onPress === 'function')[0]!
      .props.onPress();
  });
  await ReactTestRenderer.act(async () => {
    await flush();
  });
}

async function type(tree: ReactTestRenderer.ReactTestRenderer, text: string) {
  await ReactTestRenderer.act(async () => {
    host(tree, 'legacy-withdraw-id-input').props.onChangeText(text);
  });
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map(n => {
    const kids = n.props.children;
    return Array.isArray(kids) ? kids.join('') : String(kids ?? '');
  });
}

/** Nothing about `id` was recorded or marked on this device. */
function nothingRecordedAbout(id: string): void {
  expect(q(`SELECT peerId FROM agent_consent WHERE peerId = ?`, id)).toEqual([]);
  expect(q(`SELECT peerId FROM machine_peers WHERE peerId = ?`, id)).toEqual([]);
  expect(q(`SELECT peerId FROM revoked_machine_peers WHERE peerId = ?`, id)).toEqual([]);
  expect(messaging.recognisedAgentSource(id)).toBeUndefined();
}

test('a grant no record here names: Turn off sharing from its room withdraws it, records and marks nothing, and can be repeated', async () => {
  const tree = await render();
  expect(texts(tree)).toContain('Wren');
  expect(texts(tree)).toContain('In Kitchen');

  await press(tree, `legacy-candidate-${AGENT}-turn-off`);
  expect(api.apiConsentDelete).toHaveBeenCalledWith('token-1', AGENT);
  expect(edges.has(AGENT)).toBe(false);
  expect(texts(tree)).toContain(WITHDRAW_COPY.done);
  nothingRecordedAbout(AGENT);
  // Nobody in the room was told anything.
  expect(crypto.encryptText).not.toHaveBeenCalled();

  // Again, against the server's uniform answer: the same result, safely.
  await press(tree, `legacy-candidate-${AGENT}-turn-off`);
  expect(api.apiConsentDelete).toHaveBeenCalledTimes(2);
  expect(texts(tree)).toContain(WITHDRAW_COPY.done);
  nothingRecordedAbout(AGENT);
});

test('an agent no room here names: its ID in the form withdraws the grant the same way', async () => {
  const tree = await render();
  await type(tree, `ID: ${UNLISTED_AGENT}`);
  await press(tree, 'legacy-withdraw-id-submit');
  expect(api.apiConsentDelete).toHaveBeenCalledWith('token-1', UNLISTED_AGENT);
  expect(edges.has(UNLISTED_AGENT)).toBe(false);
  expect(texts(tree)).toContain(WITHDRAW_COPY.done);
  nothingRecordedAbout(UNLISTED_AGENT);
});

test('a person’s ID gets the same answer, and their conversation is untouched', async () => {
  const tree = await render();
  await type(tree, PERSON);
  await press(tree, 'legacy-withdraw-id-submit');
  expect(api.apiConsentDelete).toHaveBeenCalledWith('token-1', PERSON);
  expect(texts(tree)).toContain(WITHDRAW_COPY.done);
  nothingRecordedAbout(PERSON);

  // Messaging them still works as before.
  await messaging.sendText(PERSON, 'still here');
  await flush();
  expect(
    crypto.encryptText.mock.calls.filter(c => c[1] === PERSON && c[2] === 'still here'),
  ).toHaveLength(1);
});

test.each([
  ['text with no ID in it', 'hello there', WITHDRAW_COPY.notAnId],
  ['two IDs', `${AGENT} ${PERSON}`, WITHDRAW_COPY.notAnId],
  ['this user’s own ID', ME, WITHDRAW_COPY.ownId],
] as const)('%s: the form says so and asks the server nothing', async (_label, input, message) => {
  const tree = await render();
  await type(tree, input);
  await press(tree, 'legacy-withdraw-id-submit');
  expect(texts(tree)).toContain(message);
  expect(api.apiConsentDelete).not.toHaveBeenCalled();
});

/**
 * Stop sharing, for a grant this device did record, says only what it did:
 * the room notice is best effort, so a notice that could not be sent leaves
 * the withdrawal standing; and an account another record names as an AI
 * agent stays one, so its conversation does not reopen.
 */
describe('Stop sharing, as the section says it', () => {
  const SHARED = pad('01SHAREDAGENT');

  beforeEach(async () => {
    await db.upsertChat(SHARED, 'Pip');
    await db.setAgentConsent(SHARED, 'consented', 1);
    // Pip is in the room too, so stopping sharing owes the room a notice.
    q(
      `INSERT INTO group_members (groupId, memberId, writerId, seq, state, updatedAt)
       VALUES (?, ?, ?, 9, 'in', 1)`,
      ROOM,
      SHARED,
      ME,
    );
    messaging.stop();
    await messaging.start(ME);
    await flush();
    crypto.encryptText.mockClear();
  });

  test('a room notice that cannot be sent leaves the withdrawal standing, and the result says only that sharing stopped', async () => {
    jest.spyOn(messaging, 'fanOutMembership').mockRejectedValue(new Error('relay unreachable'));
    const tree = await render();
    expect(messaging.recognisedAgentSource(SHARED)).toBe('grant');
    await press(tree, `legacy-sharing-${SHARED}-stop`);

    expect(api.apiConsentDelete).toHaveBeenCalledWith('token-1', SHARED);
    expect(texts(tree)).toContain('Sharing stopped.');
    expect(q(`SELECT state FROM agent_consent WHERE peerId = ?`, SHARED)).toEqual([
      { state: 'refused' },
    ]);
    // No other record names Pip: the conversation is an ordinary one again.
    expect(messaging.recognisedAgentSource(SHARED)).toBeUndefined();
  });

  test('an account another record still names as an AI agent stays one after Stop sharing', async () => {
    q(`INSERT INTO machine_peers (peerId, learnedAt) VALUES (?, 1)`, SHARED);
    messaging.stop();
    await messaging.start(ME);
    await flush();
    const tree = await render();
    await press(tree, `legacy-sharing-${SHARED}-stop`);

    expect(texts(tree)).toContain('Sharing stopped.');
    expect(q(`SELECT state FROM agent_consent WHERE peerId = ?`, SHARED)).toEqual([
      { state: 'refused' },
    ]);
    // The machine record still decides: its conversation stays read-only.
    expect(messaging.recognisedAgentSource(SHARED)).toBe('machine');
  });
});
