import {
  deleteSharedState,
  readSharedState,
  writeSharedState,
} from 'tacendum-crypto';
import { isLivePreviewLease, PREVIEWS_ARMED_FILE } from './previews';
import { session } from './session';

/**
 * Facts the notification-service extension needs and cannot work out itself.
 *
 * The extension has no database (op-sqlite is a JSI HostObject, so touching it
 * would boot a JavaScript runtime in a process with ~24 MB to spend) and no
 * Keychain (reaching it needs a shared access group, and adding one rewrites
 * the access group of items that already exist — the lock passcode among
 * them). So anything it needs, the app writes to a file in the App Group
 * container.
 *
 * Kept separate from `previews.ts` because these are different in kind: that
 * module holds a PREFERENCE and a claim about the current session, while this
 * is a projection of database state. They are written at different moments and
 * for different reasons.
 */

/** This device's own user id. Needed as the local address to decrypt. */
export const SELF_ID_FILE = 'self-user-id';

/**
 * ULIDs of peers this device has blocked, newline-separated.
 *
 * A blocked sender can still put bytes on the wire — blocking is enforced on
 * receipt and is deliberately undetectable to them — so the server still
 * queues their message and still sends a push. Without this mirror the block
 * would be visibly incomplete in the one place it is most conspicuous: a
 * banner on the lock screen, from someone the owner blocked.
 */
export const BLOCKED_FILE = 'blocked-peers';

/**
 * Publish the id the extension decrypts as.
 *
 * Called when a real session opens. Never from a duress session: the decoy
 * workspace has its own identity, and an extension decrypting as the decoy
 * would spool decoy plaintext into the real inbox.
 */
export async function publishSelfId(userId: string): Promise<void> {
  await writeSharedState(SELF_ID_FILE, userId);
}

let nameMirrorEpoch = 0;

async function withdrawNames(file: string): Promise<void> {
  try {
    await deleteSharedState(file);
  } catch {
    await writeSharedState(file, '');
  }
}

/** Withdraw the address and both name mirrors independently. */
export async function retractSelfId(): Promise<void> {
  nameMirrorEpoch++;
  const results = await Promise.allSettled([
    withdrawNames(PEER_NAMES_FILE),
    withdrawNames(GROUP_NAMES_FILE),
    deleteSharedState(SELF_ID_FILE),
  ]);
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
}

/**
 * Mirror the blocked list out of the database.
 *
 * Rewritten whole rather than appended to, so an unblock takes effect: a
 * mirror that only ever grows would keep suppressing notifications from
 * someone the owner deliberately let back in.
 */
export async function publishBlockedPeers(ids: readonly string[]): Promise<void> {
  await writeSharedState(BLOCKED_FILE, ids.join('\n'));
}

/**
 * peerId → display name, as a JSON object.
 *
 * Read by CallKitCenter at VOIP PUSH TIME, which is the only reason it
 * exists: the push arrives before anything can decrypt, so without this the
 * full-screen ring's first paint says "Incoming call" and stays that way on
 * a cold launch. The value obeys `personName`'s precedence — the name I gave
 * them outranks the name they shared — and peers with neither are simply
 * absent, so the ring falls back to the placeholder rather than showing a
 * raw ULID.
 *
 * These are REAL NAMES ON DISK in the shared container, which is why
 * `retractSelfId` deletes this file too: a duress session must not leak the
 * owner's contact list to the lock screen one incoming call at a time.
 */
export const PEER_NAMES_FILE = 'peer-names';

export async function publishPeerNames(
  entries: readonly { peerId: string; name: string }[],
): Promise<void> {
  const map: Record<string, string> = {};
  for (const e of entries) {
    if (e.name) map[e.peerId] = e.name;
  }
  await publishNames(PEER_NAMES_FILE, map);
}

/**
 * groupId → display name, as a JSON object.
 *
 * Read by the notification-service extension to TITLE a room's banner at
 * preview level `full`. It exists because `PEER_NAMES_FILE` is peer-keyed and
 * a room banner keyed on the sender would misattribute — a room message would
 * dress itself as a 1:1 from whoever happened to write it. The extension
 * never takes a room's name from any payload byte; a room absent from this
 * mirror simply shows the generic body, which is the permitted direction to
 * be wrong in.
 *
 * These are REAL ROOM NAMES ON DISK in the shared container — the same
 * disclosure class as the contact list — so `retractSelfId` deletes this file
 * alongside the peer names.
 */
export const GROUP_NAMES_FILE = 'group-names';

/** Unreadable, missing and expired leases all withhold names. */
async function previewsArmed(): Promise<boolean> {
  try {
    return isLivePreviewLease(await readSharedState(PREVIEWS_ARMED_FILE), Date.now());
  } catch {
    return false;
  }
}

async function publishNames(file: string, names: Record<string, string>): Promise<void> {
  const epoch = nameMirrorEpoch;
  if (session.mode !== 'real' || !(await previewsArmed())) return;
  if (session.mode !== 'real' || epoch !== nameMirrorEpoch) return;

  try {
    await writeSharedState(file, JSON.stringify(names));
  } finally {
    // A native write can complete after withdrawal has already removed the file.
    if (epoch !== nameMirrorEpoch) await withdrawNames(file);
  }
}

/** Replace the Room name mirror, leaving unnamed Rooms out. */
export async function publishGroupNames(
  entries: readonly { groupId: string; name: string }[],
): Promise<void> {
  const map: Record<string, string> = {};
  for (const e of entries) {
    if (e.name) map[e.groupId] = e.name;
  }
  await publishNames(GROUP_NAMES_FILE, map);
}
