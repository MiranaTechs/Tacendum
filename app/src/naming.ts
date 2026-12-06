import * as db from './db';
import { syncDecoyProfile } from './decoy';
import { messaging } from './messaging';
import { sanitizeDisplayName } from './person';

/**
 * The display name — the module half, shared by the set-up screen's name
 * field (saved right after the account is created) and the chat list's
 * one-time nudge.
 *
 * Closes a gap (registration mints `displayName ''`, `profileVersion 0`, and
 * nothing ever prompted) WITHOUT a new layer: the name rides the existing
 * `ProfileEnvelope` through the existing `messaging.saveProfile`, and the
 * fan-out is the existing lazy `chatsMissingMyProfile` machinery — no new
 * sync, no wire change, no server coupling (no build pin).
 *
 * Two facts the two surfaces share:
 *
 *  - SETTLED is a durable, workspace-scoped answer (`profile` kv, the
 *    blockedMirrorDirty discipline): a name OR a "Not now" settles it, so the
 *    nudge shows once and never again. A duress session's answer lands in the
 *    decoy file, because `conn()` already points there —
 *    saveProfile's own duress branch does the same for the card.
 *  - The typed name is sanitized AT INPUT, the standing regime for this device's
 *    own labels (localName follows the same rule): the bytes a person types
 *    are theirs, but a bidi override or a zero-width run is not a name.
 */

/** The bound `ProfileEnvelope.n` enforces on the wire (envelope.ts). */
export const NAME_MAX = 40;

/**
 * What the step will actually save: sanitized, one line, within the bound.
 *
 * The bound is counted in UTF-16 units — the unit `ProfileEnvelope.n`'s
 * max(40) counts — but the cut lands on a CODE-POINT boundary: `slice`
 * through a surrogate pair (an emoji at the tail, reachable by paste or IME
 * past the field's own maxLength) would save a lone surrogate, which
 * encodes as U+FFFD on the wire and paints as a replacement glyph on every
 * peer. So: the longest code-point-aligned prefix that fits.
 */
export function normalizeName(raw: string): string {
  const clean = sanitizeDisplayName(raw);
  let fitted = '';
  for (const char of clean) {
    if (fitted.length + char.length > NAME_MAX) break;
    fitted += char;
  }
  return fitted.trim();
}

/** The nudge is owed to a nameless account that has never answered. */
export function namingNudgeDue(
  profile: Pick<db.ProfileRow, 'displayName'>,
  settled: boolean,
): boolean {
  return profile.displayName === '' && !settled;
}

export function isNamingSettled(): Promise<boolean> {
  return db.getNamingSettled();
}

/** "Not now", or a name left empty at set-up: nothing minted, nothing
 * shared — only the answer is kept. */
export async function skipNaming(): Promise<void> {
  await db.setNamingSettled();
}

/**
 * Save the name through the existing card path. About and avatar pass
 * through UNCHANGED from the row the caller holds: on a fresh registration
 * both are '' (the spec's `about:'', avatarB64:''`), and on the nudge path
 * an existing account may already carry a photo it must not lose. Settles
 * only after the local write landed, so a failed save leaves the nudge owed.
 * Returns null — and saves nothing — when the input sanitizes to nothing.
 */
export async function submitName(
  profile: Pick<db.ProfileRow, 'about' | 'avatarB64'>,
  raw: string,
): Promise<db.ProfileRow | null> {
  const displayName = normalizeName(raw);
  if (displayName === '') return null;
  const saved = await messaging.saveProfile({
    displayName,
    about: profile.about,
    avatarB64: profile.avatarB64,
  });
  await db.setNamingSettled();
  return saved;
}

/**
 * The name and photo chosen on the set-up screen, saved as the profile of the
 * account set-up just created.
 *
 * With nothing chosen, only the answer is kept, exactly as "Not now" keeps
 * it, so the list's naming reminder is settled. With a name, a photo or both,
 * the card's fields, its new version and the settled reminder are written in
 * one transaction (`db.saveSetUpProfileCard`): stored together or not at
 * all, so a failure leaves the profile and the reminder exactly as they were
 * and the caller can say so and try again. A name left empty keeps the name
 * the row already has. `owned` is asked inside that transaction before
 * anything is written. Local only: the card reaches the people this account
 * chats with lazily, through the existing profile-card machinery, and the
 * decoy's copy of the profile follows as it does for any saved card.
 *
 * Rejects when nothing was saved, including when the saved profile cannot be
 * read back: a failure is never handed on as a saved profile.
 */
export async function saveSetUpProfile(
  profile: db.ProfileRow,
  rawName: string,
  photoB64: string,
  owned: () => boolean = () => true,
): Promise<db.ProfileRow> {
  const displayName = normalizeName(rawName);
  if (displayName === '' && photoB64 === '') {
    await skipNaming();
    return profile;
  }
  const saved = await db.saveSetUpProfileCard(
    {
      displayName: displayName !== '' ? displayName : profile.displayName,
      about: profile.about,
      avatarB64: photoB64 !== '' ? photoB64 : profile.avatarB64,
      // Strictly increasing, as every card version must be: newest wins.
      version: Math.max(Date.now(), profile.profileVersion + 1),
    },
    owned,
  );
  if (!saved) throw new Error('profile_not_saved');
  void syncDecoyProfile().catch(() => undefined);
  return saved;
}
