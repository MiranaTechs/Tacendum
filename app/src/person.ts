/**
 * How a person is named and pictured across the app. There is no directory:
 * a name only exists if that person chose to share it with you, so every
 * surface must degrade gracefully to the account id.
 */

/** Longest id fragment shown when someone hasn't shared a name. */
const SHORT_ID_LENGTH = 8;

/**
 * Characters a peer-chosen name may not paint on screen: C0/C1
 * controls (minus the \t..\r whitespace ones, which the collapse below
 * turns into honest spaces), the bidi embedding/override/isolate marks that
 * can reverse or reorder neighbouring text, and the zero-width space and
 * direction marks that make two identical-looking names distinct strings.
 * U+200D (zero-width joiner) is deliberately ABSENT: stripping it would
 * tear joined emoji apart.
 */
const NOISE_CLASS = [
  [0x0000, 0x0008], // C0 before the whitespace controls
  [0x000e, 0x001f], // C0 after them
  [0x007f, 0x009f], // DEL + C1
  [0x200b, 0x200b], // zero-width space
  [0x200e, 0x200f], // LRM, RLM (U+200D between them stays)
  [0x202a, 0x202e], // bidi embedding/override
  [0x2066, 0x2069], // bidi isolates
]
  .map(([lo, hi]) =>
    lo === hi
      ? String.fromCodePoint(lo!)
      : `${String.fromCodePoint(lo!)}-${String.fromCodePoint(hi!)}`,
  )
  .join('');
// Built from code points rather than written as a literal: every character
// in this class is invisible, and an invisible regex is an unreviewable one.
const NAME_NOISE = new RegExp(`[${NOISE_CLASS}]`, 'g');

/**
 * Display-time hardening for a name someone else chose. Runs where a name
 * meets a screen — and on this device's own typed labels at input — never
 * on an envelope or a stored peer card, so the bytes a peer sent stay
 * faithful in the database (the CLI's sanitizeForTerminal posture, applied
 * to screens).
 */
export function sanitizeDisplayName(raw: string | null | undefined): string {
  return (raw ?? '')
    .replace(NAME_NOISE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Ids are ULIDs — the tail is the part that differs between people. */
export function shortId(userId: string): string {
  return userId.length <= SHORT_ID_LENGTH
    ? userId
    : `…${userId.slice(-SHORT_ID_LENGTH)}`;
}

/**
 * The name to show for a peer: the name I gave them here, else the name they
 * shared, else their short id.
 *
 * My own label outranks their card because this is my list — if I filed
 * someone as "Mum", a card update must not rename her back to "Helen R.".
 */
export function personName(
  peerId: string,
  sharedName?: string | null,
  localName?: string | null,
): string {
  // Sanitize per layer, not once at the end: a name that is ALL marks must
  // fall through to the next layer, exactly as if it were absent.
  return (
    sanitizeDisplayName(localName) ||
    sanitizeDisplayName(sharedName) ||
    shortId(peerId)
  );
}

/**
 * The same precedence as `personName`, for a LABEL a screen reader speaks
 * aloud.
 *
 * `personName`'s fallback is `shortId`, and a screen reader says eight ULID
 * characters as invented words — so the first thing a VoiceOver user heard
 * about a stranger who had never shared a name was gibberish, on the row
 * that introduces them. `spellId` was written for exactly this and had only
 * ever been pointed at the reader's OWN id.
 *
 * LABEL ONLY. The visible text stays `personName`, so the two can never
 * disagree about who this is: it is the same eight characters, said
 * differently. And `personRef` is deliberately untouched — prose already has
 * the right fallback ("them"), and "Ask ID ending 6 9 G 5 F A V to send it
 * again" would be worse than what it does now.
 */
export function spokenPersonName(
  peerId: string,
  sharedName?: string | null,
  localName?: string | null,
): string {
  // Sanitized per layer, exactly as personName does it: a name that is all
  // marks must fall through as if it were absent, here too, or a hostile
  // card could leave a row with no spoken identity at all.
  const name =
    sanitizeDisplayName(localName) || sanitizeDisplayName(sharedName);
  if (name) return name;
  // The tail without the ellipsis: "…" is a visual abbreviation mark, and
  // there is nothing for a voice to do with it.
  return `ID ending ${spellId(peerId.slice(-SHORT_ID_LENGTH))}`;
}

/** Whether the peer has actually shared a name (an id fallback is not one). */
export function hasSharedName(displayName?: string | null): boolean {
  return (displayName ?? '').trim() !== '';
}

/**
 * How to refer to someone INSIDE A SENTENCE. `personName` falls back to an id
 * fragment, which reads as noise in prose ("Ask …KX7A9QZ2 to send it again");
 * here the fallback is the pronoun a person would actually use. Labels keep
 * `personName`, prose uses this.
 */
export function personRef(
  peerId: string,
  sharedName?: string | null,
  localName?: string | null,
): string {
  const name =
    sanitizeDisplayName(localName) || sanitizeDisplayName(sharedName);
  return name ? name : 'them';
}

/**
 * An id spaced out for reading aloud or for VoiceOver: single characters, with
 * a wider gap every four. Screen readers say a 26-character ULID as invented
 * words, which is unusable for the one task ids exist for — passing one to
 * another person exactly.
 */
export function spellId(id: string): string {
  return id
    .replace(/(.{4})/g, '$1 ')
    .trim()
    .split('')
    .join(' ');
}

/**
 * What extends a character without starting a new one: combining marks
 * (accents, vowel signs, variation selectors, the keycap), the skin-tone
 * modifiers and the tag characters of a subdivision flag.
 */
const EXTENDER = /^[\p{M}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]$/u;
/** One half of a flag: a flag is two regional indicators. */
const REGIONAL_INDICATOR = /^[\u{1F1E6}-\u{1F1FF}]$/u;
const ZERO_WIDTH_JOINER = '\u200D';
/** Georgian letters (Mkhedruli): the script capitalises no first letter. */
const GEORGIAN = /^[\u10D0-\u10FF]/;

/**
 * The first character of a word as the eye counts it. Taken by code point,
 * never by UTF-16 unit, so an emoji or a letter outside the basic plane is
 * never cut in half; with the marks that sit on it, a flag's second half,
 * and whatever a zero-width joiner joins to it.
 */
function firstCharacter(word: string): string {
  const points = Array.from(word);
  let character = points[0] ?? '';
  let i = 1;
  if (REGIONAL_INDICATOR.test(character) && REGIONAL_INDICATOR.test(points[i] ?? '')) {
    character += points[i];
    i += 1;
  }
  while (i < points.length) {
    const point = points[i]!;
    if (EXTENDER.test(point)) {
      character += point;
      i += 1;
    } else if (point === ZERO_WIDTH_JOINER && i + 1 < points.length) {
      character += point + points[i + 1];
      i += 2;
    } else {
      break;
    }
  }
  return character;
}

/**
 * A character in capitals where its script has case; a script without case
 * keeps it as it is. A mapping that would make one letter two (ß to SS) is
 * not taken, and Georgian keeps its letters, because the script writes no
 * capital first letter.
 */
function capital(character: string): string {
  if (GEORGIAN.test(character)) return character;
  const upper = character.toUpperCase();
  return firstCharacter(upper) === upper ? upper : character;
}

/**
 * The initials for a name circle: one character for a one-word name
 * ("Maya" → M), the first characters of the first and last words for a
 * longer one ("Maya Ruiz" → MR, "Maya de la Ruiz" → MR). With no usable
 * name it is the empty string, and the circle draws a person icon instead:
 * an ID's characters are not a name.
 *
 * `idTail` asks for the ID instead when there is no usable name: the last
 * two letters or digits of the ID (the random half of a ULID), or `?` when
 * there are none.
 */
export function monogram(
  peerId: string,
  sharedName?: string | null,
  localName?: string | null,
  options: { idTail?: boolean } = {},
): string {
  // Same precedence as personName: the disc and the name below it must never
  // disagree about who this is.
  const name =
    sanitizeDisplayName(localName) || sanitizeDisplayName(sharedName);
  if (name) {
    const words = name.split(' ');
    const first = capital(firstCharacter(words[0]!));
    return words.length > 1
      ? `${first}${capital(firstCharacter(words[words.length - 1]!))}`
      : first;
  }
  if (!options.idTail) return '';
  return (
    peerId
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(-2)
      .toUpperCase() || '?'
  );
}

/**
 * Deterministic tint index for a person without a photo, so the same person
 * always gets the same monogram color (identity you can recognize at a glance
 * without a server ever assigning one).
 *
 * A pure function of the ID's characters: the running value stays below
 * 100,000 and each step below 2^31, so the arithmetic is exact on every
 * engine, and every device and platform gives the same ID the same index.
 */
export function tintIndex(peerId: string, buckets: number): number {
  let hash = 0;
  for (let i = 0; i < peerId.length; i++) {
    hash = (hash * 31 + peerId.charCodeAt(i)) % 100000;
  }
  return hash % buckets;
}
