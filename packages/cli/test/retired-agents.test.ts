import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The accounts this client does not send to, and what that may and may not
 * cost. Each outbound path is refused before any request — the `fetch` here
 * records every request and fails any it was not told to expect.
 *
 * Three kinds of restriction are covered, each against every outbound path:
 *  - an AI agent this machine records (an adopted machine, an integration
 *    profile in this home);
 *  - an integration profile whose account directory is a LINK to one kept
 *    elsewhere, named by its local name — a directory listing reports a link
 *    as a link, and the class it holds must not be lost to that;
 *  - an account this account granted AI-agent consent to with an earlier
 *    build. The grant does not prove what that account is, so it restricts
 *    what this client sends and nothing else, and revoking it lifts it.
 * A record that cannot be read is not an empty one: while it cannot be read,
 * every one-to-one message, room message and call this client would send,
 * and every room creation or addition of another member, is refused, to
 * anyone (a member's own entry, a removal, a leave or a deletion for everyone
 * still goes out). With every record read, a recipient that no record names
 * is not refused.
 */

const API = 'http://agents.test';
process.env.TACENDUM_API = API;
const home = mkdtempSync(join(tmpdir(), 'tacendum-retired-agents-'));
process.env.TACENDUM_HOME = home;
// The file backend: nothing here may run the system keychain tool.
process.env.TACENDUM_CREDENTIAL_STORE = 'file';
const elsewhere = mkdtempSync(join(tmpdir(), 'tacendum-linked-account-'));

const { FileStores } = await import('../src/stores.js');
const { resolveRecipient, saveProfile } = await import('../src/profile.js');
const { CliError, EXIT } = await import('../src/exit.js');
const { cmdSend } = await import('../src/send.js');
const { Reporter } = await import('../src/output.js');
const { cmdConsent } = await import('../src/consent.js');
const { cmdRoom, sendRoomMessage } = await import('../src/room-commands.js');
type RoomDelivery = import('../src/room-commands.js').RoomDelivery;
type FanoutLeg = import('../src/send.js').FanoutLeg;
const { FileGroupStore, listRooms } = await import('../src/rooms.js');
const { applyGroupNew, ownerOnlyPolicy } = await import('@tacendum/shared/group-fold');
const retired = await import('../src/retired-agents.js');
const { AGENT_RECIPIENT_REFUSAL, refuseKnownAgentRecipient } = retired;

const PERSON = '01HXPPPPPPPPPPPPPPPPPPPPP1';
const OTHER_PERSON = '01HXPPPPPPPPPPPPPPPPPPPPP2';
const REVOKER = '01HXPPPPPPPPPPPPPPPPPPPPP3';
const UNREADABLE = '01HXPPPPPPPPPPPPPPPPPPPPP4';
const ADOPTED = '01HXAAAAAAAAAAAAAAAAAAAAB1';
const SAME_HOME = '01HXAAAAAAAAAAAAAAAAAAAAB2';
const GRANTED = '01HXAAAAAAAAAAAAAAAAAAAAB3';
const LINKED = '01HXAAAAAAAAAAAAAAAAAAAAB4';
const REVOKED = '01HXAAAAAAAAAAAAAAAAAAAAB5';

const GRANT_REMEDY =
  'If it is a person, withdraw the grant first: tacendum consent revoke <account> <agent-id>';
const GRANTED_REFUSAL =
  'this account granted that recipient AI-agent consent with an earlier build, so this CLI ' +
  `does not send to it — nothing was sent. ${GRANT_REMEDY}`;

function profile(name: string, userId: string, integration = false): void {
  saveProfile({
    name,
    identityKey: 'example-identity-key',
    userId,
    authToken: 'example-token',
    registrationId: 1,
    deviceId: 1,
    ...(integration ? { accountClass: 'integration' as const } : {}),
  });
}

/** A record as builds up to 34 wrote it: `{ "<userId>": <epoch ms> }`. */
function record(account: string, file: string, ids: string[]): void {
  const stores = new FileStores(account);
  writeFileSync(
    join(stores.root, file),
    JSON.stringify(Object.fromEntries(ids.map(id => [id, 1_700_000_000_000]))),
  );
}

beforeAll(() => {
  profile('person', PERSON);
  profile('other-person', OTHER_PERSON);
  profile('revoker', REVOKER);
  profile('unreadable-records', UNREADABLE);
  profile('local-agent', SAME_HOME, true);
  // An integration account whose directory in this home is a link to one
  // kept elsewhere; the profile is written through the link.
  mkdirSync(join(elsewhere, 'linked-agent'), { recursive: true, mode: 0o700 });
  symlinkSync(join(elsewhere, 'linked-agent'), join(home, 'linked-agent'));
  profile('linked-agent', LINKED, true);
  record('person', 'machine-peers.json', [ADOPTED]);
  record('person', 'consent-grants.json', [GRANTED]);
  record('revoker', 'consent-grants.json', [REVOKED]);
  // A directory with an unreadable profile teaches nothing.
  mkdirSync(join(home, 'broken'), { recursive: true });
  writeFileSync(join(home, 'broken', 'profile.json'), '{ not json');
});

const realFetch = globalThis.fetch;
let requests: string[] = [];

beforeEach(() => {
  requests = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push(`${init?.method ?? 'GET'} ${url.replace(API, '')}`);
    // The revoke is the one request these tests answer.
    if (init?.method === 'DELETE' && url.startsWith(`${API}/v1/consent/`)) {
      return new Response(null, { status: 204 });
    }
    throw new Error('no other request is answered here');
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (): InstanceType<typeof Reporter> => new Reporter({ json: true, plain: true });

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (e: unknown) => e,
  );
}

function send(from: string, to: string): Promise<unknown> {
  return failure(cmdSend(from, to, 'hello', { title: undefined, attach: undefined, drain: false }, json()));
}

function sendFile(from: string, to: string): Promise<unknown> {
  return failure(
    cmdSend(
      from,
      to,
      undefined,
      { title: undefined, attach: join(home, 'no-such-file.bin'), drain: false },
      json(),
    ),
  );
}

function expectRefused(err: unknown, code: number, message: string): void {
  expect(err).toBeInstanceOf(CliError);
  expect((err as InstanceType<typeof CliError>).exitCode).toBe(code);
  expect((err as Error).message).toBe(message);
}

function recordingDeliver(captured: FanoutLeg[][]): RoomDelivery {
  return (async ({ legs }: { legs: FanoutLeg[] }) => {
    captured.push(legs);
    return legs.map(l => ({ to: l.to, msgId: l.msgId, state: 'delivered' as const }));
  }) as RoomDelivery;
}

let roomCount = 0;
/** A room `person` owns, holding `members`, with no class and no AI marker. */
function personRoom(members: string[]): string {
  roomCount += 1;
  const gid = `01HXRRRRRRRRRRRRRRRRRRRR${String(roomCount).padStart(2, '0')}`;
  const store = FileGroupStore.load('person', gid);
  applyGroupNew(store, PERSON, { writerId: PERSON, members: [PERSON, ...members], seq: 1 }, ownerOnlyPolicy);
  store.setName('Kitchen');
  store.persist();
  return gid;
}

function roomFile(gid: string): string | null {
  const path = join(home, 'state', 'person', 'rooms', `${gid}.json`);
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

describe('the accounts this client does not send to', () => {
  it('certified agents are the adopted machines and every integration profile here, a linked one too; a grant is kept apart', () => {
    const r = retired.outboundRestrictions('person');
    expect(r.agents).toEqual(new Set([ADOPTED, SAME_HOME, LINKED]));
    expect(r.granted).toEqual(new Set([GRANTED]));
    expect(r.unreadable).toBeNull();
  });

  it("another account's adopted machines and grants are its own", () => {
    const r = retired.outboundRestrictions('other-person');
    expect(r.agents).toEqual(new Set([SAME_HOME, LINKED]));
    expect(r.granted).toEqual(new Set());
    expect(r.unreadable).toBeNull();
  });

  it('the refusals name nobody', () => {
    expect(() => refuseKnownAgentRecipient('person', ADOPTED)).toThrow(AGENT_RECIPIENT_REFUSAL);
    expect(() => refuseKnownAgentRecipient('person', GRANTED)).toThrow(GRANTED_REFUSAL);
    for (const id of [ADOPTED, GRANTED, PERSON]) {
      expect(AGENT_RECIPIENT_REFUSAL).not.toContain(id);
      expect(GRANTED_REFUSAL).not.toContain(id);
    }
    expect(() => refuseKnownAgentRecipient('person', OTHER_PERSON)).not.toThrow();
  });
});

describe('a 1:1 message is refused before any request', () => {
  for (const [what, to, message] of [
    ['an adopted machine, by id', ADOPTED, AGENT_RECIPIENT_REFUSAL],
    ['a same-home integration, by id', SAME_HOME, AGENT_RECIPIENT_REFUSAL],
    ['a same-home integration, by its local name', 'local-agent', AGENT_RECIPIENT_REFUSAL],
    ['a linked integration profile, by its local name', 'linked-agent', AGENT_RECIPIENT_REFUSAL],
    ['a linked integration profile, by id', LINKED, AGENT_RECIPIENT_REFUSAL],
    ['an account this account granted consent to', GRANTED, GRANTED_REFUSAL],
  ] as const) {
    it(what, async () => {
      expectRefused(await send('person', to), EXIT.REFUSED, message);
      expect(requests).toEqual([]);
    });
  }

  for (const [what, to, message] of [
    ['an adopted machine', ADOPTED, AGENT_RECIPIENT_REFUSAL],
    ['a linked integration profile', 'linked-agent', AGENT_RECIPIENT_REFUSAL],
    ['an account this account granted consent to', GRANTED, GRANTED_REFUSAL],
  ] as const) {
    it(`an attachment to ${what} is refused before the file is read or anything uploaded`, async () => {
      expectRefused(await sendFile('person', to), EXIT.REFUSED, message);
      expect(requests).toEqual([]);
    });
  }

  it('an ordinary recipient is not refused: the send goes on to the network (the control)', async () => {
    const err = await send('person', OTHER_PERSON);
    expect((err as Error).message).not.toBe(AGENT_RECIPIENT_REFUSAL);
    expect((err as Error).message).not.toBe(GRANTED_REFUSAL);
    expect(requests.length).toBeGreaterThan(0);
  });
});

/**
 * `call` and `call --group … --add` run this refusal on the resolved
 * recipient before a session exists (main.ts;
 * gate.retired-integration.test.ts runs the commands themselves). Here: the same two steps, for each kind of name.
 */
describe('a call or a group-call addition is refused before any request', () => {
  for (const [what, name, message] of [
    ['a linked integration profile, by its local name', 'linked-agent', AGENT_RECIPIENT_REFUSAL],
    ['an account this account granted consent to', GRANTED, GRANTED_REFUSAL],
  ] as const) {
    it(what, () => {
      expect(() => refuseKnownAgentRecipient('person', resolveRecipient(name))).toThrow(message);
      expect(requests).toEqual([]);
    });
  }
});

describe('room creation and addition are refused before anything is applied or sent', () => {
  for (const [what, member, message] of [
    [
      'a linked integration profile, by its local name',
      'linked-agent',
      'that member is an AI agent; agents can no longer be added to rooms — nothing was ' +
        'created and nothing was sent',
    ],
    [
      'an account this account granted consent to',
      GRANTED,
      'this account granted that member AI-agent consent with an earlier build, so this CLI ' +
        `does not add it to rooms — nothing was created and nothing was sent. ${GRANT_REMEDY}`,
    ],
  ] as const) {
    it(`create: ${what}`, async () => {
      const before = listRooms('person').length;
      const captured: FanoutLeg[][] = [];
      const err = await failure(
        cmdRoom(['create', 'person', 'With them', OTHER_PERSON, member], json(), recordingDeliver(captured)),
      );
      expectRefused(err, EXIT.REFUSED, message);
      expect(listRooms('person').length).toBe(before);
      expect(captured).toEqual([]);
      expect(requests).toEqual([]);
    });
  }

  for (const [what, member, message] of [
    [
      'a linked integration profile, by its local name',
      'linked-agent',
      'that member is an AI agent; agents can no longer be added to rooms — nothing changed ' +
        'and nothing was sent',
    ],
    [
      'an account this account granted consent to',
      GRANTED,
      'this account granted that member AI-agent consent with an earlier build, so this CLI ' +
        `does not add it to rooms — nothing changed and nothing was sent. ${GRANT_REMEDY}`,
    ],
  ] as const) {
    it(`add: ${what}`, async () => {
      const gid = personRoom([OTHER_PERSON]);
      const before = roomFile(gid);
      const captured: FanoutLeg[][] = [];
      const err = await failure(cmdRoom(['add', 'person', gid, member], json(), recordingDeliver(captured)));
      expectRefused(err, EXIT.REFUSED, message);
      expect(roomFile(gid)).toBe(before);
      expect(captured).toEqual([]);
    });
  }

  it('a room of people is created and an ordinary member is added (the control)', async () => {
    const captured: FanoutLeg[][] = [];
    await cmdRoom(['create', 'person', 'People', OTHER_PERSON], json(), recordingDeliver(captured));
    const gid = personRoom([]);
    await cmdRoom(['add', 'person', gid, OTHER_PERSON], json(), recordingDeliver(captured));
    expect(captured.flat().map(l => l.to)).toEqual([OTHER_PERSON, OTHER_PERSON]);
  });
});

describe('ordinary room content reaches neither', () => {
  it('a room holding a person, a linked agent and a granted account: the person only', async () => {
    const gid = personRoom([OTHER_PERSON, LINKED, GRANTED]);
    const captured: FanoutLeg[][] = [];
    const sent = await sendRoomMessage('person', gid, 'anyone around?', recordingDeliver(captured));
    expect(captured.flat().map(l => l.to)).toEqual([OTHER_PERSON]);
    expect(sent.recipients).toBe(1);
    expect(sent.failed).toEqual([]);
  });

  it('a room of people only still reaches every member (the control)', async () => {
    const gid = personRoom([OTHER_PERSON, REVOKER]);
    const captured: FanoutLeg[][] = [];
    await sendRoomMessage('person', gid, 'anyone around?', recordingDeliver(captured));
    expect(captured.flat().map(l => l.to).sort()).toEqual([OTHER_PERSON, REVOKER].sort());
  });
});

describe('a grant is reversible', () => {
  it('revoke still works on a restricted account, and lifts the restriction', async () => {
    expectRefused(await send('revoker', REVOKED), EXIT.REFUSED, GRANTED_REFUSAL);
    expect(requests).toEqual([]);

    await cmdConsent('revoke', 'revoker', REVOKED, json());
    expect(requests).toEqual([`DELETE /v1/consent/${REVOKED}`]);
    expect(retired.outboundRestrictions('revoker').granted.has(REVOKED)).toBe(false);

    // Nothing of this client's own stands in the way any more: the send goes
    // on to the network.
    requests = [];
    const err = await send('revoker', REVOKED);
    expect((err as Error).message).not.toBe(GRANTED_REFUSAL);
    expect(requests.length).toBeGreaterThan(0);
  });
});

describe('a record that cannot be read is not an empty one', () => {
  function refusalFor(file: string, why: string): string {
    return (
      `this account's record of the accounts it does not send to (${file}) could not be read ` +
      `(${why}), so this CLI cannot tell whom it may send to — nothing was changed and nothing ` +
      'was sent. Fix the file or its permissions, then try again'
    );
  }

  it('a corrupt adopted-machine record refuses every send, to anyone, before any request', async () => {
    const stores = new FileStores('unreadable-records');
    writeFileSync(join(stores.root, 'machine-peers.json'), 'not json');
    try {
      expectRefused(
        await send('unreadable-records', OTHER_PERSON),
        EXIT.ERROR,
        refusalFor('machine-peers.json', 'not valid JSON'),
      );
      expect(requests).toEqual([]);
    } finally {
      writeFileSync(join(stores.root, 'machine-peers.json'), '{}');
    }
  });

  it('a grant record that cannot be opened refuses room content too, before any leg', async () => {
    const gid = '01HXRRRRRRRRRRRRRRRRRRRRZZ';
    const store = FileGroupStore.load('unreadable-records', gid);
    applyGroupNew(
      store,
      UNREADABLE,
      { writerId: UNREADABLE, members: [UNREADABLE, OTHER_PERSON], seq: 1 },
      ownerOnlyPolicy,
    );
    store.setName('Kitchen');
    store.persist();
    const stores = new FileStores('unreadable-records');
    const path = join(stores.root, 'consent-grants.json');
    writeFileSync(path, JSON.stringify({ [GRANTED]: 1 }));
    chmodSync(path, 0o000);
    try {
      const refusal = refusalFor('consent-grants.json', 'EACCES');
      expect(retired.outboundRestrictions('unreadable-records').unreadable).toBe(refusal);
      expectRefused(await send('unreadable-records', OTHER_PERSON), EXIT.ERROR, refusal);
      const captured: FanoutLeg[][] = [];
      expectRefused(
        await failure(
          sendRoomMessage('unreadable-records', gid, 'anyone around?', recordingDeliver(captured)),
        ),
        EXIT.ERROR,
        refusal,
      );
      expect(captured).toEqual([]);
      expect(requests).toEqual([]);
    } finally {
      chmodSync(path, 0o600);
    }
  });

  it('absent records are empty: nothing is refused (the control)', () => {
    const r = retired.outboundRestrictions('other-person');
    expect(r.unreadable).toBeNull();
    expect(() => refuseKnownAgentRecipient('other-person', PERSON)).not.toThrow();
  });
});
