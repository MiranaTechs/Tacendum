import { foldRoster, ownerOnlyPolicy } from '@tacendum/shared/group-fold';
import { ApiRequestError, apiConsentDelete, apiIntegrationRevoke } from './api';
import * as db from './db';
import { messaging } from './messaging';
import { copyWithExpiry } from './pasteboard';
import { idsInPastedText } from './peerId';
import { personName } from './person';
import { currentToken } from './reauth';
import { session } from './session';

/**
 * WHAT EARLIER VERSIONS SET UP WITH AI AGENTS, AND THE WAY TO UNDO IT.
 *
 * Tacendum no longer works with AI agents, but an earlier version may have
 * left three things on this device: machines this account paired (and keys
 * that can still sign in), agents the user allowed to receive their
 * messages, and prompts saved for an agent. This module reads them and acts
 * on them through the routes and records earlier versions used; it adds no
 * protocol. Settings shows it while anything is left, and the conversation
 * with a recognised agent acts on that one account through the same calls.
 *
 * A machine is listed as:
 *  - `connected`: this device recorded it and has not retired its key;
 *  - `disconnected`: retired from here (shown only beside other leftovers);
 *  - `possible`: no record says it is a machine, but something suggests it
 *    may be (db.listPossibleMachines). Disconnect asks the server, which
 *    answers for every account; a refusal marks it "not a machine" here;
 *  - `elsewhere`: a machine one of this account's linked devices recorded.
 *    Only that device can retire it (the server refuses every other
 *    device), so it is listed with no action.
 */

export type LeftoverMachineState =
  | 'connected'
  | 'disconnected'
  | 'possible'
  | 'elsewhere';

export interface LeftoverMachine {
  id: string;
  name: string;
  state: LeftoverMachineState;
  /** For a possible machine, the strongest evidence for it. */
  evidence?: db.PossibleMachineSource;
}

export interface LeftoverSharing {
  id: string;
  name: string;
}

export interface LeftoverPrompt {
  id: number;
  peerId: string;
  /** The prompt's own name. */
  name: string;
  prompt: string;
  /** Who it was saved for. */
  forName: string;
}

export interface Leftovers {
  machines: LeftoverMachine[];
  sharing: LeftoverSharing[];
  prompts: LeftoverPrompt[];
}

const NOTHING: Leftovers = { machines: [], sharing: [], prompts: [] };

/**
 * Everything left over, read from this device's records, with each contact
 * named as the rest of the app names it. Real sessions only: a decoy has
 * none of it, and reads none of it.
 */
export async function loadLeftovers(): Promise<Leftovers> {
  const records = await loadLeftoverRecords();
  const ids = new Set<string>([
    ...records.machines.map(m => m.id),
    ...records.sharing.map(a => a.id),
  ]);
  const names = new Map<string, string>();
  for (const id of ids) {
    const chat = await db.getChat(id).catch(() => null);
    names.set(id, personName(id, chat?.displayName, chat?.localName));
  }
  const nameOf = (id: string): string => names.get(id) ?? personName(id);
  return {
    machines: records.machines.map(m => ({ ...m, name: nameOf(m.id) })),
    sharing: records.sharing.map(a => ({ ...a, name: nameOf(a.id) })),
    prompts: records.prompts,
  };
}

/** The same records without contact names (the names are a read per
 * contact, and the two yes/no questions below need none). */
async function loadLeftoverRecords(): Promise<Leftovers> {
  if (session.mode !== 'real') return NOTHING;
  const records = await db.listMachineRecords();
  const recognised = await db.listRecognisedAgents();
  const possible = await db.listPossibleMachines();
  const consented = await db.listConsentedAgents();
  const prompts = await db.listSavedPrompts();
  const machines: LeftoverMachine[] = [
    ...records
      .filter(r => !r.revoked)
      .map(r => ({ id: r.peerId, name: '', state: 'connected' as const })),
    ...possible.map(p => ({
      id: p.peerId,
      name: '',
      state: 'possible' as const,
      evidence: p.source,
    })),
    ...recognised
      .filter(a => a.source === 'sibling')
      .map(a => ({ id: a.peerId, name: '', state: 'elsewhere' as const })),
    ...records
      .filter(r => r.revoked)
      .map(r => ({ id: r.peerId, name: '', state: 'disconnected' as const })),
  ];
  return {
    machines,
    sharing: consented.map(id => ({ id, name: '' })),
    prompts: prompts.map(p => ({
      id: p.id,
      peerId: p.peerId,
      name: p.name,
      prompt: p.prompt,
      forName: personName(p.peerId, p.displayName, p.localName),
    })),
  };
}

/** Whether anything is left that this device can act on: a machine to
 * disconnect (recorded or possible), a grant to withdraw, or a saved prompt.
 * A linked device's machines alone do not count — nothing here can act on
 * them. */
export function leftoversNeedAction(left: Leftovers): boolean {
  return (
    left.machines.some(m => m.state === 'connected' || m.state === 'possible') ||
    left.sharing.length > 0 ||
    left.prompts.length > 0
  );
}

/** The same, for the one-time notice: a contact known only from AI-marked
 * messages is too weak a guess to interrupt anyone with. */
export function leftoversWarrantNotice(left: Leftovers): boolean {
  return (
    left.machines.some(
      m =>
        m.state === 'connected' ||
        (m.state === 'possible' && m.evidence !== 'messages'),
    ) ||
    left.sharing.length > 0 ||
    left.prompts.length > 0
  );
}

/** Whether Settings shows the Old AI connections row, the last row of
 * Privacy and security: always, and without reading anything. The section
 * always holds the way to withdraw sharing from an
 * account by its Tacendum ID (withdrawSharingById), because a grant an
 * earlier version never recorded here leaves no other trace on this device.
 * A duress session shows the section without listing accounts. The ID form
 * validates input and returns success for eligible IDs locally, without a
 * request. The one-time notice (shouldShowNotice) appears only when something
 * here can be acted on. */
export async function hasLeftovers(): Promise<boolean> {
  return true;
}

/** Whether a machine is left that this device can try to disconnect: one
 * it recorded and has not retired, or a contact that may be a machine.
 * False outside a real session and when the records cannot be read. */
export async function hasMachinesToDisconnect(): Promise<boolean> {
  if (session.mode !== 'real') return false;
  try {
    return (await loadLeftoverRecords()).machines.some(
      m => m.state === 'connected' || m.state === 'possible',
    );
  } catch {
    return false;
  }
}

/** Whether the Rooms list shows the one-time notice (dismissal aside). */
export async function shouldShowNotice(): Promise<boolean> {
  if (session.mode !== 'real') return false;
  try {
    return leftoversWarrantNotice(await loadLeftoverRecords());
  } catch {
    return false;
  }
}

/**
 * One failure sentence per outcome, and only outcomes the server actually
 * has. Two rules enforced here:
 *
 *  - "Nothing changed" may be said ONLY where the server decides before it
 *    mutates — the coded refusals below, all of which precede the write.
 *    A network failure, or a 5xx, can arrive AFTER the change landed
 *    (revoke tombstones the key before its later cleanup steps), so those
 *    sentences leave the outcome explicitly open and say that a repeat is
 *    safe — both routes answer a repeat idempotently.
 *  - The default for an unreached server is the offline sentence, which is
 *    deliberately also the duress session's sentence: the transport guard
 *    throws exactly what a dead network throws, and the copy must not tell
 *    those apart.
 */
export function machineFailureCopy(err: unknown): string {
  if (err instanceof ApiRequestError) {
    switch (err.code) {
      case 'not_integration_owner':
        return 'Not a machine you paired — nothing changed.';
      case 'cap_reached':
        return 'Your crew is full (8 machines). Revoke one to free a slot.';
      case 'crew_contended':
        return 'The server is mid-change on your crew — try again in a moment.';
      case 'not_found':
        return 'No such account on the server.';
      case 'invalid_request':
        return 'That can’t be adopted.';
      default:
        return 'The server hit a problem mid-change — it may or may not have taken. Trying again is safe.';
    }
  }
  return 'Couldn’t reach the server — this may not have gone through. Trying again is safe.';
}

/** Matched by name, for the reason messaging.ts gives about module mocks. */
function apiError(err: unknown): ApiRequestError | null {
  return (err as { name?: string } | null)?.name === 'ApiRequestError'
    ? (err as ApiRequestError)
    : null;
}

export type ActionResult = { ok: true } | { ok: false; message: string };

/** What one disconnect request came to. `wait`: the server's allowance for
 * account changes is spent for now (429); nothing changed, and the same
 * request may go again after `seconds`. */
type DisconnectOutcome =
  | { kind: 'done' }
  | { kind: 'failed'; message: string }
  | { kind: 'wait'; seconds: number; message: string };

/** What a Disconnect says when this device's own record of its machines
 * could not be read: nothing was asked of the server, and the machine stays
 * as it was, to be tried again. */
export const MACHINE_RECORD_UNREADABLE =
  'Couldn’t read the record of this machine here. Nothing was sent — try again.';

/** The two refusals the server's revoke route writes that say an account is
 * not a machine this account paired: its 403 `not_integration_owner` and its
 * 404 `not_found`. Any other 403 or 404 — a gateway's, a proxy's, a body
 * with no code — says nothing about the account. */
function sayNotAMachine(refusal: ApiRequestError | null): boolean {
  return (
    refusal !== null &&
    ((refusal.status === 403 && refusal.code === 'not_integration_owner') ||
      (refusal.status === 404 && refusal.code === 'not_found'))
  );
}

/**
 * Disconnect one machine: `DELETE /v1/integrations/{id}`, the route earlier
 * versions used, which retires the machine's key for good. Never called for
 * a linked device's machine.
 *
 *  - 204: recorded here as retired (messaging.recordMachineDisconnected
 *    writes the record, tells the linked devices and updates the
 *    recognised agents).
 *  - 404 with the route's own `not_found`, for a machine this device
 *    recorded: its key is already gone — a Disconnect whose answer was never
 *    recorded here, repeated — so the same record is written.
 *  - The route's own 403 `not_integration_owner` or 404 `not_found` for a
 *    possible machine: it is not a machine this account paired. Neither
 *    record is written; it is noted as "not a machine" so it is no longer
 *    offered, and the refusal is shown. Any other 403 or 404 notes nothing.
 *  - Anything else: shown, nothing written.
 *
 * Disconnect captures its session before awaiting anything. A relock stops
 * further requests and writes from that session, but does not recall a
 * request already sent. If the machine record cannot be read, no request is
 * sent and the machine can be tried again. Duress sends no request and shows
 * the offline message.
 */
export async function disconnectMachine(id: string): Promise<ActionResult> {
  const outcome = await disconnectOne(id, messaging.sessionGeneration());
  return outcome.kind === 'done' ? { ok: true } : { ok: false, message: outcome.message };
}

/** What a Disconnect from a session that has since closed comes to. Built
 * when needed, never at import: a test that mocks the api module without
 * its error class must still be able to load this one. */
function staleOutcome(): DisconnectOutcome {
  return { kind: 'failed', message: machineFailureCopy(new Error('relocked')) };
}

async function disconnectOne(id: string, gen: number): Promise<DisconnectOutcome> {
  if (session.mode === 'duress') {
    return { kind: 'failed', message: machineFailureCopy(new Error('offline')) };
  }
  const current = (): boolean => messaging.sessionGeneration() === gen;
  if (!current()) return staleOutcome();
  let recorded: boolean;
  try {
    recorded = (await db.listMachinePeers()).includes(id);
  } catch {
    return { kind: 'failed', message: MACHINE_RECORD_UNREADABLE };
  }
  if (!current()) return staleOutcome();
  let token: string | null;
  try {
    token = await currentToken();
  } catch {
    token = null;
  }
  if (!current()) return staleOutcome();
  try {
    if (!token) throw new Error('no session');
    await apiIntegrationRevoke(token, id);
  } catch (err) {
    // An answer that arrives after a relock belongs to the closed session.
    if (!current()) return staleOutcome();
    const refusal = apiError(err);
    if (recorded && refusal?.status === 404 && refusal.code === 'not_found') {
      return recordRetired(id, gen);
    }
    if (!recorded && sayNotAMachine(refusal)) {
      await db.addNotMachine(id, current).catch(() => false);
    }
    if (refusal?.status === 429) {
      return {
        kind: 'wait',
        seconds: Math.max(1, refusal.retryAfterSeconds ?? 60),
        message: machineFailureCopy(err),
      };
    }
    return { kind: 'failed', message: machineFailureCopy(err) };
  }
  return recordRetired(id, gen);
}

async function recordRetired(id: string, gen: number): Promise<DisconnectOutcome> {
  try {
    if (await messaging.recordMachineDisconnected(id, gen)) return { kind: 'done' };
    return staleOutcome();
  } catch (err) {
    return { kind: 'failed', message: machineFailureCopy(err) };
  }
}

/** Where one machine stands during "Disconnect all". */
export type MachineProgress =
  | { state: 'disconnecting' }
  | { state: 'disconnected' }
  | { state: 'failed'; message: string }
  /** The server asked for a pause; the same machine is tried again after
   * `seconds`. */
  | { state: 'waiting'; seconds: number };

/** Resolves true after `ms`, or false as soon as `signal` stops the wait. */
function pause(ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort);
  });
}

/**
 * "Disconnect all", for an account the server will not delete while it has
 * machines: every machine this device recorded and has not retired, one at a
 * time, through the same request as a single Disconnect. Possible machines
 * are never included — each is tried on its own — and a linked device's
 * machines cannot be retired from here.
 *
 * Machine disconnects and account deletion share one allowance on the
 * server, a few changes a minute. A 429 is waited out for the Retry-After it
 * carried (a minute when it carried none), and then that machine is tried
 * again. A refusal of any other kind leaves the machine connected and the
 * run goes on to the next. `signal` stops the run, a wait included; so does
 * a relock. Resolves with the machines retired and the ones still connected.
 */
export async function disconnectAllMachines(
  onProgress: (id: string, progress: MachineProgress) => void,
  signal?: AbortSignal,
): Promise<{ disconnected: string[]; remaining: string[] }> {
  if (session.mode !== 'real') return { disconnected: [], remaining: [] };
  // The session the run belongs to, taken before anything is awaited and
  // handed to every Disconnect in it.
  const gen = messaging.sessionGeneration();
  const ids = (await db.listMachineRecords())
    .filter(record => !record.revoked)
    .map(record => record.peerId);
  const disconnected: string[] = [];
  const remaining: string[] = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]!;
    let settled = false;
    while (!settled) {
      if (signal?.aborted || messaging.sessionGeneration() !== gen) {
        remaining.push(...ids.slice(i));
        return { disconnected, remaining };
      }
      onProgress(id, { state: 'disconnecting' });
      const outcome = await disconnectOne(id, gen);
      if (outcome.kind === 'wait') {
        onProgress(id, { state: 'waiting', seconds: outcome.seconds });
        if (!(await pause(outcome.seconds * 1000, signal))) {
          remaining.push(...ids.slice(i));
          return { disconnected, remaining };
        }
        continue;
      }
      settled = true;
      if (outcome.kind === 'done') {
        disconnected.push(id);
        onProgress(id, { state: 'disconnected' });
      } else {
        remaining.push(id);
        onProgress(id, { state: 'failed', message: outcome.message });
      }
    }
  }
  return { disconnected, remaining };
}

export const STOP_SHARING_COPY = {
  done: 'Sharing stopped.',
  /** A refusal the server decided before changing anything. */
  refused: 'Couldn’t stop sharing. Nothing changed — try again.',
  /** Unreached, or no answer: the withdrawal may or may not have landed. */
  offline:
    'Couldn’t reach the server — this may not have gone through. Trying again is safe.',
  /** The server withdrew the grant, and this device did not record it. */
  notRecorded:
    'Sharing stopped, but Tacendum couldn’t save that on this device. Trying again is safe.',
} as const;

/**
 * Stop sharing with one agent (messaging.stopSharingWithAgent): withdraw the
 * grant on the server, record it here, and tell the people in the rooms
 * this user shares with it. Success is reported only once the record here
 * is written, because whether this device treats the account as an agent
 * depends on it.
 */
export async function stopSharing(id: string): Promise<ActionResult> {
  try {
    await messaging.stopSharingWithAgent(id);
    return { ok: true };
  } catch (err) {
    if ((err as { name?: string } | null)?.name === 'SharingNotRecordedError') {
      return { ok: false, message: STOP_SHARING_COPY.notRecorded };
    }
    const refusal = apiError(err);
    if (refusal && refusal.status < 500) {
      return { ok: false, message: STOP_SHARING_COPY.refused };
    }
    if (refusal) return { ok: false, message: machineFailureCopy(refusal) };
    return { ok: false, message: STOP_SHARING_COPY.offline };
  }
}

/**
 * An account a room on this device names as an AI agent — the roster's class
 * or the AI marker on its messages there — that this user may have allowed,
 * on an earlier version, to receive their messages, though no such grant is
 * recorded here. Earlier versions wrote the grant on the server first and
 * went on if they could not record it on the device, and the server answers
 * no question about which grants exist. So each such account is offered a
 * withdrawal (withdrawSharing): the server answers the same whether or not a
 * grant was there, and withdrawing one that never existed changes nothing.
 */
export interface WithdrawalCandidate {
  id: string;
  name: string;
  /** The rooms that name it as an AI agent, by the names this device uses. */
  rooms: { groupId: string; name: string }[];
}

/**
 * Every withdrawal candidate in the rooms this device holds, each once with
 * its rooms. Left out: this user, the machines this device recorded (an
 * account's own machines never needed a grant, and earlier versions never
 * offered one), and agents with a grant recorded here (Stop sharing already
 * covers those). Real sessions only. A failed read throws, so a screen can
 * tell "nothing to withdraw" from "could not look".
 */
export async function loadWithdrawalCandidates(): Promise<WithdrawalCandidate[]> {
  if (session.mode !== 'real') return [];
  const selfId = (await db.loadProfile())?.userId ?? null;
  const excluded = new Set<string>([
    ...(await db.listMachinePeers()),
    ...(await db.listConsentedAgents()),
  ]);
  if (selfId) excluded.add(selfId);
  const found = new Map<string, { groupId: string; name: string }[]>();
  for (const room of await db.listGroups()) {
    const fold = foldRoster(
      room.ownerId,
      await db.listGroupMemberSlots(room.groupId),
      ownerOnlyPolicy,
    );
    const agents = new Set<string>([
      ...Object.entries(fold.classes)
        .filter(([, cls]) => cls === 'integration')
        .map(([id]) => id),
      ...(await db.listRoomAgentAuthorIds(room.groupId)),
    ]);
    const named = [...agents].filter(id => !excluded.has(id));
    if (named.length === 0) continue;
    const chat = await db.getChat(room.groupId).catch(() => null);
    const roomName = personName(
      room.groupId,
      chat?.displayName ?? room.name,
      chat?.localName,
    );
    for (const id of named) {
      found.set(id, [...(found.get(id) ?? []), { groupId: room.groupId, name: roomName }]);
    }
  }
  const candidates: WithdrawalCandidate[] = [];
  for (const [id, rooms] of [...found].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const chat = await db.getChat(id).catch(() => null);
    candidates.push({
      id,
      name: personName(id, chat?.displayName, chat?.localName),
      rooms: rooms.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    });
  }
  return candidates;
}

/** What a withdrawal says when it is done, whether or not a grant was there:
 * after the server's answer, sharing with that account is off either way. */
export const WITHDRAW_COPY = {
  done: 'Sharing with this account is off.',
  /** The text given holds no Tacendum ID, or more than one. */
  notAnId: 'That isn’t a Tacendum ID. Check it and try again.',
  /** The text given is this user's own ID. */
  ownId: 'That’s your own Tacendum ID.',
} as const;

/**
 * Withdraw any sharing grant this user may hold for one account, through the
 * route `DELETE /v1/consent/{id}`. Without a readable local grant, this
 * sends the request without recording the account or notifying rooms.
 * The server answers the same whether or not a grant existed.
 *
 * A recorded grant goes through Stop sharing (stopSharing), which also
 * records the withdrawal and then tries, best-effort, to tell the people in
 * each room this device can read that holds both this user and the agent.
 * Duress returns success without sending a request or writing a record.
 */
export async function withdrawSharing(agentId: string): Promise<ActionResult> {
  if (session.mode === 'duress') return { ok: true };
  // Capture the session before awaiting so it can be checked before a request.
  const gen = messaging.sessionGeneration();
  let granted = false;
  try {
    granted = (await db.listConsentedAgents()).includes(agentId);
  } catch {
    // Unreadable: withdraw without the record. The record, if there is one,
    // still says "sharing", and Stop sharing finishes it.
    granted = false;
  }
  if (messaging.sessionGeneration() !== gen) {
    return { ok: false, message: STOP_SHARING_COPY.offline };
  }
  if (granted) return stopSharing(agentId);
  try {
    const token = await currentToken();
    if (!token || messaging.sessionGeneration() !== gen) {
      throw new Error('no session');
    }
    await apiConsentDelete(token, agentId);
    return { ok: true };
  } catch (err) {
    const refusal = apiError(err);
    if (refusal && refusal.status < 500) {
      return { ok: false, message: STOP_SHARING_COPY.refused };
    }
    if (refusal) return { ok: false, message: machineFailureCopy(refusal) };
    return { ok: false, message: STOP_SHARING_COPY.offline };
  }
}

/** The withdrawal for an ID the person typed or pasted, with the ID it read. */
export type SuppliedWithdrawalResult =
  | { ok: true; id: string }
  | { ok: false; id: string | null; message: string };

/**
 * The way to withdraw sharing from an account no room here names: the person
 * supplies its Tacendum ID — typed, pasted, spaced into groups or inside a
 * sentence, read by the rules the Start a chat field uses — and exactly one
 * ID must be found. The user's own ID is refused when the local profile
 * supplies it. Other IDs go through withdrawSharing, which uses Stop sharing
 * for recorded grants.
 */
export async function withdrawSharingById(
  input: string,
): Promise<SuppliedWithdrawalResult> {
  const notAnId = { ok: false, id: null, message: WITHDRAW_COPY.notAnId } as const;
  const stopped = { ok: false, id: null, message: STOP_SHARING_COPY.refused } as const;
  const ownsSession = session.captureIdentity();
  const workspace = db.activeWorkspace();
  const ownsRead = () => ownsSession() && db.activeWorkspace() === workspace;
  let { ids } = idsInPastedText(input);
  if (ids.length > 1) return notAnId;
  // Only consult the visible workspace if its IDs could change this answer.
  if (idsInPastedText(input, { has: () => true }).ids.some(id => !ids.includes(id))) {
    if ((session.mode === 'duress') !== (workspace === 'decoy')) return stopped;
    try {
      const [chats, groups] = await Promise.all([db.listChats(), db.listGroups()]);
      if (!ownsRead()) return stopped;
      const groupIds = new Set(groups.map(group => group.groupId));
      const members = await Promise.all(groups.map(async group =>
        foldRoster(group.ownerId, await db.listGroupMemberSlots(group.groupId), ownerOnlyPolicy).members,
      ));
      if (!ownsRead()) return stopped;
      const knownIds = new Set(chats.filter(chat => !groupIds.has(chat.peerId)).map(chat => chat.peerId));
      for (const roster of members) for (const id of roster) knownIds.add(id);
      ids = idsInPastedText(input, knownIds).ids;
    } catch {
      return stopped;
    }
  }
  if (ids.length !== 1) return notAnId;
  const id = ids[0]!;
  let selfId: string | null = null;
  try {
    selfId = (await db.loadProfile())?.userId ?? null;
  } catch {
    return stopped;
  }
  if (!ownsRead()) return stopped;
  if (id === selfId) return { ok: false, id, message: WITHDRAW_COPY.ownId };
  const result = await withdrawSharing(id);
  return result.ok ? { ok: true, id } : { ok: false, id, message: result.message };
}

/** Delete one saved prompt. True when it went. */
export async function deleteSavedPrompt(id: number): Promise<boolean> {
  try {
    return await db.deleteSavedPrompt(id);
  } catch {
    return false;
  }
}

/** Copy a saved prompt's words; the pasteboard is cleared later when it can
 * be, a promise the confirmation deliberately does not make. */
export function copySavedPrompt(text: string): void {
  copyWithExpiry(text);
}
