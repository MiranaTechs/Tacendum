/**
 * The top inset above a header on the grouped ground.
 *
 * The app's root paints the safe area's top inset in the page's ground. A
 * screen on the grouped ground (its root wrapped in a grouped GroundProvider)
 * would then show a band of the page's ground above its header, so both
 * headers paint that inset in groupedGround themselves: a view drawn upward
 * from the header over the inset, as wide as the header, so in a wide window
 * each pane's header paints only its own part; and, while the window holds
 * one pane, the status bar's own colour, which is what shows where the
 * platform draws the status bar outside the app's window. Nothing changes on
 * the page's ground, and the header itself does not move.
 */

/** The window class, held at expanded while a test asks for it. */
const windowState = { expanded: false };
jest.mock('../src/windowClass', () => {
  const actual = jest.requireActual('../src/windowClass') as typeof import('../src/windowClass');
  return {
    ...actual,
    useWindowClass: () => (windowState.expanded ? 'expanded' : actual.useWindowClass()),
  };
});

import React from 'react';
import { StatusBar, StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider, themeTokens, type Look } from '../src/theme';
import { GroundProvider, type Ground } from '../src/ui/ground';
import { HomeHeader, ScreenHeader } from '../src/ui/primitives';

const TOP = 47;

function metrics(top: number) {
  return {
    frame: { x: 0, y: 0, width: 390, height: 844 },
    insets: { top, left: 0, right: 0, bottom: 34 },
  };
}

const HEADERS = [
  ['ScreenHeader', () => <ScreenHeader title="Account" onBack={() => {}} />],
  ['HomeHeader', () => <HomeHeader title="Settings" />],
] as const;

function render(
  header: () => React.ReactElement,
  {
    ground,
    mode = 'light',
    look = 'blue',
    top = TOP,
  }: { ground?: Ground; mode?: 'light' | 'dark'; look?: Look; top?: number },
) {
  const inner = header();
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics(top)}>
        <ThemeProvider mode={mode} look={look}>
          {ground ? <GroundProvider ground={ground}>{inner}</GroundProvider> : inner}
        </ThemeProvider>
      </SafeAreaProvider>,
    );
  });
  return tree;
}

function strip(tree: ReactTestRenderer.ReactTestRenderer) {
  return tree.root.findAll(
    n => n.props.testID === 'header-inset-ground' && typeof n.type === 'string',
  );
}

/** The header's frame: the first host node it renders. */
function frame(tree: ReactTestRenderer.ReactTestRenderer) {
  return tree.root.findAll(n => typeof n.type === 'string')[0]!;
}

afterEach(() => {
  windowState.expanded = false;
});

describe.each(HEADERS)('%s', (_name, header) => {
  describe.each([
    ['blue', 'light'],
    ['blue', 'dark'],
    ['green', 'light'],
    ['green', 'dark'],
  ] as const)('in the %s theme in %s', (look, mode) => {
    const t = themeTokens(mode, look);

    test('on the grouped ground the top inset above it is painted groupedGround, drawn upward from the header', () => {
      const tree = render(header, { ground: 'grouped', mode, look });
      const found = strip(tree);
      expect(found).toHaveLength(1);
      expect(StyleSheet.flatten(found[0]!.props.style)).toEqual({
        position: 'absolute',
        left: 0,
        right: 0,
        top: -TOP,
        height: TOP,
        backgroundColor: t.color.groupedGround,
      });
      // It belongs to the header: a child of the header's own frame.
      expect(frame(tree).findAll(n => n === found[0])).toHaveLength(1);
      // A drawing only: no touches, nothing for a screen reader.
      expect(found[0]!.props.pointerEvents).toBe('none');
      expect(found[0]!.props.accessibilityElementsHidden).toBe(true);
      expect(found[0]!.props.importantForAccessibility).toBe('no-hide-descendants');
    });

    test('on the grouped ground the status bar takes groupedGround, with the icons’ tone of the mode', () => {
      const tree = render(header, { ground: 'grouped', mode, look });
      const bars = tree.root.findAllByType(StatusBar);
      expect(bars).toHaveLength(1);
      expect(bars[0]!.props.backgroundColor).toBe(t.color.groupedGround);
      expect(bars[0]!.props.barStyle).toBe(
        mode === 'dark' ? 'light-content' : 'dark-content',
      );
    });

    test('on the page’s ground nothing is painted above it and the status bar is left alone', () => {
      for (const ground of [undefined, 'page'] as const) {
        const tree = render(header, { ground, mode, look });
        expect(strip(tree)).toHaveLength(0);
        expect(tree.root.findAllByType(StatusBar)).toHaveLength(0);
      }
    });
  });

  test('the header does not move: its frame is the same on either ground', () => {
    const page = render(header, { ground: 'page' });
    const grouped = render(header, { ground: 'grouped' });
    expect(StyleSheet.flatten(frame(grouped).props.style)).toEqual(
      StyleSheet.flatten(frame(page).props.style),
    );
  });

  test('with no top inset nothing is drawn upward, and the status bar still takes the grouped ground', () => {
    const tree = render(header, { ground: 'grouped', top: 0 });
    expect(strip(tree)).toHaveLength(0);
    expect(tree.root.findAllByType(StatusBar)[0]!.props.backgroundColor).toBe(
      themeTokens('light').color.groupedGround,
    );
  });

  test('in a wide window each pane’s header paints its own part of the inset and leaves the one status bar alone', () => {
    windowState.expanded = true;
    const tree = render(header, { ground: 'grouped' });
    expect(strip(tree)).toHaveLength(1);
    expect(tree.root.findAllByType(StatusBar)).toHaveLength(0);
  });
});
