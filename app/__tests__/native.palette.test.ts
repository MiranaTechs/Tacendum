/**
 * The native mirrors of theme.ts, read back from the shipped files.
 *
 * Some colours have to exist before JS does, or outside it: the iOS launch
 * frame (LaunchScreen.storyboard and its LaunchGround colour set, light and
 * dark), the app-switcher cover drawn in Swift
 * (ScreenSecurityImpl.swift), the Android accent and system bars (both
 * styles.xml), the Android attachment previewer (PreviewActivity.kt), and
 * the fixed QR ink the dev hook and the Kotlin QR test hand to the encoder.
 * Each is a literal in its own language, so a palette pass that moves
 * theme.ts and misses one of them leaves that surface in the old palette
 * with every JS test green. This file reads each literal back and compares
 * it with the token it mirrors, so the two cannot drift apart.
 *
 * Every reader here is proved able to fail: each has a falsifier, fed the
 * shape it must read with a value planted that is not the token.
 *
 * It reads only files under app/, so it travels with the app's source.
 */

import { themeTokens } from '../src/theme';

// The app's tsconfig types only jest, so node's modules come in by `require`
// and `__dirname` by `declare` (privacy.manifest.test.ts's idiom).
const { readFileSync, existsSync } = require('fs') as {
  readFileSync: (path: string, encoding: string) => string;
  existsSync: (path: string) => boolean;
};
const { join } = require('path') as { join: (...parts: string[]) => string };
declare const __dirname: string;

const APP = join(__dirname, '..');
const read = (...parts: string[]): string =>
  readFileSync(join(APP, ...parts), 'utf8');

const light = themeTokens('light').color;
const dark = themeTokens('dark').color;
type Palette = typeof light;

// ---------------------------------------------------------------- the maths

/** 0-255 channels as an uppercase #RRGGBB. */
function hexOf(rgb: number[]): string {
  return `#${rgb
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')}`.toUpperCase();
}

/**
 * An rgba() token laid over an opaque ground, the way the screen draws it:
 * each channel is alpha x token + (1 - alpha) x ground, rounded to a byte.
 * Hex parsed by slicing, never by bitwise operators.
 */
function composite(rgba: string, ground: string): string {
  const m = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(rgba);
  if (!m || !/^#[0-9a-f]{6}$/i.test(ground)) {
    throw new Error(`cannot composite ${rgba} over ${ground}`);
  }
  const alpha = Number(m[4]);
  const under = [1, 3, 5].map(i => parseInt(ground.slice(i, i + 2), 16));
  return hexOf(
    [m[1], m[2], m[3]].map((byte, i) =>
      Math.round(Number(byte) * alpha + under[i] * (1 - alpha)),
    ),
  );
}

// ---------------------------------------------------------------- the readers

/** The launch view's backgroundColor: its sRGB floats, scaled to bytes. */
function storyboardGround(xml: string): string | null {
  const m =
    /<color key="backgroundColor" red="([\d.]+)" green="([\d.]+)" blue="([\d.]+)" alpha="1" colorSpace="custom" customColorSpace="sRGB"\/>/.exec(
      xml,
    );
  return m
    ? hexOf([m[1], m[2], m[3]].map(f => Math.round(Number(f) * 255)))
    : null;
}

/** The launch view's backgroundColor when it names a colour: the name. */
function storyboardColorName(xml: string): string | null {
  const m = /<color key="backgroundColor" name="(\w+)"\/>/.exec(xml);
  return m ? m[1] : null;
}

/**
 * The storyboard's own copy of a named colour, as #RRGGBB: what Interface
 * Builder draws. At run time the colour set of the same name decides.
 */
function storyboardNamedColor(xml: string, name: string): string | null {
  const m = new RegExp(
    `<namedColor name="${name}">\\s*<color red="([\\d.]+)" green="([\\d.]+)" blue="([\\d.]+)" alpha="1" colorSpace="custom" customColorSpace="sRGB"/>\\s*</namedColor>`,
  ).exec(xml);
  return m
    ? hexOf([m[1], m[2], m[3]].map(f => Math.round(Number(f) * 255)))
    : null;
}

/**
 * An asset catalogue colour set's two values as #RRGGBB: the one for any
 * appearance and the one for the dark appearance. Opaque sRGB only; a
 * component is written as 0xNN or as a fraction of one.
 */
function colorSetValues(json: string): {
  any: string | null;
  dark: string | null;
} {
  type Entry = {
    appearances?: { appearance: string; value: string }[];
    color?: {
      'color-space'?: string;
      components?: Record<string, string>;
    };
  };
  const byte = (component: string | undefined): number => {
    if (component === undefined) {
      return Number.NaN;
    }
    return /^0x[0-9a-f]{2}$/i.test(component)
      ? parseInt(component.slice(2), 16)
      : Math.round(Number(component) * 255);
  };
  const value = (entry: Entry | undefined): string | null => {
    const color = entry?.color;
    if (!color || color['color-space'] !== 'srgb' || !color.components) {
      return null;
    }
    const { red, green, blue, alpha } = color.components;
    const bytes = [red, green, blue].map(byte);
    if (Number(alpha) !== 1 || bytes.some(b => !(b >= 0 && b <= 255))) {
      return null;
    }
    return hexOf(bytes);
  };
  const colors = (JSON.parse(json) as { colors?: Entry[] }).colors ?? [];
  const isDark = (entry: Entry) =>
    entry.appearances?.length === 1 &&
    entry.appearances[0].appearance === 'luminosity' &&
    entry.appearances[0].value === 'dark';
  return {
    any: value(colors.find(entry => !entry.appearances)),
    dark: value(colors.find(isDark)),
  };
}

/** `static let <name> = UIColor(red: 0xRR / 255.0, …, alpha: 1)` as #RRGGBB. */
function swiftColor(src: string, name: string): string | null {
  const m = new RegExp(
    `static let ${name} = UIColor\\(\\s*red: 0x([0-9A-Fa-f]{2}) / 255\\.0, green: 0x([0-9A-Fa-f]{2}) / 255\\.0, blue: 0x([0-9A-Fa-f]{2}) / 255\\.0, alpha: 1\\s*\\)`,
  ).exec(src);
  return m ? `#${m[1]}${m[2]}${m[3]}`.toUpperCase() : null;
}

/**
 * The cover's choice of colours, as the names of the Swift constants it
 * picks between: `let pine = dark ? <dark> : <light>` and
 * `sheet.backgroundColor = dark ? <dark> : <light>`.
 */
function coverPicks(src: string): {
  pine: [string, string];
  ground: [string, string];
} | null {
  const pine = /let pine = dark \? (\w+) : (\w+)/.exec(src);
  const ground = /sheet\.backgroundColor = dark \? (\w+) : (\w+)/.exec(src);
  return pine && ground
    ? { pine: [pine[1], pine[2]], ground: [ground[1], ground[2]] }
    : null;
}

/**
 * The cover mark's shape layers in the order they are added: the entries of
 * `let shapes: [(UIBezierPath, CAShapeLayerFillRule)] = [(<path>, .<rule>), …]`.
 */
function coverShapes(src: string): { path: string; rule: string }[] {
  const list =
    /let shapes: \[\(UIBezierPath, CAShapeLayerFillRule\)\] = \[([^\]]*)\]/.exec(
      src,
    );
  return list
    ? [...list[1].matchAll(/\((\w+), \.(\w+)\)/g)].map(m => ({
        path: m[1],
        rule: m[2],
      }))
    : [];
}

/**
 * What one cover path is made of, in order: `let <name> = <part>`, then each
 * `<name>.append(<part>)`. A part is a bubble's box (`bubble(CGRect(…))`) or
 * a tail's five points (`tail([…])`), read as the numbers it is written with.
 */
function coverParts(src: string, name: string): [string, number[]][] {
  const numbers = (text: string) => (text.match(/-?\d+/g) ?? []).map(Number);
  const part = new RegExp(
    `(?:let ${name} = |\\b${name}\\.append\\()(?:bubble\\(CGRect\\(([^)]*)\\)\\)|tail\\(\\[([\\s\\S]*?)\\]\\))`,
    'g',
  );
  return [...src.matchAll(part)].map(m =>
    m[1] !== undefined ? ['bubble', numbers(m[1])] : ['tail', numbers(m[2])],
  );
}

/** Every `<field> = Color.parseColor("#RRGGBB")`, in source order. */
function parseColors(src: string): string[] {
  return [
    ...src.matchAll(/(\w+) = Color\.parseColor\("(#[0-9A-Fa-f]{6})"\)/g),
  ].map(m => `${m[1]} ${m[2].toUpperCase()}`);
}

/**
 * A theme `<item name="…">` value, allowing attributes after the name
 * (`tools:targetApi`).
 */
function styleItem(xml: string, name: string): string | null {
  const m = new RegExp(
    `<item\\s+name="${name}"(?:\\s+[\\w:]+="[^"]*")*\\s*>\\s*([^<\\s]+)\\s*</item>`,
  ).exec(xml);
  return m ? m[1] : null;
}

/** AppearancePrefsModule's `const val NAVIGATION_BAR_<NAME> = "#RRGGBB"`. */
function navigationBarGround(
  src: string,
  mode: 'LIGHT' | 'DARK' | 'GREEN_LIGHT' | 'GREEN_DARK',
): string | null {
  const m = new RegExp(
    `const val NAVIGATION_BAR_${mode} = "(#[0-9A-Fa-f]{6})"`,
  ).exec(src);
  return m ? m[1].toUpperCase() : null;
}

/**
 * The Kotlin body after the first match of `signature`: from the first `{`
 * after it to the brace that closes it.
 */
function bracedBody(src: string, signature: RegExp): string | null {
  const m = signature.exec(src);
  if (!m) {
    return null;
  }
  const open = src.indexOf('{', m.index + m[0].length);
  if (open < 0) {
    return null;
  }
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') {
      depth += 1;
    } else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return src.slice(open + 1, i);
      }
    }
  }
  return null;
}

/** True when `first` occurs in `body` and `second` occurs after it. */
function inOrder(body: string | null, first: string, second: string): boolean {
  if (body === null) {
    return false;
  }
  const at = body.indexOf(first);
  return at >= 0 && body.indexOf(second, at + first.length) >= 0;
}

/**
 * A Kotlin `if (look == "<name>") { if (dark) A else B } else { if (dark) C
 * else D }` body as { "<name>": [A, B], else: [C, D] }: the constant each
 * colour theme takes in dark and in light.
 */
function lookBranches(body: string): Record<string, [string, string]> | null {
  const m =
    /^\s*if \(look == "(\w+)"\) \{\s*if \(dark\) (\w+) else (\w+)\s*\} else \{\s*if \(dark\) (\w+) else (\w+)\s*\}\s*$/.exec(
      body,
    );
  return m ? { [m[1]]: [m[2], m[3]], else: [m[4], m[5]] } : null;
}

/** A Kotlin expression body: from after `signature` to the next blank line. */
function expressionBody(src: string, signature: RegExp): string | null {
  const m = signature.exec(src);
  if (!m) {
    return null;
  }
  const start = m.index + m[0].length;
  const end = src.indexOf('\n\n', start);
  return src.slice(start, end < 0 ? src.length : end);
}

/** A Kotlin `const val <NAME> = "<value>"`, or null. */
function kotlinString(src: string, name: string): string | null {
  const m = new RegExp(`const val ${name} = "([^"]*)"`).exec(src);
  return m ? m[1] : null;
}

/** A Kotlin `when` body as { "<choice>": result, else: result }. */
function whenBranches(body: string): Record<string, string> {
  const branches: Record<string, string> = {};
  for (const m of body.matchAll(/^\s*(?:"(\w*)"|(else)) -> (\w+)\s*$/gm)) {
    branches[m[2] ?? m[1]] = m[3];
  }
  return branches;
}

/** Every top-level `<key>` of a property list, in order. */
function plistKeys(xml: string): string[] {
  return [...xml.matchAll(/<key>([^<]+)<\/key>/g)].map(m => m[1]);
}

/** The `<string>` that follows a property list's `<key>`, or null. */
function plistString(xml: string, key: string): string | null {
  const m = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(xml);
  return m ? m[1] : null;
}

/** devhook.ts's qrRoundTrip ink: [darkHex, lightHex]. */
function devhookQrInk(src: string): string[] | null {
  const m =
    /darkHex: '(#[0-9A-Fa-f]{6})',\s*lightHex: '(#[0-9A-Fa-f]{6})'/.exec(src);
  return m ? [m[1], m[2]] : null;
}

/** QrEncodeDeterminismTest.kt's fixture ink: [DARK, LIGHT]. */
function kotlinQrInk(src: string): string[] | null {
  const ink = /const val DARK = "(#[0-9A-Fa-f]{6})"/.exec(src);
  const paper = /const val LIGHT = "(#[0-9A-Fa-f]{6})"/.exec(src);
  return ink && paper ? [ink[1], paper[1]] : null;
}

// ----------------------------------------------------------------- the files

const STORYBOARD = ['ios', 'Tacendum', 'LaunchScreen.storyboard'];
const INFO_PLIST = ['ios', 'Tacendum', 'Info.plist'];
const XCASSETS = ['ios', 'Tacendum', 'Images.xcassets'];
const SWIFT = ['modules', 'screen-security', 'ios', 'ScreenSecurityImpl.swift'];
const PREVIEW = [
  'modules',
  'attach',
  'android',
  'src',
  'main',
  'java',
  'com',
  'miranatechnologies',
  'tacendum',
  'attach',
  'PreviewActivity.kt',
];
const RES = ['android', 'app', 'src', 'main', 'res'];
const MAIN_ACTIVITY = [
  'android',
  'app',
  'src',
  'main',
  'java',
  'com',
  'miranatechnologies',
  'tacendum',
  'MainActivity.kt',
];
const APPEARANCE_KT = [
  'modules',
  'tacendum-crypto',
  'android',
  'src',
  'main',
  'java',
  'com',
  'miranatechnologies',
  'tacendum',
  'crypto',
  'AppearancePrefsModule.kt',
];
const DEVHOOK = ['src', 'devhook.ts'];
const QR_KT = [
  'modules',
  'qr',
  'android',
  'src',
  'test',
  'java',
  'com',
  'miranatechnologies',
  'tacendum',
  'qr',
  'QrEncodeDeterminismTest.kt',
];

// ----------------------------------------------------------------- iOS

describe('the iOS launch frame', () => {
  // It is drawn before any code runs, so it cannot know the person's choice:
  // it follows the phone, light or dark.
  const storyboard = read(...STORYBOARD);
  const COLOR_SET = [...XCASSETS, 'LaunchGround.colorset', 'Contents.json'];

  test('LaunchScreen.storyboard paints the LaunchGround colour, not a literal', () => {
    expect(storyboardColorName(storyboard)).toBe('LaunchGround');
    // A literal could not follow the phone.
    expect(storyboardGround(storyboard)).toBeNull();
  });

  test('LaunchGround is the light paperGround, and the dark paperGround when the phone is dark', () => {
    expect(existsSync(join(APP, ...COLOR_SET))).toBe(true);
    expect(colorSetValues(read(...COLOR_SET))).toEqual({
      any: light.paperGround,
      dark: dark.paperGround,
    });
  });

  test('the storyboard’s own copy of LaunchGround is the light paperGround', () => {
    expect(storyboardNamedColor(storyboard, 'LaunchGround')).toBe(
      light.paperGround,
    );
  });

  test('the launch frame stays bare: no mark, no text', () => {
    expect(storyboard).not.toMatch(/<(imageView|label|textView)\b/);
    expect(storyboard).toMatch(/<view key="view"/);
  });

  test('the named-colour readers can fail', () => {
    expect(
      storyboardColorName('<color key="backgroundColor" name="Other"/>'),
    ).toBe('Other');
    expect(
      storyboardColorName(
        '<color key="backgroundColor" red="1" green="1" blue="1" alpha="1" colorSpace="custom" customColorSpace="sRGB"/>',
      ),
    ).toBeNull();
    const plantedNamed = [
      '<namedColor name="LaunchGround">',
      '  <color red="0.93725490196078431" green="0.94901960784313721" blue="0.92156862745098034" alpha="1" colorSpace="custom" customColorSpace="sRGB"/>', // vocab-allow: falsifier
      '</namedColor>',
    ].join('\n');
    expect(storyboardNamedColor(plantedNamed, 'LaunchGround')).toBe('#EFF2EB'); // vocab-allow: falsifier
    expect(storyboardNamedColor(plantedNamed, 'Other')).toBeNull();
    const plantedSet = JSON.stringify({
      colors: [
        {
          color: {
            'color-space': 'srgb',
            components: { alpha: '1.000', red: '0xEF', green: '0xF2', blue: '0xEB' }, // vocab-allow: falsifier
          },
          idiom: 'universal',
        },
        {
          appearances: [{ appearance: 'luminosity', value: 'dark' }],
          color: {
            'color-space': 'srgb',
            components: { alpha: '1.000', red: '0.078', green: '0.078', blue: '0.078' },
          },
          idiom: 'universal',
        },
      ],
    });
    expect(colorSetValues(plantedSet)).toEqual({
      any: '#EFF2EB', // vocab-allow: falsifier
      dark: '#141414',
    });
    // No dark entry: the dark value is missing, never borrowed.
    const lightOnly = JSON.stringify({
      colors: [JSON.parse(plantedSet).colors[0]],
    });
    expect(colorSetValues(lightOnly).dark).toBeNull();
  });

  test('the storyboard reader can fail', () => {
    const planted =
      '<color key="backgroundColor" red="0.93725490196078431" green="0.94901960784313721" blue="0.92156862745098034" alpha="1" colorSpace="custom" customColorSpace="sRGB"/>'; // vocab-allow: falsifier
    expect(storyboardGround(planted)).toBe('#EFF2EB'); // vocab-allow: falsifier
    expect(
      storyboardGround(
        '<color key="backgroundColor" white="1" alpha="1" colorSpace="calibratedWhite"/>',
      ),
    ).toBeNull();
  });
});

describe('the iOS interface style', () => {
  // With the key in Info.plist every window of the app was light whatever
  // the person chose, so "Match iPhone" could never be dark and the
  // keyboard and the system's sheets stayed white. Without it the app
  // follows the phone, and appearance.ts tells the system the choice.
  test('Info.plist leaves the interface style to the app', () => {
    const keys = plistKeys(read(...INFO_PLIST));
    // The reader reads the real file: a key that stays is found.
    expect(keys).toContain('UIViewControllerBasedStatusBarAppearance');
    expect(keys).not.toContain('UIUserInterfaceStyle');
  });

  // The launch frame follows the phone, so on a dark phone it is dark. The
  // status bar over it takes this style until the app sets its own: dark
  // content would stand dark on that dark ground, and the default style
  // follows the phone, as the frame does.
  test('the launch status bar style is the default, which follows the phone', () => {
    expect(plistString(read(...INFO_PLIST), 'UIStatusBarStyle')).toBe(
      'UIStatusBarStyleDefault',
    );
  });

  test('the value reader can fail', () => {
    const planted =
      '<dict>\n\t<key>UIStatusBarStyle</key>\n\t<string>UIStatusBarStyleDarkContent</string>\n</dict>';
    expect(plistString(planted, 'UIStatusBarStyle')).toBe(
      'UIStatusBarStyleDarkContent',
    );
    expect(plistString('<dict></dict>', 'UIStatusBarStyle')).toBeNull();
  });

  test('the key reader can fail', () => {
    const planted =
      '<dict>\n\t<key>UIUserInterfaceStyle</key>\n\t<string>Light</string>\n</dict>';
    expect(plistKeys(planted)).toEqual(['UIUserInterfaceStyle']);
    expect(plistKeys('<dict></dict>')).toEqual([]);
  });
});

describe('the iOS app-switcher cover', () => {
  const swift = read(...SWIFT);

  test('carries two pairs: the light paperGround and pine, and the dark ones', () => {
    expect(swiftColor(swift, 'paperGroundLight')).toBe(light.paperGround);
    expect(swiftColor(swift, 'pineLight')).toBe(light.pine);
    expect(swiftColor(swift, 'paperGroundDark')).toBe(dark.paperGround);
    expect(swiftColor(swift, 'pineDark')).toBe(dark.pine);
  });

  test('a dark window gets the dark pair, any other the light pair', () => {
    expect(coverPicks(swift)).toEqual({
      pine: ['pineDark', 'pineLight'],
      ground: ['paperGroundDark', 'paperGroundLight'],
    });
    const showCover = bracedBody(swift, /private static func showCover\(/);
    expect(showCover).toContain('let dark = drawsDark(window)');
  });

  test('the window decides: the app’s override in its scene, else the window’s own style', () => {
    // appearance.ts sets the person's light or dark choice on every window
    // as an override; under "system" there is none and the window shows the
    // phone's style.
    const body = bracedBody(
      swift,
      /private static func drawsDark\(_ window: UIWindow\) -> Bool/,
    );
    expect(body).toContain('window.windowScene?.windows');
    expect(body).toContain('$0.overrideUserInterfaceStyle');
    expect(body).toContain('$0 != .unspecified');
    expect(body).toContain(
      '(chosen ?? window.traitCollection.userInterfaceStyle) == .dark',
    );
  });

  // The brand's paths, in their own units (a bubble 200 tall): the
  // outlined bubble's outer and inner outline, its tail, then the filled
  // bubble and its tail.
  const RING_OUTER = [200, 300, 500, 200];
  const RING_INNER = [244, 344, 412, 112];
  const OPENING_TAIL = [292, 488, 404, 498, 262, 574, 242, 584, 246, 562];
  const ANSWER = [324, 532, 500, 200];
  const ANSWER_TAIL = [632, 732, 724, 732, 766, 808, 772, 822, 758, 816];

  test('builds the outlined bubble first, at upper left, then the filled reply, each with its tail', () => {
    expect(coverShapes(swift)).toEqual([
      { path: 'ring', rule: 'evenOdd' },
      { path: 'openingTail', rule: 'nonZero' },
      { path: 'answer', rule: 'nonZero' },
    ]);
    expect(coverParts(swift, 'ring')).toEqual([
      ['bubble', RING_OUTER],
      ['bubble', RING_INNER],
    ]);
    expect(coverParts(swift, 'openingTail')).toEqual([['tail', OPENING_TAIL]]);
    expect(coverParts(swift, 'answer')).toEqual([
      ['bubble', ANSWER],
      ['tail', ANSWER_TAIL],
    ]);
  });

  test('paints every shape in the pine it picked, on the mark’s own layer and nothing else', () => {
    const showCover = bracedBody(swift, /private static func showCover\(/) ?? '';
    for (const line of [
      'path.apply(toMark)',
      'shape.frame = mark.bounds',
      'shape.path = path.cgPath',
      'shape.fillRule = rule',
      'shape.fillColor = pine.cgColor',
      'mark.layer.addSublayer(shape)',
    ]) {
      expect(showCover).toContain(line);
    }
    expect(showCover.match(/\.fillColor = /g)).toHaveLength(1);
    expect(showCover.match(/\.strokeColor = /g)).toBeNull();
    expect(showCover).not.toMatch(/mark\.addSubview\(/);
  });

  test('draws a bubble as tall as the lock screen’s mark, centred, its top at the quarter line', () => {
    const lockSize = /const MARK_HERO = (\d+);/.exec(
      read('src', 'screens', 'LockScreen.tsx'),
    )?.[1];
    expect(lockSize).toBe('20');
    expect(swift).toContain(`let unit: CGFloat = ${lockSize} / 200`);
    expect(swift).toMatch(
      /x: \(sheet\.bounds\.width - 624 \* unit\) \/ 2,\s*y: sheet\.bounds\.height \* 0\.25,\s*width: 624 \* unit,\s*height: 518 \* unit/,
    );
    expect(swift).toContain(
      'CGAffineTransform(scaleX: unit, y: unit).translatedBy(x: -200, y: -300)',
    );
  });

  test('the colour reader can fail', () => {
    const planted = [
      '  private static let paperGround = UIColor(',
      '    red: 0xEF / 255.0, green: 0xF2 / 255.0, blue: 0xEB / 255.0, alpha: 1', // vocab-allow: falsifier
      '  )',
    ].join('\n');
    expect(swiftColor(planted, 'paperGround')).toBe('#EFF2EB'); // vocab-allow: falsifier
    expect(swiftColor(planted, 'pine')).toBeNull();
    // A name is read whole: paperGround does not answer for paperGroundDark.
    const renamed = planted.replace('paperGround', 'paperGroundDark');
    expect(swiftColor(renamed, 'paperGround')).toBeNull();
  });

  test('the pick reader can fail (one pair for both appearances)', () => {
    expect(
      coverPicks('let pine = pineLight\nsheet.backgroundColor = paperGroundLight'),
    ).toBeNull();
    expect(
      coverPicks(
        'let pine = dark ? pineLight : pineDark\nsheet.backgroundColor = dark ? paperGroundLight : paperGroundDark',
      ),
    ).toEqual({
      pine: ['pineLight', 'pineDark'],
      ground: ['paperGroundLight', 'paperGroundDark'],
    });
  });

  test('the shape readers can fail (the reply first, the ring filled plainly, a moved tail)', () => {
    const planted = [
      'let ring = bubble(CGRect(x: 200, y: 300, width: 500, height: 200))',
      'let answer = bubble(CGRect(x: 324, y: 532, width: 500, height: 200))',
      'answer.append(tail([',
      '  CGPoint(x: 632, y: 732), CGPoint(x: 724, y: 732), CGPoint(x: 766, y: 808),',
      '  CGPoint(x: 772, y: 822), CGPoint(x: 758, y: 900),',
      ']))',
      'let shapes: [(UIBezierPath, CAShapeLayerFillRule)] = [',
      '  (answer, .nonZero), (ring, .nonZero),',
      ']',
    ].join('\n');
    expect(coverShapes(planted)).toEqual([
      { path: 'answer', rule: 'nonZero' },
      { path: 'ring', rule: 'nonZero' },
    ]);
    expect(coverParts(planted, 'ring')).toEqual([['bubble', RING_OUTER]]);
    expect(coverParts(planted, 'answer')).toEqual([
      ['bubble', ANSWER],
      ['tail', [632, 732, 724, 732, 766, 808, 772, 822, 758, 900]],
    ]);
    expect(coverShapes('let shapes = [ring, answer]\n')).toEqual([]);
  });
});

describe('the iOS surfaces drawn outside the app keep blue', () => {
  // The colour theme is the app's own tables only. The launch frame and the
  // cover drawn in Swift are the product's own and stay blue for everyone;
  // the keyboard, alerts and sheets follow the mode, not the colour theme.
  const { readdirSync, statSync } = require('fs') as {
    readdirSync: (path: string) => string[];
    statSync: (path: string) => { isDirectory: () => boolean };
  };

  /** Every Swift source under `dir`, skipping installed and built trees. */
  function swiftSources(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      if (['Pods', 'build', 'node_modules', 'android'].includes(name)) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) out.push(...swiftSources(full));
      else if (name.endsWith('.swift')) out.push(full);
    }
    return out;
  }

  test('no Swift file reads the colour theme', () => {
    const sources = [...swiftSources(join(APP, 'ios')), ...swiftSources(join(APP, 'modules'))];
    // The walk reaches the cover's own file, so an empty answer below is
    // the files' and not the walk's.
    expect(sources.some(file => file.endsWith('ScreenSecurityImpl.swift'))).toBe(true);
    expect(
      sources.filter(file => readFileSync(file, 'utf8').includes('tacendum.look')),
    ).toEqual([]);
  });

  test('the launch frame and the cover carry blue’s values in both modes', () => {
    const blueLight = themeTokens('light', 'blue').color;
    const blueDark = themeTokens('dark', 'blue').color;
    expect(
      colorSetValues(
        read(...XCASSETS, 'LaunchGround.colorset', 'Contents.json'),
      ),
    ).toEqual({ any: blueLight.paperGround, dark: blueDark.paperGround });
    const swift = read(...SWIFT);
    expect(swiftColor(swift, 'pineLight')).toBe(blueLight.pine);
    expect(swiftColor(swift, 'pineDark')).toBe(blueDark.pine);
    expect(swiftColor(swift, 'paperGroundDark')).toBe(blueDark.paperGround);
    // Green's own values differ, so the cover is blue's and not green's.
    expect(swiftColor(swift, 'pineLight')).not.toBe(
      themeTokens('light', 'green').color.pine,
    );
    expect(swiftColor(swift, 'paperGroundDark')).not.toBe(
      themeTokens('dark', 'green').color.paperGround,
    );
  });
});

// ----------------------------------------------------------------- Android

describe('the Android attachment previewer', () => {
  /** PreviewActivity's Palette fields, in order, for one mode. */
  const expected = (palette: Palette): string[] => [
    `ground ${palette.paperGround}`,
    `sheet ${palette.paperSheet}`,
    `inkStrong ${palette.inkStrong}`,
    `inkBody ${palette.inkBody}`,
    `inkMuted ${palette.inkMuted}`,
    `pine ${palette.pine}`,
    `onPine ${palette.onPine}`,
    // The hairline as an opaque colour: lineStrong over that mode's ground.
    `line ${composite(palette.lineStrong, palette.paperGround)}`,
  ];

  test('carries all four palettes token for token: blue night and day, then green night and day', () => {
    expect(parseColors(read(...PREVIEW))).toEqual([
      ...expected(themeTokens('dark', 'blue').color),
      ...expected(themeTokens('light', 'blue').color),
      ...expected(themeTokens('dark', 'green').color),
      ...expected(themeTokens('light', 'green').color),
    ]);
  });

  test('picks the palette by the stored colour theme and the night mode, anything but green taking blue', () => {
    const preview = read(...PREVIEW);
    // The expression's one line: the closing braces of the class follow it.
    expect(
      expressionBody(preview, /fun forLook\(look: String, night: Boolean\): Palette =/)
        ?.trim()
        .split('\n')[0],
    ).toBe('if (look == "green") greenForNightMode(night) else forNightMode(night)');
    const onCreate = bracedBody(
      preview,
      /override fun onCreate\(savedInstanceState: Bundle\?\)/,
    );
    expect(onCreate).toContain('palette = Palette.forLook(storedLook(), isNightMode())');
  });

  test('reads the stored colour theme from the file and key the accessor writes', () => {
    // The accessor lives in another Gradle module, so the previewer names
    // the preferences file and the key itself: the two must be the same.
    const preview = read(...PREVIEW);
    const accessor = read(...APPEARANCE_KT);
    expect(kotlinString(preview, 'PREFS_NAME')).not.toBeNull();
    expect(kotlinString(preview, 'PREFS_NAME')).toBe(kotlinString(accessor, 'PREFS_NAME'));
    expect(kotlinString(preview, 'LOOK_KEY')).not.toBeNull();
    expect(kotlinString(preview, 'LOOK_KEY')).toBe(kotlinString(accessor, 'LOOK_KEY'));
    const reader = expressionBody(preview, /private fun storedLook\(\): String =/);
    expect(reader).toContain('getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)');
    expect(reader).toContain('.getString(LOOK_KEY, "")');
    // Each side says so where it names them.
    expect(preview).toContain('AppearancePrefsModule.kt');
    expect(accessor).toContain('PreviewActivity.kt');
  });

  test('the parseColor reader can fail', () => {
    const planted = 'ground = Color.parseColor("#EFF2EB"),'; // vocab-allow: falsifier
    expect(parseColors(planted)).toEqual(['ground #EFF2EB']); // vocab-allow: falsifier
    expect(parseColors('ground = Color.WHITE,')).toEqual([]);
  });

  test('the file and key comparison can fail', () => {
    // A previewer that names another file or another key reads as one.
    const preview = [
      'private const val PREFS_NAME = "tacendum.preview"',
      'private const val LOOK_KEY = "tacendum.colour"',
    ].join('\n');
    const accessor = read(...APPEARANCE_KT);
    expect(kotlinString(preview, 'PREFS_NAME')).not.toBe(kotlinString(accessor, 'PREFS_NAME'));
    expect(kotlinString(preview, 'LOOK_KEY')).not.toBe(kotlinString(accessor, 'LOOK_KEY'));
    expect(kotlinString('', 'PREFS_NAME')).toBeNull();
  });
});

describe.each([
  ['values', light, 'true'],
  ['values-night', dark, 'false'],
] as [string, Palette, string][])(
  'the Android theme in res/%s/styles.xml',
  (dir, palette, lightIcons) => {
    const xml = read(...RES, dir, 'styles.xml');

    test('the accent is pine, never AppCompat teal', () => {
      expect(styleItem(xml, 'colorAccent')).toBe(palette.pine);
    });

    test('the status bar matches paperGround and the navigation bar matches barGround', () => {
      expect(styleItem(xml, 'android:statusBarColor')).toBe(
        palette.paperGround,
      );
      expect(styleItem(xml, 'android:navigationBarColor')).toBe(
        palette.barGround,
      );
    });

    test('the bar icons are dark on the light ground and light on the dark one', () => {
      expect(styleItem(xml, 'android:windowLightStatusBar')).toBe(lightIcons);
      expect(styleItem(xml, 'android:windowLightNavigationBar')).toBe(
        lightIcons,
      );
    });

    test('the API 27 attribute is marked for a minSdk 26 build', () => {
      expect(xml).toContain('xmlns:tools="http://schemas.android.com/tools"');
      expect(xml).toMatch(
        /<item name="android:windowLightNavigationBar" tools:targetApi="27">/,
      );
    });
  },
);

describe('the Android theme reader', () => {
  test('can fail', () => {
    expect(
      styleItem(
        '<item name="android:statusBarColor">#EFF2EB</item>', // vocab-allow: falsifier
        'android:statusBarColor',
      ),
    ).toBe('#EFF2EB'); // vocab-allow: falsifier
    expect(
      styleItem(
        '<item name="android:windowLightNavigationBar" tools:targetApi="27">false</item>',
        'android:windowLightNavigationBar',
      ),
    ).toBe('false');
    expect(styleItem('<resources></resources>', 'colorAccent')).toBeNull();
  });
});

describe('the Android navigation bar follows the in-app choice', () => {
  // The stylesheets above paint the launch window, and a launch theme can
  // only follow the system's day or night. RN's StatusBar reaches the status
  // bar alone, so the navigation bar is painted natively from the stored
  // choice: by MainActivity, and again by every Settings change.
  const kt = read(...APPEARANCE_KT);
  const activity = read(...MAIN_ACTIVITY);

  test('its four grounds are the barGround of each colour theme in each mode', () => {
    expect(navigationBarGround(kt, 'LIGHT')).toBe(themeTokens('light', 'blue').color.barGround);
    expect(navigationBarGround(kt, 'DARK')).toBe(themeTokens('dark', 'blue').color.barGround);
    expect(navigationBarGround(kt, 'GREEN_LIGHT')).toBe(
      themeTokens('light', 'green').color.barGround,
    );
    expect(navigationBarGround(kt, 'GREEN_DARK')).toBe(
      themeTokens('dark', 'green').color.barGround,
    );
  });

  test('each ground names the token it mirrors', () => {
    for (const [name, mirrors] of [
      ['NAVIGATION_BAR_LIGHT', "Blue's light `barGround`"],
      ['NAVIGATION_BAR_DARK', "Blue's dark `barGround`"],
      ['NAVIGATION_BAR_GREEN_LIGHT', "Green's light `barGround`"],
      ['NAVIGATION_BAR_GREEN_DARK', "Green's dark `barGround`"],
    ]) {
      expect(kt).toMatch(new RegExp(`/\\*\\* ${mirrors}\\. \\*/\\s*const val ${name} = `));
    }
  });

  test('a stored colour theme picks its pair, and anything but green is blue', () => {
    // "green" takes green's grounds; "blue", "" for never stored and a
    // corrupt value take blue's, the default in appearance.ts. The light or
    // dark half is the mode's. AppearanceNavigationBarTest.kt runs the same
    // cases on the JVM.
    const body = expressionBody(
      kt,
      /fun navigationBarColor\(look: String, dark: Boolean\): String =/,
    );
    expect(body === null ? null : lookBranches(body)).toEqual({
      green: ['NAVIGATION_BAR_GREEN_DARK', 'NAVIGATION_BAR_GREEN_LIGHT'],
      else: ['NAVIGATION_BAR_DARK', 'NAVIGATION_BAR_LIGHT'],
    });
  });

  test('the bar reads the stored colour theme from the same file as the stored appearance', () => {
    expect(kotlinString(kt, 'LOOK_KEY')).toBe('tacendum.look');
    expect(kotlinString(kt, 'CONSTANT_INITIAL_LOOK')).toBe('initialLook');
    // The key and the constant's name are appearance.ts's.
    const ts = read('src', 'appearance.ts');
    expect(ts).toContain("const LOOK_KEY = 'tacendum.look';");
    expect(ts).toContain('readonly initialLook?: string;');
    const reader = bracedBody(
      kt,
      /fun applyNavigationBar\(\s*activity: Activity,\s*configuration: Configuration = activity\.resources\.configuration,\s*\)/,
    );
    expect(reader).toContain('.getString(KEY, "")');
    expect(reader).toContain('.getString(LOOK_KEY, "")');
    expect(reader).toContain('applyNavigationBar(activity, choice, look, configuration)');
  });

  test('the accessor answers and stores the colour theme beside the appearance', () => {
    expect(kt).toMatch(
      /hashMapOf\(CONSTANT_INITIAL to storedChoice\(\), CONSTANT_INITIAL_LOOK to storedLook\(\)\)/,
    );
    expect(bracedBody(kt, /fun getLook\(promise: Promise\)/)).toContain(
      'prefs().getString(LOOK_KEY, "")',
    );
    const write = bracedBody(kt, /fun setLook\(value: String, promise: Promise\)/);
    // Only the two colour themes are stored.
    expect(write).toContain('if (value != "blue" && value != "green")');
    expect(inOrder(write, 'prefs().edit().putString(LOOK_KEY, value)', 'UiThreadUtil.runOnUiThread')).toBe(
      true,
    );
    // The bar takes the new colour theme at once, with the stored appearance.
    expect(
      inOrder(write, 'UiThreadUtil.runOnUiThread', 'applyNavigationBar(activity, storedChoice(), value,'),
    ).toBe(true);
    // And a new appearance keeps the stored colour theme.
    expect(
      bracedBody(kt, /fun setAppearance\(value: String, promise: Promise\)/),
    ).toContain('applyNavigationBar(activity, value, storedLook(),');
  });

  test('a stored choice resolves the way App.tsx resolves it', () => {
    // "dark" is dark, "light" is light, and anything else ("system", "" for
    // never stored, a corrupt value) follows the phone, the default in
    // appearance.ts. AppearanceNavigationBarTest.kt runs the same cases on
    // the JVM.
    const body = bracedBody(
      kt,
      /fun drawsDark\(choice: String, systemNight: Boolean\): Boolean =/,
    );
    expect(body === null ? null : whenBranches(body)).toEqual({
      dark: 'true',
      light: 'false',
      else: 'systemNight',
    });
  });

  test('the icon tone is set in code, so API 26 gets it too', () => {
    // The theme's windowLightNavigationBar exists only from API 27, and
    // minSdk is 26: on Android 8.0 a white bar from the theme alone keeps
    // the platform's white buttons.
    const body = bracedBody(kt, /private fun applyNavigationBar\(/);
    expect(body).toContain('Color.parseColor(navigationBarColor(look, dark))');
    expect(body).toContain(
      'if (dark) 0 else WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS',
    );
    expect(body).toContain('View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR');
  });

  test('the insets controller is used only where it cannot freeze the status bar', () => {
    // Once the controller sets a window's appearance, the platform stops
    // reading the legacy light flags, the status bar's included. React
    // Native's StatusBar uses the legacy flag up to Android 11, and on 12 to
    // 14 a controller call queued before the window is attached would drop
    // the theme's light status bar. So: the controller from Android 12 once
    // attached, and always from Android 15 (where React Native queues its
    // own call for this bar); the legacy flag otherwise. Not
    // WindowInsetsControllerCompat: it calls the controller on Android 11.
    const body = bracedBody(kt, /private fun applyNavigationBar\(/);
    expect(body).toMatch(
      /if \(Build\.VERSION\.SDK_INT > Build\.VERSION_CODES\.R &&\s*\(Build\.VERSION\.SDK_INT >= 35 \|\| decor\.isAttachedToWindow\)\)/,
    );
    expect(kt).not.toMatch(/WindowInsetsControllerCompat\s*\(/);
  });

  test('MainActivity paints it after super.onCreate and on each configuration change', () => {
    const onCreate = bracedBody(
      activity,
      /override fun onCreate\(savedInstanceState: Bundle\?\)/,
    );
    expect(
      inOrder(
        onCreate,
        'super.onCreate(savedInstanceState)',
        'AppearancePrefsModule.applyNavigationBar(this)',
      ),
    ).toBe(true);
    // uiMode is in MainActivity's configChanges: a system day/night switch
    // arrives here instead of relaunching, and "system" must follow it.
    const onConfigurationChanged = bracedBody(
      activity,
      /override fun onConfigurationChanged\(newConfig: Configuration\)/,
    );
    expect(
      inOrder(
        onConfigurationChanged,
        'super.onConfigurationChanged(newConfig)',
        'AppearancePrefsModule.applyNavigationBar(this, newConfig)',
      ),
    ).toBe(true);
  });

  test('a choice made in Settings repaints it at once, on the UI thread', () => {
    const body = bracedBody(
      kt,
      /fun setAppearance\(value: String, promise: Promise\)/,
    );
    expect(
      inOrder(
        body,
        'UiThreadUtil.runOnUiThread',
        'applyNavigationBar(activity, value,',
      ),
    ).toBe(true);
    // Queued after the write, so a configuration change that re-reads the
    // stored choice in between sees the new one.
    expect(
      inOrder(
        body,
        'prefs().edit().putString(KEY, value)',
        'UiThreadUtil.runOnUiThread',
      ),
    ).toBe(true);
  });

  test('every reader can fail', () => {
    const plantedGround = 'const val NAVIGATION_BAR_LIGHT = "#EFF2EB"'; // vocab-allow: falsifier
    expect(navigationBarGround(plantedGround, 'LIGHT')).toBe('#EFF2EB'); // vocab-allow: falsifier
    expect(navigationBarGround(plantedGround, 'DARK')).toBeNull();
    // A green constant does not answer for blue's, nor blue's for green's.
    const plantedGreen = 'const val NAVIGATION_BAR_GREEN_LIGHT = "#EFF2EB"'; // vocab-allow: falsifier
    expect(navigationBarGround(plantedGreen, 'LIGHT')).toBeNull();
    expect(navigationBarGround(plantedGround, 'GREEN_LIGHT')).toBeNull();
    // A picker that gives green blue's dark ground reads as one.
    expect(
      lookBranches(
        ' if (look == "green") {\n  if (dark) NAVIGATION_BAR_DARK else NAVIGATION_BAR_GREEN_LIGHT\n} else {\n  if (dark) NAVIGATION_BAR_DARK else NAVIGATION_BAR_LIGHT\n}\n',
      ),
    ).toEqual({
      green: ['NAVIGATION_BAR_DARK', 'NAVIGATION_BAR_GREEN_LIGHT'],
      else: ['NAVIGATION_BAR_DARK', 'NAVIGATION_BAR_LIGHT'],
    });
    expect(lookBranches(' if (dark) NAVIGATION_BAR_DARK else NAVIGATION_BAR_LIGHT\n')).toBeNull();
    expect(expressionBody('fun f(): Int =\n    1\n\nfun g(): Int = 2', /fun f\(\): Int =/)).toBe('\n    1');
    expect(expressionBody('fun g(): Int = 2', /fun f\(\): Int =/)).toBeNull();
    expect(kotlinString('const val LOOK_KEY = "tacendum.look"', 'LOOK_KEY')).toBe('tacendum.look');
    expect(kotlinString('const val KEY = "tacendum.look"', 'LOOK_KEY')).toBeNull();
    // Painted before super.onCreate: the order reader says no.
    const early = [
      'override fun onCreate(savedInstanceState: Bundle?) {',
      '  AppearancePrefsModule.applyNavigationBar(this)',
      '  super.onCreate(savedInstanceState)',
      '}',
    ].join('\n');
    expect(
      inOrder(
        bracedBody(
          early,
          /override fun onCreate\(savedInstanceState: Bundle\?\)/,
        ),
        'super.onCreate(savedInstanceState)',
        'AppearancePrefsModule.applyNavigationBar(this)',
      ),
    ).toBe(false);
    // A resolver that defaults to dark reads as one.
    expect(
      whenBranches('when (choice) {\n  "light" -> false\n  else -> true\n}'),
    ).toEqual({ light: 'false', else: 'true' });
    // A missing function has no body, and an absent body is never in order.
    expect(bracedBody('class Empty', /fun setAppearance\(/)).toBeNull();
    expect(inOrder(null, 'a', 'b')).toBe(false);
  });
});

// ----------------------------------------------------------------- QR

describe('the QR fixtures use the ink the app draws with', () => {
  // QrPanel hands the encoder the LIGHT inkStrong on paperGround in both
  // modes; the fixtures that stand in for it must draw the same code.
  const ink = [light.inkStrong, light.paperGround];

  test('devhook.ts qrRoundTrip', () => {
    expect(devhookQrInk(read(...DEVHOOK))).toEqual(ink);
  });

  test('QrEncodeDeterminismTest.kt', () => {
    expect(kotlinQrInk(read(...QR_KT))).toEqual(ink);
  });

  test('both readers can fail', () => {
    const plantedTs = "darkHex: '#181818',\n        lightHex: '#EFF2EB',"; // vocab-allow: falsifier
    expect(devhookQrInk(plantedTs)).toEqual(['#181818', '#EFF2EB']); // vocab-allow: falsifier
    const plantedKt = 'const val DARK = "#181818"\nconst val LIGHT = "#EFF2EB"'; // vocab-allow: falsifier
    expect(kotlinQrInk(plantedKt)).toEqual(['#181818', '#EFF2EB']); // vocab-allow: falsifier
    expect(devhookQrInk('darkHex: INK,')).toBeNull();
    expect(kotlinQrInk('const val DARK = "#181818"')).toBeNull();
  });
});
