/**
 * THE FOUND PERSON'S CIRCLE.
 *
 * The card in New chat draws a found person with the shared Avatar. Given
 * that person's ID, the circle takes the pair the ID picks, the pair their
 * chat will wear, and the ID is never drawn as text. The initial comes from
 * `monogram`, so a label that begins with an emoji or with a letter outside
 * the basic plane is drawn whole, never cut in half.
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { StyleSheet, Text } from 'react-native';
import { FoundCard } from '../src/screens/startChat/FoundCard';
import { Avatar, circleColours } from '../src/ui/Avatar';
import { PrimaryButton } from '../src/ui/primitives';
import * as recipes from '../src/ui/recipes';
import { ThemeProvider, themeTokens, type Theme } from '../src/theme';

/** Six pairs that all differ, standing in for the look still to be chosen:
 * the shipped table holds one placeholder pair six times, under which a
 * circle that ignored the ID would still pass. */
let mockCircles: Partial<Theme['color']> | null = null;
jest.mock('../src/theme', () => {
  const actual = jest.requireActual('../src/theme') as typeof import('../src/theme');
  return {
    ...actual,
    useTheme: () => {
      const live = actual.useTheme();
      return mockCircles ? { ...live, color: { ...live.color, ...mockCircles } } : live;
    },
  };
});

function testCircles(): Partial<Theme['color']> {
  const pairs: Record<string, string> = {};
  for (let n = 1; n <= 6; n++) {
    pairs[`circle${n}Fill`] = `#F${n}E${n}D${n}`;
    pairs[`circle${n}Ink`] = `#3${n}2${n}1${n}`;
  }
  return pairs as Partial<Theme['color']>;
}

// tintIndex: ...A picks the second pair, ...D the fifth.
const SECOND = '01HQAAAA00000000000000000A';
const FIFTH = '01HQAAAA00000000000000000D';
const ULID_RE = /[0-9A-HJKMNP-TV-Z]{26}/;

type Style = Record<string, unknown>;

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
beforeEach(() => {
  mockCircles = testCircles();
});
afterEach(() => {
  mockCircles = null;
  ReactTestRenderer.act(() => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
});

function render(props: { label: string; peerId?: string }): ReactTestRenderer.ReactTestRenderer {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode="light">
        <FoundCard
          {...props}
          devicesLine="On 1 device"
          existingLine={null}
          buttonLabel="Message"
          buttonA11y={`Message ${props.label}`}
          infoLabel="About this match"
          infoLines={[]}
          onStart={() => {}}
          announce={`Found ${props.label}`}
          focusKey={`email:${props.label}`}
        />
      </ThemeProvider>,
    );
  });
  mounted.push(tree);
  return tree;
}

/** The circle inside the card's disc slot: its ground, and its letters' ink
 * and text. */
function drawn(tree: ReactTestRenderer.ReactTestRenderer) {
  const slot = tree.root.findAll(
    n => n.props.testID === 'discovery-result-disc' && typeof n.type === 'string',
  )[0]!;
  const circle = slot.findAll(
    n => typeof n.type === 'string' && (StyleSheet.flatten(n.props.style) as Style | undefined)?.width === 40,
  )[0]!;
  const letters = slot.findAllByType(Text);
  expect(letters).toHaveLength(1);
  return {
    fill: (StyleSheet.flatten(circle.props.style) as Style).backgroundColor,
    ink: (StyleSheet.flatten(letters[0]!.props.style) as Style).color,
    text: [letters[0]!.props.children].flat().join(''),
  };
}

/** Every string the card renders. */
function renderedText(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map(n => [n.props.children].flat().join(''))
    .join('\n');
}

describe('the found person’s circle', () => {
  it('takes the pair circleColours gives for the ID the card is given', () => {
    const shown = { ...themeTokens('light'), color: { ...themeTokens('light').color, ...testCircles() } };
    const second = drawn(render({ label: 'mira@example.com', peerId: SECOND }));
    expect({ fill: second.fill, ink: second.ink }).toEqual(circleColours(shown, SECOND));
    expect({ fill: second.fill, ink: second.ink }).toEqual({
      fill: shown.color.circle2Fill,
      ink: shown.color.circle2Ink,
    });
    const fifth = drawn(render({ label: 'mira@example.com', peerId: FIFTH }));
    expect({ fill: fifth.fill, ink: fifth.ink }).toEqual(circleColours(shown, FIFTH));
    expect(fifth.fill).not.toBe(second.fill);
  });

  it('never draws the ID as text: the card is labelled with what was typed', () => {
    const tree = render({ label: 'mira@example.com', peerId: FIFTH });
    expect(ULID_RE.test(renderedText(tree))).toBe(false);
    expect(drawn(tree).text).toBe('M');
  });
});

describe('the found person’s initial', () => {
  it('draws a label that begins with an emoji whole, with its skin tone', () => {
    const wave = String.fromCodePoint(0x1f44b, 0x1f3fd);
    expect(drawn(render({ label: `${wave}mira@example.com`, peerId: FIFTH })).text).toBe(wave);
  });

  it('draws a letter outside the basic plane whole', () => {
    const letter = String.fromCodePoint(0x2000b);
    expect(drawn(render({ label: `${letter}mira@example.com`, peerId: FIFTH })).text).toBe(letter);
  });
});

describe('the found person’s card', () => {
  const t = themeTokens('light');
  const styleOf = (node: ReactTestRenderer.ReactTestInstance) => StyleSheet.flatten(node.props.style) as Style;

  it('is the shared card: the Surface fill and the card corner, with no outline', () => {
    const tree = render({ label: 'mira@example.com', peerId: FIFTH });
    const card = tree.root.findAll(
      n => n.props.testID === 'discovery-result-card' && typeof n.type === 'string',
    )[0]!;
    expect(styleOf(card)).toMatchObject(recipes.card(t));
    expect(styleOf(card).borderWidth).toBeUndefined();
  });

  it('sets the name as a row title and the line under it as a muted second line, beside a person’s circle', () => {
    const tree = render({ label: 'mira@example.com', peerId: FIFTH });
    const text = (words: string) => tree.root.findAllByType(Text).find(n => n.props.children === words)!;
    expect(styleOf(text('mira@example.com'))).toMatchObject({ ...t.type.rowTitle, color: t.color.inkStrong });
    expect(styleOf(text('On 1 device'))).toMatchObject({ ...t.type.secondary, color: t.color.inkMuted });
    expect(tree.root.findByType(Avatar).props.size).toBe(t.layout.avatar.person);
    expect(tree.root.findAllByType(PrimaryButton).map(n => n.props.label)).toEqual(['Message']);
  });
});
