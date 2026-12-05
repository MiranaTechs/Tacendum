import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GroupFold } from '@tacendum/shared/group-fold';
import { clientDir, tacendumHome } from './config.js';
import { CliError, EXIT } from './exit.js';
import { roomAiAuthorIds } from './msglog.js';
import { isUserId, normalizeUserId, readProfile } from './profile.js';

/**
 * The accounts this CLI no longer sends to, read from what this machine
 * already holds. No network and no guess: the server keeps serving agent
 * accounts to clients that still talk to them, so every rule here is this
 * client's own. The records narrow what this client SENDS, and in a call
 * session they also decide which incoming calls ring (call-session.ts).
 * Messages still arrive, and nothing here deletes an account.
 *
 * Two kinds of record, kept apart because they prove different things:
 *
 *  - AI agents this machine's own records certify: the machines this account
 *    adopted (`machine-peers.json`, written by builds up to 34 from the
 *    server's own answer, read here and never written), and every
 *    integration profile in this TACENDUM_HOME — the class the server fixed
 *    when that account was registered here — including an account directory
 *    that is a link to one kept elsewhere. In a room, the members its owner's
 *    roster classes as integrations and the members this client has heard
 *    post an AI-marked room message join them.
 *  - the accounts this account granted AI-agent consent to with an earlier
 *    build (`consent-grants.json`). The server accepted a grant without
 *    checking what the other account is, so a grant proves nothing about it.
 *    It is applied as a restriction on what this client sends, and as
 *    nothing else; `tacendum consent revoke` removes the grant and with it
 *    the restriction.
 *
 * A record that exists and cannot be read is not an empty one: who it would
 * have named is unknown, so nothing outbound is decided on it.
 */

/** The two records, as builds up to 34 named them beside an account's keys
 * (stores.ts reads the same two files for `consent list`). */
const MACHINE_PEERS_FILE = 'machine-peers.json';
const CONSENT_GRANTS_FILE = 'consent-grants.json';

export interface OutboundRestrictions {
  /** AI agent accounts this machine's own records certify. */
  agents: ReadonlySet<string>;
  /** Accounts this account granted AI-agent consent to with an earlier build:
   * not certified as agents, and restricted on the way out only. */
  granted: ReadonlySet<string>;
  /** The refusal to give, when a record exists and could not be read; null
   * when every record read. While it is set, this client cannot tell whom it
   * may send to, so it sends nothing. */
  unreadable: string | null;
}

/** An OS error code, never a message — a message quotes the path, and the
 * path carries the account name. */
function errnoOf(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && /^E[A-Z0-9]{1,16}$/.test(code) ? code : 'unreadable';
}

function unreadableRefusal(record: string, why: string): string {
  return (
    `this account's record of the accounts it does not send to (${record}) could not be read ` +
    `(${why}), so this CLI cannot tell whom it may send to — nothing was changed and nothing ` +
    'was sent. Fix the file or its permissions, then try again'
  );
}

/** The user ids a record names: its keys, as builds up to 34 wrote them
 * (`{ "<userId>": <epoch ms> }`). Absent is empty; a file that cannot be read,
 * is not JSON or is not a JSON object is unreadable. In an object, every key
 * that is a user id counts, whatever its value, and other keys are ignored. */
function readIdRecord(path: string): { ids: Set<string> } | { why: string } {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return { ids: new Set() };
    return { why: errnoOf(err) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { why: 'not valid JSON' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { why: 'not a JSON object' };
  }
  const ids = new Set<string>();
  for (const key of Object.keys(parsed)) if (isUserId(key)) ids.add(normalizeUserId(key));
  return { ids };
}

/**
 * The integration profiles in this home. Every entry is asked whether it
 * holds a `profile.json`, so an account directory that is a link to one kept
 * elsewhere is read like any other — a directory listing would report the
 * link as a link and skip it. A profile that will not read contributes no
 * id: it is the record of an account, not of whom to send to.
 */
function homeIntegrationIds(): { ids: Set<string> } | { why: string } {
  const home = tacendumHome();
  let names: string[];
  try {
    names = readdirSync(home);
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return { ids: new Set() };
    return { why: errnoOf(err) };
  }
  const ids = new Set<string>();
  for (const name of names) {
    try {
      if (!existsSync(join(home, name, 'profile.json'))) continue;
      const read = readProfile(name);
      if (
        read.kind === 'ok' &&
        read.profile.accountClass === 'integration' &&
        isUserId(read.profile.userId)
      ) {
        ids.add(normalizeUserId(read.profile.userId));
      }
    } catch {
      /* not an account directory, or a name no account can have */
    }
  }
  return { ids };
}

/** Everything this account does not send to, read now. */
export function outboundRestrictions(account: string): OutboundRestrictions {
  const agents = new Set<string>();
  const granted = new Set<string>();
  let unreadable: string | null = null;

  const adopted = readIdRecord(join(clientDir(account), MACHINE_PEERS_FILE));
  if ('why' in adopted) unreadable ??= unreadableRefusal(MACHINE_PEERS_FILE, adopted.why);
  else for (const id of adopted.ids) agents.add(id);

  const profiles = homeIntegrationIds();
  if ('why' in profiles) unreadable ??= unreadableRefusal('the TACENDUM_HOME directory', profiles.why);
  else for (const id of profiles.ids) agents.add(id);

  const grants = readIdRecord(join(clientDir(account), CONSENT_GRANTS_FILE));
  if ('why' in grants) unreadable ??= unreadableRefusal(CONSENT_GRANTS_FILE, grants.why);
  else for (const id of grants.ids) if (!agents.has(id)) granted.add(id);

  return { agents, granted, unreadable };
}

/** Throw the unreadable-record refusal, if there is one. */
export function refuseUnreadableRestrictions(restrictions: OutboundRestrictions): void {
  if (restrictions.unreadable !== null) {
    throw new CliError(EXIT.ERROR, restrictions.unreadable);
  }
}

/** The agents of one room: the fold's integration classes, the members heard
 * posting AI-marked messages there, and the agents this machine records. */
export function roomAgentIds(
  account: string,
  groupId: string,
  fold: GroupFold,
  restrictions: OutboundRestrictions = outboundRestrictions(account),
): Set<string> {
  const ids = roomAiAuthorIds(account, groupId);
  for (const [memberId, cls] of Object.entries(fold.classes)) {
    if (cls === 'integration') ids.add(memberId);
  }
  for (const id of restrictions.agents) ids.add(id);
  return ids;
}

/** The refusal for a 1:1 message or a call to an agent this machine records.
 * It names no account and repeats no argument. */
export const AGENT_RECIPIENT_REFUSAL =
  'that recipient is an AI agent account; this CLI no longer sends to agents — nothing was sent';

/** The remedy every grant refusal ends with: the one command that lifts it. */
const GRANT_REMEDY =
  'If it is a person, withdraw the grant first: tacendum consent revoke <account> <agent-id>';

/** The refusal for a 1:1 message or a call to an account this account granted
 * AI-agent consent to. It does not call the recipient an agent: the grant
 * does not prove it is one. */
export const GRANTED_RECIPIENT_REFUSAL =
  'this account granted that recipient AI-agent consent with an earlier build, so this CLI ' +
  `does not send to it — nothing was sent. ${GRANT_REMEDY}`;

/** The same refusal, for a member of a room being created or added. */
export function grantedMemberRefusal(outcome: 'nothing was created' | 'nothing changed'): string {
  return (
    'this account granted that member AI-agent consent with an earlier build, so this CLI ' +
    `does not add it to rooms — ${outcome} and nothing was sent. ${GRANT_REMEDY}`
  );
}

/** Refuse, before any network, a message or a call to an account this
 * account does not send to. */
export function refuseKnownAgentRecipient(account: string, userId: string): void {
  const restrictions = outboundRestrictions(account);
  refuseUnreadableRestrictions(restrictions);
  const id = normalizeUserId(userId);
  if (restrictions.agents.has(id)) throw new CliError(EXIT.REFUSED, AGENT_RECIPIENT_REFUSAL);
  if (restrictions.granted.has(id)) throw new CliError(EXIT.REFUSED, GRANTED_RECIPIENT_REFUSAL);
}
