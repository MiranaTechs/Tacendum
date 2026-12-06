/**
 * Settings › Appearance offers the colour theme under the choice of light,
 * dark or the phone's setting: a second row in the same drawing, labelled
 * Color, with Blue and Green in that order. Choosing applies at once and is
 * stored on the device. The Settings root's Appearance row keeps showing the
 * mode. A duress session offers the same row, and a pick there is the
 * device's, as everywhere else.
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import {
  lookChoice,
  setAppearanceChoice,
  setLookChoice,
} from '../src/appearance';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { session } from '../src/session';
import { ThemeProvider, themeTokens } from '../src/theme';
import { CHIP_SELECTED_EDGE, ChoiceRow } from '../src/ui/ChoiceRow';
import { LookChoiceRow } from '../src/ui/LookChoiceRow';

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

const stored = (
  jest.requireMock('react-native/Libraries/Settings/Settings') as {
    default: { store: Map<string, unknown> };
  }
).default.store;

type Tree = ReactTestRenderer.ReactTestRenderer;
type Node = ReactTestRenderer.ReactTestInstance;

afterEach(() => {
  session.setMode('real');
  setLookChoice('blue');
  setAppearanceChoice('light');
  stored.clear();
});

async function renderSettings(
  section: 'appearance' | null = 'appearance',
  mode: 'light' | 'dark' = 'light',
): Promise<Tree> {
  let tree!: Tree;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode}>
        <SettingsScreen
          onBack={() => {}}
          onOpenLinkedDevices={() => {}}
          onOpenAccountEmail={() => {}}
        />
      </ThemeProvider>,
    );
  });
  if (section) await press(tree, `settings-category-${section}`);
  return tree;
}

/** The button carrying a testID (the host view shares it). */
function control(tree: Tree, testID: string): Node {
  const node = tree.root
    .findAllByProps({ testID })
    .find(
      n =>
        typeof n.props.onPress === 'function' &&
        n.props.accessibilityRole === 'button',
    );
  if (!node) throw new Error(`No pressable ${testID}`);
  return node;
}

async function press(tree: Tree, testID: string): Promise<void> {
  await ReactTestRenderer.act(async () => {
    control(tree, testID).props.onPress();
  });
}

/** The words under a node, in reading order. */
function words(node: Node): string[] {
  return node.findAllByType(Text).map(n => String(n.props.children));
}

/** The Color row: one element, found by its own testID. */
function lookRow(tree: Tree): Node {
  const rows = tree.root.findAll(
    n => n.props.testID === 'settings-look' && typeof n.type === 'string',
  );
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

/** The chips of a row, in reading order: their testIDs. */
function chipIDs(node: Node, prefix: string): string[] {
  return node
    .findAll(
      n =>
        typeof n.type === 'string' &&
        typeof n.props.testID === 'string' &&
        n.props.testID.startsWith(`${prefix}-`),
    )
    .map(n => n.props.testID as string);
}

/** The drawn chip: the host view under the pressable. */
function chipStyle(tree: Tree, testID: string): Record<string, number | string> {
  const host = tree.root.findAll(
    n => n.props.testID === testID && typeof n.type === 'string',
  )[0]!;
  return StyleSheet.flatten(host.props.style) as Record<string, number | string>;
}

test('Settings › Appearance offers Color under Theme, with Blue and then Green', async () => {
  const tree = await renderSettings();
  const row = lookRow(tree);
  expect(words(row)).toEqual(['Color', 'Blue', 'Green']);
  expect(chipIDs(row, 'settings-look')).toEqual(['settings-look-blue', 'settings-look-green']);

  // Under the Theme row, in the same cell.
  const order = tree.root
    .findAll(
      n =>
        typeof n.type === 'string' &&
        ['settings-appearance-system', 'settings-look'].includes(n.props.testID),
    )
    .map(n => n.props.testID as string);
  expect(order).toEqual(['settings-appearance-system', 'settings-look']);
  const choiceRows = tree.root.findAllByType(ChoiceRow).map(n => n.props.label as string);
  expect(choiceRows).toEqual(['Theme', 'Color']);
  await ReactTestRenderer.act(async () => tree.unmount());
});

test('the Color row is drawn as the Theme row is, with the hairline between them', async () => {
  const tree = await renderSettings();
  const t = themeTokens('light');
  const [theme, color] = tree.root.findAllByType(ChoiceRow);
  expect(theme!.props.first).not.toBe(false);
  expect(color!.props.first).toBe(false);
  // The row body under the label draws the hairline at its top.
  const bodies = (row: Node) =>
    row
      .findAll(n => typeof n.type === 'string')
      .map(n => StyleSheet.flatten(n.props.style) as Record<string, unknown>)
      .filter(style => style?.borderTopWidth !== undefined);
  expect(bodies(color!)[0]).toMatchObject({
    borderTopWidth: t.hairline,
    borderTopColor: t.color.lineSoft,
  });
  expect(bodies(theme!)[0]).toMatchObject({ borderTopWidth: 0 });
  await ReactTestRenderer.act(async () => tree.unmount());
});

test('the chosen colour is selected for the eye and for the screen reader, in both modes', async () => {
  setLookChoice('green');
  for (const mode of ['light', 'dark'] as const) {
    const t = themeTokens(mode);
    const tree = await renderSettings('appearance', mode);
    const on = control(tree, 'settings-look-green');
    const off = control(tree, 'settings-look-blue');
    expect(on.props.accessibilityRole).toBe('button');
    expect(on.props.accessibilityState).toEqual({ selected: true });
    expect(off.props.accessibilityState).toEqual({ selected: false });
    expect(chipStyle(tree, 'settings-look-green')).toMatchObject({
      borderWidth: CHIP_SELECTED_EDGE,
      borderColor: t.color.pineLine,
    });
    expect(chipStyle(tree, 'settings-look-blue')).toMatchObject({
      borderWidth: t.hairline,
      borderColor: t.color.lineSoft,
    });
    for (const id of ['settings-look-blue', 'settings-look-green']) {
      // A finger high, and its label in the button role's limit.
      expect(Number(chipStyle(tree, id).minHeight)).toBeGreaterThanOrEqual(44);
      const label = control(tree, id).findByType(Text);
      expect(label.props.maxFontSizeMultiplier).toBe(1.6);
    }
    await ReactTestRenderer.act(async () => tree.unmount());
  }
});

test('choosing applies at once and is stored on the device', async () => {
  const tree = await renderSettings();
  expect(lookChoice()).toBe('blue');
  expect(control(tree, 'settings-look-blue').props.accessibilityState).toEqual({ selected: true });

  await press(tree, 'settings-look-green');
  expect(lookChoice()).toBe('green');
  expect(stored.get('tacendum.look')).toBe('green');
  expect(control(tree, 'settings-look-green').props.accessibilityState).toEqual({ selected: true });
  expect(control(tree, 'settings-look-blue').props.accessibilityState).toEqual({ selected: false });

  await press(tree, 'settings-look-blue');
  expect(lookChoice()).toBe('blue');
  expect(stored.get('tacendum.look')).toBe('blue');
  // The appearance choice is not touched.
  expect(stored.has('tacendum.appearance')).toBe(false);
  await ReactTestRenderer.act(async () => tree.unmount());
});

test('the Settings root’s Appearance row keeps showing the mode after a colour is chosen', async () => {
  setAppearanceChoice('dark');
  const tree = await renderSettings(null);
  const value = () =>
    control(tree, 'settings-category-appearance').props.accessibilityValue;
  expect(value()).toEqual({ text: 'Dark' });

  await press(tree, 'settings-category-appearance');
  await press(tree, 'settings-look-green');
  await press(tree, 'settings-back');

  expect(value()).toEqual({ text: 'Dark' });
  expect(words(control(tree, 'settings-category-appearance'))).toEqual(['Appearance', 'Dark']);
  await ReactTestRenderer.act(async () => tree.unmount());
});

test('a duress session offers the same row, and a pick there is stored for the device', async () => {
  const real = await renderSettings();
  const realRow = { words: words(lookRow(real)), chips: chipIDs(lookRow(real), 'settings-look') };
  await ReactTestRenderer.act(async () => real.unmount());

  session.setMode('duress');
  const coerced = await renderSettings();
  expect({ words: words(lookRow(coerced)), chips: chipIDs(lookRow(coerced), 'settings-look') }).toEqual(
    realRow,
  );
  await press(coerced, 'settings-look-green');
  expect(lookChoice()).toBe('green');
  expect(stored.get('tacendum.look')).toBe('green');
  await ReactTestRenderer.act(async () => coerced.unmount());
});

test('the row follows a choice made while it is on screen', async () => {
  let tree!: Tree;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<LookChoiceRow />);
  });
  expect(control(tree, 'settings-look-blue').props.accessibilityState).toEqual({ selected: true });
  await ReactTestRenderer.act(async () => {
    setLookChoice('green');
  });
  expect(control(tree, 'settings-look-green').props.accessibilityState).toEqual({ selected: true });
  await ReactTestRenderer.act(async () => tree.unmount());
});
