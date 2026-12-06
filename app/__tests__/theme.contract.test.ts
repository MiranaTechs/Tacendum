/**
 * The contrast contract for each colour table. Each token has a role so a
 * new colour cannot escape the floors for text, marks and control edges.
 * The type and shape tests below pin the scale shared by the colour themes.
 */

import React from 'react';
import { StyleSheet, View } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { themeTokens, type Theme } from '../src/theme';
import { ScreenHeader } from '../src/ui/primitives';

// ---------------------------------------------------------------- the maths

/** One sRGB channel, linearised. */
function channel(byte: number): number {
  const s = byte / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/**
 * WCAG relative luminance of an opaque #rrggbb.
 *
 * Sliced rather than shifted: the app's lint config warns on bitwise
 * operators, and this file is not worth a new warning.
 */
function luminance(hex: string): number {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) {
    throw new Error(`not an opaque hex colour: ${hex}`);
  }
  return (
    0.2126 * channel(parseInt(hex.slice(1, 3), 16)) +
    0.7152 * channel(parseInt(hex.slice(3, 5), 16)) +
    0.0722 * channel(parseInt(hex.slice(5, 7), 16))
  );
}

/** WCAG contrast ratio, 1:1 to 21:1. Order does not matter. */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

/** The predicate the assertions below run on, so the falsifier tests it too. */
function holds(a: string, b: string, floor: number): boolean {
  return contrast(a, b) >= floor;
}

/**
 * An rgba() token laid over an opaque ground, the way the screen draws it:
 * each channel is alpha x token + (1 - alpha) x ground, rounded to a byte.
 * Only the no-space form theme.ts writes is accepted, so a token in any
 * other shape throws here instead of passing unmeasured.
 */
function composite(rgba: string, ground: string): string {
  const m = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(rgba);
  if (!m) {
    throw new Error(`not a no-space rgba() colour: ${rgba}`);
  }
  if (!/^#[0-9a-f]{6}$/i.test(ground)) {
    throw new Error(`not an opaque hex ground: ${ground}`);
  }
  const alpha = Number(m[4]);
  const under = [1, 3, 5].map(i => parseInt(ground.slice(i, i + 2), 16));
  const bytes = [m[1], m[2], m[3]].map((byte, i) =>
    Math.round(Number(byte) * alpha + under[i] * (1 - alpha)),
  );
  return `#${bytes
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')}`.toUpperCase();
}

/**
 * True when a colour has no hue: R = G = B, for an opaque #rrggbb or an
 * rgba() (a gray laid over a gray stays gray). Anything this cannot parse is
 * not neutral, so a colour in a new shape fails loudly rather than slipping
 * through.
 */
function isNeutral(value: string): boolean {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
  const rgba =
    /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*[\d.]+\s*\)$/.exec(value);
  let rgb: number[] | null = null;
  if (hex) rgb = hex.slice(1, 4).map(part => parseInt(part, 16));
  else if (rgba) rgb = rgba.slice(1, 4).map(part => parseInt(part, 10));
  return rgb !== null && rgb[0] === rgb[1] && rgb[1] === rgb[2];
}

/** True when a translucent colour uses the RGB channels of the accent. */
function isAccentTint(value: string, accent: string): boolean {
  const rgba =
    /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/.exec(value);
  if (rgba) {
    return Number(rgba[4]) < 1 && [1, 3, 5].every(
      (offset, i) => Number(rgba[i + 1]) === parseInt(accent.slice(offset, offset + 2), 16),
    );
  }
  const hex8 = /^#[0-9a-f]{8}$/i.test(value);
  return hex8 && value.slice(0, 7).toUpperCase() === accent.toUpperCase()
    && value.slice(7).toLowerCase() !== 'ff';
}

// ------------------------------------------------------------- the token sets

type ColorName = keyof Theme['color'];

/** Text and glyphs. Every one of these must reach 4.5:1 on every surface. */
const INKS: ColorName[] = [
  'inkStrong',
  'inkBody',
  'inkMuted',
  'pine',
  'pinePressed',
  'danger',
  'warningInk',
];

/**
 * The grounds anything can be drawn on: the four paper steps, the ground of
 * the tab bar and the composer's tray, the ground behind a grouped list, and
 * the ground behind a conversation's messages.
 */
const SURFACES: ColorName[] = [
  'paperGround',
  'paperLayer',
  'paperInset',
  'paperSheet',
  'barGround',
  'groupedGround',
  'chatBackground',
];

/** Inks that live on one fill only, asserted against that fill and no other. */
const FIXED: [ColorName, ColorName][] = [
  ['onPine', 'pine'],
  ['onPine', 'danger'],
  ['onBubbleOut', 'bubbleOut'],
  ['bubbleOutText', 'bubbleOut'],
  ['bubbleOutText', 'bubbleOutPressed'],
  ['bubbleOutMeta', 'bubbleOut'],
  ['bubbleOutMeta', 'bubbleOutPressed'],
  ['bubbleInText', 'bubbleIn'],
  ['bubbleInMeta', 'bubbleIn'],
  ['inkStrong', 'bubbleIn'],
  ['inkBody', 'bubbleIn'],
  ['inkMuted', 'bubbleIn'],
  ['pine', 'bubbleIn'],
  ['mediaInk', 'mediaBlack'],
  ['mediaInkMuted', 'mediaBlack'],
  ['dangerOnMedia', 'mediaBlack'],
  ['onPine', 'pinePressed'],
  ['onBubbleOut', 'bubbleOutPressed'],
  ['onBubbleOutMuted', 'bubbleOut'],
  ['onBubbleOutMuted', 'bubbleOutPressed'],
  ['mediaInk', 'mediaAccent'],
  ['mediaInk', 'mediaDanger'],
  // The name circles: each pair's letters and icon on its own ground.
  ['circle1Ink', 'circle1Fill'],
  ['circle2Ink', 'circle2Fill'],
  ['circle3Ink', 'circle3Fill'],
  ['circle4Ink', 'circle4Fill'],
  ['circle5Ink', 'circle5Fill'],
  ['circle6Ink', 'circle6Fill'],
  // An unselected tab's icon and label, on the tab bar.
  ['tabInactive', 'barGround'],
];

/**
 * Marks that live on one fill only, at the 3:1 graphical-object floor: the
 * sent and delivered tick inside an outgoing bubble, and the delivered tick
 * off the bubble (jumbo emoji, photo rows). Also the read tick inside an
 * outgoing bubble, at rest and pressed, and the glyphs on their tiles.
 */
const FIXED_MARKS: [ColorName, ColorName][] = [
  ['onBubbleOutTick', 'bubbleOut'],
  ['tickMuted', 'paperGround'],
  ['bubbleOutReadTick', 'bubbleOut'],
  ['bubbleOutReadTick', 'bubbleOutPressed'],
  ['onAccentTint', 'accentTint'],
  ['onSettingsTileNeutral', 'settingsTileNeutral'],
];

/** Non-text status marks. Warning text uses warningInk instead. */
const MARKS: ColorName[] = ['warningMark'];

/**
 * Colours outside the ink-on-surface matrix:
 *
 *   lineSoft, lineStrong, pineLine, mediaLine, bubbleOutLine,
 *   bubbleOutLinePressed, barLine — decorative edges, with no floor.
 *   lineField             — an outline that identifies a control (FIELD).
 *   lineInput             — a resting outline. Fill and placeholder identify
 *                           the input, and the focused outline has a floor (INPUT).
 *   pineWash, pineWashFaint, dangerWash — the highlight under text (WASHED).
 *   bubbleOutPressed      — carries its own labels and marks (FIXED).
 *   mediaHud              — translucent video backing, measured over white.
 *   mediaWash             — translucent over mediaBlack, where its ink is measured.
 */
const EXCLUDED: ColorName[] = [
  'lineSoft',
  'barLine',
  'lineStrong',
  'pineLine',
  'pineWash',
  'pineWashFaint',
  'dangerWash',
  'mediaLine',
  'mediaHud',
  'bubbleOutLine',
  'bubbleOutLinePressed',
  'bubbleOutPressed',
  'lineField',
  'lineInput',
  'mediaWash',
];

/** The shared highlight for press and selection. */
const WASHES: ColorName[] = ['pineWash', 'pineWashFaint', 'dangerWash'];

/**
 * What a highlight lies on at rest. paperInset, the pressed fill, is a
 * transient ground under a highlight and is not asserted.
 */
const WASH_GROUNDS: ColorName[] = ['paperGround', 'paperLayer', 'paperSheet'];

/** The inks drawn on a highlight: a pressed row, the selected row, @you. */
const WASHED_INKS: ColorName[] = [
  'inkStrong',
  'inkBody',
  'inkMuted',
  'pine',
  'danger',
  'warningInk',
];

/** Neutral media colours do not take on the theme's accent. */
const NEUTRALS: ColorName[] = [
  'mediaBlack',
  'mediaInk',
  'mediaInkMuted',
  'mediaLine',
  'mediaHud',
  'mediaWash',
];

const TABLES = [
  { look: 'blue', mode: 'light', t: themeTokens('light') },
  { look: 'blue', mode: 'dark', t: themeTokens('dark') },
  { look: 'green', mode: 'light', t: themeTokens('light', 'green') },
  { look: 'green', mode: 'dark', t: themeTokens('dark', 'green') },
] as const;

describe.each(TABLES)('the $look $mode palette', ({ t }) => {
  test('every ink reaches 4.5:1 on every surface', () => {
    const failures: string[] = [];
    for (const ink of INKS) {
      for (const surface of SURFACES) {
        if (!holds(t.color[ink], t.color[surface], 4.5)) {
          failures.push(
            `${ink} on ${surface} = ${contrast(
              t.color[ink],
              t.color[surface],
            ).toFixed(2)}:1`,
          );
        }
      }
    }
    expect(failures).toEqual([]);
  });

  test('every ink with one home reaches 4.5:1 there', () => {
    const failures: string[] = [];
    for (const [ink, fill] of FIXED) {
      if (!holds(t.color[ink], t.color[fill], 4.5)) {
        failures.push(
          `${ink} on ${fill} = ${contrast(
            t.color[ink],
            t.color[fill],
          ).toFixed(2)}:1`,
        );
      }
    }
    expect(failures).toEqual([]);
  });

  describe('every mark with one home reaches 3:1 there', () => {
    test.each(FIXED_MARKS)('%s on %s', (mark, fill) => {
      expect(contrast(t.color[mark], t.color[fill])).toBeGreaterThanOrEqual(3);
    });
  });

  test('call text and photo timestamps stay readable over entirely white media', () => {
    // composite() accepts only the no-space rgba() form, so a reshaped
    // mediaHud throws here instead of passing unmeasured.
    const hud = composite(t.color.mediaHud, '#FFFFFF');
    expect(contrast(t.color.mediaInk, hud)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t.color.mediaInkMuted, hud)).toBeGreaterThanOrEqual(4.5);
  });

  test('every non-text mark reaches 3:1 on every surface', () => {
    const failures: string[] = [];
    for (const mark of MARKS) {
      for (const surface of SURFACES) {
        if (!holds(t.color[mark], t.color[surface], 3)) {
          failures.push(
            `${mark} on ${surface} = ${contrast(
              t.color[mark],
              t.color[surface],
            ).toFixed(2)}:1`,
          );
        }
      }
    }
    expect(failures).toEqual([]);
  });

  describe('WASHED: text on the highlight', () => {
    test('every washed ink reaches 4.5:1 on each wash, over each resting ground', () => {
      const failures: string[] = [];
      for (const wash of WASHES) {
        for (const ground of WASH_GROUNDS) {
          const under = composite(t.color[wash], t.color[ground]);
          for (const ink of WASHED_INKS) {
            if (!holds(t.color[ink], under, 4.5)) {
              failures.push(
                `${ink} on ${wash} over ${ground} (${under}) = ${contrast(
                  t.color[ink],
                  under,
                ).toFixed(2)}:1`,
              );
            }
          }
        }
      }
      expect(failures).toEqual([]);
    });
  });

  test('incoming bubble text stays readable through press and mention highlights', () => {
    const press = composite(t.color.pineWash, t.color.bubbleIn);
    for (const ink of ['bubbleInText', 'bubbleInMeta', 'inkBody', 'inkMuted', 'pine'] as const) {
      expect(contrast(t.color[ink], press)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(t.color.pinePressed, composite(t.color.pineWash, press))).toBeGreaterThanOrEqual(4.5);
  });

  describe('FIELD: a control that only its outline identifies keeps a 3:1 outline', () => {
    // A checkbox, a radio, an unselected chip: nothing but lineField tells
    // them from the ground, so the outline itself carries the 3:1 floor.
    test.each(['paperGround', 'paperSheet'] as ColorName[])(
      'lineField over %s reaches 3:1 against it',
      ground => {
        const edge = composite(t.color.lineField, t.color[ground]);
        expect(contrast(edge, t.color[ground])).toBeGreaterThanOrEqual(3);
      },
    );
  });

  describe('INPUT: a text input is told apart by its fill and its placeholder', () => {
    // A text field, the search field and the composer are drawn as every
    // messenger people know draws them: a filled shape (paperSheet) with a
    // placeholder, so their resting outline, lineInput, is light. The floors
    // move to what identifies the input: the words on its fill, and the pine
    // outline it takes while focused.
    test('the placeholder and the typed text reach 4.5:1 on the input fill', () => {
      for (const ink of ['inkMuted', 'inkStrong'] as const) {
        expect(contrast(t.color[ink], t.color.paperSheet)).toBeGreaterThanOrEqual(4.5);
      }
    });

    test.each(['paperSheet', 'paperGround'] as ColorName[])(
      'the focused outline, pine, reaches 3:1 against %s',
      ground => {
        expect(contrast(t.color.pine, t.color[ground])).toBeGreaterThanOrEqual(3);
      },
    );
  });

  describe('LADDER: pressed, off and disabled must exist', () => {
    test('paperInset stands at least 1.20:1 off paperGround', () => {
      expect(
        contrast(t.color.paperInset, t.color.paperGround),
      ).toBeGreaterThanOrEqual(1.2);
    });
  });

  test('every token in the palette is classified by this file', () => {
    // The part that keeps this honest as the palette grows: a new colour is
    // an ink, a surface, a fixed pair, a mark, or an excluded one WITH a
    // reason written above. There is no fifth option, and no silent one.
    const classified = new Set<string>([
      ...INKS,
      ...SURFACES,
      ...MARKS,
      ...EXCLUDED,
      ...FIXED.flat(),
      ...FIXED_MARKS.flat(),
    ]);
    const unclassified = Object.keys(t.color).filter(
      name => !classified.has(name),
    );
    expect(unclassified).toEqual([]);
  });
});

describe('the predicate itself', () => {
  test('rejects a pair that does not hold', () => {
    // The permanent falsifier (CONTRIBUTING: a test that cannot fail is worse
    // than no test). Mid grey on mid grey measures 1.13:1 — if this ever
    // passes, every assertion above is decoration.
    expect(holds('#777777', '#808080', 4.5)).toBe(false);
    expect(holds('#777777', '#808080', 3)).toBe(false);
    expect(contrast('#777777', '#808080')).toBeCloseTo(1.13, 2);
  });

  test('agrees with the known anchors', () => {
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrast('#FFFFFF', '#FFFFFF')).toBeCloseTo(1, 5);
    // theme.ts's own claim about the QR ink, now measured rather than quoted:
    // the code prints the light inkStrong on the light page ground.
    const t = themeTokens('light');
    expect(contrast(t.color.inkStrong, t.color.paperGround)).toBeGreaterThan(17);
  });

  test('refuses a token it cannot measure rather than passing it', () => {
    // The rgba() tokens are excluded by name above; if one ever reached the
    // predicate, this is what happens — a throw, not a green.
    expect(() => contrast('rgba(24,24,24,0.16)', '#FFFFFF')).toThrow();
  });

  test('composites by the arithmetic, and refuses a shape it cannot read', () => {
    // Half black over white is the byte halfway down: 127.5 rounds to 0x80.
    expect(composite('rgba(0,0,0,0.5)', '#FFFFFF')).toBe('#808080');
    expect(composite('rgba(24,24,24,0.05)', '#FFFFFF')).toBe('#F3F3F3');
    expect(() => composite('rgba(0, 0, 0, 0.5)', '#FFFFFF')).toThrow();
    expect(() => composite('#000000', '#FFFFFF')).toThrow();
  });
});

describe.each(TABLES)('how the $look $mode colours work together', ({ look, mode, t }) => {
  const palette = t.color;

  if (mode === 'light') {
    test('the light page and layers are white, and the Surface stands off the page', () => {
      expect([palette.paperGround, palette.paperLayer]).toEqual([
        '#FFFFFF',
        '#FFFFFF',
      ]);
      expect(palette.paperSheet).not.toBe(palette.paperGround);
      expect(contrast(palette.paperSheet, palette.paperGround)).toBeGreaterThanOrEqual(1.05);
    });
  }

  test('the media neutrals have no hue', () => {
    expect(NEUTRALS.filter(name => !isNeutral(palette[name]))).toEqual([]);
  });

  test('the three washes are one accent highlight', () => {
    expect(palette.pineWashFaint).toBe(palette.pineWash);
    expect(palette.dangerWash).toBe(palette.pineWash);
    expect(isAccentTint(palette.pineWash, palette.pine)).toBe(true);
  });

  test.each([
    ['inkBody', 'inkStrong'],
    ['pineLine', 'pine'],
    ['onBubbleOut', 'bubbleOutText'],
    ['onBubbleOutMuted', 'bubbleOutMeta'],
    ['bubbleOutLine', 'bubbleOut'],
    ['bubbleOutLinePressed', 'bubbleOutPressed'],
    ...(look === 'blue'
      ? [['tabInactive', 'inkMuted'], ['lineInput', 'lineSoft'], ['barLine', 'barGround']]
      : [['chatBackground', 'paperGround'], ['settingsTileNeutral', 'paperInset'],
        ['onSettingsTileNeutral', 'inkMuted'], ['barLine', 'lineSoft']]),
    ...(mode === 'dark' ? [['groupedGround', 'paperGround']] : [['bubbleOut', 'pine']]),
  ] as [ColorName, ColorName][])('%s matches %s', (name, source) => {
    expect(palette[name]).toBe(palette[source]);
  });
});

describe('the colour predicates reject counterexamples', () => {
  test('the neutral predicate can fail', () => {
    expect(isNeutral('#EFF2EB')).toBe(false); // vocab-allow: falsifier
    expect(isNeutral('#E4E4E4')).toBe(true);
    expect(isNeutral('rgba(24,24,24,0.05)')).toBe(true);
    expect(isNeutral('not a colour')).toBe(false);
  });

  test('the tint predicate can fail', () => {
    const accent = themeTokens('light').color.pine;
    const [r, g, b] = [1, 3, 5].map(i => parseInt(accent.slice(i, i + 2), 16));
    expect(isAccentTint(`rgba(${r},${g},${b},0.5)`, accent)).toBe(true);
    expect(isAccentTint(`${accent}80`, accent)).toBe(true);
    expect(isAccentTint(accent, accent)).toBe(false);
    expect(isAccentTint(`rgba(${r},${g},${b},1)`, accent)).toBe(false);
    expect(isAccentTint('rgba(24,24,24,0.05)', accent)).toBe(false);
  });
});

describe('type separates interface text from character comparison', () => {
  const t = themeTokens();

  test('utility labels use the system face without forced capitals or tracking', () => {
    expect(t.type.utilityLabel).not.toHaveProperty('fontFamily');
    expect(t.type.utilityLabel).not.toHaveProperty('textTransform');
    expect(t.type.utilityLabel).not.toHaveProperty('letterSpacing');
  });

  test('times and counters use system tabular figures', () => {
    for (const role of [t.type.timeStatus, t.type.counter, t.type.rowMeta, t.type.tabBadge]) {
      expect(role).not.toHaveProperty('fontFamily');
      expect(role.fontVariant).toEqual(['tabular-nums']);
    }
  });

  test('IDs, safety numbers and codes keep their monospace face', () => {
    for (const role of [t.type.utilityData, t.type.safetyNumber, t.type.verificationCode, t.type.idDisplay]) {
      expect(role.fontFamily).toBe(t.mono);
    }
  });

  test('every other role, the wordmark included, uses the system face', () => {
    const compared = new Set<string>(['utilityData', 'safetyNumber', 'verificationCode', 'idDisplay']);
    const faced = (Object.keys(t.type) as (keyof Theme['type'])[]).filter(
      role => !compared.has(role) && 'fontFamily' in t.type[role],
    );
    expect(faced).toEqual([]);
  });
});

describe('the type scale every look shares', () => {
  const t = themeTokens();

  /** role: [size, weight, line height, letter spacing (0 when none is set)] */
  const SCALE: Record<keyof Theme['type'], [number, string, number, number]> = {
    brandHero: [34, '700', 41, -0.5],
    brandCompact: [24, '700', 30, -0.3],
    display: [28, '700', 34, -0.4],
    largeTitle: [24, '700', 30, -0.3],
    screenTitle: [17, '600', 21, -0.2],
    sectionTitle: [15, '600', 20, -0.1],
    rowTitle: [16.5, '600', 22, -0.2],
    body: [17, '400', 22, 0],
    bodyStrong: [17, '600', 22, 0],
    secondary: [14.5, '400', 20, 0],
    message: [16.5, '400', 21, -0.2],
    compactBody: [13, '400', 18, 0],
    compactStrong: [13, '600', 18, 0],
    button: [17, '600', 22, 0],
    buttonCompact: [15, '500', 20, 0],
    input: [17, '400', 22, 0],
    utilityLabel: [13, '400', 18, 0],
    utilityData: [12, '400', 17, 0],
    timeStatus: [11.5, '400', 15, 0],
    rowMeta: [14, '400', 19, 0],
    tabLabel: [12, '500', 16, 0],
    tabLabelSelected: [12, '700', 16, 0],
    tabBadge: [12, '700', 19, 0],
    safetyNumber: [14, '400', 22, 0],
    verificationCode: [22, '700', 30, 0],
    idDisplay: [22, '400', 30, 0],
    emojiChoice: [22, '400', 28, 0],
    counter: [11, '400', 15, 0],
  };

  test.each(Object.keys(SCALE) as (keyof Theme['type'])[])('%s', role => {
    const style = t.type[role] as {
      fontSize: number;
      fontWeight: string;
      lineHeight: number;
      letterSpacing?: number;
    };
    expect([
      style.fontSize,
      style.fontWeight,
      style.lineHeight,
      style.letterSpacing ?? 0,
    ]).toEqual(SCALE[role]);
  });

  test('a selected tab label changes weight but not size or spacing', () => {
    expect(t.type.tabLabelSelected).toEqual({ ...t.type.tabLabel, fontWeight: '700' });
  });

  test('a displayed ID shares the code style at regular weight', () => {
    expect(t.type.idDisplay).toEqual({ ...t.type.verificationCode, fontWeight: '400' });
  });

  test('the table names every role and no other', () => {
    expect(Object.keys(t.type).sort()).toEqual(Object.keys(SCALE).sort());
  });
});

describe('the shape tables every look shares', () => {
  const t = themeTokens();

  test('radius: the corner of each shape', () => {
    expect(t.radius).toEqual({
      room: 2,
      tail: 6,
      small: 10,
      button: 26,
      drawer: 14,
      bubble: 19,
      composer: 23,
      circle: 999,
      card: 14,
      field: 12,
      search: 24,
      photo: 18,
      dayChip: 9,
      note: 12,
      checkbox: 7,
      tabPill: 16,
      settingsTile: 8,
    });
  });

  test('layout: the sizes of rows, controls and glyphs', () => {
    expect(t.layout).toMatchObject({
      gutter: 16,
      headerHeight: 60,
      touchTarget: 44,
      buttonHeight: 52,
      rowHeight: 56,
      chatRowHeight: 74,
      separatorInset: 81,
      sendDisc: 46,
      composerDisc: 44,
      avatar: { room: 32, header: 40, row: 52, hero: 104, person: 40 },
      searchHeight: 48,
      composerHeight: 46,
      composerMaxHeight: 110,
      tabBarHeight: 62,
      tabPill: { width: 60, height: 32 },
      tabBadge: 19,
      settingsTile: 30,
      focusOutline: 2,
      checkbox: 24,
      actionDisc: 40,
      icon: { tab: 22, header: 24, row: 24, action: 22, chevron: 18, tile: 18 },
    });
  });

  test('a list separator starts at the text: gutter, then the row circle, then 13', () => {
    expect(t.layout.separatorInset).toBe(
      t.layout.gutter + t.layout.avatar.row + 13,
    );
  });

  test('the selected tab pill is round-ended', () => {
    expect(t.radius.tabPill * 2).toBe(t.layout.tabPill.height);
  });

  test('the composer pill is round-ended: its radius is half its height', () => {
    expect(t.radius.composer * 2).toBe(t.layout.composerHeight);
  });
});

describe('ScreenHeader yields the middle, not the sides', () => {
  test('headerCenter carries flex 1', () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(
        React.createElement(ScreenHeader, {
          title: 'A conversation with a very long name indeed',
          onBack: () => {},
          // Three trailing targets is the shape the thread header takes on
          // this release; the assertion is about what the CENTRE does.
          right: React.createElement(View, { testID: 'trailing-group' }),
        }),
      );
    });

    // The contract a trailing group depends on: the title's box absorbs the
    // squeeze, so adding a third control to the right of a header compresses
    // the TITLE (which already wraps to two lines at a 1.6x cap) instead of
    // pushing the controls off the screen. Removing this flex is a silent
    // layout regression on every pushed surface at once.
    const centres = tree.root
      .findAll(n => typeof n.type === 'string')
      .map(n => StyleSheet.flatten(n.props.style) as Record<string, unknown>)
      .filter(
        s =>
          s !== undefined &&
          s.flex === 1 &&
          s.alignItems === 'center' &&
          s.justifyContent === 'center',
      );
    expect(centres.length).toBe(1);

    ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });
});
