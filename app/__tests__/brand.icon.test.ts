/**
 * The home-screen icons are brand art, and brand art regresses silently: a
 * regenerated PNG or a "tidied" drawable looks plausible in a diff, and no
 * other suite reads its colours. These checks pin the launcher and the app
 * icon to the mark's two colours: white bubbles on a tile of the accent. The
 * tile is read from theme.ts (the light table's pine of the default blue
 * theme), so the icon and the app cannot drift apart.
 *
 * Android draws the adaptive icon on every supported device (minSdk 26): a
 * background layer of the accent, the mark's two speech bubbles in white as
 * the foreground, and a monochrome layer the launcher tints for themed icons.
 * The upper-left bubble is OUTLINED and the lower-right one FILLED: the two
 * are told apart by value, never by hue, so the outlined bubble stays a ring
 * filled even-odd in both drawables (a plain fill turns the mark into two
 * filled bubbles). The legacy mipmap PNGs stay as fallbacks, and the iOS
 * asset catalog keeps exactly its light and dark entries, the light icon
 * opaque (the App Store rejects an app icon with an alpha channel). The
 * rendered icons are read pixel by pixel: the tile, the bubbles and the
 * outlined bubble's inside each where the drawing puts them.
 *
 * Reads only files under app/. PNG headers are parsed with arithmetic, not
 * bit operators.
 */
// `require`, not `import`, and an `export {}` to force module scope: the app
// tsconfig has no @types/node, and sibling repo-file suites declare the same
// `readFileSync`/`join` names. Same idiom as podfile.privacy.suppression.test.ts.
export {};

import { themeTokens } from '../src/theme';

const { readFileSync, readdirSync } = require('fs') as {
  readFileSync: {
    (path: string, encoding: string): string;
    (path: string): Uint8Array;
  };
  readdirSync: (path: string) => string[];
};
const { join } = require('path') as { join: (...parts: string[]) => string };
const { inflateSync } = require('zlib') as {
  inflateSync: (data: Uint8Array) => Uint8Array;
};
const { spawnSync } = require('child_process') as {
  spawnSync: (
    command: string,
    args: string[],
    options: { cwd: string; encoding: string },
  ) => { status: number | null; stdout: string };
};

const testPath = expect.getState().testPath ?? '';
const APP = testPath.slice(0, testPath.lastIndexOf('/__tests__/'));
const RES = join(APP, 'android', 'app', 'src', 'main', 'res');
const APP_ICON = join(
  APP,
  'ios',
  'Tacendum',
  'Images.xcassets',
  'AppIcon.appiconset',
);

/** The icon's tile: the accent of the default theme's light table. */
const TILE = themeTokens('light', 'blue').color.pine;
const WHITE = '#FFFFFF';
const BLACK = '#000000';
/**
 * The mark's three paths, the brand's own drawing (in the icon's 1024 space
 * before its 46-unit lift): the outlined bubble as a ring of two subpaths,
 * 44 units thick; the tail under it; the filled bubble with its own tail.
 */
const RING =
  'M300 300 H600 A100 100 0 0 1 600 500 H300 A100 100 0 0 1 300 300 Z M300 344 H600 A56 56 0 0 1 600 456 H300 A56 56 0 0 1 300 344 Z';
const OPENING_TAIL = 'M292 488 L404 498 L262 574 Q242 584 246 562 Z';
const ANSWER =
  'M424 532 H724 A100 100 0 0 1 724 732 L766 808 Q772 822 758 816 L632 732 H424 A100 100 0 0 1 424 532 Z';
/** The layer's group: the 1024 space on the 72dp visible area, lifted 46 units. */
const SCALE = 72 / 1024;
const LIFT = 46;
const DRAWABLES = ['ic_launcher_foreground', 'ic_launcher_monochrome'];
const DENSITIES: ReadonlyArray<readonly [string, number]> = [
  ['mdpi', 48],
  ['hdpi', 72],
  ['xhdpi', 96],
  ['xxhdpi', 144],
  ['xxxhdpi', 192],
];
/** PNG colour types that carry an alpha channel (grey + alpha, RGBA). */
const ALPHA_COLOUR_TYPES = [4, 6];

type Attrs = Record<string, string>;

const uncomment = (xml: string): string => xml.replace(/<!--[\s\S]*?-->/g, '');
const readRes = (...parts: string[]): string =>
  uncomment(readFileSync(join(RES, ...parts), 'utf8'));
const attrsOf = (tag: string): Attrs => {
  const attrs: Attrs = {};
  for (const m of tag.matchAll(/android:(\w+)="([^"]*)"/g)) {
    attrs[m[1] ?? ''] = m[2] ?? '';
  }
  return attrs;
};
/** Every `<name …>` element's android: attributes, in document order. */
const elements = (xml: string, name: string): Attrs[] =>
  [...xml.matchAll(new RegExp(`<${name}\\b([^>]*)>`, 'g'))].map(m =>
    attrsOf(m[1] ?? ''),
  );
const colourLiterals = (xml: string): string[] =>
  (xml.match(/#[0-9A-Fa-f]{3,8}\b/g) ?? []).sort();
const drawable = (name: string) => {
  const xml = readRes('drawable', `${name}.xml`);
  return {
    xml,
    vectors: elements(xml, 'vector'),
    groups: elements(xml, 'group'),
    paths: elements(xml, 'path'),
  };
};

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const u32 = (bytes: Uint8Array, at: number): number =>
  ((bytes[at] * 256 + bytes[at + 1]) * 256 + bytes[at + 2]) * 256 +
  bytes[at + 3];
/** Size, colour type and chunk list of a PNG, read from its own bytes. */
const pngHeader = (path: string) => {
  const bytes = readFileSync(path);
  expect(Array.from(bytes.subarray(0, 8))).toEqual(PNG_SIGNATURE);
  const chunks: string[] = [];
  let at = 8;
  while (at + 8 <= bytes.length) {
    chunks.push(
      String.fromCharCode(
        bytes[at + 4],
        bytes[at + 5],
        bytes[at + 6],
        bytes[at + 7],
      ),
    );
    at += 12 + u32(bytes, at);
  }
  return {
    width: u32(bytes, 16),
    height: u32(bytes, 20),
    colourType: bytes[25],
    chunks,
  };
};
/**
 * The pixels of an 8-bit RGB or RGBA PNG, as rsvg-convert writes them (no
 * interlace): the IDAT data inflated and each scanline's filter undone.
 */
const pngPixels = (path: string) => {
  const bytes = readFileSync(path);
  const { width, height, colourType } = pngHeader(path);
  expect(bytes[24]).toBe(8);
  expect([2, 6]).toContain(colourType);
  expect(bytes[28]).toBe(0);
  const channels = colourType === 6 ? 4 : 3;
  const parts: Uint8Array[] = [];
  let at = 8;
  while (at + 8 <= bytes.length) {
    const length = u32(bytes, at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    if (type === 'IDAT') {
      parts.push(bytes.subarray(at + 8, at + 8 + length));
    }
    at += 12 + length;
  }
  const data = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  parts.reduce((offset, part) => {
    data.set(part, offset);
    return offset + part.length;
  }, 0);
  const raw = inflateSync(data);
  const stride = width * channels;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    expect(filter).toBeLessThanOrEqual(4);
    for (let i = 0; i < stride; i += 1) {
      const left = i >= channels ? out[y * stride + i - channels] : 0;
      const up = y > 0 ? out[(y - 1) * stride + i] : 0;
      const upLeft = y > 0 && i >= channels ? out[(y - 1) * stride + i - channels] : 0;
      let predicted = 0;
      if (filter === 1) {
        predicted = left;
      } else if (filter === 2) {
        predicted = up;
      } else if (filter === 3) {
        predicted = Math.floor((left + up) / 2);
      } else if (filter === 4) {
        const guess = left + up - upLeft;
        const [a, b, c] = [left, up, upLeft].map(v => Math.abs(guess - v));
        predicted = a <= b && a <= c ? left : b <= c ? up : upLeft;
      }
      out[y * stride + i] = (raw[y * (stride + 1) + 1 + i] + predicted) % 256;
    }
  }
  const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
  /** The pixel at (x, y) as #RRGGBB, or 'clear' where its alpha is zero. */
  return (x: number, y: number): string => {
    const p = (y * width + x) * channels;
    if (channels === 4 && out[p + 3] === 0) {
      return 'clear';
    }
    expect(channels === 3 || out[p + 3] === 255).toBe(true);
    return `#${hex(out[p])}${hex(out[p + 1])}${hex(out[p + 2])}`;
  };
};
/**
 * Where the icon's drawing puts each part, in its 1024 space (the paths
 * lifted 46 units): the filled bubble's middle, the outlined bubble's ring
 * and its inside, each tail's middle, and the 32-unit gap between the two.
 */
const SPOTS = {
  filled: [574, 586],
  ring: [222, 354],
  inside: [450, 354],
  openingTail: [319, 474],
  answerTail: [707, 711],
  gap: [500, 470],
} as const;
const trackedRes = (): string[] => {
  const listed = spawnSync(
    'git',
    ['ls-files', '-z', '--', 'android/app/src/main/res'],
    { cwd: APP, encoding: 'utf8' },
  );
  expect(listed.status).toBe(0);
  return listed.stdout.split('\0').filter(Boolean);
};

describe('the Android adaptive launcher icon', () => {
  it('the manifest names the launcher, and both adaptive icons name the accent background, the white foreground and the monochrome layer', () => {
    const manifest = uncomment(
      readFileSync(
        join(APP, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
        'utf8',
      ),
    );
    expect(manifest).toContain('android:icon="@mipmap/ic_launcher"');
    expect(manifest).toContain('android:roundIcon="@mipmap/ic_launcher_round"');

    for (const name of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
      const xml = readRes('mipmap-anydpi-v26', name);
      expect(xml).toMatch(/<adaptive-icon\b/);
      expect(elements(xml, 'background')).toEqual([
        { drawable: '@color/ic_launcher_background' },
      ]);
      expect(elements(xml, 'foreground')).toEqual([
        { drawable: '@drawable/ic_launcher_foreground' },
      ]);
      expect(elements(xml, 'monochrome')).toEqual([
        { drawable: '@drawable/ic_launcher_monochrome' },
      ]);
    }
  });

  it('the background layer is the light table’s pine, and defined once, so no mode can tint it', () => {
    expect(TILE).toBe('#2450C8');
    const definitions = readdirSync(RES)
      .filter(dir => /^values(-|$)/.test(dir))
      .flatMap(dir =>
        readdirSync(join(RES, dir))
          .filter(file => file.endsWith('.xml'))
          .map(file => readRes(dir, file)),
      )
      .flatMap(xml =>
        [
          ...xml.matchAll(
            /<color\s+name="ic_launcher_background"\s*>\s*([^<\s]+)\s*<\/color>/g,
          ),
        ].map(m => m[1]),
      );
    expect(definitions).toEqual([TILE]);
  });

  it('both drawables frame the mark identically: a 108dp layer with the 1024 icon space mapped onto its 72dp visible area, lifted as on the icon', () => {
    // 18dp in from each edge, less the icon's 46-unit lift at 72/1024.
    expect(18 - LIFT * SCALE).toBe(14.765625);
    for (const name of DRAWABLES) {
      const { vectors, groups, paths } = drawable(name);
      expect(vectors).toEqual([
        {
          width: '108dp',
          height: '108dp',
          viewportWidth: '108',
          viewportHeight: '108',
        },
      ]);
      expect(groups).toEqual([
        {
          translateX: '18',
          translateY: String(18 - LIFT * SCALE),
          scaleX: String(SCALE),
          scaleY: String(SCALE),
        },
      ]);
      expect(paths.map(path => path.pathData)).toEqual([
        RING,
        OPENING_TAIL,
        ANSWER,
      ]);
    }
  });

  it('the foreground draws both bubbles and both tails in white, and no other colour', () => {
    const { xml, paths } = drawable('ic_launcher_foreground');
    expect(paths).toEqual([
      { fillColor: WHITE, fillType: 'evenOdd', pathData: RING },
      { fillColor: WHITE, pathData: OPENING_TAIL },
      { fillColor: WHITE, pathData: ANSWER },
    ]);
    expect(colourLiterals(xml)).toEqual([WHITE, WHITE, WHITE]);
    // An alpha below one would draw the white as a pale tint of the tile.
    expect(xml).not.toMatch(/android:(fill|stroke)?alpha=/i);
  });

  it('the monochrome layer draws the same bubbles and tails in black, for the launcher to tint', () => {
    const { xml, paths } = drawable('ic_launcher_monochrome');
    expect(paths).toEqual([
      { fillColor: BLACK, fillType: 'evenOdd', pathData: RING },
      { fillColor: BLACK, pathData: OPENING_TAIL },
      { fillColor: BLACK, pathData: ANSWER },
    ]);
    expect(colourLiterals(xml)).toEqual([BLACK, BLACK, BLACK]);
    expect(xml).not.toMatch(/android:(fill|stroke)?alpha=/i);
  });

  it('the whole mark, tails included, lies inside the 66dp safe zone and is centred on the layer', () => {
    for (const name of DRAWABLES) {
      const { groups, paths } = drawable(name);
      const group = groups[0] ?? {};
      const place = ([x, y]: readonly number[]): [number, number] => [
        x * Number(group.scaleX) + Number(group.translateX),
        y * Number(group.scaleY) + Number(group.translateY),
      ];
      // Every end and control point (a curve lies inside its control
      // points' hull), and each arc's whole circle: a bound, never short.
      const points: [number, number][] = [];
      const circles: [number, number, number][] = [];
      for (const { pathData } of paths) {
        const tokens = (pathData ?? '').match(/[A-Za-z]|-?\d+(?:\.\d+)?/g) ?? [];
        let i = 0;
        let x = 0;
        let y = 0;
        let command = '';
        const next = () => Number(tokens[i++]);
        while (i < tokens.length) {
          if (/[A-Za-z]/.test(tokens[i] ?? '')) {
            command = tokens[i++] ?? '';
          }
          if (command === 'M' || command === 'L') {
            x = next();
            y = next();
            points.push([x, y]);
          } else if (command === 'H') {
            x = next();
            points.push([x, y]);
          } else if (command === 'Q') {
            points.push([next(), next()]);
            x = next();
            y = next();
            points.push([x, y]);
          } else if (command === 'A') {
            const r = next();
            i += 4;
            const [ex, ey] = [next(), next()];
            // Each arc is a half circle: its ends a diameter apart.
            expect(Math.hypot(ex - x, ey - y)).toBe(2 * r);
            circles.push([(x + ex) / 2, (y + ey) / 2, r]);
            [x, y] = [ex, ey];
          } else {
            expect(command).toBe('Z');
            expect(/[A-Za-z]/.test(tokens[i] ?? 'M')).toBe(true);
          }
        }
      }
      expect(circles).toHaveLength(6);
      const scale = Number(group.scaleX);
      const reach = Math.max(
        ...points.map(p => Math.hypot(place(p)[0] - 54, place(p)[1] - 54)),
        ...circles.map(
          ([cx, cy, r]) => Math.hypot(place([cx, cy])[0] - 54, place([cx, cy])[1] - 54) + r * scale,
        ),
      );
      expect(reach).toBeLessThan(33);
      expect(reach).toBeGreaterThan(25);
      const xs = [
        ...points.map(p => place(p)[0]),
        ...circles.flatMap(([cx, cy, r]) => [place([cx - r, cy])[0], place([cx + r, cy])[0]]),
      ];
      const ys = [
        ...points.map(p => place(p)[1]),
        ...circles.flatMap(([cx, cy, r]) => [place([cx, cy - r])[1], place([cx, cy + r])[1]]),
      ];
      expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(54, 0);
      expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(54, 0);
    }
  });

  it('the opening bubble stays outlined in both drawables: an outer and an inner outline filled even-odd, never a second filled bubble', () => {
    expect(RING.match(/M/g)).toHaveLength(2);
    for (const name of DRAWABLES) {
      const opening = drawable(name).paths.find(path => path.pathData === RING);
      expect(opening?.fillType).toBe('evenOdd');
      expect(opening?.strokeWidth).toBeUndefined();
    }
  });
});

describe('the launcher PNG fallbacks and the iOS app icon', () => {
  it('every density tracks both launcher PNGs at its own size, beside the tracked adaptive set', () => {
    const tracked = trackedRes();
    const onDisk = readdirSync(RES).filter(dir =>
      /^mipmap-(?!any)[a-z]+dpi$/.test(dir),
    );
    expect(onDisk.sort()).toEqual(
      DENSITIES.map(([density]) => `mipmap-${density}`).sort(),
    );

    for (const [density, size] of DENSITIES) {
      for (const name of ['ic_launcher.png', 'ic_launcher_round.png']) {
        expect(tracked).toContain(
          `android/app/src/main/res/mipmap-${density}/${name}`,
        );
        const { width, height } = pngHeader(
          join(RES, `mipmap-${density}`, name),
        );
        expect([width, height]).toEqual([size, size]);
      }
    }

    for (const resource of [
      'mipmap-anydpi-v26/ic_launcher.xml',
      'mipmap-anydpi-v26/ic_launcher_round.xml',
      'drawable/ic_launcher_foreground.xml',
      'drawable/ic_launcher_monochrome.xml',
      'values/ic_launcher_background.xml',
    ]) {
      expect(tracked).toContain(`android/app/src/main/res/${resource}`);
    }
  });

  it('the iOS asset catalog keeps exactly its light and dark entries, and the light icon has no alpha', () => {
    const contents = JSON.parse(
      readFileSync(join(APP_ICON, 'Contents.json'), 'utf8'),
    ) as { images: unknown[] };
    expect(contents.images).toEqual([
      {
        filename: 'icon-1024.png',
        idiom: 'universal',
        platform: 'ios',
        size: '1024x1024',
      },
      {
        appearances: [{ appearance: 'luminosity', value: 'dark' }],
        filename: 'icon-1024-dark.png',
        idiom: 'universal',
        platform: 'ios',
        size: '1024x1024',
      },
    ]);

    const light = pngHeader(join(APP_ICON, 'icon-1024.png'));
    expect([light.width, light.height]).toEqual([1024, 1024]);
    // No alpha channel, and no tRNS chunk adding transparency back.
    expect(ALPHA_COLOUR_TYPES).not.toContain(light.colourType);
    expect(light.chunks).not.toContain('tRNS');

    // The dark-appearance icon is the one transparent asset: the system
    // supplies the dark plate behind it.
    const dark = pngHeader(join(APP_ICON, 'icon-1024-dark.png'));
    expect([dark.width, dark.height]).toEqual([1024, 1024]);
    expect(
      ALPHA_COLOUR_TYPES.includes(dark.colourType) ||
        dark.chunks.includes('tRNS'),
    ).toBe(true);
  });

  it('the light iOS icon is the white mark on the light table’s pine, the tile edge to edge with no corner drawn', () => {
    const at = pngPixels(join(APP_ICON, 'icon-1024.png'));
    for (const [x, y] of [[0, 0], [1023, 0], [0, 1023], [1023, 1023]]) {
      expect(at(x, y)).toBe(TILE);
    }
    expect(at(...SPOTS.filled)).toBe(WHITE);
    expect(at(...SPOTS.ring)).toBe(WHITE);
    expect(at(...SPOTS.openingTail)).toBe(WHITE);
    expect(at(...SPOTS.answerTail)).toBe(WHITE);
    expect(at(...SPOTS.inside)).toBe(TILE);
    expect(at(...SPOTS.gap)).toBe(TILE);
  });

  it('the dark iOS icon draws both bubbles in the dark table’s pine on a clear ground', () => {
    const at = pngPixels(join(APP_ICON, 'icon-1024-dark.png'));
    const darkPine = themeTokens('dark', 'blue').color.pine;
    expect(darkPine).toBe('#8AA9FF');
    expect(at(0, 0)).toBe('clear');
    expect(at(...SPOTS.filled)).toBe(darkPine);
    expect(at(...SPOTS.ring)).toBe(darkPine);
    expect(at(...SPOTS.openingTail)).toBe(darkPine);
    expect(at(...SPOTS.answerTail)).toBe(darkPine);
    expect(at(...SPOTS.inside)).toBe('clear');
    expect(at(...SPOTS.gap)).toBe('clear');
  });

  it('every launcher PNG puts the white bubbles on the tile, the round ones on a disc with clear corners', () => {
    for (const [density, size] of DENSITIES) {
      const spot = ([x, y]: readonly number[]): [number, number] => [
        Math.floor((x / 1024) * size),
        Math.floor((y / 1024) * size),
      ];
      const square = pngPixels(join(RES, `mipmap-${density}`, 'ic_launcher.png'));
      const round = pngPixels(join(RES, `mipmap-${density}`, 'ic_launcher_round.png'));
      expect([density, square(0, 0)]).toEqual([density, TILE]);
      expect([density, round(0, 0)]).toEqual([density, 'clear']);
      expect([density, round(size / 2, Math.floor(size * 0.08))]).toEqual([density, TILE]);
      for (const at of [square, round]) {
        expect([density, at(...spot(SPOTS.filled))]).toEqual([density, WHITE]);
        expect([density, at(...spot(SPOTS.ring))]).toEqual([density, WHITE]);
        expect([density, at(...spot(SPOTS.inside))]).toEqual([density, TILE]);
      }
    }
  });
});
