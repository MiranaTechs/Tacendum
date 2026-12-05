/**
 * A CALL FROM AN ACCOUNT THIS USER'S DEVICES RECORDED AS AN AI AGENT IS
 * DECLINED WITHOUT RINGING.
 *
 * Nothing new is sent to such an account, so this phone could never answer
 * its call; a phone that rang and then hung up on answer would be worse than
 * one that does not ring. Its call offers and group-call invitations take the
 * blocked sender's path: a `not_call` verdict for any placeholder its push
 * may have rung, the frame marked seen and acknowledged, no envelope handed
 * to the call controller, and no row. Decided by the declared kind, so a call
 * frame this build cannot parse is declined the same way. A call from anyone
 * else rings as before — including an account known only from a message tag,
 * and an agent whose sharing grant was withdrawn.
 *
 * Against the real engine, once for each of the three records, with the
 * fixtures older agent clients actually send.
 */

jest.mock('../src/ws', () => {
  const handlers: {
    frame?: (f: unknown) => void;
    state?: (s: string) => void;
  } = {};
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
      return true;
    }
  }
  return { WsClient, __ws: { handlers, calls } };
});

jest.mock('../src/api', () => ({
  apiUploadKeys: jest.fn().mockRejectedValue(new Error('network in test')),
  apiGetPrekeyBundle: jest.fn().mockRejectedValue(new Error('network in test')),
  apiDeleteAccount: jest.fn().mockRejectedValue(new Error('network in test')),
  apiCreateAttachment: jest
    .fn()
    .mockRejectedValue(new Error('network in test')),
  apiGetAttachmentUrl: jest
    .fn()
    .mockRejectedValue(new Error('network in test')),
  uploadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
  downloadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
  apiWsTicket: jest.fn().mockRejectedValue(new Error('network in test')),
}));

jest.mock('../src/decoy', () => ({
  syncDecoyProfile: jest.fn(async () => undefined),
}));

import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { session } from '../src/session';

const FRAMES = require('./fixtures/legacy-agent-frames.json') as Array<{
  id: string;
  body: string;
}>;
const fixture = (id: string): string => FRAMES.find(f => f.id === id)!.body;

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
  decryptEnvelope: jest.Mock;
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

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('01ME');
const AGENT = pad('01AGENT'); // the sender the fixtures were composed for
const MY_DEVICE = pad('01MYPAD');

let wireN = 0;
async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}
async function deliver(text: string, from: string): Promise<string> {
  const msgId = `01CALLWIRE${String(++wireN).padStart(16, '0')}`;
  crypto.decryptEnvelope.mockResolvedValue(text);
  ws.handlers.frame?.({
    type: 'msg',
    from,
    msgId,
    msgType: 'ciphertext',
    payload: 'AAAA',
    ts: 9_000 + wireN,
  });
  await flush();
  return msgId;
}
const acksFor = (wire: string): unknown[] =>
  ws.calls.send.mock.calls
    .map(c => c[0] as Record<string, unknown>)
    .filter(f => f.type === 'ack' && f.msgId === wire);

const envelopes: Array<{ from: string; tcm: string }> = [];
const verdicts: Array<{ from: string; verdict: string }> = [];
let offs: Array<() => void> = [];

beforeEach(async () => {
  messaging.stop();
  await db.close();
  crypto.__keychain.clear();
  sqlite.__sqlite.reset();
  crypto.decryptEnvelope.mockReset();
  crypto.hasSession.mockReset().mockResolvedValue(true);
  session.setMode('real');
  db.setWorkspace('real');
  engine = new DatabaseSync(':memory:');
  sqlite
    .open({ name: 'tacendum.sqlite' })
    .execute.mockImplementation(async (sql: unknown, params?: unknown[]) => {
      const args = (params ?? []).map(p => (p === undefined ? null : p));
      const rows = engine.prepare(String(sql)).all(...args);
      const changes = engine.prepare('SELECT changes() AS c').all()[0]!
        .c as number;
      return { rows, rowsAffected: changes };
    });
  crypto.__keychain.set('authToken', 'token-1');
  await db.initDb();
  envelopes.length = 0;
  verdicts.length = 0;
});

afterEach(async () => {
  offs.forEach(off => off());
  offs = [];
  messaging.stop();
  await db.close();
  engine.close();
});

async function startMessaging(): Promise<void> {
  await messaging.start(ME);
  await flush();
  ws.calls.send.mockClear();
  offs = [
    messaging.onEnvelope((from, envelope) => {
      envelopes.push({ from, tcm: envelope.tcm });
    }),
    messaging.onFrameVerdict((from, verdict) => {
      verdicts.push({ from, verdict });
    }),
  ];
}

const RECORDS: Array<[string, () => Promise<void>]> = [
  [
    'a machine this device recorded',
    async () => {
      recordMachine(AGENT, 1);
    },
  ],
  [
    "a machine this account's linked device recorded",
    async () => {
      await db.upsertLinkedDevice({
        userId: MY_DEVICE,
        class: 'tablet',
        state: 'linked',
        updatedAt: 1,
        certsJson: '',
      });
      await db.replaceSiblingMachinePeers(MY_DEVICE, [AGENT], 1);
    },
  ],
  [
    'an agent the user shares with',
    async () => {
      await db.setAgentConsent(AGENT, 'consented', 1);
    },
  ],
];

const CALL_FRAMES: Array<[string, () => string]> = [
  ['a call offer', () => fixture('call-offer')],
  ['a group call invitation', () => fixture('group-call-invite')],
  [
    'a call frame this build cannot parse',
    () => '{"tcm":"call.offer","cid":"not-a-ulid"}',
  ],
  [
    'a call offer written with a space after each colon',
    () => fixture('call-offer').replace(/":/g, '": '),
  ],
  [
    'a call end',
    () => JSON.stringify({ tcm: 'call.end', cid: pad('01CA11END'), r: 'hangup' }),
  ],
];

describe.each(RECORDS)('from %s', (_label, record) => {
  it.each(CALL_FRAMES)(
    '%s is declined without ringing: not_call, seen and acknowledged, no envelope, no row',
    async (_kind, body) => {
      await record();
      await startMessaging();
      const wire = await deliver(body(), AGENT);
      expect(envelopes).toEqual([]);
      expect(verdicts).toEqual([{ from: AGENT, verdict: 'not_call' }]);
      expect(acksFor(wire)).toHaveLength(1);
      expect(q(`SELECT msgId FROM seen WHERE msgId = ?`, wire)).toHaveLength(1);
      expect(q(`SELECT COUNT(*) AS n FROM messages`)[0]!.n).toBe(0);
    },
  );

  it('its other frames are not decided by sender: its words still land', async () => {
    await record();
    await startMessaging();
    await deliver(fixture('agent-text'), AGENT);
    expect(q(`SELECT ai FROM messages WHERE peerId = ?`, AGENT)).toEqual([
      { ai: 1 },
    ]);
  });
});

describe('from anyone else, calls ring as before', () => {
  it('an account with no record: the offer and the invitation reach the call controller', async () => {
    await startMessaging();
    await deliver(fixture('call-offer'), AGENT);
    await deliver(fixture('group-call-invite'), AGENT);
    expect(envelopes).toEqual([
      { from: AGENT, tcm: 'call.offer' },
      { from: AGENT, tcm: 'call.ginvite' },
    ]);
    expect(verdicts.filter(v => v.from === AGENT)).toEqual([]);
  });

  it('an account known only from AI-marked messages rings', async () => {
    await startMessaging();
    await deliver(fixture('agent-text'), AGENT);
    verdicts.length = 0;
    await deliver(fixture('call-offer'), AGENT);
    expect(envelopes).toEqual([{ from: AGENT, tcm: 'call.offer' }]);
    expect(verdicts).toEqual([]);
  });

  it('an agent whose sharing grant was withdrawn rings again', async () => {
    await db.setAgentConsent(AGENT, 'consented', 1);
    await startMessaging();
    await db.setAgentConsent(AGENT, 'refused', 2);
    await messaging.refreshRecognisedAgents();
    await deliver(fixture('call-offer'), AGENT);
    expect(envelopes).toEqual([{ from: AGENT, tcm: 'call.offer' }]);
  });
});
