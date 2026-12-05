import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { monotonicFactory } from 'ulid';
import {
  applyGroupDel,
  applyGroupNew,
  applyRosterWrite,
  foldRoster,
  localDeleteRoom,
  ownerOnlyPolicy,
  verdictFor,
  type RosterSlot,
} from '@tacendum/shared/group-fold';
import {
  GROUP_MAX_MEMBERS,
  GroupDelEnvelope,
  GroupMessageEnvelope,
  GroupNewEnvelope,
  GroupRosterEnvelope,
  MAX_GROUP_BODY,
  composeRosterDigest,
} from '@tacendum/shared/group-envelope';
import { randomMsgId } from '@tacendum/shared/msgid';
import { flagBool, flagString, parseArgs, type ParsedArgs } from './args.js';
import { writeFileAtomic } from './atomic-write.js';
import { stateDir } from './config.js';
import { CliError, EXIT, type ExitCode } from './exit.js';
import { maybeMigrateCredential } from './keychain.js';
import { MessageLog, roomAiAuthorIds } from './msglog.js';
import type { Reporter } from './output.js';
import { loadProfile, refuseRetiredIntegrationNamed, resolveRecipient } from './profile.js';
import { sanitizeForTerminal, sanitizeServerField } from './render.js';
import {
  grantedMemberRefusal,
  outboundRestrictions,
  refuseUnreadableRestrictions,
  roomAgentIds,
} from './retired-agents.js';
import { FileGroupStore, listRooms } from './rooms.js';
import {
  composeAttachment,
  sendEncryptedFanout,
  type FanoutLeg,
  type FanoutLegOutcome,
} from './send.js';
import { AuthSession } from './session.js';
import { FileStores } from './stores.js';

/**
 * The CLI's room surface: create, list, show,
 * add, remove, leave, accept, decline, delete [--everyone], send.
 *
 * THE ONE RULE THAT OUTRANKS EVERYTHING IN THIS FILE: there is exactly one
 * implementation of the roster rules and it is `@tacendum/shared/group-fold`.
 * Nothing here decides who may add, remove, delete, or whether a write
 * counts — every such question is put to `applyGroupNew` / `applyRosterWrite`
 * / `applyGroupDel` / `foldRoster` and the ANSWER is presented. An `if` about
 * authority appearing in this file is the two-implementations divergence the design
 * forbids. What this file does own: transport (legs through
 * `sendEncryptedFanout`), presentation (Reporter, exit codes), and the two
 * composer-side BOUNDS the schema assigns to every composer (the member cap, the
 * body ceiling) — bounds on what this client will mint, not rules about who
 * may act.
 *
 * ORDER PER TRANSITION, the app's `fanOutMembership` contract exactly:
 * gates → compose (validate through the shared schema — an envelope this
 * build cannot parse must never reach the apply or the wire) → APPLY through
 * the shared layer → persist (write-once, rooms.ts's guarantee) → send. A
 * declined or stale apply sends NOTHING and persists nothing — the
 * announce-only-when-applied rule — and once the apply has persisted there
 * is no abort: a leg that fails afterwards settles as a reported outcome,
 * never a rollback, because this client's roster HAS changed and silently
 * unwinding the send would fork it from everyone who was told.
 *
 * WIRE IDS: every leg's msgId comes from `randomMsgId` over `node:crypto`'s
 * CSPRNG — N monotonic ULIDs under one sender is an exact,
 * durable, 30-day membership join key in the server's queue, which is the
 * single leak this feature could reintroduce. Legs are sorted by those ids
 * before transmission: pure CSPRNG, so a uniform recipient shuffle for free
 * (the app's own trick). Inner ids (`g`, `m`) ride only inside
 * ciphertext and stay ordinary ULIDs, exactly as in the app.
 */

/** Room ids and inner message ids ride inside ciphertext; monotonic is fine
 * there (the app mints them with `nextMsgId` for the same reason). NEVER used
 * for a wire msgId — that is `randomMsgId`'s job. */
const innerUlid = monotonicFactory();

/** The CLI's CSPRNG binding for `randomMsgId` — `node:crypto`, exactly as
 * `@tacendum/shared/msgid` documents. */
const csprng = (byteCount: number): Uint8Array => randomBytes(byteCount);

/** The CLI's SHA-256 binding for the `rd` digest — `node:crypto`, the
 * binding `group-envelope.ts` names as intended for this client. Async
 * because the shared seam is (the app's TurboModule digest is). */
const sha256 = async (preimage: Uint8Array): Promise<Uint8Array> =>
  createHash('sha256').update(preimage).digest();

/** Injectable transport, so the surface is testable in-process without a
 * server — the same seam philosophy as `SendEvents`. Production is always
 * `sendEncryptedFanout`; `main.ts` passes nothing. */
export type RoomDelivery = typeof sendEncryptedFanout;

// --- shared plumbing --------------------------------------------------------

/**
 * Room ids are accepted case-insensitively, like user ids (Crockford base32
 * defines lower case as equivalent on decode), and normalised to the one
 * spelling the store uses. THE VALUE IS NEVER ECHOED on the refusal path —
 * a misconfigured variable puts a secret in any argv slot, and this error
 * reaches stderr and --json, i.e. hook and CI logs.
 */
const ROOM_ID_RE = /^[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{26}$/;

function requireRoomId(raw: string): string {
  if (!ROOM_ID_RE.test(raw)) {
    throw new CliError(
      EXIT.USAGE,
      'that is not a room id — a room id is 26 characters of Crockford base32, ' +
        'from `tacendum room list`',
    );
  }
  return raw.toUpperCase();
}

function requirePositional(args: ParsedArgs, index: number, usage: string): string {
  const value = args.positionals[index];
  if (!value) throw new CliError(EXIT.USAGE, `usage: ${usage}`);
  return value;
}

/**
 * THIS MACHINE'S account is positional 0 on every room subcommand, exactly
 * as it is on `send <from> …`, `contacts <name>` and every other command
 * (one TACENDUM_HOME can hold several accounts, so it cannot be inferred).
 * Mirrors main.ts's `requireAccount`, credential hook included: every
 * command that names its local account gets the once-per-command keychain
 * migration by resolving the name through here — a rule duplicated per call
 * site is this repo's most-repeated defect class, so the room surface takes
 * it whole rather than partially — the integration refusal included, before
 * the credential hook can write anything for such an account.
 */
function requireAccount(args: ParsedArgs, index: number, usage: string, report: Reporter): string {
  const name = requirePositional(args, index, usage);
  refuseRetiredIntegrationNamed(name);
  const outcome = maybeMigrateCredential(name);
  if (outcome !== null) report.note(`credential: ${outcome.detail} (${outcome.backend})`);
  return name;
}

/** A room this client actually holds — an anchored store. The anchor is the
 * `frame.from` of the accepted `grp.new`; no anchor means no room. */
function loadRoom(account: string, groupId: string): FileGroupStore {
  const store = FileGroupStore.load(account, groupId);
  if (store.getOwner() === undefined) {
    throw new CliError(
      EXIT.USAGE,
      'no such room on this client — see: tacendum room list',
    );
  }
  return store;
}

/**
 * The next seq for MY writer lane, derived from the store rather than kept in
 * a counter: my own writes are the only writes in my lane, each is stored at
 * its winner-per-key slot, so 1 + max(my stored seqs) is always fresh — and a
 * REDO after a partial send failure gets a fresh, higher seq, which applies
 * and fans again (the app states exactly this redo semantic). Content-only,
 * no wall clock.
 */
function nextWriterSeq(store: FileGroupStore, selfId: string): number {
  let max = 0;
  for (const slot of store.listSlots()) {
    if (slot.writerId === selfId && slot.seq > max) max = slot.seq;
  }
  const settings = store.getSettingsSlot(selfId);
  if (settings !== undefined && settings.seq > max) max = settings.seq;
  return max + 1;
}

/**
 * The per-(author, room) counter behind `grp.msg`'s `sq` (receivers
 * order group rows by `(ts, authorId, sq)`). The room file cannot carry it —
 * `rooms.ts` is the slot store, complete as committed — so it lives in a
 * sidecar beside the room file. The stem contains a dot, so `listRooms`'
 * ULID filter can never mistake it for a room. Allocated BEFORE compose,
 * like the app's `reserveGroupSeq`: a crash burns a number and monotonicity
 * survives, which is the property the ordering needs.
 */
function msgSeqPath(account: string, groupId: string): string {
  return join(stateDir(account), 'rooms', `${groupId}.msgseq.json`);
}

function nextMsgSq(account: string, groupId: string): number {
  const path = msgSeqPath(account, groupId);
  let last = 0;
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { last?: unknown };
    if (typeof raw.last === 'number' && Number.isInteger(raw.last) && raw.last > 0) {
      last = raw.last;
    }
  } catch {
    // Absent or unreadable both mean "nothing sent yet" — sq restarts at 1,
    // which can only under-order, never mis-attribute.
  }
  const next = last + 1;
  mkdirSync(join(stateDir(account), 'rooms'), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify({ last: next })}\n`);
  return next;
}

/** Validate through the SAME shared schema the receiver parses, then encode —
 * the encode invariant: an envelope this build cannot parse cannot be
 * composed by it. */
function encodeGroup(
  schema: { parse: (value: unknown) => unknown },
  envelope: unknown,
): string {
  return JSON.stringify(schema.parse(envelope));
}

/** One planned leg: recipient, body, and a rule-19 wire id — sorted by those
 * ids, which are pure CSPRNG, so the recipient order is uniformly shuffled
 * for free. */
async function mintLegs(
  recipients: readonly string[],
  bodyFor: (memberId: string) => string,
): Promise<FanoutLeg[]> {
  const legs: FanoutLeg[] = [];
  for (const to of recipients) {
    legs.push({ to, body: bodyFor(to), msgId: await randomMsgId(csprng) });
  }
  legs.sort((a, b) => (a.msgId < b.msgId ? -1 : a.msgId > b.msgId ? 1 : 0));
  return legs;
}

/**
 * The identity-change skip: a member with a
 * PENDING safety-number change is skipped loudly — that one leg, never the
 * room — and the remedy is named. Run BEFORE any ratchet work.
 */
function splitSendable(
  stores: FileStores,
  recipients: readonly string[],
): { sendable: string[]; skipped: string[] } {
  const sendable: string[] = [];
  const skipped: string[] = [];
  for (const memberId of recipients) {
    (stores.hasIdentityChange(memberId) ? skipped : sendable).push(memberId);
  }
  return { sendable, skipped };
}

interface FanoutReport {
  delivered: string[];
  /** Identity-change skips — pre-flight and mid-send together. */
  skipped: string[];
  failed: string[];
}

function summarize(
  outcomes: readonly FanoutLegOutcome[],
  preSkipped: readonly string[],
): FanoutReport {
  return {
    delivered: outcomes.filter(o => o.state === 'delivered').map(o => o.to),
    skipped: [
      ...preSkipped,
      ...outcomes.filter(o => o.state === 'identity-changed').map(o => o.to),
    ],
    failed: outcomes.filter(o => o.state === 'failed').map(o => o.to),
  };
}

/**
 * The exit code a fan-out earns. Every leg delivered: OK. Any hard failure:
 * ERROR — the LOCAL transition stood (the human line says so), but a script
 * must learn the room was not fully told; a redo re-applies at a fresh seq
 * and fans again. Only identity skips: SAFETY, the code whose remedy is an
 * out-of-band verification, exactly as a refused 1:1 send reports it.
 */
function fanoutExit(outcome: FanoutReport): ExitCode {
  if (outcome.failed.length > 0) return EXIT.ERROR;
  if (outcome.skipped.length > 0) return EXIT.SAFETY;
  return EXIT.OK;
}

async function deliverLegs(
  account: string,
  stores: FileStores,
  legs: FanoutLeg[],
  report: Reporter,
  deliver: RoomDelivery,
): Promise<FanoutLegOutcome[]> {
  if (legs.length === 0) return [];
  const auth = new AuthSession(account, stores);
  return deliver({
    stores,
    auth,
    legs,
    events: {
      connecting: () => report.status('connecting…'),
      encrypting: () => report.status('sending…'),
    },
  });
}

function noteSkipped(report: Reporter, skipped: readonly string[], account: string): void {
  for (const memberId of skipped) {
    report.note(
      `!! ${memberId} has a pending safety-number change — their leg was skipped. ` +
        `Verify out of band, then: tacendum trust ${account} ${memberId}`,
    );
  }
}

// --- the commands -----------------------------------------------------------

async function cmdRoomCreate(
  account: string,
  name: string,
  memberArgs: readonly string[],
  report: Reporter,
  deliver: RoomDelivery,
): Promise<ExitCode> {
  const profile = loadProfile(account);
  const selfId = profile.userId;
  const members = [...new Set(memberArgs.map(resolveRecipient))].filter(
    id => id !== selfId,
  );
  if (members.length === 0) {
    throw new CliError(
      EXIT.USAGE,
      'a room needs at least one member besides you',
    );
  }
  // The composer-side half of the bound (the schema is the other half):
  // this bounds what THIS client will mint, +1 for the creator in `ms`.
  if (members.length + 1 > GROUP_MAX_MEMBERS) {
    throw new CliError(
      EXIT.USAGE,
      `a room holds at most ${GROUP_MAX_MEMBERS} people including you`,
    );
  }

  // A new room holds no AI agent: one this machine records as an agent is
  // refused before anything is anchored or sent, and so is an account this
  // account granted AI-agent consent to. So a new room's grp.new carries no
  // class claims.
  const restrictions = outboundRestrictions(account);
  refuseUnreadableRestrictions(restrictions);
  if (members.some(id => restrictions.agents.has(id))) {
    throw new CliError(
      EXIT.REFUSED,
      'that member is an AI agent; agents can no longer be added to rooms — nothing was ' +
        'created and nothing was sent',
    );
  }
  if (members.some(id => restrictions.granted.has(id))) {
    throw new CliError(EXIT.REFUSED, grantedMemberRefusal('nothing was created'));
  }

  const groupId = innerUlid();
  const roster = [selfId, ...members];
  const seq = 1; // a fresh store; nextWriterSeq of nothing is 1 by definition
  // Compose FIRST, through the shared schema — a name the wire refuses must
  // fail here, with nothing anchored and nothing sent.
  let body: string;
  try {
    body = encodeGroup(GroupNewEnvelope, {
      tcm: 'grp.new',
      g: groupId,
      nm: name.trim(),
      ms: roster,
      n: seq,
    });
  } catch {
    // The zod message is not surfaced: it can echo the rejected value, and a
    // mistyped variable puts anything at all in the name slot.
    throw new CliError(
      EXIT.USAGE,
      'that room name will not work — 1 to 80 characters',
    );
  }

  // The apply: the creator's own grp.new through the SAME path a receiving
  // phone runs (applyGroupNew anchors, clamps the sender in, folds the seed
  // slots). No creation special case exists anywhere, deliberately.
  const store = FileGroupStore.load(account, groupId);
  applyGroupNew(
    store,
    selfId,
    {
      writerId: selfId,
      members: roster,
      seq,
    },
    ownerOnlyPolicy,
  );
  store.setName(name.trim());
  store.persist();

  const stores = new FileStores(account);
  const { sendable, skipped } = splitSendable(stores, members);
  report.status('inviting…');
  const outcomes = await deliverLegs(
    account,
    stores,
    await mintLegs(sendable, () => body),
    report,
    deliver,
  );
  const result = summarize(outcomes, skipped);
  noteSkipped(report, skipped, account);
  report.emit(
    {
      ok: result.failed.length === 0,
      groupId,
      name: name.trim(),
      members: roster,
      invited: result.delivered,
      skipped: result.skipped,
      failed: result.failed,
    },
    `created ${groupId} "${sanitizeForTerminal(name.trim())}" — ` +
      `invited ${result.delivered.length} of ${members.length} member(s)`,
  );
  if (result.failed.length > 0) {
    report.note(
      'the room exists on this client; members whose invitation failed will not ' +
        'see it — re-run the add for each once the problem is fixed',
    );
  }
  return fanoutExit(result);
}

function cmdRoomList(account: string, report: Reporter): void {
  // the usual "no profile" refusal, before any store I/O
  const selfId = loadProfile(account).userId;
  const rooms = listRooms(account).filter(r => r.present);
  for (const room of rooms) {
    const store = FileGroupStore.load(account, room.groupId);
    const ownerId = store.getOwner() as string; // listRooms filtered on it
    const fold = foldRoster(ownerId, store.listSlots(), ownerOnlyPolicy);
    const name = room.name === null ? null : sanitizeServerField(room.name, 80);
    if (report.json) {
      report.line(
        {
          groupId: room.groupId,
          name,
          ownerId,
          members: fold.members.length,
          you: verdictFor(fold, selfId),
        },
        '',
      );
      continue;
    }
    report.line(
      {},
      `${room.groupId}  ${name !== null ? `"${name}"` : '(unnamed)'}  ` +
        `${fold.members.length} member(s)` +
        (ownerId === selfId ? '  (yours)' : '') +
        (verdictFor(fold, selfId) === 'out' ? '  (you are out)' : ''),
    );
  }
  if (rooms.length === 0) {
    report.note('no rooms on this client — create one: tacendum room create <name> <member>...');
  }
}

function cmdRoomShow(account: string, groupId: string, report: Reporter): void {
  const selfId = loadProfile(account).userId;
  const store = loadRoom(account, groupId);
  const ownerId = store.getOwner() as string;
  const fold = foldRoster(ownerId, store.listSlots(), ownerOnlyPolicy);
  const name =
    store.getName() === null
      ? null
      : sanitizeServerField(store.getName() as string, 80);
  // Whether this client has ANSWERED the invitation is exactly whether its
  // own sovereign lane holds a row — accept and decline each write one, so
  // the durable evidence is the slot itself, not a second flag.
  const answered = store.getSlot(selfId, selfId) !== undefined;

  if (report.json) {
    report.emit(
      {
        groupId,
        name,
        ownerId,
        present: store.isPresent(),
        you: verdictFor(fold, selfId),
        answered,
        members: fold.members,
        // The fold's class record: members the OWNER's
        // authoritative roster write named integrations. Informational —
        // scripts read it the way the roster line below shows it.
        agents: fold.members.filter(id => fold.classes[id] === 'integration'),
      },
      '',
    );
    return;
  }
  // The stored profile-card names, exactly as `contacts` annotates the same
  // ids: the id stays primary (it is the copy-pasteable `room add/remove`
  // argument), the name is the optional suffix that says who anyone is
  // without a hand cross-reference. A store that cannot be read annotates
  // nobody — a name is a nicety, never a requirement.
  let peerNames: Record<string, string>;
  try {
    peerNames = new FileStores(account).loadPeerNames();
  } catch {
    peerNames = {};
  }
  const nameTag = (id: string): string => {
    const stored = peerNames[id];
    if (stored === undefined) return '';
    const clean = sanitizeServerField(stored, 80);
    return clean === '' ? '' : `  "${clean}"`;
  };
  report.line({}, `room ${groupId}  ${name !== null ? `"${name}"` : '(unnamed)'}`);
  report.line(
    {},
    `owner ${ownerId}${nameTag(ownerId)}${ownerId === selfId ? ' (you)' : ''}`,
  );
  report.line(
    {},
    `you ${verdictFor(fold, selfId)}` +
      (!answered && ownerId !== selfId ? ' — invitation unanswered (room accept|decline)' : ''),
  );
  report.line({}, `members (${fold.members.length}):`);
  for (const memberId of fold.members) {
    report.line(
      {},
      `  ${memberId}${nameTag(memberId)}` +
        (memberId === ownerId ? '  (owner)' : '') +
        (memberId === selfId ? '  (you)' : '') +
        // The class, said on the roster line: the owner's authoritative
        // write named this member an AI agent. Attribution, never
        // verification — it says WHAT this member is, not whether any key
        // matched.
        (fold.classes[memberId] === 'integration' ? '  (agent)' : ''),
    );
  }
  if (!store.isPresent()) {
    report.note('deleted from this client — it returns if it stays alive and you are still in it');
  }
}

/**
 * One roster transition — add, remove, leave, accept and decline are all THIS
 * function with different `(memberId, state)` bindings, exactly as the plan
 * says they must be (~1585: accept/decline are transitions in the shared
 * apply layer; the subcommands are a second front-end onto the identical
 * code). The classification — sovereign, authority, declined — happens
 * inside `applyRosterWrite` and nowhere else.
 */
async function roomRosterTransition(
  account: string,
  groupId: string,
  memberId: string,
  state: 'in' | 'out',
  opts: { action: string; hideAfter?: boolean },
  report: Reporter,
  deliver: RoomDelivery,
): Promise<ExitCode> {
  const selfId = loadProfile(account).userId;
  const store = loadRoom(account, groupId);
  const ownerId = store.getOwner() as string;

  // Snapshots BEFORE the apply: recipients are the folded members as they
  // stood, UNITED with the written-about member (a Remove fans to
  // the removed member too, so it is never a silent omission; the same union
  // is what lets a re-added leaver see the invitation back). Membership keeps
  // that audience whoever the members are: a removed agent still learns it
  // was removed.
  const slotsBefore = [...store.listSlots()];
  const foldBefore = foldRoster(ownerId, slotsBefore, ownerOnlyPolicy);
  const recipients = new Set(foldBefore.members);
  recipients.add(memberId);
  recipients.delete(selfId);

  // An AI agent is never added to a room: the room's own record of agents
  // (the owner's classes, the members heard posting AI-marked messages) and
  // this machine's are consulted before anything is composed or applied —
  // and an account this account granted AI-agent consent to is not added
  // either.
  if (state === 'in' && memberId !== selfId) {
    const restrictions = outboundRestrictions(account);
    refuseUnreadableRestrictions(restrictions);
    if (roomAgentIds(account, groupId, foldBefore, restrictions).has(memberId)) {
      throw new CliError(
        EXIT.REFUSED,
        'that member is an AI agent; agents can no longer be added to rooms — nothing changed ' +
          'and nothing was sent',
      );
    }
    if (restrictions.granted.has(memberId)) {
      throw new CliError(EXIT.REFUSED, grantedMemberRefusal('nothing changed'));
    }
  }

  // The composer-side member cap: bounds what this client will MINT —
  // an add that would take the folded roster past the ceiling is refused
  // before anything is applied or sent. Not an authority rule: whether the
  // write would COUNT stays the apply layer's alone.
  if (
    state === 'in' &&
    verdictFor(foldBefore, memberId) !== 'in' &&
    foldBefore.members.length >= GROUP_MAX_MEMBERS
  ) {
    throw new CliError(
      EXIT.USAGE,
      `this room is full — it holds at most ${GROUP_MAX_MEMBERS} people`,
    );
  }

  // A REMOVAL SAYS AGAIN WHAT THE OWNER'S ROSTER ALREADY SAYS THE MEMBER IS.
  // The fold reads a member's class from the owner's winning roster slot
  // alone, and this write becomes that slot: written without the class, it
  // would leave an agent the room knew only by that class looking like a
  // person — on this client and on every member's — and a later add would
  // let it back in. So the owner's removal of a member the room classes as
  // an agent carries that class, on the slot and on the wire (`c`). Nothing
  // is classed anew: only a class the owner's roster already holds is
  // repeated, and a person's removal carries none.
  const keepClass =
    state === 'out' &&
    selfId === ownerId &&
    memberId !== selfId &&
    foldBefore.classes[memberId] === 'integration';
  const seq = nextWriterSeq(store, selfId);
  const write: RosterSlot = {
    memberId,
    writerId: selfId,
    seq,
    state,
    ...(keepClass ? { class: 'integration' as const } : {}),
  };

  // THE BRAND-NEW-MEMBER SEAM: an added member whom
  // NO stored slot has ever named (neither lane, never a writer) has no
  // anchor, and the fold drops an authority write that has no room — "heals on
  // the owner's next write", which for an Add never comes. Their leg
  // therefore carries the room itself: a `grp.new` roster snapshot at the
  // same `n`. A re-added leaver HAS slots and keeps the bare roster write
  // (rejoin semantics — only their own `in` readmits them).
  const inviteTarget =
    state === 'in' &&
    !slotsBefore.some(s => s.memberId === memberId || s.writerId === memberId)
      ? memberId
      : null;
  const roomName = store.getName();
  if (inviteTarget !== null && roomName === null) {
    // A grp.new needs the room's name and this client has none — refused
    // BEFORE the apply, so a write that cannot be fanned whole never forks
    // this client's roster from everyone else's.
    throw new CliError(
      EXIT.ERROR,
      'this room has no name on this client, so an invitation cannot be composed',
    );
  }

  // Compose before apply (the encode invariant): both bodies validate
  // through the shared schemas or nothing happens at all.
  const rosterBody = encodeGroup(GroupRosterEnvelope, {
    tcm: 'grp.roster',
    g: groupId,
    m: memberId,
    s: state,
    n: seq,
    ...(keepClass ? { c: 'integration' as const } : {}),
  });
  // The invite snapshot's class claims: the fold's EXISTING classes, so a
  // newcomer — on this build or an earlier one — learns which members are
  // agents. Owner-only: a non-owner cannot compose an invite whose write
  // would count. No member is classed anew: an agent is never added.
  const inviteMs =
    inviteTarget !== null
      ? [...new Set([ownerId, ...foldBefore.members, inviteTarget])]
      : [];
  const inviteIc =
    inviteTarget !== null && selfId === ownerId
      ? inviteMs.filter(id => foldBefore.classes[id] === 'integration').sort()
      : [];
  const inviteBody =
    inviteTarget !== null
      ? encodeGroup(GroupNewEnvelope, {
          tcm: 'grp.new',
          g: groupId,
          nm: roomName as string,
          ms: inviteMs,
          n: seq,
          ...(inviteIc.length > 0 ? { ic: inviteIc } : {}),
        })
      : null;

  // THE APPLY — the one place the write is judged. Sovereign self writes
  // count under any policy; authority is the owner's alone; anything else is
  // provably dead the moment it arrives and stores nothing.
  const applied = applyRosterWrite(store, selfId, write, ownerOnlyPolicy);
  if (applied.outcome === 'declined') {
    // Nothing stored, nothing persisted, nothing sent — a declined write is
    // not room traffic, it is a claim that provably never counts. REFUSED,
    // the code that means "permanent; retrying cannot help".
    throw new CliError(
      EXIT.REFUSED,
      "declined: the room's owner decides who is in it — nothing changed and nothing was sent",
    );
  }
  if (applied.outcome === 'stale') {
    // A replay of a write the store already holds. Announce nothing, send
    // nothing (announce-only-when-applied); succeeding quietly is honest
    // because the state asked for is the state that stands.
    report.emit(
      { ok: true, groupId, action: opts.action, member: memberId, changed: false },
      'nothing to change',
    );
    return EXIT.OK;
  }
  if (applied.outcome !== 'applied') {
    // unknown-room / self-preanchor cannot follow loadRoom's anchor check;
    // reaching this line is a bug in this file, not a user condition.
    throw new CliError(EXIT.ERROR, `room state error (${applied.outcome})`);
  }

  if (opts.hideAfter === true) {
    // Decline's second half: the invitation leaves this client's surface.
    // The sovereign `out` above is what makes it final; this
    // only hides the conversation, exactly as a local delete does.
    localDeleteRoom(store);
  }
  store.persist();

  const stores = new FileStores(account);
  const { sendable, skipped } = splitSendable(stores, [...recipients]);
  const outcomes = await deliverLegs(
    account,
    stores,
    await mintLegs(sendable, to => (to === inviteTarget ? (inviteBody as string) : rosterBody)),
    report,
    deliver,
  );
  const result = summarize(outcomes, skipped);
  noteSkipped(report, skipped, account);
  report.emit(
    {
      ok: result.failed.length === 0,
      groupId,
      action: opts.action,
      member: memberId,
      changed: true,
      delivered: result.delivered,
      skipped: result.skipped,
      failed: result.failed,
    },
    `${opts.action}: applied on this client — told ${result.delivered.length} of ${recipients.size} member(s)`,
  );
  if (result.failed.length > 0) {
    report.note(
      'the change stands on this client but some members were not told — ' +
        'redoing the command re-applies it at a fresh seq and sends again',
    );
  }
  return fanoutExit(result);
}

async function cmdRoomDelete(
  account: string,
  groupId: string,
  everyone: boolean,
  report: Reporter,
  deliver: RoomDelivery,
): Promise<ExitCode> {
  const selfId = loadProfile(account).userId;
  const store = loadRoom(account, groupId);

  if (!everyone) {
    // Delete — local: presence goes, the anchor and slots stay, so
    // traffic recreates the room iff this client's own fold still says it is
    // a member. Nobody else learns.
    localDeleteRoom(store);
    store.persist();
    report.emit(
      { ok: true, groupId, action: 'deleted-local' },
      'deleted from this client — the room returns if it stays alive elsewhere and you are still in it',
    );
    return EXIT.OK;
  }

  const ownerId = store.getOwner() as string;
  // Recipients snapshotted BEFORE the apply — the purge clears the store,
  // after which there is nothing to read (the app reads its slots once,
  // before the apply, for exactly this reason).
  const foldBefore = foldRoster(ownerId, store.listSlots(), ownerOnlyPolicy);
  const recipients = foldBefore.members.filter(id => id !== selfId);
  const seq = nextWriterSeq(store, selfId);
  const body = encodeGroup(GroupDelEnvelope, { tcm: 'grp.del', g: groupId, n: seq });

  // The classifier — ONE comparison, made by the shared layer, never here.
  const result = applyGroupDel(store, { writerId: selfId, seq });
  if (result === 'declined') {
    // Takes effect nowhere, stores nothing, and this client must not emit
    // one (the send-side defence: every phone would decline it, so the
    // honest failure is here, before the wire).
    throw new CliError(
      EXIT.REFUSED,
      "declined: only the room's owner can delete it for everyone — nothing changed and nothing was sent",
    );
  }
  if (result !== 'purged') {
    throw new CliError(EXIT.ERROR, `room state error (${result})`);
  }
  store.persist(); // a purged store persists as NO file (rooms.ts)
  rmSync(msgSeqPath(account, groupId), { force: true }); // the sidecar goes with it

  const stores = new FileStores(account);
  const { sendable, skipped } = splitSendable(stores, recipients);
  const outcomes = await deliverLegs(
    account,
    stores,
    await mintLegs(sendable, () => body),
    report,
    deliver,
  );
  const summary = summarize(outcomes, skipped);
  noteSkipped(report, skipped, account);
  report.emit(
    {
      ok: summary.failed.length === 0,
      groupId,
      action: 'deleted-everyone',
      delivered: summary.delivered,
      skipped: summary.skipped,
      failed: summary.failed,
    },
    `deleted for everyone — told ${summary.delivered.length} of ${recipients.length} member(s). ` +
      'People keep anything they already saved, and a device offline longer than a month keeps its copy.',
  );
  if (summary.failed.length > 0) {
    report.note(
      'the room is gone from this client either way; a member who was not told ' +
        'keeps their copy until the delete reaches them',
    );
  }
  return fanoutExit(summary);
}

/**
 * What one room message fan-out did, in the sender's own vocabulary — the
 * shape `cmdRoomSend` reports.
 */
export interface RoomSendOutcome {
  /** The inner group-message id, minted ONCE for all legs — the `m`
   * half of the `${authorId}.${m}` row key every member's phone will hold. */
  m: string;
  /** Per-leg wire outcomes, exactly as the transport reported them. */
  outcomes: FanoutLegOutcome[];
  delivered: string[];
  /** Identity-change skips — pre-flight and mid-send together. */
  skipped: string[];
  /** The pre-flight half of `skipped` alone — what `noteSkipped`'s
   * verify-out-of-band remedy has always been scoped to. */
  preSkipped: string[];
  failed: string[];
  /** How many members (excluding the sender) the fan-out addressed. */
  recipients: number;
  /** The folded roster size INCLUDING the sender — the --json `members`. */
  members: number;
}

/** How a structured body announces itself. */
const ENVELOPE_SENTINEL = '{"tcm":';

/**
 * The agents of a room as builds up to 34 counted them: the members the
 * room owner's roster classes as integrations, united with the members this
 * client has heard post an AI-marked `grp.msg` in `gid` (msglog `ai`, written
 * by inbound.ts from the wrapper marker — `roomAiAuthorIds`, the one reader).
 * Humans are never classed by anyone but the room's owner. Fail-OPEN to the
 * marker half when the room's own record cannot be read, and to the empty
 * set when neither can: this set decides a retraction's audience
 * (`retractionKeepsAgents`), where an unreadable record must not drop a leg
 * the tombstone was owed.
 */
export function roomAgentAuthorIds(account: string, gid: string): Set<string> {
  const ids = roomAiAuthorIds(account, gid);
  try {
    const store = FileGroupStore.load(account, gid);
    const owner = store.getOwner();
    if (owner === undefined) return ids;
    const fold = foldRoster(owner, store.listSlots(), ownerOnlyPolicy);
    for (const [memberId, cls] of Object.entries(fold.classes)) {
      if (cls === 'integration') ids.add(memberId);
    }
  } catch {
    /* the room's own record could not be read: the marker half stands */
  }
  return ids;
}

/** The `{tcm, ref}` routing head of a room inner body, or null for bare text /
 * a non-envelope. Sentinel-gated and total. */
function roomInnerRoute(body: string): { tcm: string; ref?: string } | null {
  if (!body.startsWith(ENVELOPE_SENTINEL)) return null;
  try {
    const env = JSON.parse(body) as { tcm?: unknown; ref?: unknown };
    if (typeof env.tcm !== 'string') return null;
    return { tcm: env.tcm, ...(typeof env.ref === 'string' ? { ref: env.ref } : {}) };
  } catch {
    return null;
  }
}

/**
 * A room message's id as every member's phone keys it: the author's user id
 * and the inner message id `m`, both 26 characters of Crockford base32, on a
 * dot. The same grammar `ROUND_KEY_RE` in packages/shared mirrors.
 */
const ROOM_REF_RE = /^([0-9A-HJKMNP-TV-Z]{26})\.[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * The message id a body retracts, when the body is a RETRACTION OF THE
 * SENDER'S OWN MESSAGE and nothing else; otherwise null.
 *
 * `room send` passes its body through verbatim, so the retraction audience
 * (`retractionKeepsAgents`) must not be given to a body that merely starts
 * like one: whatever else it carries would travel with it, to agents that
 * ordinary content never reaches. So the body must be byte for byte the one
 * form a retraction takes, `{"tcm":"del","ref":"<author>.<m>"}` — which rules
 * out an extra field, other spacing, and a second `ref` hiding words before
 * the one a parser keeps — and the author half of the id must be the sender:
 * a member can only retract their own message. Anything else is ordinary
 * room content and gets the ordinary audience; nothing is refused, since the
 * people in the room receive it either way.
 */
function ownRetractionRef(body: string, selfId: string): string | null {
  const route = roomInnerRoute(body);
  if (route === null || route.tcm !== 'del' || route.ref === undefined) return null;
  if (ROOM_REF_RE.exec(route.ref)?.[1] !== selfId) return null;
  return body === JSON.stringify({ tcm: 'del', ref: route.ref }) ? route.ref : null;
}

/** Whether a row with this compound id is still in `account`'s spool. Fail-CLOSED
 * to not-found on a read error, so a retraction's harmless default (send the
 * tombstone) applies rather than a silent drop. */
function roomTargetFound(account: string, ref: string): boolean {
  try {
    for (const r of new MessageLog(account).read()) if (r.id === ref) return true;
  } catch {
    /* no readable spool ⇒ treat as not found */
  }
  return false;
}

/**
 * Whether a room RETRACTION (`{"tcm":"del","ref":…}`) also goes to the room's
 * agents — exactly as builds up to 34 decided it. A tombstone carries an id
 * and no words, so it goes to every agent when the target is no longer held
 * here; while the target is still held, the agents are left out, because the
 * only row this client can retract is one it composed, and it composed none
 * to an agent.
 */
function retractionKeepsAgents(account: string, ref: string): boolean {
  return !roomTargetFound(account, ref);
}

/**
 * ONE room message, composed and fanned out: the fold verdict gate, the
 * per-author `sq`, one `m` for all legs, the `rd` digest over this client's
 * own folded roster, `mintLegs`'s random wire ids, and `sendEncryptedFanout`.
 *
 * WHO GETS A LEG. Every member but the sender — and no AI agent: the room's
 * agents as the owner classes them, the members heard posting AI-marked
 * messages there, and the agents this machine records (`roomAgentIds`); nor
 * an account this account granted AI-agent consent to. A
 * mention, a reply, an edit or a reaction addressed to an agent does not
 * bring it back. The one exception is a retraction of the sender's own
 * message in its exact form (`ownRetractionRef`), whose audience is exactly
 * the one builds up to 34 gave it (`retractionKeepsAgents`): the tombstone
 * carries an id and no words. An agent left out is not a recipient at all —
 * not delivered, not skipped, not failed.
 *
 * Refusals keep `cmdRoomSend`'s exact codes: no such room / empty / over
 * `MAX_GROUP_BODY` are USAGE, the fold's "not in" is REFUSED.
 */
export async function sendRoomMessage(
  account: string,
  groupId: string,
  text: string,
  deliver: RoomDelivery = sendEncryptedFanout,
  status: (word: string) => void = () => {},
  opts: { attach?: string | undefined } = {},
): Promise<RoomSendOutcome> {
  const selfId = loadProfile(account).userId;
  const store = loadRoom(account, groupId);
  const ownerId = store.getOwner() as string;
  const fold = foldRoster(ownerId, store.listSlots(), ownerOnlyPolicy);

  // The FOLD's verdict, not a rule of this file's: a sender the fold says is
  // out has left (or was removed), and every member's phone will discard
  // their traffic — an exit code is more honest than a send that
  // silently lands nowhere.
  if (verdictFor(fold, selfId) !== 'in') {
    throw new CliError(
      EXIT.REFUSED,
      'you are not in this room — its members discard a non-member\'s messages',
    );
  }
  // Whom this account does not send to, read before the upload: a record
  // that cannot be read stops the message before a blob exists.
  const restrictions = outboundRestrictions(account);
  refuseUnreadableRestrictions(restrictions);
  const stores = new FileStores(account);
  let inner = text;
  if (opts.attach !== undefined) {
    if (text.length !== 0) {
      throw new CliError(
        EXIT.USAGE,
        '--attach sends the file as the whole message — send the text as its own message',
      );
    }
    // COMPOSE ONCE, UPLOAD ONCE, then hand the ONE envelope to mintLegs so
    // every member's leg carries the same {att, key} pair — the fold verdict
    // above gates BEFORE the blob exists (a blob in the shared store is a
    // beacon), and this is the only composeAttachment call in the fan-out,
    // by construction: a per-member loop would 429 at the 11th member.
    status('uploading…');
    inner = await composeAttachment(new AuthSession(account, stores), opts.attach);
  }
  if (inner.length === 0) {
    throw new CliError(EXIT.USAGE, 'nothing to send: the message is empty');
  }
  if (inner.length > MAX_GROUP_BODY) {
    throw new CliError(
      EXIT.USAGE,
      `the message is too long for a room (over ${MAX_GROUP_BODY} characters)`,
    );
  }

  // Allocations, in the app's order: the per-author sq, the group-message id
  // minted ONCE for all legs (it is what makes a future reaction or
  // edit mean the same thing on every phone), and the rd digest over this
  // client's OWN folded roster state (every sender computes it
  // independently; a receiver whose fold disagrees sees the banner).
  const sq = nextMsgSq(account, groupId);
  const m = innerUlid();
  const rd = await composeRosterDigest(ownerId, fold.members, sha256);
  const body = encodeGroup(GroupMessageEnvelope, {
    tcm: 'grp.msg',
    g: groupId,
    m,
    rd,
    sq,
    b: inner,
  });

  // The CONTENT audience, decided before the leg mint so a left-out agent is
  // never a recipient of this sealed copy.
  const others = fold.members.filter(id => id !== selfId);
  const retracted = ownRetractionRef(inner, selfId);
  let audience: string[];
  if (retracted !== null) {
    const agents = roomAgentAuthorIds(account, groupId);
    audience = retractionKeepsAgents(account, retracted)
      ? others
      : others.filter(id => !agents.has(id));
  } else {
    const agents = roomAgentIds(account, groupId, fold, restrictions);
    audience = others.filter(id => !agents.has(id) && !restrictions.granted.has(id));
  }
  const { sendable, skipped } = splitSendable(stores, audience);
  const legs = await mintLegs(sendable, () => body);
  let outcomes: FanoutLegOutcome[] = [];
  if (legs.length > 0) {
    status('connecting…');
    const auth = new AuthSession(account, stores);
    outcomes = await deliver({
      stores,
      auth,
      legs,
      events: { connecting: () => status('connecting…'), encrypting: () => status('sending…') },
    });
  }
  const summary = summarize(outcomes, skipped);
  return {
    m,
    outcomes,
    delivered: summary.delivered,
    skipped: summary.skipped,
    preSkipped: skipped,
    failed: summary.failed,
    // The denominator is the CONTENT audience — who this copy was actually
    // addressed to — so "delivered to N of M" is honest when an agent was
    // left out (it was never a recipient, not a failed leg).
    recipients: audience.length,
    members: fold.members.length,
  };
}

async function cmdRoomSend(
  account: string,
  groupId: string,
  text: string,
  report: Reporter,
  deliver: RoomDelivery,
  attach?: string,
): Promise<ExitCode> {
  const sent = await sendRoomMessage(
    account,
    groupId,
    text,
    deliver,
    word => report.status(word),
    { attach },
  );
  const { m, outcomes } = sent;
  const summary = { delivered: sent.delivered, skipped: sent.skipped, failed: sent.failed };
  noteSkipped(report, sent.preSkipped, account);
  report.emit(
    {
      ok: summary.failed.length === 0,
      groupId,
      m,
      members: sent.members,
      // PER-LEG WIRE-ID VISIBILITY, and it is a definition-of-done item, not
      // decoration: "no two wire msgIds in any fan-out share
      // more than 6 leading characters" must be assertable IN THE E2E RUN,
      // over the real wire — and the only party that ever sees all of one
      // fan-out's wire ids together is the sender. This is the check that
      // catches a minter quietly swapped back to monotonic ULIDs.
      legs: outcomes.map(o => ({
        to: o.to,
        msgId: o.msgId,
        state: o.state,
        ...(o.reason !== undefined ? { reason: o.reason } : {}),
      })),
      delivered: summary.delivered,
      skipped: summary.skipped,
      failed: summary.failed,
    },
    `${m} delivered to ${summary.delivered.length} of ${sent.recipients} member(s)`,
  );
  return fanoutExit(summary);
}

// --- dispatch ---------------------------------------------------------------

const ROOM_USAGE = `usage:
  tacendum room create <account> <roomName> <memberId>...   make a room and invite its members
  tacendum room list <account>                              rooms this client holds
  tacendum room show <account> <groupId>                    one room's roster, as this client folds it
  tacendum room add <account> <groupId> <memberId>          owner only — counted by every member's own fold
  tacendum room remove <account> <groupId> <memberId>       owner only — the removed member is told too
  tacendum room leave <account> <groupId>                   your own sovereign out; final for you
  tacendum room accept <account> <groupId>                  answer an invitation: join
  tacendum room decline <account> <groupId>                 answer an invitation: your out, final
  tacendum room delete <account> <groupId> [--everyone]     local by default; --everyone is owner-only, best-effort
  tacendum room send <account> <groupId> "<text>"           one encrypted copy per eligible member (leaving out the AI agents this machine's or this room's records name, and the accounts this account granted AI-agent consent to; a retraction keeps its own audience), over the pairwise ratchet
  tacendum room send <account> <groupId> --attach <file>    one blob uploaded once; every eligible member's leg carries its key

<account> is this machine's local account name, exactly as in \`tacendum send <from> …\`.
<memberId> is a local client name or a bare 26-character user id.`;

/**
 * `tacendum room <sub> <account> …` — wired in main.ts beside the other
 * commands. Parsing follows the house idiom exactly: the local account is
 * positional 0 as it is everywhere else, parseArgs per subcommand with the
 * flags that subcommand takes and no others, --help short-circuits, usage
 * errors are EXIT.USAGE with the usage text.
 */
export async function cmdRoom(
  argv: string[],
  report: Reporter,
  deliver: RoomDelivery = sendEncryptedFanout,
): Promise<ExitCode> {
  const sub = argv[0];
  const rest = argv.slice(1);
  if (sub === undefined || sub === '--help' || sub === '-h' || sub === 'help') {
    console.log(ROOM_USAGE);
    return EXIT.OK;
  }

  switch (sub) {
    case 'create': {
      const args = parseArgs(rest);
      if (flagBool(args, '--help')) return console.log(ROOM_USAGE), EXIT.OK;
      const usage = 'tacendum room create <account> <roomName> <memberId>...';
      const account = requireAccount(args, 0, usage, report);
      const name = requirePositional(args, 1, usage);
      const members = args.positionals.slice(2);
      if (members.length === 0) {
        throw new CliError(EXIT.USAGE, `usage: ${usage}`);
      }
      return cmdRoomCreate(account, name, members, report, deliver);
    }
    case 'list': {
      const args = parseArgs(rest);
      if (flagBool(args, '--help')) return console.log(ROOM_USAGE), EXIT.OK;
      cmdRoomList(requireAccount(args, 0, 'tacendum room list <account>', report), report);
      return EXIT.OK;
    }
    case 'show': {
      const args = parseArgs(rest);
      if (flagBool(args, '--help')) return console.log(ROOM_USAGE), EXIT.OK;
      const usage = 'tacendum room show <account> <groupId>';
      const account = requireAccount(args, 0, usage, report);
      cmdRoomShow(account, requireRoomId(requirePositional(args, 1, usage)), report);
      return EXIT.OK;
    }
    case 'add':
    case 'remove': {
      const args = parseArgs(rest);
      if (flagBool(args, '--help')) return console.log(ROOM_USAGE), EXIT.OK;
      const usage = `tacendum room ${sub} <account> <groupId> <memberId>`;
      const account = requireAccount(args, 0, usage, report);
      return roomRosterTransition(
        account,
        requireRoomId(requirePositional(args, 1, usage)),
        resolveRecipient(requirePositional(args, 2, usage)),
        sub === 'add' ? 'in' : 'out',
        { action: sub },
        report,
        deliver,
      );
    }
    case 'leave':
    case 'accept':
    case 'decline': {
      const args = parseArgs(rest);
      if (flagBool(args, '--help')) return console.log(ROOM_USAGE), EXIT.OK;
      const usage = `tacendum room ${sub} <account> <groupId>`;
      const account = requireAccount(args, 0, usage, report);
      const selfId = loadProfile(account).userId;
      // accept = my own sovereign `in` (a join, and what a rejoin
      // requires); leave and decline = my own sovereign `out` — decline also
      // hides the conversation. Three bindings of ONE transition.
      return roomRosterTransition(
        account,
        requireRoomId(requirePositional(args, 1, usage)),
        selfId,
        sub === 'accept' ? 'in' : 'out',
        { action: sub, ...(sub === 'decline' ? { hideAfter: true } : {}) },
        report,
        deliver,
      );
    }
    case 'delete': {
      const args = parseArgs(rest, { boolean: ['--everyone'] });
      if (flagBool(args, '--help')) return console.log(ROOM_USAGE), EXIT.OK;
      const usage = 'tacendum room delete <account> <groupId> [--everyone]';
      const account = requireAccount(args, 0, usage, report);
      return cmdRoomDelete(
        account,
        requireRoomId(requirePositional(args, 1, usage)),
        flagBool(args, '--everyone'),
        report,
        deliver,
      );
    }
    case 'send': {
      const args = parseArgs(rest, { value: ['--attach'] });
      if (flagBool(args, '--help')) return console.log(ROOM_USAGE), EXIT.OK;
      const usage = 'tacendum room send <account> <groupId> "<text>" | --attach <file>';
      const account = requireAccount(args, 0, usage, report);
      const rawId = requirePositional(args, 1, usage);
      const attach = flagString(args, '--attach');
      // With --attach the file IS the message, so the body positional is
      // forbidden rather than optional (sendRoomMessage refuses the combo).
      const text = attach !== undefined ? (args.positionals[2] ?? '') : requirePositional(args, 2, usage);
      if (args.positionals.length > 3) {
        // The same trap `send` closes: an unquoted body splits into words and
        // all but the first would be silently dropped. The extra words are
        // never echoed.
        throw new CliError(
          EXIT.USAGE,
          `room send takes one body argument, got ${args.positionals.length - 2} — ` +
            'quote the body, or put -- before a body that starts with a dash',
        );
      }
      return cmdRoomSend(account, requireRoomId(rawId), text, report, deliver, attach);
    }
    default:
      if (!report.json) process.stderr.write(`${ROOM_USAGE}\n`);
      throw new CliError(
        EXIT.USAGE,
        `unknown room subcommand "${sanitizeServerField(sub, 32)}" — run: tacendum room --help`,
      );
  }
}
