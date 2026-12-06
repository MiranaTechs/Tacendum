/**
 * The app draws the stored colour theme from its first frame, and redraws at
 * once, with no restart, when the choice changes. With nothing stored it is
 * blue.
 *
 * Each case launches a fresh copy of the app over a `Settings` that holds
 * what the case says is stored, the order a launch has: the stored value is
 * there before the bundle runs. React and the renderer come from the same
 * fresh module registry as the app, so the case unmounts its own tree.
 */

import type ReactTestRendererType from 'react-test-renderer';

jest.mock('react-native/Libraries/Settings/Settings', () => {
  const store = new Map<string, unknown>();
  return {
    __esModule: true,
    default: {
      get: jest.fn((key: string) => store.get(key)),
      set: jest.fn((values: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(values)) {
          store.set(key, value);
        }
      }),
      store,
    },
  };
});

// The App graph pays react-native's lazy-getter cost cold on first render.
jest.setTimeout(60_000);

type Renderer = typeof ReactTestRendererType;
type Tree = ReactTestRendererType.ReactTestRenderer;
type Node = ReactTestRendererType.ReactTestInstance;
type Theme = import('../src/theme').Theme;
type Nav = (route: { name: string; [key: string]: unknown }) => void;

interface Launched {
  tree: Tree;
  renderer: Renderer;
  theme: typeof import('../src/theme');
  appearance: typeof import('../src/appearance');
  session: typeof import('../src/session').session;
  /** The `look` the provider was handed on each render, in order. */
  looks: string[];
  /** The tokens the provider handed down on each render, in order. */
  provided: Theme[];
  nav: Nav;
}

const mounted: { tree: Tree; renderer: Renderer }[] = [];

afterEach(() => {
  for (const { tree, renderer } of mounted.splice(0)) {
    renderer.act(() => tree.unmount());
  }
});

async function launchWith(stored: Record<string, unknown>): Promise<Launched> {
  jest.resetModules();
  const settings = (
    jest.requireMock('react-native/Libraries/Settings/Settings') as {
      default: { store: Map<string, unknown> };
    }
  ).default;
  for (const [key, value] of Object.entries(stored)) {
    settings.store.set(key, value);
  }
  const React = require('react') as typeof import('react');
  const renderer = require('react-test-renderer') as Renderer;
  const theme = require('../src/theme') as typeof import('../src/theme');
  // Every render of the provider is recorded on its way through, so the
  // first frame can be read apart from what an effect did after it.
  const looks: string[] = [];
  const provided: Theme[] = [];
  const Provider = theme.ThemeProvider;
  jest.spyOn(theme, 'ThemeProvider').mockImplementation(props => {
    looks.push(props.look ?? 'none');
    const element = Provider(props);
    provided.push(element.props.value);
    return element;
  });
  const appearance = require('../src/appearance') as typeof import('../src/appearance');
  const { session } = require('../src/session') as typeof import('../src/session');
  const App = (require('../App') as { default: React.ComponentType }).default;
  let tree!: Tree;
  await renderer.act(async () => {
    tree = renderer.create(React.createElement(App));
  });
  await renderer.act(async () => {});
  mounted.push({ tree, renderer });
  const nav = (globalThis as unknown as Record<string, unknown>).TacendumDevNav as Nav;
  return { tree, renderer, theme, appearance, session, looks, provided, nav };
}

/** The tokens the app's provider hands every screen below it, now. */
function providedTheme(launched: Launched): Theme {
  expect(launched.provided.length).toBeGreaterThan(0);
  return launched.provided[launched.provided.length - 1]!;
}

/** The app's root status bar: the first one, outside every cover. */
function statusBarGround(launched: Launched): string {
  const { StatusBar } = require('react-native') as typeof import('react-native');
  return launched.tree.root.findAllByType(StatusBar)[0]!.props.backgroundColor;
}

/** Every colour a host element under `node` is drawn with. */
function colorsUnder(node: Node): Set<string> {
  const { StyleSheet } = require('react-native') as typeof import('react-native');
  const out = new Set<string>();
  for (const host of node.findAll(n => typeof n.type === 'string')) {
    const style = (StyleSheet.flatten(host.props.style) ?? {}) as Record<string, unknown>;
    for (const key of ['color', 'backgroundColor', 'borderColor', 'tintColor']) {
      if (typeof style[key] === 'string') out.add(style[key] as string);
    }
    for (const key of ['color', 'fill', 'stroke']) {
      if (typeof host.props[key] === 'string') out.add(host.props[key] as string);
    }
  }
  return out;
}

/** The values one colour table carries and the other does not. */
function onlyIn(theme: Theme, other: Theme): Set<string> {
  const theirs = new Set(Object.values(other.color));
  return new Set(Object.values(theme.color).filter(value => !theirs.has(value)));
}

test('with a stored green the first frame is green', async () => {
  const launched = await launchWith({ 'tacendum.look': 'green' });
  const { themeTokens } = launched.theme;

  expect(launched.looks[0]).toBe('green');
  expect(launched.looks).not.toContain('blue');
  expect(providedTheme(launched)).toBe(themeTokens('light', 'green'));
});

test('with a stored green and dark the status bar takes the green dark ground', async () => {
  const launched = await launchWith({
    'tacendum.look': 'green',
    'tacendum.appearance': 'dark',
  });
  const { themeTokens } = launched.theme;
  expect(providedTheme(launched)).toBe(themeTokens('dark', 'green'));
  expect(statusBarGround(launched)).toBe(themeTokens('dark', 'green').color.paperGround);
  // The two dark grounds differ, so the bar is not blue's by accident.
  expect(themeTokens('dark', 'green').color.paperGround).not.toBe(
    themeTokens('dark', 'blue').color.paperGround,
  );
});

test('with nothing stored, or a value that is not one of the two, the app is blue', async () => {
  for (const stored of [{}, { 'tacendum.look': 'red' }]) {
    const launched = await launchWith(stored);
    const { themeTokens } = launched.theme;
    expect(launched.looks[0]).toBe('blue');
    expect(providedTheme(launched)).toBe(themeTokens('light', 'blue'));
  }
});

test('a choice redraws the app at once, in both modes, and the status bar with it', async () => {
  const launched = await launchWith({ 'tacendum.appearance': 'dark' });
  const { themeTokens } = launched.theme;
  expect(providedTheme(launched)).toBe(themeTokens('dark', 'blue'));

  await launched.renderer.act(async () => {
    launched.appearance.setLookChoice('green');
  });
  expect(providedTheme(launched)).toBe(themeTokens('dark', 'green'));
  expect(statusBarGround(launched)).toBe(themeTokens('dark', 'green').color.paperGround);

  await launched.renderer.act(async () => {
    launched.appearance.setAppearanceChoice('light');
  });
  expect(providedTheme(launched)).toBe(themeTokens('light', 'green'));

  await launched.renderer.act(async () => {
    launched.appearance.setLookChoice('blue');
  });
  expect(providedTheme(launched)).toBe(themeTokens('light', 'blue'));
});

test('the lock screen draws in the stored colour theme, and so does a screen of the duress session', async () => {
  const launched = await launchWith({
    'tacendum.look': 'green',
    'tacendum.appearance': 'dark',
  });
  const { themeTokens } = launched.theme;
  const green = themeTokens('dark', 'green');
  const blue = themeTokens('dark', 'blue');
  /** Green's own values are drawn, and none of blue's. */
  const drawsGreen = (colors: Set<string>) => {
    expect([...colors].filter(value => onlyIn(green, blue).has(value))).not.toEqual([]);
    expect([...colors].filter(value => onlyIn(blue, green).has(value))).toEqual([]);
  };

  await launched.renderer.act(async () => {
    launched.nav({ name: 'locked' });
  });
  drawsGreen(colorsUnder(launched.tree.root.findByProps({ testID: 'lock-screen' })));

  await launched.renderer.act(async () => {
    launched.session.setMode('duress');
    launched.nav({ name: 'chats' });
  });
  expect(launched.tree.root.findAllByProps({ testID: 'lock-screen' })).toEqual([]);
  expect(providedTheme(launched)).toBe(green);
  drawsGreen(colorsUnder(launched.tree.root));
});

test('choosing Green in Settings › Appearance changes the tokens every screen reads, and Blue changes them back', async () => {
  const launched = await launchWith({});
  const { themeTokens } = launched.theme;
  await launched.renderer.act(async () => {
    launched.nav({ name: 'settings', section: 'appearance' });
  });
  const chip = (testID: string) =>
    launched.tree.root
      .findAllByProps({ testID })
      .find(n => typeof n.props.onPress === 'function')!;

  await launched.renderer.act(async () => {
    chip('settings-look-green').props.onPress();
  });
  expect(providedTheme(launched)).toBe(themeTokens('light', 'green'));
  expect(chip('settings-look-green').props.accessibilityState).toEqual({ selected: true });

  await launched.renderer.act(async () => {
    chip('settings-look-blue').props.onPress();
  });
  expect(providedTheme(launched)).toBe(themeTokens('light', 'blue'));
});
