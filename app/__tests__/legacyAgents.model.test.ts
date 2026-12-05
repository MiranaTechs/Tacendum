/**
 * WHAT EARLIER VERSIONS LEFT, AND THE WAY TO UNDO IT (legacyAgents.ts).
 *
 * The model behind Settings' "Old AI connections" and the footer of a
 * recognised agent's conversation:
 *  - it lists this device's machines (connected or retired), contacts that
 *    may be machines, a linked device's machines (no action: only that
 *    device can retire them), live sharing grants and saved prompts;
 *  - the section exists only while something here can be acted on, and the
 *    one-time notice ignores a guess as weak as an AI-marked message;
 *  - Disconnect uses the route earlier versions used and records only what
 *    the server confirmed: a 204, or the route's own not_found for a machine
 *    this device recorded. A possible machine the server refuses is noted as
 *    "not a machine" and no longer offered. Every recording also updates
 *    the recognised agents, even when their re-read fails;
 *  - Stop sharing reports success only once the record here is written.
 *
 * Against the real engine (the mocked op-sqlite connection is rebound to
 * Node's real SQLite), harness from messaging.machine-peer.outbound.test.ts.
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
    apiIntegrationRevoke: jest.fn(),
  };
});

jest.mock('../src/decoy', () => ({
  syncDecoyProfile: jest.fn(async () => undefined),
}));

import { Clipboard } from 'react-native';
import { ApiRequestError } from '../src/api';
import * as db from '../src/db';
import {
  copySavedPrompt,
  deleteSavedPrompt,
  disconnectMachine,
  hasLeftovers,
  loadLeftovers,
  machineFailureCopy,
  shouldShowNotice,
  stopSharing,
  STOP_SHARING_COPY,
} from '../src/legacyAgents';
import { messaging, SharingNotRecordedError } from '../src/messaging';
import { cancelPasteboardExpiry } from '../src/pasteboard';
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
};
const api = jest.requireMock('../src/api') as Record<string, jest.Mock>;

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
const MACHINE = pad('01MACH1NE');
const RETIRED = pad('01RET1RED');
const NOTED = pad('01N0TED');
const MARKED = pad('01MARKED');
const PROMPTED = pad('01PR0MPTED');
const SIBLING_MACHINE = pad('01S1B');
const GRANTED = pad('01GRANTED');
const MY_DEVICE = pad('01MYPAD');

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
  api.apiIntegrationRevoke!.mockReset().mockResolvedValue(undefined);
  api.apiConsentDelete!.mockReset().mockResolvedValue(undefined);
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
  await db.saveProfile({
    userId: ME,
    registrationId: 1,
    displayName: 'Me',
    about: '',
    avatarB64: '',
    profileVersion: 1,
  });
  await messaging.start(ME);
  await flush();
});

afterEach(async () => {
  jest.restoreAllMocks();
  cancelPasteboardExpiry();
  messaging.stop();
  session.setMode('real');
  await db.close();
  engine.close();
});

function noteAgentIds(ids: unknown): void {
  q(
    `INSERT OR REPLACE INTO profile (key, value) VALUES ('legacy.agentPeerIds', ?)`,
    typeof ids === 'string' ? ids : JSON.stringify(ids),
  );
}
async function markedMessageFrom(peerId: string): Promise<void> {
  await db.insertMessage({
    msgId: `${peerId}-marked`,
    peerId,
    direction: 'in',
    body: '{"tcm":"msg","text":"done","ai":true}',
    ts: 2,
    status: 'received',
    ai: 1,
  });
}
function savedPromptFor(peerId: string, name = 'Summary'): void {
  q(
    `INSERT INTO ai_task_templates (peerId, name, prompt, createdAt, updatedAt)
     VALUES (?, ?, 'Summarise the day', 1, 1)`,
    peerId,
    name,
  );
}
async function siblingMachine(id: string): Promise<void> {
  await db.upsertLinkedDevice({
    userId: MY_DEVICE,
    class: 'tablet',
    state: 'linked',
    updatedAt: 1,
    certsJson: '',
  });
  await db.replaceSiblingMachinePeers(MY_DEVICE, [id], 1);
}
const revokedRows = (id: string): Row[] =>
  q(`SELECT peerId FROM revoked_machine_peers WHERE peerId = ?`, id);
const machineRows = (id: string): Row[] =>
  q(`SELECT peerId FROM machine_peers WHERE peerId = ?`, id);
const notMachines = (): unknown =>
  q(`SELECT value FROM profile WHERE key = 'legacy.notMachines'`)[0]?.value;

describe('what is listed', () => {
  test('every kind of leftover, each with its state and a name', async () => {
    recordMachine(MACHINE, 1);
    await db.recordMachineRevoked(RETIRED, 2);
    noteAgentIds([NOTED]);
    await markedMessageFrom(MARKED);
    savedPromptFor(PROMPTED, 'Morning brief');
    await siblingMachine(SIBLING_MACHINE);
    await db.setAgentConsent(GRANTED, 'consented', 1);
    await db.upsertChat(MACHINE);
    await db.applyPeerProfile(MACHINE, {
      displayName: 'Build box',
      about: '',
      hasAvatar: false,
      version: 1,
    });

    const left = await loadLeftovers();

    expect(left.machines.map(m => [m.id, m.state, m.evidence ?? null])).toEqual([
      [MACHINE, 'connected', null],
      [MARKED, 'possible', 'messages'],
      [NOTED, 'possible', 'records'],
      [PROMPTED, 'possible', 'prompts'],
      [SIBLING_MACHINE, 'elsewhere', null],
      [RETIRED, 'disconnected', null],
    ]);
    expect(left.machines[0]!.name).toBe('Build box');
    expect(left.sharing.map(a => a.id)).toEqual([GRANTED]);
    expect(left.prompts.map(p => [p.peerId, p.name, p.prompt])).toEqual([
      [PROMPTED, 'Morning brief', 'Summarise the day'],
    ]);
    expect(left.prompts[0]!.forName.length).toBeGreaterThan(0);
  });

  test('a recognised agent is never also listed as a possible machine', async () => {
    recordMachine(MACHINE, 1);
    await siblingMachine(SIBLING_MACHINE);
    await db.setAgentConsent(GRANTED, 'consented', 1);
    noteAgentIds([MACHINE, SIBLING_MACHINE, GRANTED]);
    savedPromptFor(MACHINE);

    const possible = (await loadLeftovers()).machines.filter(m => m.state === 'possible');
    expect(possible).toEqual([]);
  });

  test('a damaged note of earlier agent contacts reads as none', async () => {
    noteAgentIds('{"not":"a list"');
    await expect(db.listPossibleMachines()).resolves.toEqual([]);
    noteAgentIds({ ids: [NOTED] });
    await expect(db.listPossibleMachines()).resolves.toEqual([]);
    noteAgentIds([NOTED, 42, '']);
    await expect(db.listPossibleMachines()).resolves.toEqual([
      { peerId: NOTED, source: 'records' },
    ]);
  });
});

describe('when the section and the notice show', () => {
  test('nothing left: the section still shows, for withdrawing sharing by a Tacendum ID, and the notice does not', async () => {
    const read = jest.spyOn(db, 'listMachineRecords');
    expect(await hasLeftovers()).toBe(true);
    // The section's answer needs no record: nothing is read for it.
    expect(read).not.toHaveBeenCalled();
    expect(await shouldShowNotice()).toBe(false);
  });

  test('records that cannot be read: the section still shows, the notice does not', async () => {
    jest.spyOn(db, 'listMachineRecords').mockRejectedValue(new Error('database is busy'));
    expect(await hasLeftovers()).toBe(true);
    expect(await shouldShowNotice()).toBe(false);
  });

  test("a linked device's machine alone, or a retired one alone: the section, never the notice — nothing here can act on them", async () => {
    await siblingMachine(SIBLING_MACHINE);
    await db.recordMachineRevoked(RETIRED, 2);
    expect((await loadLeftovers()).machines.map(m => m.state)).toEqual([
      'elsewhere',
      'disconnected',
    ]);
    expect(await hasLeftovers()).toBe(true);
    expect(await shouldShowNotice()).toBe(false);
  });

  test.each([
    ['a machine this device recorded', async () => recordMachine(MACHINE, 1)],
    ['a contact noted when the old agent records were cleared', async () => noteAgentIds([NOTED])],
    ['a saved prompt', async () => savedPromptFor(PROMPTED)],
    ['a live sharing grant', () => db.setAgentConsent(GRANTED, 'consented', 1)],
  ])('%s: both', async (_label, seed) => {
    await seed();
    expect(await hasLeftovers()).toBe(true);
    expect(await shouldShowNotice()).toBe(true);
  });

  test('a contact known only from AI-marked messages: the section, but never the notice', async () => {
    await markedMessageFrom(MARKED);
    expect(await hasLeftovers()).toBe(true);
    expect(await shouldShowNotice()).toBe(false);
  });

  test('in a duress session: the section, exactly as in a real session, and never the notice; nothing is read and the section lists nothing', async () => {
    recordMachine(MACHINE, 1);
    session.setMode('duress');
    const reads = [
      jest.spyOn(db, 'listMachineRecords'),
      jest.spyOn(db, 'listRecognisedAgents'),
      jest.spyOn(db, 'listPossibleMachines'),
      jest.spyOn(db, 'listConsentedAgents'),
      jest.spyOn(db, 'listSavedPrompts'),
      jest.spyOn(db, 'listGroups'),
    ];
    expect(await hasLeftovers()).toBe(true);
    expect(await shouldShowNotice()).toBe(false);
    expect(await loadLeftovers()).toEqual({ machines: [], sharing: [], prompts: [] });
    for (const read of reads) expect(read).not.toHaveBeenCalled();
  });

  test('the section is there in both sessions, so it says nothing about which one is open', async () => {
    const real = await hasLeftovers();
    session.setMode('duress');
    const duress = await hasLeftovers();
    expect([real, duress]).toEqual([true, true]);
  });
});

describe('Disconnect', () => {
  test('a recorded machine, 204: retired here, the linked devices told, and the recognised agents re-read', async () => {
    recordMachine(MACHINE, 1);
    const sync = jest.spyOn(messaging, 'syncMachinePeers').mockResolvedValue(undefined);
    const read = jest.spyOn(db, 'listRecognisedAgents');

    expect(await disconnectMachine(MACHINE)).toEqual({ ok: true });

    expect(api.apiIntegrationRevoke).toHaveBeenCalledWith('token-1', MACHINE);
    expect(revokedRows(MACHINE)).toHaveLength(1);
    expect(sync).toHaveBeenCalled();
    expect(read).toHaveBeenCalled();
    expect(messaging.recognisedAgentSource(MACHINE)).toBe('machine');
  });

  test("a recorded machine, 404 with the route's own not_found: its key is already gone, so it is retired here", async () => {
    recordMachine(MACHINE, 1);
    api.apiIntegrationRevoke!.mockRejectedValue(
      new ApiRequestError('gone', 404, 'not_found'),
    );
    expect(await disconnectMachine(MACHINE)).toEqual({ ok: true });
    expect(revokedRows(MACHINE)).toHaveLength(1);
  });

  test.each([
    ['a bare 404', () => new ApiRequestError('no route', 404)],
    ['a network failure', () => new TypeError('Network request failed')],
  ])('a recorded machine, %s: nothing is written, and the failure is shown', async (_label, make) => {
    recordMachine(MACHINE, 1);
    const err = make();
    api.apiIntegrationRevoke!.mockRejectedValue(err);
    expect(await disconnectMachine(MACHINE)).toEqual({
      ok: false,
      message: machineFailureCopy(err),
    });
    expect(revokedRows(MACHINE)).toEqual([]);
    expect(notMachines()).toBeUndefined();
  });

  test('a recorded machine, 403: the refusal is shown and nothing is written', async () => {
    recordMachine(MACHINE, 1);
    api.apiIntegrationRevoke!.mockRejectedValue(
      new ApiRequestError('nope', 403, 'not_integration_owner'),
    );
    expect(await disconnectMachine(MACHINE)).toEqual({
      ok: false,
      message: 'Not a machine you paired — nothing changed.',
    });
    expect(revokedRows(MACHINE)).toEqual([]);
    expect(notMachines()).toBeUndefined();
  });

  test('a possible machine, 204: recorded and retired here, and from then on a recognised one', async () => {
    noteAgentIds([NOTED]);
    jest.spyOn(messaging, 'syncMachinePeers').mockResolvedValue(undefined);
    expect(messaging.recognisedAgentSource(NOTED)).toBeUndefined();

    expect(await disconnectMachine(NOTED)).toEqual({ ok: true });

    expect(machineRows(NOTED)).toHaveLength(1);
    expect(revokedRows(NOTED)).toHaveLength(1);
    expect(messaging.recognisedAgentSource(NOTED)).toBe('machine');
    expect((await loadLeftovers()).machines.find(m => m.id === NOTED)?.state).toBe(
      'disconnected',
    );
  });

  test.each([
    [
      'a recorded machine, 204',
      async () => {
        recordMachine(MACHINE, 1);
        return MACHINE;
      },
    ],
    [
      "a recorded machine, the route's own not_found",
      async () => {
        recordMachine(MACHINE, 1);
        api.apiIntegrationRevoke!.mockRejectedValue(
          new ApiRequestError('gone', 404, 'not_found'),
        );
        return MACHINE;
      },
    ],
    [
      'a possible machine, 204',
      async () => {
        noteAgentIds([NOTED]);
        return NOTED;
      },
    ],
  ])('%s, with a re-read of the records that fails: the record is applied by hand, so the set still matches the store', async (_label, seed) => {
    const id = await seed();
    // A start that could not read the records knows none of them.
    messaging.stop();
    const atStart = jest
      .spyOn(db, 'listRecognisedAgents')
      .mockRejectedValueOnce(new Error('busy'));
    await messaging.start(ME);
    await flush();
    atStart.mockRestore();
    expect(messaging.recognisedAgentSource(id)).toBeUndefined();

    jest.spyOn(messaging, 'syncMachinePeers').mockResolvedValue(undefined);
    const read = jest
      .spyOn(db, 'listRecognisedAgents')
      .mockRejectedValueOnce(new Error('busy'));

    expect(await disconnectMachine(id)).toEqual({ ok: true });
    const reads = read.mock.calls.length;
    read.mockRestore();

    expect(reads).toBe(1);
    expect(machineRows(id)).toHaveLength(1);
    expect(revokedRows(id)).toHaveLength(1);
    expect(messaging.recognisedAgentSource(id)).toBe('machine');
  });

  test.each([
    [403, 'not_integration_owner'],
    [404, 'not_found'],
  ])('a possible machine, %s: not a machine — noted so, neither record written, no longer offered', async (status, code) => {
    noteAgentIds([NOTED]);
    api.apiIntegrationRevoke!.mockRejectedValue(new ApiRequestError('x', status, code));

    const result = await disconnectMachine(NOTED);

    expect(result.ok).toBe(false);
    expect(machineRows(NOTED)).toEqual([]);
    expect(revokedRows(NOTED)).toEqual([]);
    expect(JSON.parse(String(notMachines()))).toEqual([NOTED]);
    expect((await loadLeftovers()).machines.some(m => m.id === NOTED)).toBe(false);
    expect(messaging.recognisedAgentSource(NOTED)).toBeUndefined();
  });

  test.each([
    [403, 'not_integration_owner'],
    [404, 'not_found'],
  ])('a possible machine, %s answered after a relock: nothing is noted', async (status, code) => {
    noteAgentIds([NOTED]);
    api.apiIntegrationRevoke!.mockImplementation(async () => {
      // The workspace locks while the request is out.
      messaging.stop();
      throw new ApiRequestError('x', status, code);
    });

    const result = await disconnectMachine(NOTED);

    expect(result.ok).toBe(false);
    expect(notMachines()).toBeUndefined();
    expect(machineRows(NOTED)).toEqual([]);
    expect(revokedRows(NOTED)).toEqual([]);
  });

  test('in a duress session nothing is requested and the offline sentence is shown', async () => {
    recordMachine(MACHINE, 1);
    session.setMode('duress');
    expect(await disconnectMachine(MACHINE)).toEqual({
      ok: false,
      message: machineFailureCopy(new Error('offline')),
    });
    expect(api.apiIntegrationRevoke).not.toHaveBeenCalled();
    expect(revokedRows(MACHINE)).toEqual([]);
  });
});

describe('Stop sharing says only what happened', () => {
  test.each([
    ['done', async () => undefined, { ok: true }],
    [
      'a refusal the server decided first',
      async () => {
        throw new ApiRequestError('x', 403, 'forbidden');
      },
      { ok: false, message: STOP_SHARING_COPY.refused },
    ],
    [
      'a server failure that may have landed',
      async () => {
        throw new ApiRequestError('x', 502);
      },
      { ok: false, message: machineFailureCopy(new ApiRequestError('x', 502)) },
    ],
    [
      'an unreached server',
      async () => {
        throw new TypeError('Network request failed');
      },
      { ok: false, message: STOP_SHARING_COPY.offline },
    ],
    [
      'a withdrawal this device did not record',
      async () => {
        throw new SharingNotRecordedError();
      },
      { ok: false, message: STOP_SHARING_COPY.notRecorded },
    ],
  ])('%s', async (_label, behaviour, expected) => {
    jest.spyOn(messaging, 'stopSharingWithAgent').mockImplementation(behaviour);
    expect(await stopSharing(GRANTED)).toEqual(expected);
  });

  test('no failure sentence says "nothing changed" where something may have', () => {
    expect(STOP_SHARING_COPY.offline).not.toMatch(/othing changed/);
    expect(STOP_SHARING_COPY.notRecorded).not.toMatch(/othing changed/);
    expect(machineFailureCopy(new ApiRequestError('x', 502))).not.toMatch(/othing changed/);
  });
});

describe('saved prompts', () => {
  test('one can be deleted, and the others stay', async () => {
    savedPromptFor(PROMPTED, 'First');
    savedPromptFor(PROMPTED, 'Second');
    const [first, second] = (await loadLeftovers()).prompts;
    expect(await deleteSavedPrompt(first!.id)).toBe(true);
    expect((await loadLeftovers()).prompts.map(p => p.id)).toEqual([second!.id]);
  });

  test('Copy puts the words on the pasteboard', () => {
    const set = jest.spyOn(Clipboard, 'setString').mockImplementation(() => {});
    copySavedPrompt('Summarise the day');
    expect(set).toHaveBeenCalledWith('Summarise the day');
  });
});

describe('the failure sentences for Disconnect speak only in outcomes the server has', () => {
  test('"nothing changed" only for refusals the server decides before it changes anything', () => {
    const of = (code?: string) =>
      machineFailureCopy(new ApiRequestError('detail', 409, code));
    expect(of('not_integration_owner')).toBe('Not a machine you paired — nothing changed.');
    expect(of('not_found')).toContain('No such account');
    // A 5xx can arrive AFTER the change landed (revoke tombstones the key
    // before its cleanup), and a lost response after a success is
    // indistinguishable from a failure. Neither may claim "nothing changed".
    expect(of('internal')).not.toContain('othing changed');
    expect(of('internal')).toContain('may or may not');
    expect(machineFailureCopy(new Error('anything'))).not.toContain('othing changed');
    expect(machineFailureCopy(new Error('anything'))).toContain('may not have gone through');
  });
});

describe('the machine records', () => {
  test('are wiped with everything else on sign-out, so the decoy never inherits them', () => {
    expect(db.DB_TABLES).toContain('machine_peers');
    expect(db.DB_TABLES).toContain('revoked_machine_peers');
  });
});
