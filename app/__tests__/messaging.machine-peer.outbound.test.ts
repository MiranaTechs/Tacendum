/**
 * NOTHING NEW IS SENT ONE-TO-ONE TO AN ACCOUNT THIS USER'S DEVICES RECORDED
 * AS AN AI AGENT.
 *
 * An account is such an agent here when one of the user's own devices holds
 * a record of it: a machine this device recorded, a machine one of this
 * account's linked devices recorded, or an agent the user allowed to receive
 * their messages and has not withdrawn that. Every one-to-one send path —
 * text, replies, attachments, location, reactions, edits, retractions,
 * screenshot notices, the disappearing timer, vault items, calls — is
 * refused at the one choke point before any prekey fetch, encryption, row or
 * frame; typing, read receipts and profile cards return quietly. A guess
 * never narrows a one-to-one: a peer known only from a message tag or a
 * saved prompt is a person and is sent to. Legs queued before the record
 * existed still flush exactly as they were composed.
 *
 * Against the real engine (the mocked op-sqlite connection is rebound to
 * Node's real SQLite), once for each of the three records.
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

jest.mock('../src/api', () => ({
  apiUploadKeys: jest.fn().mockRejectedValue(new Error('network in test')),
  apiGetPrekeyBundle: jest.fn().mockRejectedValue(new Error('network in test')),
  apiDeleteAccount: jest.fn().mockRejectedValue(new Error('network in test')),
  apiCreateAttachment: jest.fn(),
  apiGetAttachmentUrl: jest
    .fn()
    .mockRejectedValue(new Error('network in test')),
  uploadBlob: jest.fn(),
  downloadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
  apiWsTicket: jest.fn().mockRejectedValue(new Error('network in test')),
  apiConsentDelete: jest.fn(),
}));

jest.mock('../src/decoy', () => ({
  syncDecoyProfile: jest.fn(async () => undefined),
}));

import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { setReadReceipts } from '../src/readReceipts';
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
  decryptEnvelope: jest.Mock;
};
const api = jest.requireMock('../src/api') as Record<string, jest.Mock>;
const ws = (
  jest.requireMock('../src/ws') as {
    __ws: {
      handlers: { frame?: (f: unknown) => void; state?: (s: string) => void };
      calls: { send: jest.Mock };
      state: { open: boolean };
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
const AGENT = pad('01AGENT');
const PERSON = pad('01PERS0N');
const MY_DEVICE = pad('01MYPAD');
const ROOM = pad('01R00M');

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

beforeEach(async () => {
  messaging.stop();
  await db.close();
  crypto.__keychain.clear();
  sqlite.__sqlite.reset();
  crypto.encryptText
    .mockReset()
    .mockResolvedValue({ msgType: 'ciphertext', payload: 'AAAA' });
  crypto.hasSession.mockReset().mockResolvedValue(true);
  crypto.decryptEnvelope.mockReset();
  api.apiGetPrekeyBundle!.mockClear();
  api.apiCreateAttachment!.mockReset().mockResolvedValue({
    attachmentId: 'att-1',
    uploadUrl: 'https://upload.invalid/att-1',
  });
  api.uploadBlob!.mockReset().mockResolvedValue(undefined);
  api.apiConsentDelete!.mockReset().mockResolvedValue(undefined);
  ws.state.open = true;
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
  await setReadReceipts(true);
  for (const id of [AGENT, PERSON]) {
    await db.upsertChat(id);
    await db.insertMessage({
      msgId: `${id}-earlier`,
      peerId: id,
      direction: 'in',
      body: 'an earlier message',
      ts: 1,
      status: 'received',
      arrivedAt: Date.now(),
    });
  }
  await db.saveProfile({
    userId: ME,
    registrationId: 1,
    displayName: 'Me',
    about: '',
    avatarB64: '',
    profileVersion: 1,
  });
});

afterEach(async () => {
  messaging.stop();
  await db.close();
  engine.close();
});

/** (Re)start messaging, which loads the recognised agents from the store. */
async function startMessaging(): Promise<void> {
  messaging.stop();
  await messaging.start(ME);
  await flush();
  ws.calls.send.mockClear();
  crypto.encryptText.mockClear();
  api.apiGetPrekeyBundle!.mockClear();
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

const outboxTo = (peer: string): number =>
  q(`SELECT COUNT(*) AS n FROM outbox WHERE peerId = ?`, peer)[0]!.n as number;
const framesTo = (peer: string): unknown[] =>
  ws.calls.send.mock.calls
    .map(c => c[0] as Record<string, unknown>)
    .filter(f => (f.type === 'send' || f.type === 'typing') && f.to === peer);
const sealedFor = (peer: string): number =>
  crypto.encryptText.mock.calls.filter(c => c[1] === peer).length;
/** How many times exactly these words were sealed for `peer`. */
const sealedTextFor = (peer: string, text: string): number =>
  crypto.encryptText.mock.calls.filter(c => c[1] === peer && c[2] === text)
    .length;
/** The ciphertext the mock produces names its plaintext, so a frame can be
 * matched to the words it carries. */
const cipherOf = (plaintext: string): string => `sealed:${plaintext}`;

const OFFER = {
  tcm: 'call.offer' as const,
  cid: pad('01CA11'),
  sdp: 'v=0\r\n',
  vid: false,
  exp: 4102444800000,
};

/** Every one-to-one send path, aimed at `peer`. Errors are collected, not
 * thrown: some paths refuse loudly, some quietly, and what matters is what
 * reached the wire. */
async function sendEverything(peer: string): Promise<unknown[]> {
  const errors: unknown[] = [];
  const attempt = async (f: () => Promise<unknown>): Promise<void> => {
    try {
      await f();
    } catch (err) {
      errors.push(err);
    }
    await flush();
  };
  await attempt(() => messaging.sendText(peer, 'hello'));
  await attempt(() =>
    messaging.sendReply(peer, `${peer}-earlier`, 'in', 'a reply'),
  );
  await attempt(() => messaging.sendImage(peer, 'aW1hZ2U=', 2, 2));
  await attempt(() =>
    messaging.sendFile(peer, 'ZmlsZQ==', 'notes.txt', 4, 'text/plain'),
  );
  await attempt(() => messaging.sendVoice(peer, 'dm9pY2U=', 2));
  await attempt(() => messaging.sendLocation(peer, 1.5, 2.5));
  await attempt(() =>
    messaging.sendReaction(peer, `${peer}-earlier`, 'in', '❤️'),
  );
  await attempt(() => messaging.sendEdit(peer, `${peer}-earlier`, 'edited'));
  await attempt(() => messaging.sendDelete(peer, `${peer}-earlier`));
  await attempt(() => messaging.sendScreenshotNotice(peer));
  await attempt(() => messaging.setDisappearTimer(peer, 3600));
  await attempt(() =>
    messaging.saveVaultItem(peer, { title: 'Door', body: '1234' }),
  );
  await attempt(() => messaging.deleteVaultItem(peer, 'vault-1'));
  await attempt(() => messaging.sendTypingState(peer, 'start'));
  await attempt(() => messaging.sendCallEnvelope(peer, OFFER));
  return errors;
}

describe.each(RECORDS)('one-to-one, %s', (_label, record) => {
  it('every send path puts nothing on the wire: no row in the outbox, no frame, no prekey fetch, no encryption', async () => {
    await record();
    await startMessaging();
    expect(messaging.recognisedAgentSource(AGENT)).toBeDefined();
    const textRowsBefore = q(
      `SELECT COUNT(*) AS n FROM messages WHERE peerId = ? AND direction = 'out'`,
      AGENT,
    )[0]!.n;

    const errors = await sendEverything(AGENT);

    expect(outboxTo(AGENT)).toBe(0);
    expect(framesTo(AGENT)).toEqual([]);
    expect(sealedFor(AGENT)).toBe(0);
    expect(api.apiGetPrekeyBundle).not.toHaveBeenCalled();
    expect(errors.some(e => (e as Error).name === 'MachinePeerError')).toBe(
      true,
    );
    // A refused text allocates nothing: no sent row appears in the thread.
    expect(
      q(
        `SELECT COUNT(*) AS n FROM messages WHERE peerId = ? AND direction = 'out'`,
        AGENT,
      )[0]!.n,
    ).toBe(textRowsBefore);
  });

  it('a photo, a document or a voice note is refused before anything is uploaded', async () => {
    await record();
    await startMessaging();
    const sends: Array<() => Promise<unknown>> = [
      () => messaging.sendImage(AGENT, 'aW1hZ2U=', 2, 2),
      () => messaging.sendFile(AGENT, 'ZmlsZQ==', 'notes.txt', 4, 'text/plain'),
      () => messaging.sendVoice(AGENT, 'dm9pY2U=', 2),
    ];
    for (const send of sends) {
      await expect(send()).rejects.toMatchObject({ name: 'MachinePeerError' });
    }
    expect(api.apiCreateAttachment).not.toHaveBeenCalled();
    expect(api.uploadBlob).not.toHaveBeenCalled();
    expect(outboxTo(AGENT)).toBe(0);
  });

  it('a read receipt returns quietly: no throw and no write', async () => {
    await record();
    await startMessaging();
    await expect(messaging.sendReadReceipt(AGENT)).resolves.toBeUndefined();
    await flush();
    expect(outboxTo(AGENT)).toBe(0);
    expect(sealedFor(AGENT)).toBe(0);
  });

  it('my profile card is not shared with it, and is with a person', async () => {
    await record();
    await startMessaging();
    await messaging.saveProfile({
      displayName: 'Me again',
      about: '',
      avatarB64: '',
    });
    await flush();
    expect(sealedFor(AGENT)).toBe(0);
    expect(sealedFor(PERSON)).toBeGreaterThan(0);
  });

  it('the same calls to a person send', async () => {
    await record();
    await startMessaging();
    await sendEverything(PERSON);
    expect(outboxTo(PERSON)).toBeGreaterThan(0);
    expect(sealedFor(PERSON)).toBeGreaterThan(0);
  });
});

describe('a guess never narrows a one-to-one', () => {
  it('a peer known only from AI-marked messages or a saved prompt is a person and is sent to', async () => {
    await db.insertMessage({
      msgId: 'marked-1',
      peerId: AGENT,
      direction: 'in',
      body: '{"tcm":"msg","text":"marked words","ai":true}',
      ts: 2,
      status: 'received',
      ai: 1,
    });
    q(
      `INSERT INTO ai_task_templates (peerId, name, prompt, createdAt, updatedAt)
       VALUES (?, 'Saved', 'Summarise the day', 1, 1)`,
      AGENT,
    );
    await startMessaging();
    expect(messaging.recognisedAgentSource(AGENT)).toBeUndefined();
    await messaging.sendText(AGENT, 'hello');
    await flush();
    expect(sealedTextFor(AGENT, 'hello')).toBe(1);
    expect(outboxTo(AGENT)).toBeGreaterThan(0);
  });

  it('an agent whose sharing grant was withdrawn is sent to again', async () => {
    await db.setAgentConsent(AGENT, 'consented', 1);
    await startMessaging();
    await expect(messaging.sendText(AGENT, 'hello')).rejects.toMatchObject({
      name: 'MachinePeerError',
    });
    await db.setAgentConsent(AGENT, 'refused', 2);
    await messaging.refreshRecognisedAgents();
    expect(messaging.recognisedAgentSource(AGENT)).toBeUndefined();
    await messaging.sendText(AGENT, 'hello again');
    await flush();
    expect(sealedTextFor(AGENT, 'hello again')).toBe(1);
  });
});

describe('how the record is learned and lost', () => {
  it("an applied machine list from this account's linked device makes its machines recognised at once", async () => {
    await db.upsertLinkedDevice({
      userId: MY_DEVICE,
      class: 'tablet',
      state: 'linked',
      updatedAt: 1,
      certsJson: '',
    });
    await startMessaging();
    expect(messaging.recognisedAgentSource(AGENT)).toBeUndefined();
    crypto.decryptEnvelope.mockResolvedValue(
      JSON.stringify({
        tcm: 'x.acct.sync',
        k: 'machines',
        d: { agentIds: [AGENT], ts: 5 },
      }),
    );
    ws.handlers.frame?.({
      type: 'msg',
      from: MY_DEVICE,
      msgId: 'sync-1',
      msgType: 'ciphertext',
      payload: 'AAAA',
      ts: 5,
    });
    await flush();
    expect(messaging.recognisedAgentSource(AGENT)).toBe('sibling');
    await expect(messaging.sendText(AGENT, 'hello')).rejects.toMatchObject({
      name: 'MachinePeerError',
    });
  });

  it('a store that cannot list the records at start leaves sending as it was', async () => {
    recordMachine(AGENT, 1);
    const spy = jest
      .spyOn(db, 'listRecognisedAgents')
      .mockRejectedValueOnce(new Error('busy'));
    await startMessaging();
    spy.mockRestore();
    expect(messaging.recognisedAgentSource(AGENT)).toBeUndefined();
    await messaging.sendText(AGENT, 'hello');
    await flush();
    expect(sealedTextFor(AGENT, 'hello')).toBe(1);
  });

  it('a leg queued before the record existed is flushed exactly as it was composed', async () => {
    await startMessaging();
    ws.state.open = false; // queued, not yet on the wire
    crypto.encryptText.mockImplementation(
      async (_self: string, _peer: string, plain: string) => ({
        msgType: 'ciphertext',
        payload: cipherOf(plain),
      }),
    );
    await messaging.sendText(AGENT, 'queued before');
    await flush();
    expect(sealedTextFor(AGENT, 'queued before')).toBe(1);
    expect(framesTo(AGENT)).toEqual([]);

    recordMachine(AGENT, 2);
    await messaging.refreshRecognisedAgents();
    expect(messaging.recognisedAgentSource(AGENT)).toBe('machine');

    ws.state.open = true;
    ws.handlers.state?.('open');
    await flush();
    const frames = (
      framesTo(AGENT) as Array<{ type: string; payload: string }>
    ).filter(f => f.payload === cipherOf('queued before'));
    expect(frames).toHaveLength(1);
    expect(frames[0]!.type).toBe('send');
    // Nothing new was sealed for it on the way out: the queued bytes went.
    expect(sealedTextFor(AGENT, 'queued before')).toBe(1);
  });
});

describe('a failed re-read of the records keeps what the store says', () => {
  /** A call offer from `from`, as the wire delivers it; what the call
   * controller and the ring verdict saw of it. */
  async function offerFrom(
    from: string,
  ): Promise<{ rang: string[]; verdicts: string[] }> {
    const rang: string[] = [];
    const verdicts: string[] = [];
    const offs = [
      messaging.onEnvelope((sender, envelope) => {
        if (sender === from) rang.push(envelope.tcm);
      }),
      messaging.onFrameVerdict((sender, verdict) => {
        if (sender === from) verdicts.push(verdict);
      }),
    ];
    crypto.decryptEnvelope.mockResolvedValue(JSON.stringify(OFFER));
    ws.handlers.frame?.({
      type: 'msg',
      from,
      msgId: pad('01OFFERWIRE'),
      msgType: 'ciphertext',
      payload: 'AAAA',
      ts: 7,
    });
    await flush();
    offs.forEach(off => off());
    return { rang, verdicts };
  }

  it("a rejected re-read after a linked device's machine list leaves a recorded machine refused, and its call declined", async () => {
    recordMachine(AGENT, 1);
    await db.upsertLinkedDevice({
      userId: MY_DEVICE,
      class: 'tablet',
      state: 'linked',
      updatedAt: 1,
      certsJson: '',
    });
    await startMessaging();
    expect(messaging.recognisedAgentSource(AGENT)).toBe('machine');

    const spy = jest
      .spyOn(db, 'listRecognisedAgents')
      .mockRejectedValueOnce(new Error('busy'));
    crypto.decryptEnvelope.mockResolvedValue(
      JSON.stringify({
        tcm: 'x.acct.sync',
        k: 'machines',
        d: { agentIds: [pad('01SECQNDAGENT')], ts: 5 },
      }),
    );
    ws.handlers.frame?.({
      type: 'msg',
      from: MY_DEVICE,
      msgId: 'sync-1',
      msgType: 'ciphertext',
      payload: 'AAAA',
      ts: 5,
    });
    await flush();
    const reads = spy.mock.calls.length;
    spy.mockRestore();
    expect(reads).toBe(1);

    expect(messaging.recognisedAgentSource(AGENT)).toBe('machine');
    await expect(messaging.sendText(AGENT, 'hello')).rejects.toMatchObject({
      name: 'MachinePeerError',
    });
    expect(await offerFrom(AGENT)).toEqual({
      rang: [],
      verdicts: ['not_call'],
    });
  });

  it('stop sharing, record written, re-read rejected: an agent known only from the grant is sent to again', async () => {
    await db.setAgentConsent(AGENT, 'consented', 1);
    await startMessaging();
    expect(messaging.recognisedAgentSource(AGENT)).toBe('grant');

    const spy = jest
      .spyOn(db, 'listRecognisedAgents')
      .mockRejectedValueOnce(new Error('busy'));
    await messaging.stopSharingWithAgent(AGENT);
    const reads = spy.mock.calls.length;
    spy.mockRestore();
    expect(reads).toBe(1);

    expect(api.apiConsentDelete).toHaveBeenCalledWith('token-1', AGENT);
    expect(messaging.recognisedAgentSource(AGENT)).toBeUndefined();
    await messaging.sendText(AGENT, 'hello again');
    await flush();
    expect(sealedTextFor(AGENT, 'hello again')).toBe(1);
  });

  it('stop sharing, record written, re-read rejected: an account that is also a recorded machine stays refused', async () => {
    recordMachine(AGENT, 1);
    await db.setAgentConsent(AGENT, 'consented', 1);
    await startMessaging();
    expect(messaging.recognisedAgentSource(AGENT)).toBe('machine');

    const spy = jest
      .spyOn(db, 'listRecognisedAgents')
      .mockRejectedValueOnce(new Error('busy'));
    await messaging.stopSharingWithAgent(AGENT);
    const reads = spy.mock.calls.length;
    spy.mockRestore();
    expect(reads).toBe(1);

    expect(messaging.recognisedAgentSource(AGENT)).toBe('machine');
    await expect(messaging.sendText(AGENT, 'hello')).rejects.toMatchObject({
      name: 'MachinePeerError',
    });
  });

  it('stop sharing, record write rejected: the agent is still recognised, as the store says, and the caller is told', async () => {
    await db.setAgentConsent(AGENT, 'consented', 1);
    await startMessaging();

    const write = jest
      .spyOn(db, 'setAgentConsent')
      .mockRejectedValueOnce(new Error('disk full'));
    const read = jest
      .spyOn(db, 'listRecognisedAgents')
      .mockRejectedValueOnce(new Error('busy'));
    await expect(messaging.stopSharingWithAgent(AGENT)).rejects.toMatchObject({
      name: 'SharingNotRecordedError',
    });
    const writes = write.mock.calls.length;
    const reads = read.mock.calls.length;
    write.mockRestore();
    read.mockRestore();
    // Nothing was recorded, so nothing is re-read: the set stays as it was.
    expect([writes, reads]).toEqual([1, 0]);

    expect(
      q(`SELECT state FROM agent_consent WHERE peerId = ?`, AGENT),
    ).toEqual([{ state: 'consented' }]);
    expect(messaging.recognisedAgentSource(AGENT)).toBe('grant');
    await expect(messaging.sendText(AGENT, 'hello')).rejects.toMatchObject({
      name: 'MachinePeerError',
    });
  });
});

describe.each(RECORDS)(
  'controls whose effect on this phone needs no send, %s',
  (_label, record) => {
    /** Let the next call carry a later version than the last one. */
    const nextMillisecond = (): Promise<void> =>
      new Promise(resolve => setTimeout(resolve, 2));

    it('the disappearing timer turns on and off here, and nothing is sent', async () => {
      await record();
      await startMessaging();

      await expect(
        messaging.setDisappearTimer(AGENT, 3600),
      ).resolves.toBeUndefined();
      expect(
        q(`SELECT disappearSec FROM chats WHERE peerId = ?`, AGENT),
      ).toEqual([{ disappearSec: 3600 }]);

      await nextMillisecond();
      await expect(
        messaging.setDisappearTimer(AGENT, 0),
      ).resolves.toBeUndefined();
      await flush();
      expect(
        q(`SELECT disappearSec FROM chats WHERE peerId = ?`, AGENT),
      ).toEqual([{ disappearSec: 0 }]);

      expect(outboxTo(AGENT)).toBe(0);
      expect(framesTo(AGENT)).toEqual([]);
      expect(sealedFor(AGENT)).toBe(0);
    });

    it('a stored vault item can be removed here, and nothing is sent', async () => {
      const VAULT_ITEM = pad('01SAFE1TEM');
      const seq = await db.reserveVaultSeq(AGENT, VAULT_ITEM, ME, 1);
      await db.commitVaultSlot({
        peerId: AGENT,
        id: VAULT_ITEM,
        writerId: ME,
        seq,
        ackSeq: 0,
        title: 'Door',
        body: '1234',
        updatedAt: 1,
        deleted: 0,
      });
      await record();
      await startMessaging();
      expect((await db.listVaultItems(AGENT)).map(i => i.id)).toEqual([
        VAULT_ITEM,
      ]);

      await expect(
        messaging.deleteVaultItem(AGENT, VAULT_ITEM),
      ).resolves.toBeUndefined();
      await flush();

      expect(await db.listVaultItems(AGENT)).toEqual([]);
      expect(outboxTo(AGENT)).toBe(0);
      expect(framesTo(AGENT)).toEqual([]);
      expect(sealedFor(AGENT)).toBe(0);
    });

    it('saving a vault item is still refused, and leaves no item', async () => {
      await record();
      await startMessaging();
      await expect(
        messaging.saveVaultItem(AGENT, { title: 'Door', body: '1234' }),
      ).rejects.toMatchObject({ name: 'MachinePeerError' });
      expect(await db.listVaultItems(AGENT)).toEqual([]);
      expect(outboxTo(AGENT)).toBe(0);
      expect(sealedFor(AGENT)).toBe(0);
    });
  },
);

describe('rooms are not one-to-ones', () => {
  it('the room id itself is never a recognised agent, so room sends are decided by the room audience', async () => {
    recordMachine(AGENT, 1);
    await startMessaging();
    expect(messaging.recognisedAgentSource(ROOM)).toBeUndefined();
    expect(await messaging.roomAgentIdsFor(ROOM)).toEqual(new Set());
  });
});
