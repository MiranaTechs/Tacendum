import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const home = mkdtempSync(join(tmpdir(), 'tacendum-room-class-'));
process.env.TACENDUM_HOME = home;

const { cmdRoom, roomAgentAuthorIds } = await import('../src/room-commands.js');
type RoomDelivery = import('../src/room-commands.js').RoomDelivery;
type FanoutLeg = import('../src/send.js').FanoutLeg;
const { FileGroupStore, listRooms } = await import('../src/rooms.js');
const { FileStores } = await import('../src/stores.js');
const { MessageLog } = await import('../src/msglog.js');
const { saveProfile } = await import('../src/profile.js');
const { Reporter } = await import('../src/output.js');
const { CliError, EXIT } = await import('../src/exit.js');
const { applyGroupNew, foldRoster, ownerOnlyPolicy } = await import(
  '@tacendum/shared/group-fold'
);

/**
 * The room CLASS claims, as this client keeps and forwards them.
 *
 * INBOUND: a room owner's `ic` (on `grp.new`) and `c` (on `grp.roster`) are
 * folded, so this client knows which members are AI agents.
 *
 * OUTBOUND: this client adds to a room no member this machine's records name
 * as an AI agent, and `room add` also refuses one the room's own records name
 * — both refuse before anything is applied or sent, so no member is classed
 * anew. The classes a room already holds are forwarded in
 * every invitation snapshot the owner sends, so a newcomer — on this build or
 * an earlier one — learns which members are agents, and the owner's removal
 * of a classed member repeats its class, so the removal does not erase it.
 * Membership keeps its audience: a removed agent is still told it was
 * removed.
 */

const OWNER = '01AAAAAAAAAAAAAAAAAAAAAAAA';
const HUMAN = '01BBBBBBBBBBBBBBBBBBBBBBBB';
const AGENT = '01CCCCCCCCCCCCCCCCCCCCCCCC';
const AGENT_LOCAL = '01DDDDDDDDDDDDDDDDDDDDDDDD';
const NEWCOMER = '01FFFFFFFFFFFFFFFFFFFFFFFF';
const ADOPTED = '01EEEEEEEEEEEEEEEEEEEEEEEE';

saveProfile({
  name: 'owner',
  identityKey: 'test-key',
  userId: OWNER,
  authToken: 'test-token',
  registrationId: 1,
  deviceId: 1,
});
saveProfile({
  name: 'guest',
  identityKey: 'test-key',
  userId: HUMAN,
  authToken: 'test-token',
  registrationId: 1,
  deviceId: 1,
});
// An integration account registered on this machine with an earlier build.
saveProfile({
  name: 'int-local',
  identityKey: 'test-key',
  userId: AGENT_LOCAL,
  authToken: 'test-token',
  registrationId: 1,
  deviceId: 1,
  accountClass: 'integration',
});

function recordingDeliver(captured: FanoutLeg[][]): RoomDelivery {
  return (async ({ legs }: { legs: FanoutLeg[] }) => {
    captured.push(legs);
    return legs.map(l => ({ to: l.to, msgId: l.msgId, state: 'delivered' as const }));
  }) as RoomDelivery;
}

async function runRoom(argv: string[], deliver: RoomDelivery, json = true): Promise<number> {
  return cmdRoom(argv, new Reporter({ json, plain: true }), deliver);
}

async function refusedRoom(argv: string[], deliver: RoomDelivery): Promise<unknown> {
  return runRoom(argv, deliver).then(
    () => null,
    (e: unknown) => e,
  );
}

/**
 * The adopt record as builds up to 34 wrote it: `machine-peers.json`, peer id
 * to the epoch ms it was first learned, first write kept. This client reads
 * it and no longer writes it, so the tests plant it the way those builds did.
 */
function seedMachinePeer(account: string, peerId: string, learnedAtMs: number): void {
  const stores = new FileStores(account);
  mkdirSync(stores.root, { recursive: true });
  const peers = stores.loadMachinePeers();
  if (peers[peerId] === undefined) peers[peerId] = learnedAtMs;
  writeFileSync(join(stores.root, 'machine-peers.json'), JSON.stringify(peers));
}

/** A room this owner made with an earlier build, holding `members`, with
 * `agents` classed in its own authority lane. */
function ownerRoom(gid: string, members: string[], agents: string[] = []): void {
  const store = FileGroupStore.load('owner', gid);
  applyGroupNew(
    store,
    OWNER,
    {
      writerId: OWNER,
      members: [OWNER, ...members],
      seq: 1,
      ...(agents.length > 0 ? { integrations: agents } : {}),
    },
    ownerOnlyPolicy,
  );
  store.setName('Earlier');
  store.persist();
}

function roomFile(account: string, gid: string): string | null {
  const path = join(home, 'state', account, 'rooms', `${gid}.json`);
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

function bodies(captured: FanoutLeg[][]): Record<string, unknown>[] {
  return captured.flat().map(l => JSON.parse(l.body) as Record<string, unknown>);
}

describe('the adopt record — FileStores machine peers', () => {
  it('reads back the record an earlier build wrote', () => {
    seedMachinePeer('owner', ADOPTED, 1000);
    seedMachinePeer('owner', ADOPTED, 2000); // the writer kept the first date
    expect(new FileStores('owner').loadMachinePeers()).toEqual({ [ADOPTED]: 1000 });
  });

  it('the store reads a corrupt record back as nothing; what this client sends does not rely on that reading', () => {
    // An account of its own: a corrupt record now stops that account's sends
    // (retired-agents.test.ts), so it must not be planted on one that sends.
    const stores = new FileStores('corrupt-record');
    mkdirSync(stores.root, { recursive: true });
    writeFileSync(join(stores.root, 'machine-peers.json'), 'not json');
    expect(stores.loadMachinePeers()).toEqual({});
  });
});

describe('an owner’s class claims from an earlier build are folded', () => {
  it('grp.new ic and an owner’s grp.roster c both class the member in this client’s fold', async () => {
    const { renderBody } = await import('../src/render.js');
    const { groupBodyRenderer } = await import('../src/room-render.js');
    const gid = '01RRRRRRRRRRRRRRRRRRRRRRR1';
    const render = (from: string, body: unknown): void => {
      renderBody(JSON.stringify(body), groupBodyRenderer('guest', HUMAN, from));
    };
    render(OWNER, { tcm: 'grp.new', g: gid, nm: 'Folded', ms: [OWNER, HUMAN, AGENT], n: 1, ic: [AGENT] });
    render(OWNER, { tcm: 'grp.roster', g: gid, m: AGENT_LOCAL, s: 'in', n: 2, c: 'integration' });
    const store = FileGroupStore.load('guest', gid);
    const fold = foldRoster(OWNER, store.listSlots(), ownerOnlyPolicy);
    expect(fold.classes[AGENT]).toBe('integration');
    expect(fold.classes[AGENT_LOCAL]).toBe('integration');
    expect(fold.classes[HUMAN]).toBeUndefined();
  });
});

describe('room create refuses an AI agent before anything is created or sent', () => {
  for (const [what, member] of [
    ['an adopted machine', ADOPTED],
    ['a same-home integration account, by id', AGENT_LOCAL],
    ['a same-home integration account, by its local name', 'int-local'],
  ] as const) {
    it(what, async () => {
      seedMachinePeer('owner', ADOPTED, Date.now());
      const roomsBefore = listRooms('owner').length;
      const captured: FanoutLeg[][] = [];
      const err = await refusedRoom(
        ['create', 'owner', 'WithAgent', HUMAN, member],
        recordingDeliver(captured),
      );
      expect(err).toBeInstanceOf(CliError);
      expect((err as InstanceType<typeof CliError>).exitCode).toBe(EXIT.REFUSED);
      expect((err as Error).message).toBe(
        'that member is an AI agent; agents can no longer be added to rooms — nothing was ' +
          'created and nothing was sent',
      );
      expect(listRooms('owner').length).toBe(roomsBefore);
      expect(captured).toEqual([]);
    });
  }

  it('a room of people carries no ic', async () => {
    const captured: FanoutLeg[][] = [];
    expect(await runRoom(['create', 'guest', 'Humans', OWNER], recordingDeliver(captured))).toBe(0);
    const sent = bodies(captured);
    expect(sent.length).toBeGreaterThan(0);
    for (const b of sent) expect('ic' in b).toBe(false);
  });
});

describe('room add refuses an AI agent before anything is applied or sent', () => {
  it('a member the owner’s roster classes as an agent', async () => {
    const gid = '01RRRRRRRRRRRRRRRRRRRRRRR2';
    ownerRoom(gid, [HUMAN, AGENT], [AGENT]);
    const before = roomFile('owner', gid);
    const captured: FanoutLeg[][] = [];
    const err = await refusedRoom(['add', 'owner', gid, AGENT], recordingDeliver(captured));
    expect((err as InstanceType<typeof CliError>).exitCode).toBe(EXIT.REFUSED);
    expect((err as Error).message).toBe(
      'that member is an AI agent; agents can no longer be added to rooms — nothing changed ' +
        'and nothing was sent',
    );
    expect(roomFile('owner', gid)).toBe(before);
    expect(captured).toEqual([]);
  });

  it('a member heard posting AI-marked messages in the room, with no class', async () => {
    const gid = '01RRRRRRRRRRRRRRRRRRRRRRR3';
    ownerRoom(gid, [HUMAN]);
    new MessageLog('owner').append({
      id: '01AGENTROW0000000000000003',
      dir: 'in',
      peer: AGENT,
      ts: Date.now(),
      tcm: 'grp.msg',
      text: 'hi',
      read: true,
      grp: gid,
      ai: true,
    });
    const before = roomFile('owner', gid);
    const captured: FanoutLeg[][] = [];
    const err = await refusedRoom(['add', 'owner', gid, AGENT], recordingDeliver(captured));
    expect((err as InstanceType<typeof CliError>).exitCode).toBe(EXIT.REFUSED);
    expect(roomFile('owner', gid)).toBe(before);
    expect(captured).toEqual([]);
  });

  for (const [what, member] of [
    ['an adopted machine', ADOPTED],
    ['a same-home integration account', 'int-local'],
  ] as const) {
    it(`an agent this machine records: ${what}`, async () => {
      seedMachinePeer('owner', ADOPTED, Date.now());
      const gid = what === 'an adopted machine' ? '01RRRRRRRRRRRRRRRRRRRRRRR4' : '01RRRRRRRRRRRRRRRRRRRRRRR5';
      ownerRoom(gid, [HUMAN]);
      const before = roomFile('owner', gid);
      const captured: FanoutLeg[][] = [];
      const err = await refusedRoom(['add', 'owner', gid, member], recordingDeliver(captured));
      expect((err as InstanceType<typeof CliError>).exitCode).toBe(EXIT.REFUSED);
      expect(roomFile('owner', gid)).toBe(before);
      expect(captured).toEqual([]);
    });
  }
});

describe('the claims a room already holds reach a newcomer', () => {
  it('an owner adding a person to a room with an agent sends an invitation whose ic is exactly the existing classes, and a roster write without c', async () => {
    const gid = '01RRRRRRRRRRRRRRRRRRRRRRR6';
    ownerRoom(gid, [HUMAN, AGENT, AGENT_LOCAL], [AGENT_LOCAL, AGENT]);
    const captured: FanoutLeg[][] = [];
    expect(await runRoom(['add', 'owner', gid, NEWCOMER], recordingDeliver(captured))).toBe(0);
    const sent = bodies(captured);
    const invite = sent.filter(b => b.tcm === 'grp.new');
    expect(invite).toHaveLength(1);
    expect(invite[0]!.ic).toEqual([AGENT, AGENT_LOCAL].sort());
    const roster = sent.filter(b => b.tcm === 'grp.roster');
    expect(roster.length).toBeGreaterThan(0);
    for (const b of roster) expect('c' in b).toBe(false);
    // Membership keeps its audience: the agents already in the room are told.
    expect(captured.flat().map(l => l.to)).toEqual(expect.arrayContaining([AGENT, AGENT_LOCAL]));
  });

  it('a non-owner’s accept carries neither c nor ic', async () => {
    const gid = '01RRRRRRRRRRRRRRRRRRRRRRR7';
    const store = FileGroupStore.load('guest', gid);
    applyGroupNew(store, HUMAN, {
      writerId: OWNER,
      members: [OWNER, HUMAN, AGENT],
      seq: 1,
      integrations: [AGENT],
    });
    store.setName('Accept');
    store.persist();
    const captured: FanoutLeg[][] = [];
    expect(await runRoom(['accept', 'guest', gid], recordingDeliver(captured))).toBe(0);
    const sent = bodies(captured);
    expect(sent.length).toBeGreaterThan(0);
    for (const b of sent) {
      expect('c' in b).toBe(false);
      expect('ic' in b).toBe(false);
    }
  });

  it('room remove of an agent still tells the agent it was removed', async () => {
    const gid = '01RRRRRRRRRRRRRRRRRRRRRRR8';
    ownerRoom(gid, [HUMAN, AGENT], [AGENT]);
    const captured: FanoutLeg[][] = [];
    expect(await runRoom(['remove', 'owner', gid, AGENT], recordingDeliver(captured))).toBe(0);
    expect(captured.flat().map(l => l.to).sort()).toEqual([AGENT, HUMAN].sort());
  });
});

describe('removing an agent keeps its class', () => {
  // Classed by the owner's roster and by nothing else: never heard
  // AI-marked, and no record on this machine. The fold reads a member's class
  // from the owner's winning roster slot alone, so a removal that said
  // nothing about the class would leave this agent looking like a person.
  const FOLD_ONLY = '01GGGGGGGGGGGGGGGGGGGGGGGG';

  it('the removal reaches the agent, both clients keep its class, and adding it back is refused', async () => {
    const gid = '01RRRRRRRRRRRRRRRRRRRRRRR9';
    ownerRoom(gid, [HUMAN, FOLD_ONLY], [FOLD_ONLY]);
    // The guest holds the same room, from the owner's invitation.
    const { renderBody } = await import('../src/render.js');
    const { groupBodyRenderer } = await import('../src/room-render.js');
    const asGuest = (body: string): void => {
      renderBody(body, groupBodyRenderer('guest', HUMAN, OWNER));
    };
    asGuest(
      JSON.stringify({
        tcm: 'grp.new',
        g: gid,
        nm: 'Earlier',
        ms: [OWNER, HUMAN, FOLD_ONLY],
        n: 1,
        ic: [FOLD_ONLY],
      }),
    );

    const captured: FanoutLeg[][] = [];
    expect(await runRoom(['remove', 'owner', gid, FOLD_ONLY], recordingDeliver(captured))).toBe(0);

    // The removed agent is told, and so is the person.
    const legs = captured.flat();
    expect(legs.map(l => l.to).sort()).toEqual([FOLD_ONLY, HUMAN].sort());
    // Every copy of the removal says what the member is.
    for (const leg of legs) {
      expect(JSON.parse(leg.body)).toMatchObject({
        tcm: 'grp.roster',
        g: gid,
        m: FOLD_ONLY,
        s: 'out',
        c: 'integration',
      });
    }

    // The owner's client: out, and still an agent.
    const ownerFold = foldRoster(
      OWNER,
      FileGroupStore.load('owner', gid).listSlots(),
      ownerOnlyPolicy,
    );
    expect(ownerFold.members).not.toContain(FOLD_ONLY);
    expect(ownerFold.classes[FOLD_ONLY]).toBe('integration');

    // The guest's client, from the copy addressed to it: the same.
    asGuest(legs.find(l => l.to === HUMAN)!.body);
    const guestFold = foldRoster(
      OWNER,
      FileGroupStore.load('guest', gid).listSlots(),
      ownerOnlyPolicy,
    );
    expect(guestFold.members).not.toContain(FOLD_ONLY);
    expect(guestFold.classes[FOLD_ONLY]).toBe('integration');

    // And so it cannot be added back.
    const before = roomFile('owner', gid);
    const again: FanoutLeg[][] = [];
    const err = await refusedRoom(['add', 'owner', gid, FOLD_ONLY], recordingDeliver(again));
    expect((err as InstanceType<typeof CliError>).exitCode).toBe(EXIT.REFUSED);
    expect((err as Error).message).toBe(
      'that member is an AI agent; agents can no longer be added to rooms — nothing changed ' +
        'and nothing was sent',
    );
    expect(roomFile('owner', gid)).toBe(before);
    expect(again).toEqual([]);
  });

  it('removing a person carries no class', async () => {
    const gid = '01RRRRRRRRRRRRRRRRRRRRRRRA';
    ownerRoom(gid, [HUMAN, FOLD_ONLY], [FOLD_ONLY]);
    const captured: FanoutLeg[][] = [];
    expect(await runRoom(['remove', 'owner', gid, HUMAN], recordingDeliver(captured))).toBe(0);
    const sent = bodies(captured);
    expect(sent.length).toBeGreaterThan(0);
    for (const b of sent) expect('c' in b).toBe(false);
  });
});

describe('roomAgentAuthorIds — marker-record ∨ fold-class', () => {
  it('a CLASS-ONLY agent (never spoken) is in the set', () => {
    const gid = '01HHHHHHHHHHHHHHHHHHHHHHHH';
    const store = FileGroupStore.load('guest', gid);
    applyGroupNew(store, HUMAN, {
      writerId: OWNER,
      members: [OWNER, HUMAN, AGENT],
      seq: 1,
      integrations: [AGENT],
    });
    store.setName('ClassOnly');
    store.persist();
    expect(roomAgentAuthorIds('guest', gid)).toEqual(new Set([AGENT]));
  });

  it('a MARKER-ONLY agent (spoken AI-marked, unclassed roster) stays in the set', () => {
    const gid = '01JJJJJJJJJJJJJJJJJJJJJJJJ';
    const store = FileGroupStore.load('guest', gid);
    applyGroupNew(store, HUMAN, { writerId: OWNER, members: [OWNER, HUMAN, AGENT], seq: 1 });
    store.setName('MarkerOnly');
    store.persist();
    new MessageLog('guest').append({
      id: '01AGENTROW0000000000000001',
      dir: 'in',
      peer: AGENT,
      ts: Date.now(),
      tcm: 'grp.msg',
      text: 'hi',
      read: true,
      grp: gid,
      ai: true,
    });
    expect(roomAgentAuthorIds('guest', gid)).toEqual(new Set([AGENT]));
  });

  it('humans are NEVER in the set — class comes only from the owner slot, and none was written', () => {
    const gid = '01KKKKKKKKKKKKKKKKKKKKKKKK';
    const store = FileGroupStore.load('guest', gid);
    applyGroupNew(store, HUMAN, { writerId: OWNER, members: [OWNER, HUMAN], seq: 1 });
    store.setName('HumansOnly');
    store.persist();
    expect(roomAgentAuthorIds('guest', gid)).toEqual(new Set());
  });
});

describe('room show names the class', () => {
  it('the classed member’s roster line says it is an agent; --json lists it', async () => {
    const gid = '01MMMMMMMMMMMMMMMMMMMMMMMM';
    const store = FileGroupStore.load('guest', gid);
    applyGroupNew(store, HUMAN, {
      writerId: OWNER,
      members: [OWNER, HUMAN, AGENT],
      seq: 1,
      integrations: [AGENT],
    });
    store.setName('ShowRoom');
    store.persist();

    const lines: string[] = [];
    const plain = new Reporter({ json: false, plain: true });
    const origLine = plain.line.bind(plain);
    plain.line = ((obj: unknown, text: string) => {
      lines.push(text);
      return origLine(obj, '');
    }) as typeof plain.line;
    expect(await cmdRoom(['show', 'guest', gid], plain)).toBe(0);
    const agentLine = lines.find(l => l.includes(AGENT) && !l.startsWith('room ') && !l.startsWith('owner '));
    expect(agentLine).toContain('  (agent)');
    const humanLine = lines.find(l => l.includes(HUMAN) && !l.startsWith('room ') && !l.startsWith('owner '));
    expect(humanLine).not.toContain('(agent)');

    const emitted: unknown[] = [];
    const json = new Reporter({ json: true, plain: true });
    const origEmit = json.emit.bind(json);
    json.emit = ((obj: unknown, text: string) => {
      emitted.push(obj);
      return origEmit(obj, text);
    }) as typeof json.emit;
    expect(await cmdRoom(['show', 'guest', gid], json)).toBe(0);
    expect((emitted[0] as { agents?: string[] }).agents).toEqual([AGENT]);
  });
});
