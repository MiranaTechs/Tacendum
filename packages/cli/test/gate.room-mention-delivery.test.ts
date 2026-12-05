import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const home = mkdtempSync(join(tmpdir(), 'tacendum-room-delivery-'));
process.env.TACENDUM_HOME = home;

const { sendRoomMessage, roomAgentAuthorIds } = await import('../src/room-commands.js');
type RoomDelivery = import('../src/room-commands.js').RoomDelivery;
type FanoutLeg = import('../src/send.js').FanoutLeg;
const { FileGroupStore } = await import('../src/rooms.js');
const { FileStores } = await import('../src/stores.js');
const { saveProfile } = await import('../src/profile.js');
const { MessageLog } = await import('../src/msglog.js');
const { applyGroupNew, ownerOnlyPolicy } = await import('@tacendum/shared/group-fold');

/**
 * A room message reaches no AI agent member — whatever the message is.
 *
 * Builds up to 34 left an agent out of chatter but sent it a message that
 * addressed it: a mention naming it, a reply to its row, an edit or a
 * reaction to a row it owned. This client sends none of those to an agent.
 * The agents of a room are the members its owner's roster classes as
 * integrations, the members this client has heard post AI-marked messages
 * there, and the agents this machine itself records. People always get
 * their leg.
 *
 * The one exception is a RETRACTION (`{"tcm":"del","ref":…}`): its tombstone
 * carries an id and no words, and it goes exactly where builds up to 34 sent
 * it. Every case is checked against those builds' rule, written out below, so
 * no message reaches anyone they would not have sent it to.
 */

const OWNER = '01HHHHHHHHHHHHHHHHHHHHHHHH';
const HUMAN = '01BBBBBBBBBBBBBBBBBBBBBBBB';
const CLASSED = '01CCCCCCCCCCCCCCCCCCCCCCCC';
const MARKED = '01DDDDDDDDDDDDDDDDDDDDDDDD';
const RECORDED = '01EEEEEEEEEEEEEEEEEEEEEEEE';
const M = '01MMMMMMMMMMMMMMMMMMMMMMMM';

saveProfile({
  name: 'owner',
  identityKey: 'test-key',
  userId: OWNER,
  authToken: 'test-token',
  registrationId: 1,
  deviceId: 1,
});
// A machine the owner adopted with an earlier build: this client reads the
// record it left.
{
  const stores = new FileStores('owner');
  mkdirSync(stores.root, { recursive: true });
  writeFileSync(join(stores.root, 'machine-peers.json'), JSON.stringify({ [RECORDED]: 1 }));
}

function recordingDeliver(captured: FanoutLeg[][]): RoomDelivery {
  return (async ({ legs }: { legs: FanoutLeg[] }) => {
    captured.push(legs);
    return legs.map(l => ({ to: l.to, msgId: l.msgId, state: 'delivered' as const }));
  }) as RoomDelivery;
}

let roomCount = 0;

/** A room the owner holds with a person and three agents: one the roster
 * classes, one only heard AI-marked, one only this machine records. With
 * `classes: false` nothing is classed at all. */
function makeRoom(opts: { classes?: boolean } = {}): string {
  roomCount += 1;
  const gid = `01RRRRRRRRRRRRRRRRRRRRRR${String(roomCount).padStart(2, '0')}`;
  const store = FileGroupStore.load('owner', gid);
  applyGroupNew(
    store,
    OWNER,
    {
      writerId: OWNER,
      members: [OWNER, HUMAN, CLASSED, MARKED, RECORDED],
      seq: 1,
      ...(opts.classes === false ? {} : { integrations: [CLASSED] }),
    },
    ownerOnlyPolicy,
  );
  store.setName('Kitchen');
  store.persist();
  // What inbound.ts writes when an AI-marked room message arrives.
  new MessageLog('owner').append({
    id: `01AGENTROW00000000000000${String(roomCount).padStart(2, '0')}`,
    dir: 'in',
    peer: MARKED,
    ts: Date.now(),
    tcm: 'grp.msg',
    text: 'hi',
    read: true,
    grp: gid,
    ai: true,
  });
  return gid;
}

async function legsFor(gid: string, body: string): Promise<string[]> {
  const captured: FanoutLeg[][] = [];
  await sendRoomMessage('owner', gid, body, recordingDeliver(captured));
  return (captured[0] ?? []).map(l => l.to).sort();
}

const row = (author: string): string => `${author}.${M}`;
const mention = (ids: string[]): string =>
  JSON.stringify({ tcm: 'mention', text: `${'￼'.repeat(ids.length)} ping`, who: ids });
const reply = (ref: string): string =>
  JSON.stringify({ tcm: 'reply', ref, text: 'go on', ofs: false });
const edit = (ref: string): string => JSON.stringify({ tcm: 'edit', ref, text: 'new words' });
const react = (ref: string): string =>
  JSON.stringify({ tcm: 'react', ref, emoji: '❤️', ofs: false });
const del = (ref: string): string => JSON.stringify({ tcm: 'del', ref });

/**
 * The audience builds up to 34 gave a room message, written out: every member
 * but the sender, minus the room's agents (roster classes ∪ AI-marked
 * authors) that the message did not address — a mention naming one, a reply
 * to its row, a reaction to its row, or a retraction whose target is no
 * longer held.
 */
function audienceUpTo34(gid: string, body: string): string[] {
  const agents = roomAgentAuthorIds('owner', gid);
  const keep = new Set<string>();
  let env: Record<string, unknown> = {};
  try {
    env = body.startsWith('{"tcm":') ? (JSON.parse(body) as Record<string, unknown>) : {};
  } catch {
    env = {};
  }
  const refAuthor =
    typeof env.ref === 'string' ? (/^([0-9A-HJKMNP-TV-Z]{26})\./.exec(env.ref)?.[1] ?? null) : null;
  if (env.tcm === 'mention' && Array.isArray(env.who)) {
    for (const id of env.who) if (typeof id === 'string' && agents.has(id)) keep.add(id);
  }
  if ((env.tcm === 'reply' || env.tcm === 'react') && refAuthor !== null && agents.has(refAuthor)) {
    keep.add(refAuthor);
  }
  if (env.tcm === 'del' && typeof env.ref === 'string') {
    const held = new MessageLog('owner').read().some(r => r.id === env.ref);
    if (!held) for (const a of agents) keep.add(a);
  }
  return [HUMAN, CLASSED, MARKED, RECORDED]
    .filter(id => !(agents.has(id) && !keep.has(id)))
    .sort();
}

describe('no agent gets a leg of a room message, whatever addresses it', () => {
  for (const [what, body] of [
    ['bare chatter', () => 'anyone around?'],
    ['a mention naming every agent', () => mention([CLASSED, MARKED, RECORDED])],
    ['a reply to the classed agent’s row', () => reply(row(CLASSED))],
    ['a reply to the marked agent’s row', () => reply(row(MARKED))],
    ['an edit', () => edit(row(OWNER))],
    ['a reaction to the classed agent’s own row', () => react(row(CLASSED))],
    ['a reaction to the marked agent’s own row', () => react(row(MARKED))],
    ['a retraction without a ref', () => JSON.stringify({ tcm: 'del' })],
  ] as const) {
    it(`${what}: the person only`, async () => {
      const gid = makeRoom();
      expect(await legsFor(gid, body())).toEqual([HUMAN]);
    });
  }

  it('an agent heard AI-marked is left out even when the room holds no class at all', async () => {
    const gid = makeRoom({ classes: false });
    // With no class written, CLASSED is just a member like HUMAN here.
    expect(await legsFor(gid, mention([MARKED]))).toEqual([CLASSED, HUMAN].sort());
  });

  it('a left-out agent is not a recipient at all: not delivered, not skipped, not failed', async () => {
    const gid = makeRoom();
    const captured: FanoutLeg[][] = [];
    const out = await sendRoomMessage('owner', gid, 'anyone around?', recordingDeliver(captured));
    expect(out.delivered).toEqual([HUMAN]);
    expect(out.failed).toEqual([]);
    expect(out.preSkipped).toEqual([]);
    expect(out.recipients).toBe(1);
  });
});

describe('a retraction goes where builds up to 34 sent it', () => {
  it('a retraction of a row no longer held reaches every member, agents included', async () => {
    const gid = makeRoom();
    // The agents of the room as those builds counted them; the recorded
    // machine was never one of them, so it always got the tombstone.
    expect(roomAgentAuthorIds('owner', gid)).toEqual(new Set([CLASSED, MARKED]));
    expect(await legsFor(gid, del(row(OWNER)))).toEqual(
      [HUMAN, CLASSED, MARKED, RECORDED].sort(),
    );
  });

  it('a retraction of a row still held reaches none of those builds’ agents', async () => {
    const gid = makeRoom();
    const ref = `${OWNER}.01MMMMMMMMMMMMMMMMMMMMMMMH`;
    new MessageLog('owner').append({
      id: ref,
      dir: 'out',
      peer: OWNER,
      ts: Date.now(),
      tcm: 'grp.msg',
      text: '',
      read: true,
      grp: gid,
    });
    expect(await legsFor(gid, del(ref))).toEqual([HUMAN, RECORDED].sort());
  });
});

/**
 * The retraction's own audience is for a retraction and nothing else: the
 * sender's own message id, in the one form `{"tcm":"del","ref":…}` takes,
 * with no other field. A body that only looks like one — words beside the
 * id, a second `ref` hiding words before the one a parser keeps, another
 * member's message, or something that is not a message id at all — is
 * ordinary room content, and ordinary content reaches no agent.
 */
describe('only a retraction of the sender’s own message gets the retraction audience', () => {
  for (const [what, body] of [
    [
      'words carried beside the id',
      () => JSON.stringify({ tcm: 'del', ref: row(OWNER), text: 'the words a retraction must not carry' }),
    ],
    [
      'a second ref holding words before the one a parser keeps',
      () => `{"tcm":"del","ref":"the words a retraction must not carry","ref":"${row(OWNER)}"}`,
    ],
    ['an extra field of any kind', () => JSON.stringify({ tcm: 'del', ref: row(OWNER), ai: true })],
    ['another member’s message', () => del(row(HUMAN))],
    ['an agent’s message', () => del(row(CLASSED))],
    ['a reference that is not a message id', () => del('not-a-message-id')],
    ['an id in lower case', () => del(row(OWNER).toLowerCase())],
    ['the same fields, spaced out', () => `{"tcm":"del", "ref":"${row(OWNER)}"}`],
  ] as const) {
    it(`${what}: the person only`, async () => {
      const gid = makeRoom();
      expect(await legsFor(gid, body())).toEqual([HUMAN]);
    });
  }

  it('the canonical retraction of the sender’s own message still reaches every member', async () => {
    const gid = makeRoom();
    expect(await legsFor(gid, `{"tcm":"del","ref":"${row(OWNER)}"}`)).toEqual(
      [HUMAN, CLASSED, MARKED, RECORDED].sort(),
    );
  });
});

describe('no body reaches anyone builds up to 34 would not have sent it to', () => {
  it('for every kind of body, the audience here is within theirs', async () => {
    const heldRef = `${OWNER}.01MMMMMMMMMMMMMMMMMMMMMMMJ`;
    for (const body of [
      'anyone around?',
      mention([CLASSED]),
      mention([MARKED, HUMAN]),
      mention([RECORDED]),
      reply(row(CLASSED)),
      reply(row(HUMAN)),
      edit(row(CLASSED)),
      react(row(MARKED)),
      react(row(HUMAN)),
      del(row(OWNER)),
      del(heldRef),
      JSON.stringify({ tcm: 'del', ref: row(OWNER), text: 'words beside the id' }),
      `{"tcm":"del","ref":"words before the id","ref":"${row(OWNER)}"}`,
      del(row(HUMAN)),
      del('not-a-message-id'),
      JSON.stringify({ tcm: 'del' }),
      '{"tcm":"future-kind","ref":"x"}',
      '{"tcm": not json',
    ]) {
      const gid = makeRoom();
      if (body === del(heldRef)) {
        new MessageLog('owner').append({
          id: heldRef,
          dir: 'out',
          peer: OWNER,
          ts: Date.now(),
          tcm: 'grp.msg',
          text: '',
          read: true,
          grp: gid,
        });
      }
      const now = await legsFor(gid, body);
      const then = audienceUpTo34(gid, body);
      for (const id of now) expect(then, `${body} reached ${id}`).toContain(id);
      expect(now, body).toContain(HUMAN);
    }
  });
});
