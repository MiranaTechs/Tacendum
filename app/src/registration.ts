import {
  deleteSecret,
  existingKeysForUpload,
  generateAndStoreKeys,
  getSecret,
  hasIdentity,
  identityPublicKey,
  resetProtocolState,
  setSecret,
  signAuthChallenge,
} from 'tacendum-crypto';
import { LOW_PREKEY_THRESHOLD } from '@tacendum/shared';
import {
  apiAuth,
  apiAuthChallenge,
  apiConfirmAccount,
  apiDeleteAccount,
  apiUploadKeys,
  crewCountFromDetail,
} from './api';
import {
  bindCallingAccount,
  clearCallingAccount,
  disposeGroupCall,
  endCallOnQuiesce,
  quiesceCallMetrics,
} from './call';
import * as db from './db';
import * as lock from './lock';
import { AUTH_TOKEN_KEY, messaging, resumeReauth, suspendReauth } from './messaging';
import { session } from './session';
import { API_BASE } from './config';
import { purgeLegacyAiSecrets } from './legacyAiSecrets';
import { accountGone, reportAccountGone, resetAccountReauth } from './reauth';

/**
 * Account lifecycle: keygen (native, PQXDH set) →
 * challenge → sign → POST /v1/auth → PUT /v1/keys → persist profile.
 *
 * There is no phone number anywhere in this file any more, and no verification
 * code: the identity keypair IS the account. `requestCode` and
 * `completeRegistration` are gone with the routes they called.
 */

/** Durable across crashes and iOS reinstalls; never cleared by install healing. */
export const ACCOUNT_DELETION_KEY = 'accountDeletion';
/**
 * What a stored deletion stands for:
 *  - `requested`: written before the first delete request goes out, so it
 *    also stands for a request that reached the server unanswered;
 *  - `confirmed`: the server deleted the account; only this device's
 *    clean-up is left;
 *  - `local-only`: the person chose to erase this device without the
 *    server's word;
 *  - `refused`: the server refused because the account still has machines,
 *    and the request itself could not be erased. Nothing is ever sent for it
 *    again; erasing it is all that is left to do.
 */
type DeletionPhase = 'requested' | 'confirmed' | 'local-only' | 'refused';
type DeletionRecord = { phase: DeletionPhase; userId: string | null };
const DELETION_PHASES: readonly string[] = ['requested', 'confirmed', 'local-only', 'refused'];

export class AccountCleanupPendingError extends Error {
  constructor() {
    super('account_cleanup_pending');
    this.name = 'AccountCleanupPendingError';
  }
}

/**
 * The server refused to delete the account because it still has machines
 * (`409 crew_not_empty`). Nothing was deleted, here or there.
 *
 * `disarmed` says whether the stored request is out of the way: erased, or,
 * when erasing failed, recorded as refused so nothing is sent for it again.
 * Then the account opens as usual, and the machines have to be disconnected
 * before a new delete can go through. It is false only when neither write
 * worked: the request is still armed, so nothing may lead to retiring
 * machines until `disarmRefusedDeletion` succeeds. `serverCount` is how many
 * machines the server counted, or null when its answer did not say.
 */
export class CrewNotEmptyError extends Error {
  constructor(
    readonly serverCount: number | null,
    readonly disarmed: boolean = true,
  ) {
    super('crew_not_empty');
    this.name = 'CrewNotEmptyError';
  }
}

/** Secure storage did not answer when the stored deletion was read. A read
 * that fails proves nothing either way: nothing was sent or written, and the
 * next read decides. */
export class DeletionUnreadableError extends Error {
  constructor() {
    super('account_deletion_unreadable');
    this.name = 'DeletionUnreadableError';
  }
}

/**
 * A stored deletion that names no account, on a device with no bearer the
 * server accepts. Without the ID the only sign-in left is the one that
 * creates an account for an unknown key, which deletion never uses, so trying
 * again cannot finish it. Erasing this device (`clearGoneAccount`) is offered
 * instead, with the remote deletion unconfirmed.
 */
export class DeletionCannotSignInError extends Error {
  constructor() {
    super('account_deletion_auth_required');
    this.name = 'DeletionCannotSignInError';
  }
}

/** The stored deletion, or null when none is stored. Rejects with
 * `DeletionUnreadableError` when secure storage does not answer, and with
 * `AccountCleanupPendingError` when what it holds is not a deletion record. */
async function deletionRecord(): Promise<DeletionRecord | null> {
  let value: string | null;
  try {
    value = await getSecret(ACCOUNT_DELETION_KEY);
  } catch {
    throw new DeletionUnreadableError();
  }
  if (value === null) return null;
  let record: unknown;
  try {
    record = JSON.parse(value);
  } catch {
    throw new AccountCleanupPendingError();
  }
  if (typeof record !== 'object' || record === null ||
      !('phase' in record) || !DELETION_PHASES.includes(String(record.phase)) ||
      !('userId' in record) || (record.userId !== null && typeof record.userId !== 'string')) {
    throw new AccountCleanupPendingError();
  }
  return record as DeletionRecord;
}

export async function hasPendingAccountDeletion(): Promise<boolean> {
  return (await getSecret(ACCOUNT_DELETION_KEY)) !== null;
}

/** Where a stored deletion stands, or null when none is stored. */
export async function pendingDeletionPhase(): Promise<DeletionRecord['phase'] | null> {
  return (await deletionRecord())?.phase ?? null;
}

/**
 * Whether the cover may offer to keep the account: the stored intent is a
 * `requested` one that names its account. See `cancelAccountDeletion` for
 * why an intent that names no account is never offered.
 */
export async function deletionCanBeKept(): Promise<boolean> {
  const record = await deletionRecord();
  return record?.phase === 'requested' && record.userId !== null;
}

/** The outcome of "Keep my account". `kept` means the server confirms the
 * account is live and the device clears the pending deletion request. `gone`
 * means a sign-in refusal makes the account unavailable. `unchecked` means
 * the check is inconclusive or its session has closed. Both keep the request. */
export type KeepAccountOutcome = 'kept' | 'gone' | 'unchecked';

/**
 * Keep the account: stop this device from retrying a deletion the server has
 * not confirmed, but only once the server shows the account is live. It
 * cannot recall a delete the server already accepted.
 *
 * A `requested` record is written before the first delete request goes out,
 * so it also stands for a request that was sent and whose answer never came
 * (no network, a timeout, a 5xx). The server may have deleted the account.
 * So the account is asked for twice. First with the sign-in that names this
 * user ID and never creates an account (`deletionToken`, the same request
 * the deletion itself renews with). That sign-in reads the account without
 * strong consistency, so just after a deletion it can still answer for the
 * same ID. Then with `GET /v1/me` on the bearer it issued, whose session and
 * account reads are strongly consistent. Only an answer from both for the
 * same ID clears the request. Sign-in refusals `account_gone`,
 * `account_conflict` and `identity_tombstoned` make the account unavailable
 * without clearing the request. An inconclusive check also keeps the request
 * but may leave a refreshed bearer from sign-in.
 *
 * Refused with `deletion_not_cancelable`, before any request, when there is
 * nothing to keep: no request, a `confirmed` one (the server already deleted
 * the account), a `local-only` one (the person chose to erase this device), a
 * `refused` one (nothing will be sent for it again), a deletion queued or
 * still in flight, and a `requested` one with no user ID. That last one is
 * written only when this device had no profile when the delete began.
 * Without the ID the only sign-in left is the one that creates an account
 * for an unknown key, which is the thing this flow must never do, so the
 * account cannot be checked and the cover never offers to keep it.
 *
 * `isCurrent` guards the bearer write, the account probe and clearing the
 * request. A session change does not undo a bearer already refreshed.
 * A deletion asked for while the check runs waits for it.
 *
 * Sign-in stays as a pending deletion leaves it: renewal is held while the
 * check runs and released on every way out. Never in a duress session.
 */
export async function cancelAccountDeletion(
  opts: { isCurrent?: () => boolean } = {},
): Promise<KeepAccountOutcome> {
  refuseInDuress();
  const queued = accountFlight?.op;
  if (queued === 'create' || queued === 'resume') throw new Error('deletion_not_cancelable');
  const isCurrent = opts.isCurrent ?? (() => true);
  return serialize('keep', () => keepAccount(isCurrent));
}

async function keepAccount(isCurrent: () => boolean): Promise<KeepAccountOutcome> {
  refuseInDuress();
  const record = await deletionRecord();
  if (record?.phase !== 'requested' || record.userId === null) {
    throw new Error('deletion_not_cancelable');
  }
  const userId = record.userId;
  // Let a renewal already in flight settle before this one signs in.
  await suspendReauth();
  try {
    let token: string;
    try {
      token = await deletionToken(userId, isCurrent);
    } catch (error) {
      refuseInDuress();
      if (
        authFailure(error, 409, 'account_gone') ||
        authFailure(error, 409, 'account_conflict') ||
        authFailure(error, 403, 'identity_tombstoned')
      ) {
        return 'gone';
      }
      return 'unchecked';
    }
    refuseInDuress();
    if (!isCurrent()) return 'unchecked';
    let answered: string | null;
    try {
      answered = await apiConfirmAccount(token);
    } catch {
      refuseInDuress();
      return 'unchecked';
    }
    refuseInDuress();
    if (!isCurrent() || answered !== userId) return 'unchecked';
    await deleteSecret(ACCOUNT_DELETION_KEY);
    return 'kept';
  } finally {
    resumeReauth();
  }
}

function authFailure(error: unknown, status: number, code?: string): boolean {
  const e = error as { name?: string; status?: number; code?: string } | null;
  return e?.name === 'ApiRequestError' && e.status === status &&
    (code === undefined || e.code === code);
}

/**
 * Renewal for an explicit deletion, or for keeping the account, only, with
 * get-or-create disabled server-side. `isCurrent` fences the bearer write:
 * an answer that comes back to a session that has since been locked or
 * replaced writes nothing.
 */
async function deletionToken(
  userId: string | null,
  isCurrent: () => boolean = () => true,
): Promise<string> {
  if (!userId) throw new DeletionCannotSignInError();
  refuseInDuress();
  const identityKey = await identityPublicKey();
  if (!identityKey) throw new IdentityLostError();
  refuseInDuress();
  const { challenge } = await apiAuthChallenge(identityKey);
  refuseInDuress();
  const signature = await signAuthChallenge(challenge, API_BASE);
  refuseInDuress();
  let response;
  try {
    response = await apiAuth(identityKey, challenge, signature, userId);
  } catch (error) {
    refuseInDuress();
    // These uniform refusals also cover a mismatched LIVE account or a revoked
    // key. They prove only that this identity cannot renew, never that DELETE
    // succeeded. Keep the bearer/intent until an explicit local fresh start.
    if (authFailure(error, 409, 'account_gone') ||
        authFailure(error, 409, 'account_conflict') ||
        authFailure(error, 403, 'identity_tombstoned')) reportAccountGone();
    throw error;
  }
  refuseInDuress();
  if (response.userId !== userId) throw new AccountMismatchError();
  if (!isCurrent()) throw new Error('account_session_changed');
  await setSecret(AUTH_TOKEN_KEY, response.authToken);
  return response.authToken;
}

/**
 * Erase only after remote deletion is confirmed. Each independent operation
 * runs even if another fails; a failed essential wipe retains the marker and
 * blocks setup until a later retry finishes it. Installation preferences
 * (screen sharing and update policy) deliberately survive.
 */
async function finishAccountDeletion(): Promise<void> {
  keyMadeThisRun = null;
  session.advanceEpoch();
  await endCallOnQuiesce().catch(() => undefined);
  messaging.stop();
  disposeGroupCall();
  quiesceCallMetrics();
  // A reused PushKit/FCM token must no longer belong to the retiring account.
  // Failure retains the confirmed deletion marker and blocks fresh setup.
  refuseInDuress();
  await clearCallingAccount();
  let incomplete = false;
  for (const clear of [
    () => db.clearLocalState(),
    () => resetProtocolState(),
    () => deleteSecret(AUTH_TOKEN_KEY),
    () => deleteSecret(PREKEY_REPLENISHED_AT_KEY),
    () => deleteSecret('recovery.request'),
  ]) {
    try { refuseInDuress(); await clear(); } catch { incomplete = true; }
  }
  // The writing assistant's keys from earlier builds, best-effort: the purge
  // reports a refused delete as a value and never throws, and the next
  // launch tries again.
  refuseInDuress();
  await purgeLegacyAiSecrets();
  // The existing AD-1 contract: refused lock/decoy residues are inert and
  // must not be reported as a server failure after an account was deleted.
  refuseInDuress();
  await lock.clearAll().catch(() => undefined);
  refuseInDuress();
  await db.clearDecoyState().catch(() => undefined);
  if (incomplete) throw new AccountCleanupPendingError();
  try { await deleteSecret(ACCOUNT_DELETION_KEY); }
  catch { throw new AccountCleanupPendingError(); }
  resetAccountReauth();
}

/** A surviving Keychain bearer cannot restore a deleted protocol identity. */
export async function clearStaleInstallationCredentials(): Promise<boolean> {
  const identityPresent = await hasIdentity();
  if (identityPresent || await hasPendingAccountDeletion()) return identityPresent;
  await deleteSecret(AUTH_TOKEN_KEY);
  await deleteSecret(PREKEY_REPLENISHED_AT_KEY);
  await deleteSecret('recovery.request');
  return false;
}

/**
 * The account operations, one at a time: a delete asked for in Profile
 * (`create`), carrying on with a stored one (`resume`), keeping the account
 * (`keep`), disarming a refusal this device could not record (`disarm`) and
 * erasing this device without the server (`abandon`). A second call of the
 * operation queued last joins it; any other waits until everything before it
 * has settled. Keeping alone refuses to start while a deletion is queued or
 * running.
 */
type AccountOperation = 'create' | 'resume' | 'keep' | 'disarm' | 'abandon';
let accountFlight: { op: AccountOperation; task: Promise<unknown> } | null = null;

function serialize<T>(op: AccountOperation, work: () => Promise<T>): Promise<T> {
  const before = accountFlight;
  if (before?.op === op) return before.task as Promise<T>;
  const task = (before ? before.task.then(noop, noop) : Promise.resolve()).then(work);
  const entry = { op, task };
  accountFlight = entry;
  const settled = () => {
    if (accountFlight === entry) accountFlight = null;
  };
  void task.then(settled, settled);
  return task;
}

function noop(): void {}

/** The server's refusal for machines that this process saw and could not
 * record: the request it refused is still stored as `requested`. Only
 * `disarmRefusedDeletion` acts on it; any new deletion attempt replaces it. */
let unsavedRefusal: { userId: string | null } | null = null;
/** The last attempt to carry on with a stored deletion that names no account
 * found no bearer the server accepts (`DeletionCannotSignInError`). Any other
 * outcome clears it. */
let unnamedDeletionStranded = false;

/**
 * Delete the account, as asked for in Profile: the only operation that
 * writes a new deletion request. Server first, durable request before the
 * first destructive request. A `refused` record left by an earlier refusal is
 * replaced by the new request.
 */
export function deleteAccount(): Promise<void> {
  if (session.mode === 'duress') return deleteDecoyAccount();
  return serialize('create', () => deleteRealAccount('create')).then(noop);
}

/**
 * Carry on with a deletion this device stored, as an unlock and the cover's
 * Try again do. It never starts one: a read that finds nothing resolves
 * `none`, and the account opens as usual. A read that fails rejects with
 * `DeletionUnreadableError`, having sent and written nothing. A stored
 * request is carried on without asking again, so once the account's machines
 * are gone it deletes the account. A `refused` record is only erased, and
 * rejects as the refusal it records.
 */
export async function resumeAccountDeletion(): Promise<'finished' | 'none'> {
  refuseInDuress();
  return serialize('resume', () => deleteRealAccount('resume'));
}

/**
 * Disarm a refusal for machines that this device could not record
 * (`CrewNotEmptyError` with `disarmed` false), locally only: erase the
 * stored request, or else record the refusal. Never sends anything. Rejects
 * with `nothing_to_disarm` unless this process saw that refusal, and with
 * `deletion_not_disarmed` while secure storage still refuses both writes.
 */
export function disarmRefusedDeletion(): Promise<void> {
  return serialize('disarm', async () => {
    refuseInDuress();
    const refusal = unsavedRefusal;
    if (!refusal) throw new Error('nothing_to_disarm');
    if (!(await disarmRefusedRequest(refusal.userId))) {
      throw new Error('deletion_not_disarmed');
    }
    unsavedRefusal = null;
  });
}

/** Erase a request the server refused, or, when that fails, record the
 * refusal so nothing is ever sent for it again. Whether either worked. */
async function disarmRefusedRequest(userId: string | null): Promise<boolean> {
  try {
    await deleteSecret(ACCOUNT_DELETION_KEY);
    return true;
  } catch {
    // Recorded instead, below.
  }
  try {
    await setSecret(ACCOUNT_DELETION_KEY, JSON.stringify({ phase: 'refused', userId }));
    return true;
  } catch {
    return false;
  }
}

async function deleteDecoyAccount(): Promise<void> {
  session.advanceEpoch();
  await endCallOnQuiesce();
  messaging.stop();
  disposeGroupCall();
  quiesceCallMetrics();
  await db.clearLocalState();
}

async function deleteRealAccount(mode: 'create' | 'resume'): Promise<'finished' | 'none'> {
  unsavedRefusal = null;
  unnamedDeletionStranded = false;
  // Await the renewal already in flight BEFORE reading its final bearer.
  await suspendReauth();
  let confirmed = false;
  try {
    refuseInDuress();
    let record = await deletionRecord();
    if (record?.phase === 'refused') {
      if (mode === 'resume') {
        // The server already refused this request, so nothing is sent for
        // it again. Erasing it is all that is left; if that fails too, it
        // stays as inert as it is and the next open tries again.
        await deleteSecret(ACCOUNT_DELETION_KEY).catch(() => undefined);
        throw new CrewNotEmptyError(null);
      }
      record = null;
    }
    if (!record) {
      // Only a delete asked for in Profile writes a new request. An unlock
      // or the cover carries on with one this device stored, and a read that
      // finds none leaves nothing to carry on with.
      if (mode === 'resume') {
        resumeReauth();
        return 'none';
      }
      record = { phase: 'requested', userId: (await db.loadProfile())?.userId ?? null };
      await setSecret(ACCOUNT_DELETION_KEY, JSON.stringify(record));
    }
    confirmed = record.phase !== 'requested';
    if (!confirmed) {
      const userId = record.userId;
      let token = await getSecret(AUTH_TOKEN_KEY);
      if (!token) token = await deletionToken(userId);
      try {
        try {
          refuseInDuress();
          await apiDeleteAccount(token);
        } catch (error) {
          if (!authFailure(error, 401)) throw error;
          token = await deletionToken(userId);
          refuseInDuress();
          await apiDeleteAccount(token);
        }
      } catch (error) {
        // The account still has machines: the server deleted nothing, so the
        // request is disarmed and the account opens as usual. Erased, or
        // recorded as refused when erasing fails, so that retiring the
        // machines can never let this request delete the account later.
        if (authFailure(error, 409, 'crew_not_empty')) {
          refuseInDuress();
          const disarmed = await disarmRefusedRequest(userId);
          if (!disarmed) unsavedRefusal = { userId };
          throw new CrewNotEmptyError(
            crewCountFromDetail((error as Error).message),
            disarmed,
          );
        }
        throw error;
      }
      confirmed = true;
      // If this write fails, the pre-request intent still records the ID and
      // a retry may finish deletion. Do not wipe its proof prematurely.
      refuseInDuress();
      await setSecret(ACCOUNT_DELETION_KEY, JSON.stringify({ ...record, phase: 'confirmed' }));
    }
    refuseInDuress();
    await finishAccountDeletion();
    return 'finished';
  } catch (error) {
    if (error instanceof DeletionCannotSignInError) unnamedDeletionStranded = true;
    if (!confirmed) resumeReauth();
    // A transport failure does not establish whether DELETE reached the
    // server. The caller says it could not confirm deletion, never "nothing
    // was deleted". No local wipe runs without the affirmative proof above.
    if (confirmed) throw new AccountCleanupPendingError();
    throw error;
  }
}

/**
 * An explicit local fresh start, after unlock, for an identity that cannot
 * be used: an account the server says is gone, identity files a reinstall
 * removed while a deletion request survived in secure storage, or a stored
 * deletion that names no account on a device with no bearer the server
 * accepts. The UI says the remote deletion is unconfirmed before consenting
 * to abandon that local proof. Sends nothing.
 */
export function clearGoneAccount(): Promise<void> {
  return serialize('abandon', async () => {
    refuseInDuress();
    const gone = accountGone();
    if (!gone && await hasIdentity() && !(await unnamedDeletionIsStranded())) {
      throw new Error('account_not_gone');
    }
    unsavedRefusal = null;
    unnamedDeletionStranded = false;
    await suspendReauth();
    refuseInDuress();
    await setSecret(ACCOUNT_DELETION_KEY, JSON.stringify({
      phase: 'local-only', userId: null,
    }));
    await finishAccountDeletion();
  });
}

/** Whether the stored deletion names no account and the last attempt to
 * carry it on found no bearer the server accepts. */
async function unnamedDeletionIsStranded(): Promise<boolean> {
  if (!unnamedDeletionStranded) return false;
  const record = await deletionRecord().catch(() => null);
  return record?.phase === 'requested' && record.userId === null;
}

/** A duress session is network-silent. A coerced
 * sign-up attempt from the decoy's landing screen must neither reach the
 * server nor overwrite the real auth token — surface it as being offline,
 * which is the plausible truth of a session that never opened a socket. */
function refuseInDuress(): void {
  if (session.mode === 'duress') {
    throw new Error('You appear to be offline. Try again in a bit.');
  }
}

/**
 * Create the account, or sign this device back in.
 *
 * There is no phone number and no code. The libsignal identity keypair IS the
 * account: generate it, ask the server for a nonce, sign the nonce, and the
 * signature proves ownership. One tap, no carrier, nothing to type.
 *
 * ORDER IS INVERTED FROM THE PHONE FLOW, and the inversion is the whole point:
 * keys used to be generated AFTER a session existed, because the session came
 * from an SMS code. Now the keys come first, because they are what the session
 * is issued against.
 *
 * Three things this function must never do, each of which loses an account:
 *  - **Never regenerate an identity that already exists.** A fresh keypair is
 *    a different account; every peer's safety number breaks and the old
 *    account becomes unreachable. `generateAndStoreKeys` is only called when
 *    there is no identity at all (and natively it refuses to overwrite one).
 *  - **Never touch the network in duress mode.** `refuseInDuress` runs FIRST,
 *    ahead of keygen as well as the request — because
 *    generating a keypair under coercion would also be a visible side effect.
 *  - **Never silently rebind an existing profile.** An explicit deletion or
 *    confirmed local fresh start must finish before a new identity is made.
 */
/**
 * The identity key on this device is gone and the profile it belonged to is
 * still here. There is nothing to retry: the key cannot be regenerated, the
 * server's claim row binds the account to it forever, and any way of
 * restoring one would be a way of being handed someone's account by asking
 * convincingly enough. This is a TERMINAL state, and throwing it — instead of
 * quietly minting a fresh keypair and rebinding the profile — is the fix for
 * the worst thing the old code did: a stale database restored to a new phone without its protocol store presented every old
 * chat intact under a brand-new account, while every peer still pinned the
 * dead key and the messages went nowhere.
 */
export class IdentityLostError extends Error {
  constructor() {
    super('identity_lost');
    this.name = 'IdentityLostError';
  }
}

/**
 * The identity on disk resolves to a different account than the profile
 * claims. Same terminal posture as IdentityLostError, and thrown BEFORE the
 * token or profile is written: silently rebinding the profile to whichever
 * account the key answers for is how two mismatched halves become one wrong
 * whole.
 */
export class AccountMismatchError extends Error {
  constructor() {
    super('account_mismatch');
    this.name = 'AccountMismatchError';
  }
}

/* ── ONE-TIME PREKEY REPLENISHMENT ──────────── */

/** Keychain key under which the last successful replenishment is stamped
 * (epoch ms as a decimal string). A preference, not a secret; it lives
 * beside the other preferences the Keychain keeps. */
export const PREKEY_REPLENISHED_AT_KEY = 'prekeyReplenishedAt';
/** The scheduled cadence: one fresh batch a day. */
export const PREKEY_REPLENISH_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** The floor between two uploads whatever the reason — the server budgets
 * `PUT /v1/keys` at 5 burst / 10 per hour per account, and a client that
 * answers every low-pool signal with an upload would spend it on itself.
 * One per hour from the signal path is ample: a batch is 100 keys against
 * a drain floor of 30 fetches a day per target. */
export const PREKEY_REPLENISH_MIN_GAP_MS = 60 * 60 * 1000;
/** Re-exported so the trigger and the test read one number. */
export { LOW_PREKEY_THRESHOLD };

/**
 * Mint a FRESH batch of one-time prekeys and re-advertise the pool.
 *
 * The pool used to be uploaded exactly once, at `register()`. Every inbound
 * session bootstrap consumes one server-side (the per-target drain floor is
 * 30 fetches a day, so any ULID-holder could empty it in days), and once it
 * was empty every new session to this device was signed-prekey-only, for
 * the life of the install — initial-message forward secrecy degraded to
 * the long-lived signed prekey. `lowPrekeyCount` existed on the bundle DTO
 * with no consumer.
 *
 * `existingKeysForUpload` is the mint (native, both platforms): fresh
 * one-time prekeys at ids the store has never used, old private halves KEPT
 * so ciphertext already built against them still decrypts, and the signed
 * and kyber prekeys re-advertised from their stored records. PUT /v1/keys
 * replaces the server's pool wholesale with keys nobody has been handed.
 * Signed-prekey rotation is a follow-up; nothing here rotates it.
 *
 * `reason` is `'schedule'` (the daily pass from messaging.start) or `'low'`
 * (a served bundle for THIS device said the pool is under
 * LOW_PREKEY_THRESHOLD); the second waits only the hourly floor. Returns
 * whether an upload happened; a failed upload throws and leaves the stamp
 * untouched, so the next start asks again. Never runs in duress (a duress
 * session is network-silent) and never without an
 * identity (there is nothing to mint from).
 */
export async function replenishPrekeys(
  token: string,
  opts: { reason?: 'schedule' | 'low'; now?: number } = {},
): Promise<'uploaded' | 'skipped'> {
  if (session.mode === 'duress') return 'skipped';
  if (!(await hasIdentity())) return 'skipped';
  const now = opts.now ?? Date.now();
  const last = Number(await getSecret(PREKEY_REPLENISHED_AT_KEY)) || 0;
  const gap =
    opts.reason === 'low' ? PREKEY_REPLENISH_MIN_GAP_MS : PREKEY_REPLENISH_INTERVAL_MS;
  const since = now - last;
  // A stamp from the FUTURE (the clock went backwards) proves nothing and
  // does not hold the upload back.
  if (last > 0 && since >= 0 && since < gap) return 'skipped';
  const keys = await existingKeysForUpload();
  await apiUploadKeys(token, keys);
  await setSecret(PREKEY_REPLENISHED_AT_KEY, String(now));
  return 'uploaded';
}

/**
 * The caller's statement that the person ticked the consent of record on the
 * set-up screen: the page that says what creating the account sends and that
 * nothing can restore it if this device is lost.
 */
export interface AccountConsent {
  readonly consented: boolean;
  /**
   * Asked once, immediately before the step that makes the identity (or
   * signs an existing one in), and after every read that decides what that
   * step is. It answers whether the person who gave the consent is still
   * asking for the account: the same visit of the set-up screen, the same
   * session, the box still ticked, the app still in front. A false answer
   * creates nothing, sends nothing and writes nothing, and the call rejects
   * with `SetUpAbandonedError`.
   */
  readonly stillWanted?: () => boolean | Promise<boolean>;
}

/**
 * The person who asked for the account stopped asking before anything was
 * made: they left the set-up screen, the session ended, the box was
 * unticked, or the app went to the background. Nothing was made, sent or
 * written.
 */
export class SetUpAbandonedError extends Error {
  constructor() {
    super('set_up_abandoned');
    this.name = 'SetUpAbandonedError';
  }
}

/**
 * One registration at a time in this process. A second call (a set-up
 * screen opened again while an earlier visit's attempt is still finishing,
 * or the launch's repair of a missing sign-in token) starts only once the
 * one before it has settled, so it reads what that one left behind instead
 * of making a second identity beside it.
 */
let registrationQueue: Promise<unknown> = Promise.resolve();

/**
 * The identity key this module's own `generateAndStoreKeys` call returned in
 * this run of the app, until a profile is saved for it or an account
 * deletion finishes. Held in memory only, so a key that was on this device
 * when the app started is never taken for one this run made.
 */
let keyMadeThisRun: string | null = null;

/**
 * Creating an account was asked for without a statement of consent. Nothing
 * was made, sent or written.
 */
export class ConsentRequiredError extends Error {
  constructor() {
    super('consent_required');
    this.name = 'ConsentRequiredError';
  }
}

/**
 * THE CONSENT OF RECORD, RE-CHECKED AT THE CALL THAT CREATES. Only an
 * explicit `true` from the caller counts. Without it the one thing this
 * function may still do is sign back in an account this device already holds
 * a profile for (the launch's repair of a missing sign-in token, whose
 * consent was given when that account was created); a device with no profile
 * gets nothing made, nothing sent and nothing written. Checked right after the
 * duress refusal (which stays the very first step, so a coerced attempt
 * touches nothing at all), before any other step, and again on the read that
 * decides what to mint.
 */
export function createOrRestoreAccount(
  consent?: AccountConsent,
): Promise<db.ProfileRow> {
  return registerAccount(consent).then(outcome => outcome.profile);
}

/**
 * What a registration did. `created` is true only for a key this run of the
 * app generated: made by this call, or by an earlier call of this run that
 * ended before any profile was saved for it (a press that failed at the
 * server). A new key, so a new account. A key this device already held when
 * the app started is false, whether its profile was here and its sign-in
 * restored, or the profile was missing and has been rebuilt with no card:
 * that account may already have people who talk to it, and nothing chosen at
 * set-up may be applied to its profile.
 */
export interface AccountOutcome {
  readonly profile: db.ProfileRow;
  readonly created: boolean;
}

/** `createOrRestoreAccount`, saying whether it created the account or
 * restored one this device already held. */
export function registerAccount(consent?: AccountConsent): Promise<AccountOutcome> {
  const run = registrationQueue.then(noop, noop).then(() => createOrRestore(consent));
  registrationQueue = run.then(noop, noop);
  return run;
}

async function createOrRestore(
  consent?: AccountConsent,
): Promise<AccountOutcome> {
  refuseInDuress();
  const consented = consent?.consented === true;
  if (!consented && (await db.loadProfile()) === null) {
    throw new ConsentRequiredError();
  }
  refuseInDuress();
  // A stored deletion finishes first; setup never starts one. One the server
  // refused for machines deleted nothing and is disarmed, so the account
  // still exists and is signed back in below. A refusal this device could
  // not record leaves the request armed, and stops setup.
  if (await hasPendingAccountDeletion()) {
    try {
      await resumeAccountDeletion();
    } catch (error) {
      if (!(error instanceof CrewNotEmptyError) || !error.disarmed) throw error;
    }
  }
  refuseInDuress();
  // An account is about to exist again, so the deletion-time suspension is
  // over. Clearing it HERE rather than at the end of `deleteAccount` is
  // deliberate: the window that must stay closed is the whole gap between the
  // delete and the next registration, including a process that is killed in
  // between and relaunched into onboarding.
  resumeReauth();

  const existingProfile = await db.loadProfile();
  if (!consented && existingProfile === null) {
    throw new ConsentRequiredError();
  }
  const identityExists = await hasIdentity();
  refuseInDuress();

  // A profile with no identity behind it is a dead account, and saying so is
  // the only honest answer. Guarded FIRST, before anything can be minted or
  // written: the old behaviour here generated a fresh keypair and silently
  // overwrote the profile's userId, which severed every contact while showing
  // all the old chats intact.
  if (!identityExists && existingProfile !== null) {
    throw new IdentityLostError();
  }

  // THE RESET BRANCH THAT USED TO LIVE HERE IS GONE, and with it the one
  // place the app destroyed an identity. It existed because of a claim that
  // turned out to be false — "the upload payload cannot be reconstructed from
  // the store". The CLI has reconstructed it since keypair accounts shipped
  // (`existingKeysForUpload`), every stored record carries its public half
  // and signature, and the native port below does the same. So an identity
  // with no profile is not a dead end to be wiped: authenticate it — the
  // server answers a known key with its existing userId and an unknown one
  // with a fresh account — re-upload its keys, and rebuild the profile.
  //
  // That matters because this state stopped being "strictly the
  // never-finished first install" the day the protocol store moved to the App
  // Group container: SQLite and the keystore now have different deletion and
  // backup lifecycles, and a reinstall can legitimately land here holding a
  // live, fully-registered, recoverable identity.
  //
  // THE LAST CHECK BEFORE ANYTHING IS MADE OR SENT. Everything above only
  // read; everything below makes the identity, signs it in, or writes. The
  // person's answer is asked for here, after the last read, so a press that
  // was abandoned while those reads ran creates nothing.
  if (consent?.stillWanted && !(await consent.stillWanted())) {
    throw new SetUpAbandonedError();
  }
  refuseInDuress();
  const keys = identityExists
    ? await existingKeysForUpload()
    : await generateAndStoreKeys();
  if (!identityExists) keyMadeThisRun = keys.identityKey;
  // This call made the key, or an earlier call of this run made it and no
  // profile has been saved for it since: nobody has been given its account.
  const generated =
    !identityExists ||
    (existingProfile === null && keyMadeThisRun !== null && keys.identityKey === keyMadeThisRun);

  refuseInDuress();
  const { challenge } = await apiAuthChallenge(keys.identityKey);
  refuseInDuress();
  // The private key stays in the native protocol store; only the signature comes back.
  const signature = await signAuthChallenge(challenge, API_BASE);
  refuseInDuress();
  let authenticated;
  try {
    authenticated = await apiAuth(keys.identityKey, challenge, signature, existingProfile?.userId);
  } catch (error) {
    refuseInDuress();
    if (authFailure(error, 409, 'account_gone') || authFailure(error, 409, 'account_conflict') ||
        authFailure(error, 403, 'identity_tombstoned')) reportAccountGone();
    throw error;
  }
  refuseInDuress();
  const { userId, authToken } = authenticated;

  // Before the token write, before the upload, before the profile: nothing
  // may be mutated on the strength of an identity that answers for a
  // different account than the one on disk.
  if (existingProfile !== null && existingProfile.userId !== userId) {
    throw new AccountMismatchError();
  }

  // ALWAYS uploaded, minted or not, and BEFORE the token is persisted. PUT
  // /v1/keys is an upsert conditioned on the same identity key, so for a
  // fully-provisioned account this is a no-op-shaped refresh — and for the
  // crash window where auth succeeded but the upload never ran, it is the
  // difference between an account peers can reach and one whose bundle 404s
  // forever. Nothing is rotated: consumed one-time prekeys are gone with
  // their private halves and only the survivors are re-advertised, so no
  // queued ciphertext is stranded.
  //
  // The ordering is the durability argument. Fail here and nothing local has
  // changed, so the next attempt redoes everything; write the token first and
  // a failed upload would leave a device that authenticates perfectly and
  // never repairs its bundle — the boot heal keys off a MISSING token, so
  // nothing would ever run this again. The reverse crash (upload lands,
  // token write dies) re-uploads idempotently on the retry.
  await apiUploadKeys(authToken, keys);
  refuseInDuress();
  await setSecret(AUTH_TOKEN_KEY, authToken);
  refuseInDuress();

  const profile: db.ProfileRow =
    existingProfile !== null
      ? { ...existingProfile, userId }
      : {
          userId,
          // The real value from the store, minted or rebuilt — never 0. The
          // registrationId rides inside every session this device builds, and
          // a profile that lies about it survives until something compares.
          registrationId: keys.registrationId,
          // A new account has no card yet; version 0 means "nothing to share".
          displayName: '',
          about: '',
          avatarB64: '',
          profileVersion: 0,
        };
  await db.saveProfile(profile);
  keyMadeThisRun = null;
  refuseInDuress();
  await bindCallingAccount(userId);
  refuseInDuress();
  // Created only for a key this run made: a key that was already here can
  // belong to an account the server knows, with people who talk to it.
  return { profile, created: generated };
}
