/**
 * A GROUP IS THE SAME CIRCLE AS A PERSON, WITH THE PEOPLE ICON.
 *
 * The mark is the circle a person with no photo gets, in the pair the
 * group's ID picks from the theme of the appearance showing, with the
 * `people` icon in that pair's ink and no letters. Tests use both the
 * shipped colours and a set that differs across IDs and appearances.
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { StyleSheet, Text } from 'react-native';
import { RoomMark } from '../src/ui/RoomMark';
import { Avatar, circleColours } from '../src/ui/Avatar';
import { Icon } from '../src/ui/Icon';
import { ThemeProvider, themeTokens, type Theme } from '../src/theme';
import { generateDecoyData } from '../src/decoy';
import { session } from '../src/session';

/** Six pairs that all differ, per appearance; off (null) unless a test sets
 * them, and the live theme is otherwise passed through untouched. */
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

const ROOM = '01HQRRRR00000000000000000K';
const SIZE = 48;
const MODES = ['light', 'dark'] as const;

type Style = Record<string, unknown>;

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
afterEach(() => {
  ReactTestRenderer.act(() => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
});

function mount(mode: 'light' | 'dark', element: React.ReactElement): ReactTestRenderer.ReactTestRenderer {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(<ThemeProvider mode={mode}>{element}</ThemeProvider>);
  });
  mounted.push(tree);
  return tree;
}

function render(
  mode: 'light' | 'dark',
  props: Partial<React.ComponentProps<typeof RoomMark>> = {},
): ReactTestRenderer.ReactTestRenderer {
  return mount(
    mode,
    <RoomMark roomId={ROOM} name="Book Club" size={SIZE} testID="mark" {...props} />,
  );
}

/** The circle: the one host node drawn at the mark's size. */
function circle(tree: ReactTestRenderer.ReactTestRenderer, size = SIZE): Style {
  const hits = tree.root.findAll(n => {
    if (typeof n.type !== 'string') return false;
    const s = StyleSheet.flatten(n.props.style) as Style | undefined;
    return s?.width === size && s?.height === size;
  });
  expect(hits).toHaveLength(1);
  return StyleSheet.flatten(hits[0]!.props.style) as Style;
}

/** The icon the mark carries. */
function icon(tree: ReactTestRenderer.ReactTestRenderer) {
  const icons = tree.root.findAllByType(Icon);
  expect(icons).toHaveLength(1);
  return icons[0]!.props as React.ComponentProps<typeof Icon>;
}

/** Fill and ink of a mark. */
function colours(tree: ReactTestRenderer.ReactTestRenderer, size = SIZE) {
  return { fill: circle(tree, size).backgroundColor, ink: icon(tree).color };
}

describe.each(MODES)('the %s appearance', mode => {
  const t = themeTokens(mode);

  it('is a circle in the group’s pair, the people icon in its ink, and no letters', () => {
    const tree = render(mode);
    const shape = circle(tree);
    expect(shape.borderRadius).toBe(t.radius.circle);
    expect(shape.backgroundColor).toBe(circleColours(t, ROOM).fill);
    // No ring of another colour: the edge is the fill.
    expect(shape.borderWidth ? shape.borderColor : circleColours(t, ROOM).fill).toBe(circleColours(t, ROOM).fill);
    expect(icon(tree).name).toBe('people');
    expect(icon(tree).color).toBe(circleColours(t, ROOM).ink);
    // A group shows no letters, whatever its name.
    expect(tree.root.findAllByType(Text)).toHaveLength(0);
    // One shape: nothing in the mark is placed absolutely.
    const placed = tree.root
      .findAll(n => typeof n.type === 'string')
      .map(n => StyleSheet.flatten(n.props.style) as Style | undefined)
      .filter(s => s?.position === 'absolute');
    expect(placed).toEqual([]);
  });

  it('is the same circle a person with the same ID gets', () => {
    const group = circle(render(mode));
    const person = circle(mount(mode, <Avatar peerId={ROOM} displayName="Book Club" size={SIZE} />));
    for (const key of ['width', 'height', 'borderRadius', 'borderWidth', 'borderColor', 'backgroundColor']) {
      expect([key, group[key]]).toEqual([key, person[key]]);
    }
  });

  it('shows the people icon for a group with no name or ID yet (the create preview)', () => {
    const tree = render(mode, { roomId: '', name: '' });
    expect(icon(tree).name).toBe('people');
    expect(tree.root.findAllByType(Text)).toHaveLength(0);
    expect(circle(tree).backgroundColor).toBe(circleColours(t, '').fill);
  });
});

describe('the icon is half the circle wide, and does not scale', () => {
  it.each([
    [36, 18],
    [48, 24],
    [104, 52],
  ])('at %ipt the icon is %ipt, inside a circle of that size', (size, expected) => {
    const tree = render('light', { size });
    expect(circle(tree, size).borderRadius).toBe(themeTokens('light').radius.circle);
    expect(icon(tree).size).toBe(expected);
    expect(icon(tree).size).toBe(Math.round(size * 0.5));
    expect(icon(tree).allowFontScaling).toBe(false);
  });
});

describe('a group keeps one colour, picked by its ID', () => {
  // tintIndex: …A picks the second pair, …D the fifth.
  const SECOND = '01HQAAAA00000000000000000A';
  const FIFTH = '01HQAAAA00000000000000000D';

  beforeEach(() => {
    mockCircles = { light: testCircles('light'), dark: testCircles('dark') };
  });
  afterEach(() => {
    mockCircles = null;
  });

  it('gives two IDs with different indexes their own pairs from the table', () => {
    const light = testCircles('light');
    expect(colours(render('light', { roomId: SECOND }))).toEqual({
      fill: light.circle2Fill,
      ink: light.circle2Ink,
    });
    expect(colours(render('light', { roomId: FIFTH }))).toEqual({
      fill: light.circle5Fill,
      ink: light.circle5Ink,
    });
  });

  it('takes the pair from the appearance that is showing', () => {
    const dark = testCircles('dark');
    expect(colours(render('dark', { roomId: FIFTH }))).toEqual({
      fill: dark.circle5Fill,
      ink: dark.circle5Ink,
    });
  });

  it('depends on the ID alone, not on the name', () => {
    const expected = colours(render('light', { roomId: FIFTH }));
    expect(colours(render('light', { roomId: FIFTH, name: 'Kitchen' }))).toEqual(expected);
    expect(colours(render('light', { roomId: FIFTH, name: null }))).toEqual(expected);
  });

  it('draws a decoy group and a real group with the same ID in the same circle', () => {
    let seed = 11;
    const rng = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    const room = generateDecoyData(rng, 1_700_000_000_000).rooms[0]!;

    session.setMode('duress');
    let decoy: { fill: unknown; ink: unknown };
    try {
      decoy = colours(render('light', { roomId: room.groupId, name: room.name }));
    } finally {
      session.setMode('real');
    }
    const real = colours(render('light', { roomId: room.groupId, name: 'Kitchen' }));
    expect(decoy).toEqual(real);
  });
});

describe('the screen reader', () => {
  it('skips the mark beside the name, and hears it where it is the whole element', () => {
    const quiet = render('light');
    expect(quiet.root.findAll(n => n.props.accessibilityElementsHidden === true).length).toBeGreaterThan(0);
    expect(quiet.root.findAll(n => n.props.accessible === true)).toHaveLength(0);

    const whole = render('light', { accessibilityLabel: 'Book Club, group' });
    const labelled = whole.root.findAll(
      n => typeof n.type === 'string' && n.props.accessibilityLabel === 'Book Club, group',
    );
    expect(labelled).toHaveLength(1);
    expect(labelled[0]!.props.accessible).toBe(true);
  });

  it('keeps the testID on the circle', () => {
    const host = render('light').root.findAll(
      n => n.props.testID === 'mark' && typeof n.type === 'string',
    );
    expect(host).toHaveLength(1);
    expect((StyleSheet.flatten(host[0]!.props.style) as Style).width).toBe(SIZE);
  });
});
