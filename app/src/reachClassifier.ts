import { EmailIdentifier, normalizeEmailIdentifier } from '@tacendum/shared';
import {
  extractId,
  fold,
  hasScheme,
  hasSchemelessAddress,
  idAttempt,
  idProblem,
  idsInPastedText,
  readTextIds,
  type IdProblem,
} from './peerId';

/**
 * What the New chat field was given: an ID, a handle, an email, or none
 * of those yet. The classifier does not look anything up.
 *
 * Links are refused before their contents can be read as an address. An
 * @ inside the entry makes it an email, and a leading @ makes it a handle.
 * Otherwise a complete ID takes priority. Digit-led attempts keep a count,
 * and a letter-led word can still be a handle.
 *
 * A sentence's punctuation after an ADDRESS ("alice@example.com.") is not
 * part of it, exactly as the paste reader below has always read it. It is
 * never stripped from a handle: that class is refused, never repaired.
 */

/** Who "you" are on this device, for the "That's you" check. */
export interface SelfKeys {
  /** profile.userId, canonical. */
  userId: string;
  /** VERIFIED emails only, already normalized. A pending one may be a typo
   * of somebody else's address. */
  emails: readonly string[];
  /** The claimed handle, normalized; null when there is none or the class
   * is dark. */
  handle: string | null;
}

export type Reach =
  | { kind: 'empty' }
  | { kind: 'id'; id: string | null; count: number; problem: IdProblem | null; self: boolean }
  | { kind: 'handle'; label: string; normalized: string | null; self: boolean }
  | { kind: 'email'; label: string; valid: boolean; self: boolean }
  | { kind: 'unknown' };

export interface ClassifyOptions {
  /** The handle validator, or null while that class is dark: then nothing is
   * ever classified as a handle. */
  handleShape: ((raw: string) => string | null) | null;
  knownIds?: ReadonlySet<string>;
}

/** The grouping people add when they pass an ID on. */
const GROUPING = /[\s\-_.,:;/|()[\]]/g;
const LEADING_GROUPING = /^[\s\-_.,:;/|()[\]]+/;
const MAILTO = /^mailto:/i;
/** A handle as typed, or nearly one: a letter, then letters, digits and
 * underscores — plus the hyphens and dots people put in names and the
 * punctuation a sentence leaves at the end ("alice-smith", "alice.smith",
 * "alice,"). The injected validator decides what can be found; the rest is
 * named as the class with nothing to find, so the rule shows. */
const HANDLE_LIKE = /^[A-Za-z][A-Za-z0-9_.-]*[.,;:!?]*$/;
/** What a sentence leaves after an address. */
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;
/** Characters as counted against 26: folded, grouping removed, nothing else
 * dropped, so a stray character is counted rather than hidden. */
function compactLength(text: string): number {
  return fold(text).replace(GROUPING, '').length;
}

function emailValid(label: string): boolean {
  return EmailIdentifier.safeParse(normalizeEmailIdentifier(label)).success;
}

function isLink(text: string): boolean {
  if (text.split(/\s+/).some(token =>
    hasSchemelessAddress(token) || (hasScheme(token, false) && extractId(token) !== null),
  )) return true;
  return !/\s/.test(text) && hasScheme(text, false);
}

function handleReach(
  label: string,
  handleShape: (raw: string) => string | null,
  mine: SelfKeys,
): Reach {
  const normalized = label === '' ? null : handleShape(label);
  return {
    kind: 'handle',
    label,
    normalized,
    self: normalized !== null && normalized === mine.handle,
  };
}

export function classifyReach(raw: string, mine: SelfKeys, opts: ClassifyOptions): Reach {
  const text = raw.trim();
  if (text === '') return { kind: 'empty' };

  // 1. A link, anywhere in the entry. "ID: <id>" (a label, then a space) is
  // not a link; "ID:<id>" with no space is, like any scheme glued to an ID.
  if (isLink(text)) return { kind: 'unknown' };

  // 2. An email: an @ that is not the first character. A sentence's
  // punctuation after the address is not part of it.
  if (text.indexOf('@') > 0) {
    const label = text.replace(MAILTO, '').replace(TRAILING_PUNCTUATION, '');
    const valid = emailValid(label);
    return {
      kind: 'email',
      label,
      valid,
      self: valid && mine.emails.includes(normalizeEmailIdentifier(label)),
    };
  }

  // 3. A leading @ is a handle, when that class is live.
  if (text.startsWith('@')) {
    if (opts.handleShape === null) return { kind: 'unknown' };
    return handleReach(text.slice(1).trim(), opts.handleShape, mine);
  }

  // 4. A complete ID, or a digit-led attempt with its running count.
  const ids = readTextIds(text.split(/\s+/), opts.knownIds);
  if (ids.length === 1) {
    const id = ids[0]!;
    return { kind: 'id', id, count: 26, problem: null, self: id === mine.userId };
  }
  const attempt = idAttempt(text);
  if (ids.length > 1 || /[0-9]/.test(attempt.replace(LEADING_GROUPING, '').charAt(0))) {
    return {
      kind: 'id',
      id: null,
      count: compactLength(attempt),
      problem: idProblem(attempt),
      self: false,
    };
  }

  // 5. A letter-led word is a handle, when that class is live — a hyphen, a
  // dot or trailing punctuation included, as the class with nothing to find.
  if (opts.handleShape !== null && HANDLE_LIKE.test(text)) {
    return handleReach(text, opts.handleShape, mine);
  }

  return { kind: 'unknown' };
}

/* ── the gated paste reader ──────────────────────────────────────────── */

export interface SmartPaste {
  /** Every distinct ID read, in order of first appearance (your own ID
   * already dropped when exactly one other is beside it). */
  ids: string[];
  /** Nothing usable, but a link carried an ID-sized run: refuse as a link. */
  inUriOnly: boolean;
  /** No ID, but exactly one email (or, with handles live, one @handle)
   * token: what to put in the field instead of the whole paste. */
  fill: string | null;
}

const EMAIL_TOKEN = /^[^\s@:/]+@[^\s@:/]+$/;
const HANDLE_TOKEN = /^@[A-Za-z][A-Za-z0-9_]*$/;

/**
 * A paste can fill one ID, or one email or @handle when no ID was found.
 * Your own ID beside exactly one other fills the other. The caller
 * supplies the field's text without reading the clipboard.
 */
export function smartPastedIds(
  raw: string,
  selfId: string | null,
  handleShape: ((raw: string) => string | null) | null,
  knownIds?: ReadonlySet<string>,
): SmartPaste {
  const parsed = idsInPastedText(raw, knownIds);
  const ids = parsed.ids.length > 1 ? parsed.ids.filter(id => id !== selfId) : parsed.ids;
  const inUri = parsed.inUriOnly;
  const tokens = raw.split(/\s+/).filter(Boolean);

  let fill: string | null = null;
  if (ids.length === 0 && !inUri) {
    const candidates: string[] = [];
    for (const token of tokens) {
      const email = token
        .replace(MAILTO, '')
        .replace(/^[<(["']+/, '')
        .replace(/[>)\]"'.,;:!?]+$/, '');
      if (EMAIL_TOKEN.test(email) && emailValid(email)) {
        candidates.push(email);
        continue;
      }
      const handle = token.replace(/^[(["']+/, '').replace(/[)\]"'.,;:!?]+$/, '');
      if (handleShape !== null && HANDLE_TOKEN.test(handle) && handleShape(handle.slice(1)) !== null) {
        candidates.push(handle);
      }
    }
    const distinct = Array.from(new Set(candidates));
    if (distinct.length === 1 && distinct[0] !== raw.trim()) fill = distinct[0]!;
  }

  return { ids, inUriOnly: ids.length === 0 && inUri, fill };
}

/* ── small helpers the screen shares ─────────────────────────────────── */

/**
 * What one change inserted: the new text between the longest shared prefix
 * and the longest shared suffix that does not overlap it. A change is a
 * paste when this is longer than one character, so select-all and paste over
 * a longer grouped value still reads as a paste, and a keystroke never does.
 */
export function insertedRun(prev: string, next: string): string {
  let start = 0;
  const limit = Math.min(prev.length, next.length);
  while (start < limit && prev.charAt(start) === next.charAt(start)) start += 1;
  let endPrev = prev.length;
  let endNext = next.length;
  while (endPrev > start && endNext > start && prev.charAt(endPrev - 1) === next.charAt(endNext - 1)) {
    endPrev -= 1;
    endNext -= 1;
  }
  return next.slice(start, endNext);
}

/** An ID in fours, the way one person reads it to another. */
export function groupId(id: string): string {
  return id.match(/.{1,4}/g)?.join(' ') ?? id;
}

/** The same groups on two lines, four then three — the layout of the other
 * person's My ID, so the two can be compared line for line at any width. */
export function groupIdLines(id: string): string {
  const groups = id.match(/.{1,4}/g) ?? [id];
  if (groups.length <= 4) return groups.join(' ');
  return `${groups.slice(0, 4).join(' ')}\n${groups.slice(4).join(' ')}`;
}
