import {
  monogram,
  personName,
  personRef,
  sanitizeDisplayName,
  shortId,
  spellId,
  spokenPersonName,
  tintIndex,
} from '../src/person';

/**
 * Render hardening for peer-chosen names. A peer's
 * card is free text, and until now every screen painted it verbatim: bidi
 * overrides could reverse neighbouring text, zero-width characters could
 * make two visually identical names distinct strings, and controls could
 * do anything a terminal ever feared. These tests pin the one chokepoint
 * that stops all of that at display time — while leaving every honest name
 * byte-identical, joined emoji included.
 *
 * Every hostile character is BUILT from its code point ON PURPOSE: the
 * point of these characters is being invisible, which makes a literal one
 * in a test file unreviewable.
 */

const cp = (...codes: number[]) => String.fromCodePoint(...codes);

// Bidi embedding/override marks U+202A..U+202E (LRE RLE PDF LRO RLO).
const LRE = cp(0x202a);
const RLE = cp(0x202b);
const PDF = cp(0x202c);
const LRO = cp(0x202d);
const RLO = cp(0x202e);
// Bidi isolates U+2066..U+2069 (LRI RLI FSI PDI).
const LRI = cp(0x2066);
const RLI = cp(0x2067);
const FSI = cp(0x2068);
const PDI = cp(0x2069);
// Zero-width space and direction marks; the joiner that must SURVIVE.
const ZWSP = cp(0x200b);
const LRM = cp(0x200e);
const RLM = cp(0x200f);
const ZWJ = cp(0x200d);

const PEER = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

describe('sanitizeDisplayName', () => {
  it('strips bidi embedding and override marks (U+202A–U+202E)', () => {
    // The classic RLO spoof: everything after U+202E renders reversed, so a
    // name can display as something it never was.
    expect(sanitizeDisplayName(`evil${RLO}gpj.txt`)).toBe('evilgpj.txt');
    expect(sanitizeDisplayName(`${LRE}a${RLE}b${PDF}c${LRO}d${RLO}e`)).toBe(
      'abcde',
    );
  });

  it('strips bidi isolate marks (U+2066–U+2069)', () => {
    expect(sanitizeDisplayName(`${LRI}a${RLI}b${FSI}c${PDI}d`)).toBe('abcd');
  });

  it('strips zero-width space and direction marks (U+200B/U+200E/U+200F)', () => {
    // A zero-width-prefixed "Admin" renders exactly like "Admin" while
    // comparing unequal — the impersonation primitive.
    expect(sanitizeDisplayName(`${ZWSP}Ad${LRM}min${RLM}`)).toBe('Admin');
  });

  it('keeps U+200D so joined emoji stay joined', () => {
    // Woman-technologist and the joined family: tear the ZWJ out and they
    // fall apart into their component heads.
    const family = cp(0x1f468) + ZWJ + cp(0x1f469) + ZWJ + cp(0x1f467);
    expect(sanitizeDisplayName(family)).toBe(family);
    const technologist = `${cp(0x1f9d1)}${ZWJ}${cp(0x1f4bb)} Sam`;
    expect(sanitizeDisplayName(technologist)).toBe(technologist);
  });

  it('strips C0 and C1 controls', () => {
    // NUL, BEL, ESC from C0; DEL; NEL and APC from C1.
    const dirty =
      `a${cp(0x00)}b${cp(0x07)}c${cp(0x1b)}` +
      `d${cp(0x7f)}e${cp(0x85)}f${cp(0x9f)}g`;
    expect(sanitizeDisplayName(dirty)).toBe('abcdefg');
  });

  it('collapses whitespace runs and trims', () => {
    expect(sanitizeDisplayName('  Maya \t\n  Ruiz  ')).toBe('Maya Ruiz');
  });

  it('turns an embedded newline into a space, not a deletion', () => {
    // A pasted two-line name should read as two words, never fuse into one.
    expect(sanitizeDisplayName('Maya\nRuiz')).toBe('Maya Ruiz');
  });

  it('leaves plain names byte-identical', () => {
    for (const name of [
      'Maya Ruiz',
      "O'Brien-Smith",
      'Ægir Ñandú 王小明',
      `mum ${cp(0x2764)}${cp(0xfe0f)}`, // red heart — the variation selector survives
    ]) {
      expect(sanitizeDisplayName(name)).toBe(name);
    }
  });

  it('answers the empty string for nullish or mark-only input', () => {
    expect(sanitizeDisplayName(null)).toBe('');
    expect(sanitizeDisplayName(undefined)).toBe('');
    expect(sanitizeDisplayName(`${RLO}${ZWSP} ${cp(0x07)}`)).toBe('');
  });
});

describe('the render chokepoints', () => {
  it('personName renders the sanitized form of whichever layer wins', () => {
    expect(personName(PEER, `Helen${RLO} R.`, null)).toBe('Helen R.');
    expect(personName(PEER, 'Helen R.', `${ZWSP}Mum`)).toBe('Mum');
  });

  it('a name that is nothing but marks falls through, layer by layer', () => {
    // Sanitized-empty must behave exactly like absent: an all-invisible
    // localName cannot suppress the shared card, and an all-invisible card
    // cannot suppress the id fallback (a blank row where a person should be).
    expect(personName(PEER, 'Helen R.', `${RLO}${ZWSP}`)).toBe('Helen R.');
    expect(personName(PEER, `${RLM}${RLM}`, RLO)).toBe(shortId(PEER));
  });

  it('personRef falls back to the pronoun when the name sanitizes away', () => {
    expect(personRef(PEER, `${ZWSP}${ZWSP}`, null)).toBe('them');
    expect(personRef(PEER, `Helen${LRI} R.${PDI}`, null)).toBe('Helen R.');
  });

  it('monogram cannot be led by an invisible character', () => {
    // Initials must come from what the eye sees: a zero-width prefix is not
    // a first word, and a mark-only name is no name at all.
    expect(monogram(PEER, `${ZWSP}Maya ${RLO}Ruiz`, null)).toBe('MR');
    expect(monogram(PEER, `${RLO}${ZWSP}`, null)).toBe(
      monogram(PEER, null, null),
    );
  });

  it('plain layers render byte-identical through every chokepoint', () => {
    expect(personName(PEER, 'Helen R.', 'Mum')).toBe('Mum');
    expect(personRef(PEER, 'Helen R.', null)).toBe('Helen R.');
    expect(monogram(PEER, 'Maya Ruiz', null)).toBe('MR');
  });
});

/**
 * What VoiceOver says about a person who has never shared a
 * name. `personName` falls back to `shortId`, and that fallback reaches the
 * chat-list row's accessible name, so the FIRST thing a screen-reader user
 * heard about a stranger was eight ULID characters said as invented words.
 * `spellId` has existed for exactly this since the id screens shipped; it
 * had simply never been pointed at a peer.
 *
 * The rule the tests below hold to: this is a LABEL helper, so the visible
 * text is never touched, and the two must never disagree about WHO this is —
 * it is the same eight characters, said differently.
 */
describe('spokenPersonName — the label a screen reader gets', () => {
  it('is the name, unchanged, whenever there is one', () => {
    expect(spokenPersonName(PEER, 'Helen R.', null)).toBe('Helen R.');
    expect(spokenPersonName(PEER, 'Helen R.', 'Mum')).toBe('Mum');
  });

  it('spells the id tail when nobody has shared a name', () => {
    const tail = PEER.slice(-8);
    expect(spokenPersonName(PEER, null, null)).toBe(`ID ending ${spellId(tail)}`);
    // The falsifier: the SPOKEN form must not be the visible one. A helper
    // that just re-exported personName passes every line above.
    expect(spokenPersonName(PEER, null, null)).not.toBe(shortId(PEER));
    expect(spokenPersonName(PEER, null, null)).not.toContain('…');
  });

  it('says the same eight characters the row shows, in the same order', () => {
    // Two channels, one fact. Strip the spacing back out of the spoken form
    // and what is left must be exactly the tail under the visible ellipsis.
    const spoken = spokenPersonName(PEER, null, null).replace(/^ID ending /, '');
    expect(spoken.replace(/\s+/g, '')).toBe(shortId(PEER).replace('…', ''));
  });

  it('falls through layer by layer, exactly as personName does', () => {
    // A name that is nothing but marks is not a name, at either layer — and
    // the fallback it reaches is the spelled id, not a blank label.
    expect(spokenPersonName(PEER, 'Helen R.', `${RLO}${ZWSP}`)).toBe('Helen R.');
    expect(spokenPersonName(PEER, `${RLM}${RLM}`, RLO)).toBe(
      `ID ending ${spellId(PEER.slice(-8))}`,
    );
    expect(spokenPersonName(PEER, `Helen${RLO} R.`, null)).toBe('Helen R.');
  });

  it('leaves personRef alone: prose keeps the pronoun', () => {
    // The two rules are deliberately different. "Ask ID ending 6 9 G 5 F A V
    // to send it again" is worse than "Ask them to send it again".
    expect(personRef(PEER, null, null)).toBe('them');
    expect(personName(PEER, null, null)).toBe(shortId(PEER));
  });
});

/**
 * The defect: the chokepoints were in place, but the peer
 * profile's hero read the card straight off the row — `(displayName ??
 * '').trim()` — and painted it raw, as did the photo viewer's sender slot
 * and the thread's Quiet Room. The idiom is the bypass; this pins its
 * absence from every screen, ui piece, and the call module (the system call
 * UI paints a room name), so a future reader that wants a name goes through
 * `sanitizeDisplayName` or the readers built on it.
 */
describe('the raw-read idiom is gone from the render surfaces', () => {
  // The app's tsconfig types only `jest`; node's modules are present at
  // runtime (the android.copy.divergences idiom).
  const { readFileSync, readdirSync } = require('fs') as {
    readFileSync: (path: string, encoding: string) => string;
    readdirSync: (path: string) => string[];
  };
  const { join } = require('path') as { join: (...parts: string[]) => string };
  const SRC = join(__dirname, '..', 'src');
  const ROOTS = ['screens', 'ui', 'call'];
  /** A card, a label, or an anchor name trimmed straight off the row. */
  const RAW_READ = /(displayName|localName|\bname)(\?\.trim\(\)| \?\? ''\)\.trim\(\))/;

  it('no screen, ui piece, or call module trims a card or anchor name straight off the row', () => {
    const hits: string[] = [];
    for (const root of ROOTS) {
      const dir = join(SRC, root);
      for (const file of readdirSync(dir).filter(f => /\.tsx?$/.test(f))) {
        readFileSync(join(dir, file), 'utf8')
          .split('\n')
          .forEach((line, i) => {
            if (RAW_READ.test(line)) hits.push(`${root}/${file}:${i + 1}: ${line.trim()}`);
          });
      }
    }
    expect(hits).toEqual([]);
  });
});

/**
 * The index that picks a name circle's colour. The colour must belong to the
 * person: the same on every screen, on every device and platform, and in
 * either workspace, so the index depends on the ID's characters and nothing
 * else, and nothing about it is stored.
 */
describe('tintIndex: one colour per ID', () => {
  /** Six IDs that differ only in the last character, one per index. */
  const BY_INDEX: [string, number][] = [
    ['01HQAAAA00000000000000000A', 1],
    ['01HQAAAA00000000000000000B', 2],
    ['01HQAAAA00000000000000000C', 3],
    ['01HQAAAA00000000000000000D', 4],
    ['01HQAAAA00000000000000000E', 5],
    ['01HQAAAA00000000000000000F', 0],
  ];

  it('gives fixed IDs fixed indexes', () => {
    expect(tintIndex(PEER, 6)).toBe(1);
    expect(tintIndex('01HQAAAA000000000000000QZX', 6)).toBe(5);
    expect(tintIndex('01HQRRRR00000000000000000K', 6)).toBe(5);
    expect(tintIndex('', 6)).toBe(0);
    for (const [id, index] of BY_INDEX) expect(tintIndex(id, 6)).toBe(index);
  });

  it('reaches all six indexes', () => {
    const reached = new Set(BY_INDEX.map(([id]) => tintIndex(id, 6)));
    expect([...reached].sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('gives an ID the same index whatever name is passed around it', () => {
    const before = tintIndex(PEER, 6);
    for (const name of ['Maya Ruiz', 'Mum', `${ZWSP}Helen`, '', null]) {
      personName(PEER, name, null);
      monogram(PEER, name, 'Mum');
      expect(tintIndex(PEER, 6)).toBe(before);
    }
  });

  it('is exact integer arithmetic, so every engine gives the same answer', () => {
    // The same walk in arbitrary-precision integers: if a step ever lost
    // precision in a double, an engine could round it differently.
    const exact = (id: string, buckets: number): number => {
      let hash = 0n;
      for (let i = 0; i < id.length; i++) {
        hash = (hash * 31n + BigInt(id.charCodeAt(i))) % 100000n;
      }
      return Number(hash % BigInt(buckets));
    };
    const ids = [
      PEER,
      ...BY_INDEX.map(([id]) => id),
      'ZZZZZZZZZZZZZZZZZZZZZZZZZZ',
      cp(0xffff).repeat(64),
      `${cp(0x1f469)}${ZWJ}${cp(0x1f469)}`,
    ];
    for (const id of ids) expect(tintIndex(id, 6)).toBe(exact(id, 6));
  });
});

/**
 * The letters of a name circle. One character for a one-word name, the
 * first characters of the first and last words for a longer one, taken as
 * the eye counts characters rather than as UTF-16 units, in capitals only
 * where the script has case. No usable name gives no letters: the circle
 * draws a person icon, never characters of the ID.
 */
describe('monogram: the initials a name circle draws', () => {
  const COMBINING_ACUTE = cp(0x301);

  it('takes one letter from a one-word name and two from a longer one', () => {
    expect(monogram(PEER, 'Maya', null)).toBe('M');
    expect(monogram(PEER, 'Maya Ruiz', null)).toBe('MR');
    // Three words and more: the first and the last.
    expect(monogram(PEER, 'Maya de Ruiz', null)).toBe('MR');
    expect(monogram(PEER, 'Ana María López Ortega', null)).toBe('AO');
  });

  it('ignores extra spaces and capitalises a name typed in lower case', () => {
    expect(monogram(PEER, '   maya    ruiz  ', null)).toBe('MR');
    expect(monogram(PEER, `maya\t\nruiz`, null)).toBe('MR');
    expect(monogram(PEER, '  maya  ', null)).toBe('M');
  });

  it('puts a private nickname before the shared name', () => {
    expect(monogram(PEER, 'Helen Ruiz', 'Mum')).toBe('M');
    expect(monogram(PEER, 'Helen Ruiz', `${ZWSP}${RLO}`)).toBe('HR');
  });

  it('keeps a base letter with its combining marks', () => {
    // Decomposed: E followed by a combining acute is one letter, not two.
    expect(monogram(PEER, `e${COMBINING_ACUTE}mile zola`, null)).toBe(
      `E${COMBINING_ACUTE}Z`,
    );
    expect(monogram(PEER, 'élodie', null)).toBe('É');
    // An Arabic letter keeps its vowel mark.
    expect(monogram(PEER, `م${cp(0x64f)}حمد`, null)).toBe(`م${cp(0x64f)}`);
  });

  it('draws Ethiopic, Arabic and Chinese names as they are written', () => {
    expect(monogram(PEER, 'ሰላም ተስፋዬ', null)).toBe('ሰተ');
    expect(monogram(PEER, 'ሰላም', null)).toBe('ሰ');
    expect(monogram(PEER, 'محمد علي', null)).toBe('مع');
    expect(monogram(PEER, '王小明', null)).toBe('王');
    expect(monogram(PEER, '王 小明', null)).toBe('王小');
  });

  it('never cuts a character outside the basic plane in half', () => {
    // 𠮷 (U+20BB7) is two UTF-16 units; half of it is not a character.
    const yoshi = monogram(PEER, '𠮷野家', null);
    expect(yoshi).toBe(cp(0x20bb7));
    expect(yoshi.codePointAt(0)).toBe(0x20bb7);
    // Adlam has case outside the basic plane: small 𞤢 becomes capital 𞤀.
    expect(monogram(PEER, `${cp(0x1e922)}${cp(0x1e923)}${cp(0x1e924)}`, null)).toBe(cp(0x1e900));
  });

  it('keeps an emoji at the start of a name whole', () => {
    expect(monogram(PEER, `${cp(0x1f642)} Sam`, null)).toBe(`${cp(0x1f642)}S`);
    expect(monogram(PEER, cp(0x1f642), null)).toBe(cp(0x1f642));
    // A skin tone, a joined family, a flag and a keycap stay one character.
    const thumb = `${cp(0x1f44d)}${cp(0x1f3fd)}`;
    expect(monogram(PEER, `${thumb} bo`, null)).toBe(`${thumb}B`);
    const family = cp(0x1f469) + ZWJ + cp(0x1f469) + ZWJ + cp(0x1f467);
    expect(monogram(PEER, `${family} Home`, null)).toBe(`${family}H`);
    const ethiopia = `${cp(0x1f1ea)}${cp(0x1f1f9)}`;
    expect(monogram(PEER, `${ethiopia} Abebe`, null)).toBe(`${ethiopia}A`);
    const keycap = `1${cp(0xfe0f)}${cp(0x20e3)}`;
    expect(monogram(PEER, `${keycap} club`, null)).toBe(`${keycap}C`);
  });

  it('uses capitals only where the script has them, and never makes one letter two', () => {
    // No case: unchanged.
    expect(monogram(PEER, 'محمد', null)).toBe('م');
    // Georgian writes no capital first letter: it keeps its letters.
    expect(monogram(PEER, 'ნინო ბერიძე', null)).toBe('ნბ');
    // ß in capitals is SS, two letters: it stays ß.
    expect(monogram(PEER, 'ßeta', null)).toBe('ß');
    expect(monogram(PEER, 'ελένη', null)).toBe('Ε');
  });

  it('gives no letters when there is no usable name, so the circle draws a person icon', () => {
    expect(monogram(PEER, null, null)).toBe('');
    expect(monogram(PEER, '', '')).toBe('');
    expect(monogram(PEER, `${RLO}${ZWSP} `, `${LRM}`)).toBe('');
    // Nothing from the ID stands in for a name.
    expect(monogram(PEER, null, null)).not.toContain(PEER.slice(-2));
  });

  it('keeps the ID-tail fallback for a caller that asks for it', () => {
    expect(monogram(PEER, null, null, { idTail: true })).toBe('AV');
    expect(monogram(PEER, `${ZWSP}`, null, { idTail: true })).toBe('AV');
    expect(monogram('', null, null, { idTail: true })).toBe('?');
    // A name still wins over the ID.
    expect(monogram(PEER, 'Maya', null, { idTail: true })).toBe('M');
  });
});
