import { deleteSharedState, readSharedState, writeSharedState } from 'tacendum-crypto';
import { status as lockStatus, type LockStatus } from './lock';
import { removePrivateNotices } from './notificationCleanup';
import { session } from './session';

/**
 * How much of a message a notification is allowed to show.
 *
 * Three levels, because the honest answer to "should notifications show
 * message content" is that it depends on who is standing behind you. A
 * messenger that picks one for everybody is picking wrong for somebody.
 *
 *   full    sender's name and the message text
 *   sender  the sender's name only
 *   none    "New message", and nothing else
 *
 * **Defaults to `sender`, not `full`.** The middle option is the one that is
 * useful without being a disclosure: it tells you whether to reach for your
 * phone, and it does not put a stranger's words on a screen you are not
 * holding. Someone who wants the full text can say so; someone who would have
 * been harmed by it never has to discover the setting first.
 *
 * **Stored as a FILE, not in the Keychain.** The extension that renders the
 * notification cannot read the Keychain — reaching it needs a shared
 * `keychain-access-groups` entitlement, and adding one rewrites the access
 * group of items that already exist, the lock passcode verifier among them. A
 * preference must not be able to lock someone out of their own app. See
 * `sharedStateRoot()` in TacendumCryptoImpl.swift.
 */

export type PreviewLevel = 'full' | 'sender' | 'none';

/** The file both processes agree on. Lowercase and hyphens: it becomes a path. */
export const PREVIEW_LEVEL_FILE = 'preview-level';

/**
 * The file whose EXISTENCE says previews may be rendered at all.
 *
 * Written only in a real session with App Lock off. The polarity is
 * deliberate and it is the opposite of the obvious one: a "duress" flag that
 * must be SET to suppress previews fails open — an app killed mid-duress, a
 * write that did not land, a file lost to a restore, and the decoy session's
 * notifications start showing the real owner's messages.
 *
 * Absence is the safe state. A previous run can leave a lease behind, so a
 * locked launch withdraws it before showing the lock screen.
 */
export const PREVIEWS_ARMED_FILE = 'previews-armed';

/**
 * How long an armed marker stays valid without renewal, and the sanity bound
 * the extension applies against clock rollback.
 *
 * The marker is a LEASE, not a flag. A bare flag had a provable failure:
 * shared-state files that are readable but no longer writable survive a
 * duress entry — both disarm routes fail, both are swallowed because the
 * decoy must open — and every future notification then renders real previews
 * inside the decoy session. Two changes close that:
 *
 *  - the marker carries a DEADLINE the app renews while App Lock is off.
 *    Files that cannot be written stop
 *    being renewed, so they expire on their own — no write required at
 *    duress time.
 *  - the extension must prove the file is WRITABLE before showing a preview
 *    (it writes and reads back a separate witness file). The unwritable
 *    state fails that gate immediately, not in seven days.
 *
 * The lease is not tied to the auto-lock interval. Turning on App Lock
 * revokes it, regardless of when the workspace itself locks.
 * The deadline is the backstop for the exotic asymmetry (app cannot write,
 * extension can); the write gate is the fix for the common one.
 */
export const PREVIEW_LEASE_MS = 7 * 24 * 60 * 60 * 1000;

export const PREVIEW_LEASE_VERSION = 2;

/** The marker's shape. Anything that does not parse to this is disarmed. */
export function armedMarker(now: number, generation?: number): string {
  return JSON.stringify({ v: PREVIEW_LEASE_VERSION, deadline: now + PREVIEW_LEASE_MS, generation });
}

/** Reject stale, malformed and clock-rollback leases in every JS reader. */
export function isLivePreviewLease(raw: string | null, now: number): boolean {
  if (!raw) return false;
  try {
    const lease = JSON.parse(raw) as { v?: unknown; deadline?: unknown } | null;
    return lease?.v === PREVIEW_LEASE_VERSION &&
      typeof lease.deadline === 'number' &&
      now < lease.deadline && lease.deadline < now + PREVIEW_LEASE_MS + 24 * 60 * 60 * 1000;
  } catch {
    return false;
  }
}

const LEVELS: readonly PreviewLevel[] = ['full', 'sender', 'none'];

export const DEFAULT_PREVIEW_LEVEL: PreviewLevel = 'sender';

/**
 * Mirrored in memory because the settings screen reads it on every render and
 * this is a file. Loaded at init and on every real unlock, exactly like the
 * read-receipt preference.
 */
let level: PreviewLevel = DEFAULT_PREVIEW_LEVEL;

export function previewLevel(): PreviewLevel {
  return level;
}

function parse(value: string | null): PreviewLevel {
  return LEVELS.includes(value as PreviewLevel)
    ? (value as PreviewLevel)
    : DEFAULT_PREVIEW_LEVEL;
}

/**
 * Re-read the persisted choice.
 *
 * A failed or unreadable read falls back to the DEFAULT rather than to `none`.
 * That looks like the wrong direction for a privacy setting, and it is worth
 * being explicit about why it is not: this value only ever governs what the
 * app shows in ITS OWN settings screen. The extension reads the file directly
 * and has its own default, so a hiccup here cannot cause a disclosure — it can
 * only make the settings screen briefly disagree with reality, and falling
 * back to `none` would tell someone their previews are off when they are not.
 */
export async function loadPreviewLevel(): Promise<void> {
  try {
    level = parse(await readSharedState(PREVIEW_LEVEL_FILE));
  } catch {
    level = DEFAULT_PREVIEW_LEVEL;
  }
}

/**
 * In duress the choice moves only the in-memory Settings row. The persisted
 * preference still belongs to the real workspace and is loaded on real unlock.
 */
export async function setPreviewLevel(
  next: PreviewLevel,
  sweepPrivate = false,
): Promise<void> {
  level = next;
  if (session.mode !== 'real') return;
  const rearm = await updateLease(async () => {
    if (session.mode !== 'real') return false;
    // An unreadable preference may have allowed both names and message text.
    const stored = await readSharedState(PREVIEW_LEVEL_FILE).catch(() => null);
    const previous = LEVELS.find(candidate => candidate === stored) ?? 'full';
    if (session.mode !== 'real') return false;
    await writeSharedState(PREVIEW_LEVEL_FILE, next);
    if (session.mode !== 'real') return false;
    if (sweepPrivate || LEVELS.indexOf(next) > LEVELS.indexOf(previous)) {
      // This requests best-effort removal. Saving the setting is not
      // confirmation that the system removed every notice.
      await removePrivateNotices();
    }
    return (previous === 'full' && next === 'sender') ||
      (previous === 'none' && next !== 'none');
  });
  // A sweep can withdraw the old lease. Restore a name-capable level only
  // after it settles and outside the queue that armPreviews itself uses.
  if (rearm && level === next) await armPreviews().catch(() => undefined);
}

// Keep the permission read and lease write in the same sequence as lock
// setup and revocation. A renewal already in flight cannot land after a
// revocation, and a queued renewal cannot read the old lock setting.
let leaseTask: Promise<void> = Promise.resolve();
let leaseGeneration = 0;
let witnessSequence = 0;

function updateLease<T>(task: () => Promise<T>): Promise<T> {
  const next = leaseTask.then(task);
  leaseTask = next.then(() => undefined, () => undefined);
  return next;
}

/**
 * Read the persisted banner policy, not the Settings display fallback.
 * Field Mode sets the preview level to 'none', so it cannot allow a name.
 * Serialize the post itself with lock setup and revocation.
 */
export function withSenderPreviewPermission(
  post: (allowName: boolean) => Promise<void>,
): Promise<void> {
  return updateLease(async () => {
    if (session.mode !== 'real') return;
    let allowName = false;
    try {
      const [status, preference, lease] = await Promise.all([
        lockStatus(),
        readSharedState(PREVIEW_LEVEL_FILE),
        readSharedState(PREVIEWS_ARMED_FILE),
      ]);
      if (status.enabled === false && session.mode === 'real' &&
          (preference === 'sender' || preference === 'full') &&
          isLivePreviewLease(lease, Date.now())) {
        // Like the message renderers, prove the container is writable without
        // touching the lease. A simultaneous native check may win the witness
        // write, which only makes this notice generic.
        const witness = `missed-${++witnessSequence}`;
        await writeSharedState('previews-witness', witness);
        const [echo, currentLease] = await Promise.all([
          readSharedState('previews-witness'),
          readSharedState(PREVIEWS_ARMED_FILE),
        ]);
        allowName = echo === witness &&
          currentLease === lease && isLivePreviewLease(currentLease, Date.now());
      }
    } catch {
      // A failed preference or permission read may only make the notice generic.
    }
    if (session.mode === 'real') await post(allowName && level !== 'none');
  });
}

/** A cold launch can supply its lock verdict before Settings is reachable. */
export function armPreviews(bootStatus?: LockStatus): Promise<void> {
  if (session.mode !== 'real') return Promise.resolve();
  return updateLease(async () => {
    const status = bootStatus ?? await lockStatus().catch(() => null);
    if (status?.enabled !== false || session.mode !== 'real') {
      await removeLease();
      return;
    }
    // Native compares the lease bytes against the withdrawn lease. An arm
    // in the same millisecond must still issue a different grant.
    await writeSharedState(PREVIEWS_ARMED_FILE, armedMarker(Date.now(), ++leaseGeneration));
  });
}

/** The same policy applies on backgrounding as on opening the workspace. */
export function renewPreviews(): Promise<void> {
  return armPreviews();
}

/** Withdraw previews before saving App Lock. A decoy change stays local. */
export function withPreviewsDisarmed(change: () => Promise<void>): Promise<void> {
  if (session.mode !== 'real') return change();
  return updateLease(async () => {
    if (session.mode === 'real') await removeLease();
    try {
      await change();
    } finally {
      if (session.mode === 'real') await removePrivateNotices();
    }
  });
}

/**
 * Withdraw permission to render previews.
 *
 * Called on relock and on entering the decoy workspace, and it tries TWICE by
 * two different mechanisms. Deleting is the primary route because absence is
 * the state every other failure already lands in — a crash, a restore, a fresh
 * install. Overwriting with something that is not `ARMED` is the backup,
 * because a delete and a write fail for different reasons and a container that
 * will not unlink a file is often still willing to truncate one.
 *
 * Throws only if BOTH fail, which is the caller's signal that previews may
 * still render. No caller lets that stop it: the duress path in particular
 * must reach the decoy whatever happens, because somebody is standing over the
 * phone and an unusual outcome is itself the disclosure.
 */
export function disarmPreviews(): Promise<void> {
  return updateLease(removeLease);
}

async function removeLease(): Promise<void> {
  try {
    await deleteSharedState(PREVIEWS_ARMED_FILE);
  } catch (err) {
    // Second, independent route to the same state. A delete and a write fail
    // for different reasons — a file the container will not unlink is often
    // still writable — so trying both is not superstition. Anything that does
    // not parse as a live lease reads as disarmed, so a '0' is as good as an
    // absence.
    await writeSharedState(PREVIEWS_ARMED_FILE, '0');
    // Reached only if the write ALSO succeeded. If it did not, its error
    // replaces this one and still propagates, which is what the caller needs:
    // both routes failed and previews may still render.
    void err;
  }
}

/**
 * A duress session shows the DEFAULT in settings, not the owner's real choice.
 *
 * Same rule as screen security and read receipts: the real preference is real
 * state and stays sealed. Nothing is rendered from a decoy session anyway —
 * `disarmPreviews` has already run — so this is only about what the settings
 * screen displays. It deliberately does NOT write the file: the owner's stored
 * choice must survive a duress session untouched.
 */
export function resetPreviewLevelForDuress(): void {
  level = DEFAULT_PREVIEW_LEVEL;
}
