/**
 * The bottom inset under a screen on the grouped ground that is pushed over
 * the tabs.
 *
 * The app's root paints the safe area's bottom inset, the strip beside the
 * home indicator, in the page's ground. A pushed screen has no tab bar under
 * it, so on the grouped ground it would end in a band of the page's ground.
 * Its header (ScreenHeader) paints that strip in groupedGround: a view placed
 * from the safe-area frame over the bottom inset, as wide as the header, so
 * in a wide window each pane's header paints only its own part. A tab root's
 * header (HomeHeader) paints nothing there, since the tab bar's own ground
 * reaches the screen's edge, and on the page's ground nothing is painted.
 * The strip is placed from the frame, not from the screen, so a screen lifted
 * for the keyboard keeps it where it is, and it stands outside the screen's
 * scroll view, so scrolling does not move it.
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

jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));

import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { SafeAreaProvider, type Metrics } from 'react-native-safe-area-context';
import type { ProfileRow } from '../src/db';
import { ProfileScreen } from '../src/screens/ProfileScreen';
import { ThemeProvider, themeTokens, type Look, type Theme } from '../src/theme';
import { GroundProvider, type Ground } from '../src/ui/ground';
import { HomeHeader, ScreenHeader } from '../src/ui/primitives';

// The live module object, so the spy lands on the binding the keyboard hook
// calls.
const RN: typeof import('react-native') = require('react-native');

/** A phone with a home indicator, as the root safe-area provider reports it. */
const PHONE: Metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

/** The same phone with no home indicator: no bottom inset. */
const NO_INDICATOR: Metrics = { ...PHONE, insets: { ...PHONE.insets, bottom: 0 } };

/** A wide window: two panes under one status bar, over one home indicator. */
const WIDE: Metrics = {
  frame: { x: 0, y: 0, width: 1194, height: 834 },
  insets: { top: 24, left: 0, right: 0, bottom: 20 },
};

/** The height of a docked keyboard on the phone above. */
const KEYBOARD = 336;

const PUSHED = () => <ScreenHeader title="Account" onBack={() => {}} />;
const TAB_ROOT = () => <HomeHeader title="Settings" />;

function render(
  inner: React.ReactElement,
  {
    ground,
    mode = 'light',
    look = 'blue',
    metrics = PHONE,
  }: { ground?: Ground; mode?: 'light' | 'dark'; look?: Look; metrics?: Metrics },
) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <ThemeProvider mode={mode} look={look}>
          {ground ? <GroundProvider ground={ground}>{inner}</GroundProvider> : inner}
        </ThemeProvider>
      </SafeAreaProvider>,
    );
  });
  return tree;
}

/** Every bottom strip under `node`. */
function bottomStrips(node: ReactTestRenderer.ReactTestInstance) {
  return node.findAll(
    n => n.props.testID === 'header-bottom-inset-ground' && typeof n.type === 'string',
  );
}

/** The header's frame: the first host node it renders. */
function frame(tree: ReactTestRenderer.ReactTestRenderer) {
  return tree.root.findAll(n => typeof n.type === 'string')[0]!;
}

/**
 * The strip a pushed header on the grouped ground must draw on a window with
 * these metrics: groupedGround, the bottom inset's height, edge to edge of
 * the header. Its offset counts from the header's top, which stands at the
 * safe area's top edge, so in the window it starts where the bottom inset
 * starts and ends at the foot of the frame.
 */
function expectedStrip(metrics: Metrics, t: Theme) {
  const { frame: f, insets } = metrics;
  return {
    position: 'absolute',
    left: 0,
    right: 0,
    top: f.height - insets.bottom - insets.top,
    height: insets.bottom,
    backgroundColor: t.color.groupedGround,
  };
}

afterEach(() => {
  windowState.expanded = false;
  jest.restoreAllMocks();
});

describe.each([
  ['blue', 'light'],
  ['blue', 'dark'],
  ['green', 'light'],
  ['green', 'dark'],
] as const)('in the %s theme in %s', (look, mode) => {
  const t = themeTokens(mode, look);

  test('a pushed screen’s header on the grouped ground paints the bottom inset in groupedGround, at the inset’s height', () => {
    const tree = render(PUSHED(), { ground: 'grouped', mode, look });
    const found = bottomStrips(tree.root);
    expect(found).toHaveLength(1);
    expect(StyleSheet.flatten(found[0]!.props.style)).toEqual(expectedStrip(PHONE, t));
    // It belongs to the header: a child of the header's own frame.
    expect(frame(tree).findAll(n => n === found[0])).toHaveLength(1);
    // A drawing only: no touches, nothing for a screen reader.
    expect(found[0]!.props.pointerEvents).toBe('none');
    expect(found[0]!.props.accessibilityElementsHidden).toBe(true);
    expect(found[0]!.props.importantForAccessibility).toBe('no-hide-descendants');
  });

  test('a tab root’s header on the grouped ground paints nothing at the bottom: the tab bar paints its own ground there', () => {
    const tree = render(TAB_ROOT(), { ground: 'grouped', mode, look });
    expect(bottomStrips(tree.root)).toHaveLength(0);
  });

  test('on the page’s ground neither header paints the bottom inset', () => {
    for (const header of [PUSHED, TAB_ROOT]) {
      for (const ground of [undefined, 'page'] as const) {
        const tree = render(header(), { ground, mode, look });
        expect(bottomStrips(tree.root)).toHaveLength(0);
      }
    }
  });
});

test('on a phone with no home indicator nothing is drawn at the bottom', () => {
  const tree = render(PUSHED(), { ground: 'grouped', metrics: NO_INDICATOR });
  expect(bottomStrips(tree.root)).toHaveLength(0);
});

test('in a wide window the pushed screen’s header paints the bottom inset of its own pane, and the tab root beside it leaves its own to the tab bar', () => {
  windowState.expanded = true;
  const t = themeTokens('light');
  const tree = render(
    <View>
      <View testID="list-pane">
        <GroundProvider ground="grouped">{TAB_ROOT()}</GroundProvider>
      </View>
      <View testID="detail-pane">
        <GroundProvider ground="grouped">{PUSHED()}</GroundProvider>
      </View>
    </View>,
    { metrics: WIDE },
  );
  const pane = (testID: string) =>
    tree.root.find(n => n.props.testID === testID && typeof n.type === 'string');
  expect(bottomStrips(pane('list-pane'))).toHaveLength(0);
  const found = bottomStrips(pane('detail-pane'));
  expect(found).toHaveLength(1);
  // Edge to edge of its own header, with no width of its own: the pane's
  // width, whatever the pane is given.
  expect(StyleSheet.flatten(found[0]!.props.style)).toEqual(expectedStrip(WIDE, t));
});

test('in a wide window two pushed headers side by side each paint their own pane’s part', () => {
  windowState.expanded = true;
  const tree = render(
    <View>
      <View testID="left-pane">{PUSHED()}</View>
      <View testID="right-pane">{PUSHED()}</View>
    </View>,
    { ground: 'grouped', metrics: WIDE },
  );
  const all = bottomStrips(tree.root);
  expect(all).toHaveLength(2);
  for (const testID of ['left-pane', 'right-pane']) {
    const pane = tree.root.find(n => n.props.testID === testID && typeof n.type === 'string');
    expect(bottomStrips(pane)).toHaveLength(1);
  }
});

describe('a grouped screen that lifts for the keyboard and scrolls', () => {
  const PROFILE: ProfileRow = {
    userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
    registrationId: 7,
    displayName: 'Ana',
    about: '',
    avatarB64: '',
    profileVersion: 1,
  };

  /** Every registered handler for the event, invoked. */
  function emit(event: string, payload: unknown) {
    const calls = (RN.Keyboard.addListener as unknown as jest.Mock).mock.calls;
    for (const [name, handler] of calls) {
      if (name === event) ReactTestRenderer.act(() => handler(payload));
    }
  }

  /** A keyboard docked at the foot of the test window. */
  function docked() {
    const { width, height } = RN.Dimensions.get('window');
    return {
      endCoordinates: { screenX: 0, screenY: height - KEYBOARD, width, height: KEYBOARD },
    };
  }

  /** The screen root's lift for the keyboard: its paddingBottom. */
  function lift(tree: ReactTestRenderer.ReactTestRenderer): unknown {
    return StyleSheet.flatten(frame(tree).props.style).paddingBottom;
  }

  test('the profile keeps its bottom strip where it is with the keyboard open, outside its scroll view', async () => {
    jest.spyOn(RN.Keyboard, 'addListener');
    const t = themeTokens('light');
    const tree = render(
      <ProfileScreen profile={PROFILE} onBack={jest.fn()} onProfileChanged={jest.fn()} />,
      {},
    );
    await ReactTestRenderer.act(async () => {});
    const before = bottomStrips(tree.root);
    expect(before).toHaveLength(1);
    expect(StyleSheet.flatten(before[0]!.props.style)).toEqual(expectedStrip(PHONE, t));

    emit('keyboardWillChangeFrame', docked());
    // The screen lifted its content above the keyboard...
    expect(lift(tree)).toBe(KEYBOARD - PHONE.insets.bottom);
    // ...and the strip stayed over the bottom inset, under the keyboard.
    const open = bottomStrips(tree.root);
    expect(open).toHaveLength(1);
    expect(StyleSheet.flatten(open[0]!.props.style)).toEqual(expectedStrip(PHONE, t));

    // No scroll view holds it, so scrolling cannot move it.
    for (const scroll of tree.root.findAllByType(ScrollView)) {
      expect(bottomStrips(scroll)).toHaveLength(0);
    }

    await ReactTestRenderer.act(() => tree.unmount());
  });
});
