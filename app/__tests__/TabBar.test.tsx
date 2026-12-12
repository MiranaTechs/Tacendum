/**
 * The home tab rail.
 *
 *  - three tabs, Chats, Calls and Settings, in that order, each labelled;
 *  - the label is the tabLabel role (tabLabelSelected for the chosen tab)
 *    with a Dynamic Type cap: a rail is a fixed frame, and an uncapped label
 *    grows far past it at accessibility sizes;
 *  - the icons come from the shared icon family, never a text character;
 *  - the chosen tab is not colour-only: its icon is the filled shape where
 *    the others are outlines, it stands on a pill, and the tab says it is
 *    selected;
 *  - the raised layer holds the selected pill and every inactive tab
 *    against the bar ground in both themes and both appearances.
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import {
  ThemeProvider,
  themeTokens,
  type Look,
  type Theme,
} from '../src/theme';
import { Icon } from '../src/ui/Icon';
import { TabBar, type HomeTab } from '../src/ui/TabBar';

/**
 * In the blue theme the unselected ink holds the same value as the muted
 * ink, so a test reading that theme alone cannot tell which token the bar
 * took. Off (null) unless a test sets values that differ; the live theme is
 * otherwise passed through untouched.
 */
let mockColours: Partial<Theme['color']> | null = null;
jest.mock('../src/theme', () => {
  const actual = jest.requireActual(
    '../src/theme',
  ) as typeof import('../src/theme');
  return {
    ...actual,
    useTheme: () => {
      const live = actual.useTheme();
      return mockColours
        ? { ...live, color: { ...live.color, ...mockColours } }
        : live;
    },
  };
});

const theme = themeTokens();

const THEMES = [
  ['blue', 'light'],
  ['blue', 'dark'],
  ['green', 'light'],
  ['green', 'dark'],
] as const;

async function render(
  active: HomeTab,
  onSelect: jest.Mock = jest.fn(),
  mode: 'light' | 'dark' = 'light',
  look: Look = 'blue',
  unreadChats = 0,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode} look={look}>
        <TabBar active={active} onSelect={onSelect} unreadChats={unreadChats} />
      </ThemeProvider>,
    );
  });
  return tree;
}

/** The label a tab draws, by the tab's label. */
function labelOf(tree: ReactTestRenderer.ReactTestRenderer, label: string) {
  return tab(tree, label).findByType(Text);
}

/** The tab element itself — the composite carrying the tab role. */
function tab(tree: ReactTestRenderer.ReactTestRenderer, label: string) {
  return tree.root.find(
    n =>
      n.props.accessibilityRole === 'tab' &&
      n.props.accessibilityLabel === label,
  );
}

/** The icon a tab draws, by the tab's label. */
function iconOf(tree: ReactTestRenderer.ReactTestRenderer, label: string) {
  return tab(tree, label).findByType(Icon);
}

/** The box behind a tab's icon, drawn as a pill when the tab is selected. */
function pillOf(tree: ReactTestRenderer.ReactTestRenderer, key: HomeTab) {
  const node = tree.root.find(
    n => n.props.testID === `tab-pill-${key}` && typeof n.type === 'string',
  );
  return {
    node,
    style: StyleSheet.flatten(node.props.style) as Record<string, unknown>,
  };
}

function railStyle(tree: ReactTestRenderer.ReactTestRenderer) {
  const rail = tree.root.find(
    n => typeof n.type === 'string' && n.props.accessibilityRole === 'tablist',
  );
  return StyleSheet.flatten(rail.props.style) as Record<string, unknown>;
}

const badge = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root.findAll(
    n => n.props.testID === 'tab-badge-chats' && typeof n.type === 'string',
  );

test('three tabs in order, Chats, Calls, Settings, each with its label under its icon', async () => {
  const tree = await render('chats');
  const tabs = tree.root.findAll(
    n =>
      n.props.accessibilityRole === 'tab' &&
      typeof n.props.onPress === 'function',
  );
  expect(tabs.map(n => n.props.accessibilityLabel)).toEqual([
    'Chats',
    'Calls',
    'Settings',
  ]);
  expect(tabs.map(n => n.props.testID)).toEqual([
    'tab-chats',
    'tab-calls',
    'tab-settings',
  ]);
  for (const node of tabs) {
    expect(node.findAllByType(Icon)).toHaveLength(1);
    expect(node.findAllByType(Text)).toHaveLength(1);
  }
});

test('a resting label takes tabLabel and the selected one tabLabelSelected; each stops growing at 1.6× and shrinks to fit one line', async () => {
  const tree = await render('chats');
  const labels = tree.root.findAllByType(Text);
  expect(labels.map(l => l.props.children)).toEqual([
    'Chats',
    'Calls',
    'Settings',
  ]);
  expect(StyleSheet.flatten(labels[0]!.props.style)).toMatchObject(
    theme.type.tabLabelSelected,
  );
  for (const label of labels.slice(1)) {
    expect(StyleSheet.flatten(label.props.style)).toMatchObject(
      theme.type.tabLabel,
    );
  }
  for (const label of labels) {
    expect(label.props.maxFontSizeMultiplier).toBe(1.6);
    expect(label.props.numberOfLines).toBe(1);
    expect(label.props.adjustsFontSizeToFit).toBe(true);
    expect(label.props.minimumFontScale).toBe(0.7);
  }
});

describe.each(THEMES)('the %s theme in %s', (look, mode) => {
  const t = themeTokens(mode, look);

  test('the floating bar uses a rounded layer with a fine border and full-height targets', async () => {
    const tree = await render('chats', jest.fn(), mode, look);
    expect(railStyle(tree)).toMatchObject({
      backgroundColor: t.color.paperLayer,
      borderWidth: t.hairline,
      borderColor: t.color.lineSoft,
      borderRadius: t.radius.circle,
    });
    for (const label of ['Chats', 'Calls', 'Settings']) {
      const style = StyleSheet.flatten(tab(tree, label).props.style);
      // A floor, so larger text grows the row instead of clipping it.
      expect(style.minHeight).toBe(t.layout.tabBarHeight);
      expect(style.height).toBeUndefined();
      expect(iconOf(tree, label).props.size).toBe(t.layout.icon.tab);
    }
  });

  test('the selected tab: its filled icon in onAccentTint on an accentTint pill, its label in onAccentTint', async () => {
    const tree = await render('chats', jest.fn(), mode, look);
    expect(pillOf(tree, 'chats').style).toMatchObject({
      width: t.layout.tabPill.width,
      height: t.layout.tabPill.height,
      borderRadius: t.radius.tabPill,
    });
    expect(StyleSheet.flatten(tab(tree, 'Chats').props.style)).toMatchObject({
      backgroundColor: t.color.accentTint,
      borderRadius: t.radius.circle,
    });
    // The icon stands inside the pill.
    expect(pillOf(tree, 'chats').node.findAllByType(Icon)).toHaveLength(1);
    expect(iconOf(tree, 'Chats').props.name).toBe('chatbubbles');
    expect(iconOf(tree, 'Chats').props.color).toBe(t.color.onAccentTint);
    expect(
      StyleSheet.flatten(labelOf(tree, 'Chats').props.style),
    ).toMatchObject({
      ...t.type.tabLabelSelected,
      color: t.color.onAccentTint,
    });
  });

  test('every other tab: the outline icon and the label in tabInactive, its pill’s box there without a fill', async () => {
    const tree = await render('chats', jest.fn(), mode, look);
    /** A pill's box: its style without its fill. */
    const boxOf = (style: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(style).filter(([k]) => k !== 'backgroundColor'),
      );
    const selected = pillOf(tree, 'chats').style;
    for (const [key, label] of [
      ['calls', 'Calls'],
      ['settings', 'Settings'],
    ] as const) {
      const resting = pillOf(tree, key).style;
      expect(
        StyleSheet.flatten(tab(tree, label).props.style).backgroundColor,
      ).toBeUndefined();
      // The same box as the selected tab's pill: nothing moves when the
      // selection changes.
      expect(boxOf(resting)).toEqual(boxOf(selected));
      expect(iconOf(tree, label).props.color).toBe(t.color.tabInactive);
      expect(
        StyleSheet.flatten(labelOf(tree, label).props.style),
      ).toMatchObject({
        ...t.type.tabLabel,
        color: t.color.tabInactive,
      });
    }
  });

  test('the Chats count: an accent pill with onPine digits in tabBadge, the badge’s height and at least as wide, round, over the pill’s top edge', async () => {
    const tree = await render('calls', jest.fn(), mode, look, 4);
    const [count] = badge(tree);
    expect(count).toBeDefined();
    const style = StyleSheet.flatten(count!.props.style) as Record<
      string,
      unknown
    >;
    expect(style).toMatchObject({
      backgroundColor: t.color.pine,
      minHeight: t.layout.tabBadge,
      minWidth: t.layout.tabBadge,
      borderRadius: t.radius.circle,
      position: 'absolute',
      top: -t.space.s3,
    });
    // It hangs on the pill that holds the icon, past the icon's centre.
    expect(pillOf(tree, 'chats').node.findAll(n => n === count)).toHaveLength(
      1,
    );
    expect(style.start as number).toBeGreaterThan(t.layout.tabPill.width / 2);
    expect((style.start as number) + t.layout.tabBadge).toBeLessThanOrEqual(
      t.layout.tabPill.width,
    );
    const digits = count!.findAllByType(Text)[0]!;
    expect(StyleSheet.flatten(digits.props.style)).toMatchObject({
      ...t.type.tabBadge,
      color: t.color.onPine,
    });
  });
});

test('the raised layer sits on barGround with tabInactive labels', async () => {
  mockColours = { barGround: '#0A0B0C', tabInactive: '#1A1B1C' };
  try {
    const tree = await render('calls');
    const background = tree.root.findByProps({ testID: 'tab-background' });
    expect(StyleSheet.flatten(background.props.style).backgroundColor).toBe(
      '#0A0B0C',
    );
    for (const label of ['Chats', 'Settings']) {
      expect(iconOf(tree, label).props.color).toBe('#1A1B1C');
      expect(StyleSheet.flatten(labelOf(tree, label).props.style).color).toBe(
        '#1A1B1C',
      );
    }
    expect(iconOf(tree, 'Calls').props.color).toBe(theme.color.onAccentTint);
  } finally {
    mockColours = null;
  }
});

test('the top of each tab leaves room for the half of the count that stands over the pill', async () => {
  const tree = await render('chats');
  for (const label of ['Chats', 'Calls', 'Settings']) {
    const style = StyleSheet.flatten(tab(tree, label).props.style);
    expect(style.paddingTop).toBeGreaterThanOrEqual(theme.layout.tabBadge / 2);
  }
});

test('no text character stands in for an icon anywhere in the rail', async () => {
  const tree = await render('chats');
  const glyphText = tree.root
    .findAllByType(Text)
    .map(n => String(n.props.children))
    .filter(s => /[^A-Za-z]/.test(s));
  expect(glyphText).toEqual([]);
});

test.each([
  ['chats', 'Chats', 'chatbubbles', 'chatbubbles-outline'],
  ['calls', 'Calls', 'call', 'call-outline'],
  ['settings', 'Settings', 'settings', 'settings-outline'],
] as const)(
  'the %s tab draws the filled icon when selected and the outline at rest',
  async (key, label, filled, outline) => {
    const selected = await render(key);
    expect(iconOf(selected, label).props.name).toBe(filled);
    expect(iconOf(selected, label).props.color).toBe(theme.color.onAccentTint);
    expect(
      StyleSheet.flatten(tab(selected, label).props.style).backgroundColor,
    ).toBe(theme.color.accentTint);
    expect(tab(selected, label).props.accessibilityState).toEqual({
      selected: true,
    });

    const other: HomeTab = key === 'chats' ? 'calls' : 'chats';
    const resting = await render(other);
    expect(iconOf(resting, label).props.name).toBe(outline);
    expect(iconOf(resting, label).props.color).toBe(theme.color.tabInactive);
    expect(
      StyleSheet.flatten(tab(resting, label).props.style).backgroundColor,
    ).toBeUndefined();
    expect(tab(resting, label).props.accessibilityState).toEqual({
      selected: false,
    });
  },
);

test('selection is not colour-only: exactly one tab is selected, and only its icon is filled', async () => {
  const tree = await render('settings');
  const names = ['Chats', 'Calls', 'Settings'].map(
    label => iconOf(tree, label).props.name as string,
  );
  expect(names).toEqual(['chatbubbles-outline', 'call-outline', 'settings']);
  const selected = ['Chats', 'Calls', 'Settings'].filter(
    label => tab(tree, label).props.accessibilityState.selected,
  );
  expect(selected).toEqual(['Settings']);
  // The underline the rail used to draw is gone.
  expect(
    tree.root.findAll(n => /^tab-rule-/.test(String(n.props.testID))),
  ).toEqual([]);
});

test('every tab keeps a 44-point target', async () => {
  const tree = await render('chats');
  for (const label of ['Chats', 'Calls', 'Settings']) {
    const style = StyleSheet.flatten(tab(tree, label).props.style);
    expect(style.minHeight).toBeGreaterThanOrEqual(44);
  }
});

test('a tap selects, Settings included', async () => {
  const onSelect = jest.fn();
  const tree = await render('chats', onSelect);
  await ReactTestRenderer.act(async () => {
    tab(tree, 'Calls').props.onPress();
  });
  expect(onSelect).toHaveBeenCalledWith('calls');
  await ReactTestRenderer.act(async () => {
    tab(tree, 'Settings').props.onPress();
  });
  expect(onSelect).toHaveBeenLastCalledWith('settings');
});

describe('the Chats tab’s unread count', () => {
  async function renderCount(unreadChats: number) {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(
        <TabBar
          active="settings"
          onSelect={jest.fn()}
          unreadChats={unreadChats}
        />,
      );
    });
    return tree;
  }

  test('none is drawn or spoken at zero', async () => {
    const tree = await renderCount(0);
    expect(badge(tree)).toHaveLength(0);
    expect(tab(tree, 'Chats')).toBeDefined();
  });

  test('a count is drawn on the Chats icon and spoken as part of the tab’s name', async () => {
    const tree = await renderCount(3);
    expect(badge(tree)).toHaveLength(1);
    expect(
      badge(tree)[0]!
        .findAllByType(Text)
        .map(n => n.props.children),
    ).toEqual(['3']);
    const chats = tab(tree, 'Chats, 3 unread chats');
    expect(chats.props.testID).toBe('tab-chats');
    // The badge itself is silent: the tab's name already carries the number.
    expect(badge(tree)[0]!.props.accessibilityElementsHidden).toBe(true);
    expect(badge(tree)[0]!.props.importantForAccessibility).toBe(
      'no-hide-descendants',
    );
    // Only the Chats tab counts.
    expect(tab(tree, 'Calls')).toBeDefined();
    expect(tab(tree, 'Settings')).toBeDefined();
  });

  test('one chat is said in the singular, and a large count is capped on glass but not when spoken', async () => {
    expect(tab(await renderCount(1), 'Chats, 1 unread chat')).toBeDefined();
    const many = await renderCount(140);
    expect(
      badge(many)[0]!
        .findAllByType(Text)
        .map(n => n.props.children),
    ).toEqual(['99+']);
    expect(tab(many, 'Chats, 140 unread chats')).toBeDefined();
  });

  test('the count is drawn in the accent with onPine digits', async () => {
    const tree = await renderCount(2);
    const style = StyleSheet.flatten(badge(tree)[0]!.props.style);
    expect(style.backgroundColor).toBe(theme.color.pine);
    expect(style.backgroundColor).not.toBe(theme.color.danger);
    const digits = StyleSheet.flatten(
      badge(tree)[0]!.findAllByType(Text)[0]!.props.style,
    );
    expect(digits.color).toBe(theme.color.onPine);
  });

  test('the digits keep their own cap of 1.5× and one line', async () => {
    const tree = await renderCount(7);
    const digits = badge(tree)[0]!.findAllByType(Text)[0]!;
    expect(digits.props.maxFontSizeMultiplier).toBe(1.5);
    expect(digits.props.numberOfLines).toBe(1);
  });
});
