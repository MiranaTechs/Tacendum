/**
 * The in-app mark: two speech bubbles, an outlined one opening at upper left
 * and a filled one answering at lower right, each with its tail, drawn in
 * the live theme's pine on whatever ground the mark stands on. It reads the
 * theme, so it follows light and dark in both colour themes; it scales from
 * one number, a bubble's height; and its arrival honours Reduce Motion.
 */
import React from 'react';
import { AccessibilityInfo, Animated, StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import Svg, { Path } from 'react-native-svg';
import { BrandMark } from '../src/ui/BrandMark';
import { ThemeProvider, themeTokens, type Look } from '../src/theme';
import { LandingScreen } from '../src/screens/LandingScreen';
import { LockScreen } from '../src/screens/LockScreen';
import { UpdateRequiredScreen } from '../src/screens/UpdateRequiredScreen';
import { PaneWidthProvider } from '../src/windowClass';

/** The brand's drawing: a bubble is 200 units tall, the mark's box 624 x 518 from (200, 300). */
const RING =
  'M300 300 H600 A100 100 0 0 1 600 500 H300 A100 100 0 0 1 300 300 Z M300 344 H600 A56 56 0 0 1 600 456 H300 A56 56 0 0 1 300 344 Z';
const OPENING_TAIL = 'M292 488 L404 498 L262 574 Q242 584 246 562 Z';
const ANSWER =
  'M424 532 H724 A100 100 0 0 1 724 732 L766 808 Q772 822 758 816 L632 732 H424 A100 100 0 0 1 424 532 Z';
const VIEW_BOX = '200 300 624 518';

const TABLES: ReadonlyArray<readonly ['light' | 'dark', Look]> = [
  ['light', 'blue'],
  ['dark', 'blue'],
  ['light', 'green'],
  ['dark', 'green'],
];

type Style = Record<string, unknown>;
const flat = (style: unknown) => (StyleSheet.flatten(style as never) ?? {}) as Style;

const trees: ReactTestRenderer.ReactTestRenderer[] = [];
afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    for (const tree of trees.splice(0)) tree.unmount();
  });
});

async function render(node: React.JSX.Element) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(node);
  });
  trees.push(tree);
  return tree;
}

/** The host view of a bubble's layer (the Animated wrapper renders one). */
const layer = (tree: ReactTestRenderer.ReactTestRenderer, testID: string) =>
  tree.root.find(n => n.props.testID === testID && typeof n.type === 'string');

describe('the drawing', () => {
  test.each(TABLES)('draws both bubbles and both tails in %s %s pine', async (mode, look) => {
    const tree = await render(
      <ThemeProvider mode={mode} look={look}>
        <BrandMark size={20} />
      </ThemeProvider>,
    );
    const pine = themeTokens(mode, look).color.pine;
    const paths = tree.root.findAllByType(Path);
    expect(paths.map(path => path.props.fill)).toEqual([pine, pine, pine]);
  });

  test('the four tables give the mark four different inks: none is written into the drawing', async () => {
    const inks = new Set<string>();
    for (const [mode, look] of TABLES) {
      const tree = await render(
        <ThemeProvider mode={mode} look={look}>
          <BrandMark size={20} />
        </ThemeProvider>,
      );
      for (const path of tree.root.findAllByType(Path)) inks.add(path.props.fill);
    }
    expect([...inks].sort()).toEqual(
      TABLES.map(([mode, look]) => themeTokens(mode, look).color.pine).sort(),
    );
    expect(inks.size).toBe(4);
  });

  test('the outlined bubble and its tail arrive in one layer, the filled bubble with its tail in the next', async () => {
    const tree = await render(<BrandMark size={20} />);
    const opening = layer(tree, 'brand-mark-opening');
    const answer = layer(tree, 'brand-mark-answer');
    expect(opening.findAllByType(Path).map(path => path.props.d)).toEqual([
      RING,
      OPENING_TAIL,
    ]);
    expect(answer.findAllByType(Path).map(path => path.props.d)).toEqual([ANSWER]);
    // The answer's tail is part of its own outline, under its right end.
    expect(ANSWER).toContain('L766 808 Q772 822 758 816 L632 732');
  });

  test('the outlined bubble is a ring: its inside is left clear, so it shows the ground the mark stands on', async () => {
    const tree = await render(<BrandMark size={20} />);
    const ring = tree.root.findAllByType(Path).find(path => path.props.d === RING)!;
    expect(ring.props.fillRule).toBe('evenodd');
    expect(RING.match(/M/g)).toHaveLength(2);
    // Nothing paints a ground of its own: no fill behind the mark, and each
    // drawing holds the bubbles' paths and nothing else.
    const outer = tree.root.find(
      n => typeof n.type === 'string' && n.props.accessibilityElementsHidden === true,
    );
    expect(flat(outer.props.style).backgroundColor).toBeUndefined();
    for (const drawing of tree.root.findAllByType(Svg)) {
      expect(flat(drawing.props.style).backgroundColor).toBeUndefined();
      const kids = React.Children.toArray(drawing.props.children).flatMap(child =>
        React.isValidElement(child) && child.type === React.Fragment
          ? React.Children.toArray((child.props as { children: React.ReactNode }).children)
          : [child],
      );
      expect(kids.every(kid => React.isValidElement(kid) && kid.type === Path)).toBe(true);
    }
  });

  test('stays hidden from the screen reader', async () => {
    const tree = await render(<BrandMark size={20} />);
    const outer = tree.root.find(
      n => typeof n.type === 'string' && n.props.accessibilityElementsHidden === true,
    );
    expect(outer.props.importantForAccessibility).toBe('no-hide-descendants');
  });
});

describe('the size', () => {
  test.each([20, 26, 30])('at size %i a bubble is that tall and the mark keeps its proportions', async size => {
    const tree = await render(<BrandMark size={size} />);
    const outer = tree.root.find(
      n => typeof n.type === 'string' && n.props.accessibilityElementsHidden === true,
    );
    const box = flat(outer.props.style);
    expect(box.width).toBeCloseTo((624 / 200) * size, 6);
    expect(box.height).toBeCloseTo((518 / 200) * size, 6);
    const drawings = tree.root.findAllByType(Svg);
    expect(drawings).toHaveLength(2);
    for (const drawing of drawings) {
      expect(drawing.props.viewBox).toBe(VIEW_BOX);
      expect(drawing.props.width).toBe(box.width);
      expect(drawing.props.height).toBe(box.height);
    }
    for (const id of ['brand-mark-opening', 'brand-mark-answer']) {
      expect(flat(layer(tree, id).props.style)).toMatchObject({
        position: 'absolute',
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
      });
    }
  });

  test('at the lock screen’s size the mark is 62.4 by 51.8 points, the box the app-switcher cover draws', async () => {
    const tree = await render(<BrandMark size={20} />);
    const outer = tree.root.find(
      n => typeof n.type === 'string' && n.props.accessibilityElementsHidden === true,
    );
    const box = flat(outer.props.style);
    expect(box.width).toBeCloseTo(62.4, 6);
    expect(box.height).toBeCloseTo(51.8, 6);
  });

  test('the welcome screen passes 30, or 26 on a narrow pane, and animates it', async () => {
    const wide = await render(<LandingScreen onGetStarted={jest.fn()} onRecover={jest.fn()} />);
    expect(wide.root.findByType(BrandMark).props).toMatchObject({ size: 30, animate: true });
    const narrow = await render(
      <PaneWidthProvider width={320}>
        <LandingScreen onGetStarted={jest.fn()} onRecover={jest.fn()} />
      </PaneWidthProvider>,
    );
    expect(narrow.root.findByType(BrandMark).props).toMatchObject({ size: 26, animate: true });
  });

  test('the lock screen and the update screen pass 20, settled', async () => {
    const lock = await render(<LockScreen onUnlocked={jest.fn()} />);
    expect(lock.root.findByType(BrandMark).props.size).toBe(20);
    expect(lock.root.findByType(BrandMark).props.animate).toBeFalsy();
    const update = await render(<UpdateRequiredScreen onCheckAgain={jest.fn()} />);
    expect(update.root.findByType(BrandMark).props.size).toBe(20);
    expect(update.root.findByType(BrandMark).props.animate).toBeFalsy();
  });
});

describe('the arrival', () => {
  const original = AccessibilityInfo.isReduceMotionEnabled;
  afterEach(() => {
    AccessibilityInfo.isReduceMotionEnabled = original;
    jest.restoreAllMocks();
  });

  type Live = { __getValue: () => number };
  /** The animated values the mark hands a bubble's Animated.View. */
  const live = (tree: ReactTestRenderer.ReactTestRenderer, id: string) => {
    const animated = tree.root.findAll(
      n => n.props.testID === id && typeof n.type !== 'string',
    )[0]!;
    return (animated.props.style as unknown[])[1] as {
      opacity: Live;
      transform: Array<{ translateY: Live }>;
    };
  };
  /**
   * A layer's opacity and lift as the animation holds them now. A native
   * driven value moves without a React render, so it is read from the value
   * itself; under jest the native driver never advances it, so a value that
   * reads 1 here was set, not animated.
   */
  const shown = (tree: ReactTestRenderer.ReactTestRenderer, id: string) => {
    const style = live(tree, id);
    return {
      opacity: style.opacity.__getValue(),
      lift: style.transform[0]!.translateY.__getValue(),
    };
  };

  test('without animate, both bubbles stand in place from the first frame', async () => {
    const tree = await render(<BrandMark size={20} />);
    expect(shown(tree, 'brand-mark-opening')).toEqual({ opacity: 1, lift: 0 });
    expect(shown(tree, 'brand-mark-answer')).toEqual({ opacity: 1, lift: 0 });
  });

  test('with animate, both bubbles start hidden and low, the outlined one rises first and the filled reply a beat later', async () => {
    AccessibilityInfo.isReduceMotionEnabled = jest.fn(async () => false);
    const stagger = jest.spyOn(Animated, 'stagger');
    const timing = jest.spyOn(Animated, 'timing');
    const tree = await render(<BrandMark size={20} animate />);
    expect(shown(tree, 'brand-mark-opening')).toEqual({ opacity: 0, lift: 6 });
    expect(shown(tree, 'brand-mark-answer')).toEqual({ opacity: 0, lift: 6 });

    expect(stagger).toHaveBeenCalledTimes(1);
    expect(stagger.mock.calls[0]![0]).toBe(420);
    const surface = themeTokens().motion.surface;
    expect(timing.mock.calls.map(([value, config]) => [value, config])).toEqual([
      [live(tree, 'brand-mark-opening').opacity, expect.objectContaining({ toValue: 1, duration: surface, useNativeDriver: true })],
      [live(tree, 'brand-mark-answer').opacity, expect.objectContaining({ toValue: 1, duration: surface, useNativeDriver: true })],
    ]);
  });

  test('with animate and Reduce Motion on, both bubbles are settled as soon as the setting is read', async () => {
    AccessibilityInfo.isReduceMotionEnabled = jest.fn(async () => true);
    const stagger = jest.spyOn(Animated, 'stagger');
    const tree = await render(<BrandMark size={20} animate />);
    // No timer runs: the values are set, not animated.
    expect(shown(tree, 'brand-mark-opening')).toEqual({ opacity: 1, lift: 0 });
    expect(shown(tree, 'brand-mark-answer')).toEqual({ opacity: 1, lift: 0 });
    // The arrival the first frame started, before the setting was read, is
    // the only one: none starts once Reduce Motion is known.
    expect(stagger.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
