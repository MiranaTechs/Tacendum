/**
 * A PERSON WITH NO PHOTO WEARS THEIR OWN CIRCLE.
 *
 * The circle takes one of the theme's six name-circle pairs, picked by the
 * person's ID alone, from the appearance that is showing. The pairs shipped
 * are checked against the live theme in both modes. The first describes below
 * find that face; the last describe swaps in six pairs that all differ, so
 * a circle that ignored the ID or the appearance fails there.
 *
 * Dark is asserted on purpose rather than assumed: the dark palette lifts
 * `pine` to a text colour and turns `onPine` charcoal, so a disc that simply
 * read the live theme's pine would pass in light and draw the wrong pair in
 * dark.
 *
 * What does NOT change, and is pinned here so the recolour cannot spread:
 *  - a photo stays a photo, in its own hairline ring on the sheet;
 *  - a surface that carries or awaits video keeps the media face
 *    (tone="media"), the same in both appearances;
 *  - the letters are geometry and never scale with Dynamic Type: one letter
 *    is 0.42 of the circle, two letters 0.36, in the row title's weight.
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Image, StyleSheet, Text } from 'react-native';
import { Avatar, MONOGRAM_FACE, circleColours } from '../src/ui/Avatar';
import { Icon } from '../src/ui/Icon';
import { ThemeProvider, themeTokens, type Theme } from '../src/theme';
import { generateDecoyData } from '../src/decoy';
import { session } from '../src/session';

/**
 * Six circle pairs that all differ, and differ between the appearances,
 * standing in for the look still to be chosen: the shipped table holds one
 * placeholder pair six times, under which a circle that ignored the ID or
 * the appearance would still pass. Off (null) unless a test sets them; the
 * live theme is otherwise passed through untouched.
 */
let mockCircles: Record<'light' | 'dark', Partial<Theme['color']>> | null = null;
jest.mock('../src/theme', () => {
  const actual = jest.requireActual('../src/theme') as typeof import('../src/theme');
  return {
    ...actual,
    useTheme: () => {
      const live = actual.useTheme();
      const circles = mockCircles?.[live.scheme];
      return circles ? { ...live, color: { ...live.color, ...circles } } : live;
    },
  };
});

function testCircles(mode: 'light' | 'dark'): Partial<Theme['color']> {
  const pairs: Record<string, string> = {};
  for (let n = 1; n <= 6; n++) {
    pairs[`circle${n}Fill`] = mode === 'light' ? `#F${n}E${n}D${n}` : `#2${n}1${n}0${n}`;
    pairs[`circle${n}Ink`] = mode === 'light' ? `#3${n}2${n}1${n}` : `#E${n}D${n}C${n}`;
  }
  return pairs as Partial<Theme['color']>;
}

const PEER = '01HQAAAA000000000000000QZX';
const PHOTO = '/9j/4AAQSkZJRgABAQ';
const MODES = ['light', 'dark'] as const;

type Style = Record<string, unknown>;

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
afterEach(() => {
  ReactTestRenderer.act(() => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
});

function render(
  mode: 'light' | 'dark',
  props: Partial<React.ComponentProps<typeof Avatar>> = {},
): ReactTestRenderer.ReactTestRenderer {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode}>
        <Avatar peerId={PEER} displayName="Maya Ruiz" size={48} {...props} />
      </ThemeProvider>,
    );
  });
  mounted.push(tree);
  return tree;
}

/** The face: the one host node drawn at the avatar's size. */
function face(tree: ReactTestRenderer.ReactTestRenderer, size = 48): Style {
  const hits = tree.root.findAll(n => {
    if (typeof n.type !== 'string') return false;
    const s = StyleSheet.flatten(n.props.style) as Style | undefined;
    return s?.width === size && s?.height === size;
  });
  expect(hits).toHaveLength(1);
  return StyleSheet.flatten(hits[0]!.props.style) as Style;
}

/** The letters' Text element and its flattened style. */
function letters(tree: ReactTestRenderer.ReactTestRenderer, body: string) {
  const node = tree.root.findAll(
    n => n.type === Text && [n.props.children].flat().join('') === body,
  )[0]!;
  expect(node).toBeDefined();
  return { node, style: StyleSheet.flatten(node.props.style) as Style };
}

/** WCAG contrast of two opaque #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) =>
    [1, 3, 5]
      .map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(s => (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe.each(MODES)('the %s appearance', mode => {
  const t = themeTokens(mode);

  it('draws a person with no photo as the solid forest disc with white letters, and no gray ring', () => {
    const tree = render(mode);
    const disc = face(tree);
    expect(disc.backgroundColor).toBe(circleColours(t, PEER).fill);
    // No ring of another colour: an edge, where one is drawn, is the fill.
    expect(disc.borderWidth ? disc.borderColor : circleColours(t, PEER).fill).toBe(circleColours(t, PEER).fill);
    expect(letters(tree, 'MR').style.color).toBe(circleColours(t, PEER).ink);
    // The superseded neutral face, named so a revert reads as what it is.
    expect(disc.backgroundColor).not.toBe(t.color.paperSheet);
    expect(disc.borderColor).not.toBe(t.color.lineStrong);
    expect(letters(tree, 'MR').style.color).not.toBe(t.color.inkBody);
  });

  it('draws a nameless person as the person icon in the same white on forest, and letters the call surfaces’ "?" sentinel', () => {
    for (const displayName of [null, '', `${String.fromCodePoint(0x200b)} `]) {
      const nameless = render(mode, { displayName });
      expect(face(nameless).backgroundColor).toBe(circleColours(t, PEER).fill);
      const icons = nameless.root.findAllByType(Icon);
      expect(icons).toHaveLength(1);
      expect(icons[0]!.props).toMatchObject({
        name: 'person-outline',
        color: circleColours(t, PEER).ink,
        size: Math.round(48 * 0.5),
        allowFontScaling: false,
      });
      // No characters of the ID, and no letters at all.
      expect(nameless.root.findAllByType(Text)).toHaveLength(0);
    }

    const unnamed = render(mode, { monogramOverride: '?' });
    expect(face(unnamed).backgroundColor).toBe(circleColours(t, PEER).fill);
    expect(letters(unnamed, '?').style.color).toBe(circleColours(t, PEER).ink);
  });

  it('keeps a photo a photo: the image in its hairline ring on the sheet, with no forest behind it', () => {
    const tree = render(mode, { photoB64: PHOTO });
    const images = tree.root.findAllByType(Image);
    expect(images).toHaveLength(1);
    expect(images[0]!.props.source).toEqual({
      uri: `data:image/jpeg;base64,${PHOTO}`,
    });
    expect(StyleSheet.flatten(images[0]!.props.style)).toMatchObject({
      width: 48,
      height: 48,
      borderWidth: 1,
      borderColor: t.color.lineStrong,
      backgroundColor: t.color.paperSheet,
    });
    expect(tree.root.findAllByType(Text)).toHaveLength(0);
  });

  it('falls back to the forest face when the photo cannot be drawn', () => {
    const tree = render(mode, { photoB64: PHOTO });
    ReactTestRenderer.act(() => {
      tree.root.findByType(Image).props.onError();
    });
    expect(tree.root.findAllByType(Image)).toHaveLength(0);
    expect(face(tree).backgroundColor).toBe(circleColours(t, PEER).fill);
    expect(letters(tree, 'MR').style.color).toBe(circleColours(t, PEER).ink);
  });

  it('keeps the media face on a surface that carries or awaits video', () => {
    const tree = render(mode, { tone: 'media', size: 128 });
    const light = themeTokens('light').color;
    expect(face(tree, 128)).toMatchObject({
      backgroundColor: light.mediaWash,
      borderWidth: 1,
      borderColor: light.mediaLine,
    });
    expect(letters(tree, 'MR').style.color).toBe(light.mediaInk);
    expect(t.color.mediaWash).toBe(light.mediaWash);
    // A nameless person there: the person icon in the media ink.
    const nameless = render(mode, { tone: 'media', size: 128, displayName: null });
    expect(face(nameless, 128).backgroundColor).toBe(light.mediaWash);
    expect(nameless.root.findByType(Icon).props.color).toBe(light.mediaInk);
  });
});

describe('the forest face, measured', () => {
  it('is the brand pine and its white ink, taken from the light palette in both appearances', () => {
    const light = themeTokens('light').color;
    expect(MONOGRAM_FACE).toEqual({ fill: light.pine, ink: light.onPine });
    // Why the live theme's pair cannot carry the dark half of the ruling:
    // in dark, pine is lifted for text and onPine is charcoal.
    const dark = themeTokens('dark').color;
    expect(dark.pine).not.toBe(light.pine);
    expect(dark.onPine).not.toBe(light.onPine);
  });

  it('carries its letters at 4.5:1 or better', () => {
    expect(contrast(MONOGRAM_FACE.ink, MONOGRAM_FACE.fill)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps its letters geometry: frozen at Dynamic Type, sized to the disc', () => {
    const tree = render('light');
    const { node, style } = letters(tree, 'MR');
    expect(node.props.allowFontScaling).toBe(false);
    expect(style.fontSize).toBe(Math.round(48 * 0.36));

    const small = render('light', { size: 32, monogramSize: 11 });
    const smallLetters = letters(small, 'MR');
    expect(smallLetters.node.props.allowFontScaling).toBe(false);
    expect(smallLetters.style.fontSize).toBe(11);
    expect(face(small, 32).backgroundColor).toBe(circleColours(themeTokens('light'), PEER).fill);
  });

  it.each([
    [32, 13, 12],
    [48, 20, 17],
    [54, 23, 19],
    [104, 44, 37],
  ])(
    'at %ipt one letter is %ipt (0.42 of the circle) and two letters %ipt (0.36), in the row title’s weight',
    (size, one, two) => {
      const t = themeTokens('light');
      const single = letters(render('light', { size, displayName: 'Maya' }), 'M');
      expect(single.style.fontSize).toBe(Math.round(size * 0.42));
      expect(single.style.fontSize).toBe(one);
      expect(single.style.lineHeight).toBe(Math.round(one * 1.25));
      expect(single.style.fontWeight).toBe(t.type.rowTitle.fontWeight);
      expect(single.node.props.allowFontScaling).toBe(false);

      // First and last word: a middle word adds no third letter.
      const pair = letters(render('light', { size, displayName: 'Maya de la Ruiz' }), 'MR');
      expect(pair.style.fontSize).toBe(Math.round(size * 0.36));
      expect(pair.style.fontSize).toBe(two);
      expect(pair.style.lineHeight).toBe(Math.round(two * 1.25));
      expect(pair.style.fontWeight).toBe(t.type.rowTitle.fontWeight);

      // Letters given by the caller are counted as drawn: "?" is one letter.
      const unnamed = letters(render('light', { size, monogramOverride: '?' }), '?');
      expect(unnamed.style.fontSize).toBe(one);
    },
  );

  it.each([
    ['app', 32, undefined],
    ['app', 32, 11],
    ['app', 48, undefined],
    ['app', 104, 20],
    ['media', 128, undefined],
    ['media', 128, 20],
  ] as const)(
    'draws the person icon half the circle wide and fixed (%s tone, %ipt circle, letter size given: %s)',
    (tone, size, given) => {
      const tree = render('light', {
        tone,
        size,
        displayName: null,
        ...(given ? { monogramSize: given } : {}),
      });
      const drawnIcon = tree.root.findByType(Icon).props;
      // The letter size does not reach the icon: letters fill a third of the
      // circle, an icon that small looks lost in it.
      expect(drawnIcon.size).toBe(Math.round(size * 0.5));
      expect(drawnIcon.allowFontScaling).toBe(false);
    },
  );
});

describe('a person keeps one colour, picked by their ID', () => {
  // tintIndex: …A picks the second pair, …D the fifth.
  const SECOND = '01HQAAAA00000000000000000A';
  const FIFTH = '01HQAAAA00000000000000000D';

  beforeEach(() => {
    mockCircles = { light: testCircles('light'), dark: testCircles('dark') };
  });
  afterEach(() => {
    mockCircles = null;
  });

  /** The disc's fill and the letters' colour, for a person with no photo. */
  function drawn(
    mode: 'light' | 'dark',
    props: Partial<React.ComponentProps<typeof Avatar>>,
    body = 'MR',
  ): { fill: unknown; ink: unknown } {
    const tree = render(mode, props);
    return {
      fill: face(tree, props.size ?? 48).backgroundColor,
      ink: letters(tree, body).style.color,
    };
  }

  it('gives two IDs with different indexes their own pairs from the table', () => {
    const light = testCircles('light');
    expect(drawn('light', { peerId: SECOND })).toEqual({
      fill: light.circle2Fill,
      ink: light.circle2Ink,
    });
    expect(drawn('light', { peerId: FIFTH })).toEqual({
      fill: light.circle5Fill,
      ink: light.circle5Ink,
    });
    // The edge is the fill itself, as on the placeholder face.
    expect(face(render('light', { peerId: FIFTH })).borderColor).toBe(light.circle5Fill);
  });

  it('takes the pair from the appearance that is showing', () => {
    const dark = testCircles('dark');
    expect(drawn('dark', { peerId: FIFTH })).toEqual({
      fill: dark.circle5Fill,
      ink: dark.circle5Ink,
    });
    expect(drawn('dark', { peerId: FIFTH })).not.toEqual(drawn('light', { peerId: FIFTH }));
  });

  it('depends on the ID alone: not on the name, the size or the screen', () => {
    const expected = drawn('light', { peerId: FIFTH });
    expect(drawn('light', { peerId: FIFTH, displayName: 'Maria Rossi' })).toEqual(expected);
    expect(drawn('light', { peerId: FIFTH, displayName: 'Mum Rivera' })).toEqual(expected);
    expect(drawn('light', { peerId: FIFTH, size: 32, monogramSize: 11 })).toEqual(expected);
    expect(drawn('light', { peerId: FIFTH, accessibilityLabel: 'Maya Ruiz' })).toEqual(expected);
    // With no name at all, the person icon wears the same pair.
    const nameless = render('light', { peerId: FIFTH, displayName: null });
    expect({
      fill: face(nameless).backgroundColor,
      ink: nameless.root.findByType(Icon).props.color,
    }).toEqual(expected);
    // The helper every circle uses answers the same for the theme showing.
    const shown = { ...themeTokens('light'), color: { ...themeTokens('light').color, ...testCircles('light') } };
    expect(circleColours(shown, FIFTH)).toEqual(expected);
  });

  it('lets a photo replace the circle, and falls back to the person’s pair when it cannot be drawn', () => {
    const light = testCircles('light');
    const tree = render('light', { peerId: FIFTH, photoB64: PHOTO });
    expect(tree.root.findAllByType(Image)).toHaveLength(1);
    expect(tree.root.findAllByType(Text)).toHaveLength(0);
    const photo = StyleSheet.flatten(tree.root.findByType(Image).props.style) as Style;
    expect(photo.backgroundColor).toBe(themeTokens('light').color.paperSheet);
    expect(photo.backgroundColor).not.toBe(light.circle5Fill);

    ReactTestRenderer.act(() => {
      tree.root.findByType(Image).props.onError();
    });
    expect(tree.root.findAllByType(Image)).toHaveLength(0);
    expect(face(tree).backgroundColor).toBe(light.circle5Fill);
    expect(letters(tree, 'MR').style.color).toBe(light.circle5Ink);
  });

  it('draws a decoy person and a real person with the same ID in the same circle', () => {
    // A decoy world, generated the way the duress workspace is, from a fixed
    // seed (Park-Miller, so no bitwise arithmetic).
    let seed = 7;
    const rng = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    const person = generateDecoyData(rng, 1_700_000_000_000).chats[0]!;

    /** Fill and ink of the circle, whatever letters it carries. */
    const circleOf = (tree: ReactTestRenderer.ReactTestRenderer) => ({
      fill: face(tree).backgroundColor,
      ink: (StyleSheet.flatten(tree.root.findByType(Text).props.style) as Style).color,
    });

    session.setMode('duress');
    let decoy: { fill: unknown; ink: unknown };
    try {
      decoy = circleOf(
        render('light', { peerId: person.peerId, displayName: person.displayName }),
      );
    } finally {
      session.setMode('real');
    }
    const real = circleOf(render('light', { peerId: person.peerId, displayName: 'Maya Ruiz' }));

    expect(decoy).toEqual(real);
    const shown = { ...themeTokens('light'), color: { ...themeTokens('light').color, ...testCircles('light') } };
    expect(real).toEqual(circleColours(shown, person.peerId));
  });
});
