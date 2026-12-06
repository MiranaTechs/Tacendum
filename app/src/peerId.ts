/**
 * Reading an account id that a human retyped, read aloud, or pasted out of a
 * message. There is no directory to fall back on: if the id is wrong, the chat
 * simply addresses nobody (or worse, somebody else), so every tolerance here
 * has to be a decoding rule rather than a guess.
 */

/** Account ids are ULIDs: 26 Crockford base32 characters. */
export const ID_LENGTH = 26;

/** The canonical alphabet — Crockford base32 omits I, L, O and U. */
const CANON = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** The exact spelling of an issued ID, without transcription or grouping. */
export function isCanonicalId(raw: string): boolean {
  return /^[0-7]/.test(raw) && CANON.test(raw);
}

/** Everything outside the canonical alphabet, once folded. */
const NOT_IN_ALPHABET = /[^0-9A-HJKMNP-TV-Z]/g;

/** The characters people add to make an id readable when they pass it on. */
const SEPARATORS = /[\s\-_.,:;/|()[\]]/g;

/**
 * Anything shaped like a URI: a scheme, then a colon. `WIFI:`, `https:`,
 * `mailto:`, `otpauth:`. An ID inside a URI is a link slug or a Wi-Fi
 * password, not a Tacendum address.
 *
 * Always tested on the RAW token, never a folded one: `fold` maps O→0, and
 * `otpauth:` folded starts with a digit and stops looking like a scheme.
 */
export const URI_SHAPED = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Normalise the confusable characters. Crockford base32 omits I, L, O and U
 * from its alphabet. Fold I and L to 1 and O to 0 without changing an
 * already valid ID. U stays as typed so it can be reported.
 */
export const fold = (s: string) =>
  s.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');

/** Folded, with the grouping people type by hand removed and NOTHING else —
 * so a stray character survives to be reported rather than quietly deleted
 * until the id happens to look the right length. */
function compact(raw: string): string {
  return fold(raw).replace(SEPARATORS, '');
}

/**
 * Find an ID-shaped run for QR encoding or link detection. Text entry uses
 * readTextIds to validate the complete candidate before offering an action.
 */
export function extractId(raw: string): string | null {
  const folded = fold(raw);
  const embedded = folded.match(/[0-9A-HJKMNP-TV-Z]{26}/);
  if (embedded) return embedded[0];
  const bare = folded.replace(NOT_IN_ALPHABET, '');
  return CANON.test(bare) ? bare : null;
}

/** Why an id was not accepted, so the message can say something true. */
export type IdProblem = 'short' | 'long' | 'u' | 'chars';

/**
 * What is wrong with an issued ID attempt, or null when nothing is.
 *
 * `U` is reported rather than folded to V: it is the one confusable character
 * where guessing would silently produce a DIFFERENT valid id, and addressing
 * the wrong account is worse than asking for the id again.
 */
export function idProblem(raw: string): IdProblem | null {
  const candidate = compact(raw);
  if (candidate.includes('U')) return 'u';
  if (candidate.length < ID_LENGTH) return 'short';
  if (candidate.length > ID_LENGTH) return 'long';
  if (!isCanonicalId(candidate)) return 'chars';
  return null;
}

/** A token big enough to be somebody's attempt at an id, rather than a word
 * beside one: half an id. */
const ATTEMPT_MIN = ID_LENGTH / 2;

/**
 * The part of a refused field that IS the id attempt, for `idProblem` to
 * judge. Running it on the whole field reported "never contains the letter
 * U" — pointing at the word Tacendum — when the id in the sentence was merely
 * a character short.
 *
 * The whole field is the attempt unless it is longer than an id AND exactly
 * one token is id-sized: then that token is what they meant and the rest is
 * prose. An id split into groups, or into two halves, has no token that big
 * (or is not longer than an id at all), so it is still judged whole and its
 * count still counts every character they typed.
 */
export function idAttempt(raw: string): string {
  if (compact(raw).length <= ID_LENGTH) return raw;
  const sized = raw
    .split(/\s+/)
    .filter(token => compact(token).length >= ATTEMPT_MIN);
  return sized.length === 1 ? sized[0]! : raw;
}

/* ── the id as words, in both directions ───────────────────── */

/**
 * The text a share sheet sends, on every surface that shares an id.
 *
 * The bare ID has its own line so the recipient can copy it on its own or
 * paste the whole message. It is not a link.
 */
export function shareIdMessage(id: string): string {
  return `My Tacendum ID\n${id}\nIn Tacendum, tap New chat and paste this ID to message me.`;
}

export interface PastedIds {
  /** Every distinct id found outside a URI, in order of first appearance. */
  ids: string[];
  /** Nothing usable was found, but a URI-shaped token carried an id-shaped
   * run — a link slug, a Wi-Fi password. The caller refuses rather than
   * treating the paste as prose, so the person learns the id is never a
   * URL. */
  inUriOnly: boolean;
}

type KnownIds = Pick<ReadonlySet<string>, 'has'>;

function unwrap(raw: string): string {
  return raw.replace(/^[<(["']+|[>)\]"'!?]+$/g, '');
}

function readTextId(raw: string, knownIds?: KnownIds): string | null {
  const text = unwrap(raw);
  const whole = (value: string) => {
    const id = compact(value);
    if (!CANON.test(id)) return null;
    // A leading O, I or L can be transcribed as a digit, but an unknown
    // string of letters alone is a name, not an address.
    return knownIds?.has(id) || (isCanonicalId(id) && /[0-9]/.test(value)) ? id : null;
  };
  return whole(text) ?? (/^id[-_]/i.test(text) ? whole(text.slice(3)) : null);
}

function readTextSegment(parts: readonly string[], knownIds: KnownIds | undefined, ids: Set<string>) {
  const whole = readTextId(parts.join(' '), knownIds);
  if (whole !== null) {
    ids.add(whole);
    return;
  }
  const pieces = parts.filter(part => compact(part) !== '');
  const tokens = pieces.map(part => readTextId(part, knownIds));
  if (!tokens.some(id => id !== null)) return;

  for (let i = 0; i < pieces.length; i += 1) {
    const token = tokens[i];
    if (token) {
      ids.add(token);
      continue;
    }
    // Look for a grouped candidate beside the whole tokens so we do not
    // silently pick one when the text gives more than one address.
    let grouped = '';
    for (let j = i; j < pieces.length && !tokens[j]; j += 1) {
      grouped += (j === i ? '' : ' ') + pieces[j];
      const count = compact(unwrap(grouped)).length;
      if (count > ID_LENGTH) break;
      if (count === ID_LENGTH) {
        const id = readTextId(grouped, knownIds);
        if (id !== null) ids.add(id);
        break;
      }
    }
  }
}

/** Read complete tokens or a grouped ID. Null parts mark boundaries such as
 * links and email addresses that must not be joined to make an ID. */
export function readTextIds(parts: readonly (string | null)[], knownIds?: KnownIds): string[] {
  const ids = new Set<string>();
  let segment: string[] = [];
  for (const part of parts) {
    if (part !== null) {
      segment.push(part);
    } else if (segment.length > 0) {
      readTextSegment(segment, knownIds, ids);
      segment = [];
    }
  }
  if (segment.length > 0) readTextSegment(segment, knownIds, ids);
  return [...ids];
}

/** Whether a token carries a URI, including between brackets or quotes. */
export function hasScheme(token: string, mailto: boolean): boolean {
  if (/[a-z][a-z0-9+.-]*:\/\//i.test(token)) return true;
  return token
    .split(/[<>()[\]{}"'\x60]+/)
    .some(piece => URI_SHAPED.test(piece) && (mailto || !/^mailto:/i.test(piece)));
}

/** A path needs no scheme, and a hostname can contain an ID as a label. */
export function hasSchemelessAddress(token: string): boolean {
  return /[\\/]/.test(token) ||
    (!token.includes('@') && /[a-z0-9]\.[a-z0-9]/i.test(token) && extractId(token) !== null);
}

/** Read the distinct, complete IDs outside links and other address types. */
export function idsInPastedText(raw: string, knownIds?: KnownIds): PastedIds {
  let inUri = false;
  const parts = raw.split(/\s+/).filter(Boolean).map(token => {
    if (hasSchemelessAddress(token)) {
      inUri = true;
      return null;
    }
    if (hasScheme(token, true)) {
      if (extractId(token) !== null) inUri = true;
      return null;
    }
    return token.includes('@') ? null : token;
  });
  const ids = readTextIds(parts, knownIds);
  return { ids, inUriOnly: ids.length === 0 && inUri };
}
