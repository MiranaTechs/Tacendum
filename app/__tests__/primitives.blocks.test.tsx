/**
 * The shared building blocks in primitives.tsx: the sizes and type roles they
 * draw at, how far their words grow with the system text size, and the props,
 * testIDs and accessibility that callers rely on.
 */
jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { spellId } from '../src/person';
import { profileIdText } from '../src/screens/ProfileScreen';
import { ThemeProvider, themeTokens } from '../src/theme';
import { Icon } from '../src/ui/Icon';
import {
  HomeHeader,
  IdentityRow,
  OutlineButton,
  PrimaryButton,
  ScreenHeader,
  TextAction,
} from '../src/ui/primitives';

const t = themeTokens();

function render(element: React.ReactElement) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(element);
  });
  return tree;
}

/** A Pressable's resolved style at rest (its style prop is a function). */
function restStyle(node: ReactTestRenderer.ReactTestInstance) {
  const style = node.props.style;
  return StyleSheet.flatten(
    typeof style === 'function' ? style({ pressed: false }) : style,
  ) as Record<string, unknown>;
}

/** The pressable a testID names: the node that carries onPress and the role. */
function pressable(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  return tree.root.findAll(
    n =>
      n.props.testID === testID &&
      typeof n.props.onPress === 'function' &&
      n.props.accessibilityRole === 'button',
  )[0]!;
}

function label(node: ReactTestRenderer.ReactTestInstance) {
  return node.findByType(Text);
}

describe('PrimaryButton', () => {
  test('is the button height and radius, its label in the button role, growing to 1.6x', () => {
    const tree = render(<PrimaryButton label="Create account" onPress={() => {}} testID="go" />);
    const button = pressable(tree, 'go');
    expect(restStyle(button)).toMatchObject({
      minHeight: t.layout.buttonHeight,
      borderRadius: t.radius.button,
    });
    const words = label(button);
    expect(StyleSheet.flatten(words.props.style)).toMatchObject(t.type.button);
    expect(words.props.maxFontSizeMultiplier).toBe(1.6);
    expect(button.props.accessibilityRole).toBe('button');
    expect(button.props.accessibilityLabel).toBe('Create account');
    expect(button.props.accessibilityState).toEqual({ disabled: false, busy: false });
  });

  test('a limit the caller passes wins', () => {
    const tree = render(
      <PrimaryButton label="Go" onPress={() => {}} testID="go" maxFontSizeMultiplier={1.2} />,
    );
    expect(label(pressable(tree, 'go')).props.maxFontSizeMultiplier).toBe(1.2);
  });
});

describe('OutlineButton', () => {
  test('regular: the button height and radius, the button role, growing to 1.6x', () => {
    const tree = render(<OutlineButton label="Scan" onPress={() => {}} testID="scan" />);
    const button = pressable(tree, 'scan');
    expect(restStyle(button)).toMatchObject({
      minHeight: t.layout.buttonHeight,
      borderRadius: t.radius.button,
    });
    expect(StyleSheet.flatten(label(button).props.style)).toMatchObject(t.type.button);
    expect(label(button).props.maxFontSizeMultiplier).toBe(1.6);
    expect(button.props.accessibilityRole).toBe('button');
    expect(button.props.accessibilityLabel).toBe('Scan');
  });

  test('compact: a 44-point target and the compact button role; a caller limit wins', () => {
    const tree = render(
      <OutlineButton
        label="Unblock"
        size="compact"
        onPress={() => {}}
        testID="unblock"
        maxFontSizeMultiplier={1.4}
      />,
    );
    const button = pressable(tree, 'unblock');
    expect(restStyle(button).minHeight).toBe(t.layout.touchTarget);
    expect(StyleSheet.flatten(label(button).props.style)).toMatchObject(
      t.type.buttonCompact,
    );
    expect(label(button).props.maxFontSizeMultiplier).toBe(1.4);
  });
});

describe('TextAction', () => {
  test('the compact button role, growing to 1.6x, in a 44-point target', () => {
    const tree = render(<TextAction label="Copy" onPress={() => {}} testID="copy" />);
    const action = pressable(tree, 'copy');
    expect(restStyle(action).minHeight).toBe(t.layout.touchTarget);
    expect(StyleSheet.flatten(label(action).props.style)).toMatchObject(
      t.type.buttonCompact,
    );
    expect(label(action).props.maxFontSizeMultiplier).toBe(1.6);
    expect(action.props.accessibilityRole).toBe('button');
    expect(action.props.accessibilityLabel).toBe('Copy');
    // Without the options it wraps as any label does.
    expect(label(action).props.numberOfLines).toBeUndefined();
    expect(label(action).props.adjustsFontSizeToFit).toBeUndefined();
  });

  test('singleLine keeps the words on one line, shrinking them to fit', () => {
    const tree = render(
      <TextAction label="Show my QR code" onPress={() => {}} testID="qr" singleLine />,
    );
    const words = label(pressable(tree, 'qr'));
    expect(words.props.numberOfLines).toBe(1);
    expect(words.props.adjustsFontSizeToFit).toBe(true);
    expect(words.props.minimumFontScale).toBe(0.7);
    expect(words.props.maxFontSizeMultiplier).toBe(1.6);
  });

  test('accessibilityLabel is spoken in place of the visible words, which stay as drawn', () => {
    const tree = render(
      <TextAction
        label="Copy"
        accessibilityLabel="Copy my ID"
        onPress={() => {}}
        testID="copy"
      />,
    );
    const action = pressable(tree, 'copy');
    expect(action.props.accessibilityLabel).toBe('Copy my ID');
    expect(label(action).props.children).toBe('Copy');
  });
});

describe('ScreenHeader', () => {
  /** The header's frame: the first host node it renders. */
  function frame(tree: ReactTestRenderer.ReactTestRenderer) {
    return StyleSheet.flatten(
      tree.root.findAll(n => typeof n.type === 'string')[0]!.props.style,
    ) as Record<string, unknown>;
  }

  /** The two sides: host rows that hold at least the touch target's width. */
  function sides(tree: ReactTestRenderer.ReactTestRenderer) {
    return tree.root
      .findAll(n => typeof n.type === 'string')
      .map(n => StyleSheet.flatten(n.props.style) as Record<string, unknown>)
      .filter(s => s !== undefined && typeof s.minWidth === 'number');
  }

  test.each([
    ['blue', 'light'],
    ['blue', 'dark'],
    ['green', 'light'],
  ] as const)(
    'in the %s theme in %s: at least the header height, no hairline under it, the title in screenTitle and inkStrong',
    (look, mode) => {
      const m = themeTokens(mode, look);
      const tree = render(
        <ThemeProvider mode={mode} look={look}>
          <ScreenHeader title="Linked devices" onBack={() => {}} testIDBack="back" />
        </ThemeProvider>,
      );
      const style = frame(tree);
      expect(style.minHeight).toBe(m.layout.headerHeight);
      expect(style.borderBottomWidth ?? 0).toBe(0);
      const title = tree.root.find(
        n => typeof n.type === 'string' && n.props.accessibilityRole === 'header',
      );
      expect(StyleSheet.flatten(title.props.style)).toMatchObject({
        ...m.type.screenTitle,
        color: m.color.inkStrong,
      });
      expect(title.props.children).toBe('Linked devices');
    },
  );

  test.each(['light', 'dark'] as const)(
    'in %s, Back is the arrow-back glyph in inkStrong at the header glyph size, in a labelled 44-point target at the left',
    mode => {
      const m = themeTokens(mode);
      const tree = render(
        <ThemeProvider mode={mode}>
          <ScreenHeader
            title="Page"
            onBack={() => {}}
            backLabel="Back to Settings"
            testIDBack="back"
          />
        </ThemeProvider>,
      );
      const back = pressable(tree, 'back');
      expect(back.props.accessibilityLabel).toBe('Back to Settings');
      expect(back.props.accessibilityRole).toBe('button');
      expect(restStyle(back)).toMatchObject({
        width: m.layout.touchTarget,
        height: m.layout.touchTarget,
      });
      const icon = back.findByType(Icon);
      expect(icon.props.name).toBe('arrow-back');
      expect(icon.props.color).toBe(m.color.inkStrong);
      expect(icon.props.size).toBe(m.layout.icon.header);
    },
  );

  test('a one-word title stays on one line and shrinks to fit; a longer one may take two lines; both grow to 1.6x', () => {
    const one = render(<ScreenHeader title="Notifications" onBack={() => {}} />);
    const word = one.root.find(
      n => typeof n.type === 'string' && n.props.accessibilityRole === 'header',
    );
    expect(word.props.numberOfLines).toBe(1);
    expect(word.props.adjustsFontSizeToFit).toBe(true);
    expect(word.props.minimumFontScale).toBe(0.7);
    expect(word.props.maxFontSizeMultiplier).toBe(1.6);

    const several = render(<ScreenHeader title="Privacy and security" onBack={() => {}} />);
    const words = several.root.find(
      n => typeof n.type === 'string' && n.props.accessibilityRole === 'header',
    );
    expect(words.props.numberOfLines).toBe(2);
    expect(words.props.adjustsFontSizeToFit).toBeFalsy();
    expect(words.props.maxFontSizeMultiplier).toBe(1.6);
  });

  test('a text title is centred between the edges: both sides take the wider side’s width', () => {
    const tree = render(
      <ScreenHeader
        title="Profile"
        onBack={() => {}}
        right={<View testID="wide-action" />}
      />,
    );
    // Before layout both sides hold the touch target.
    expect(sides(tree).map(s => s.minWidth)).toEqual([44, 44]);

    // The trailing content lays out 96 points wide: the leading side follows.
    const measured = tree.root.findAll(
      n => typeof n.type === 'string' && typeof n.props.onLayout === 'function',
    );
    expect(measured).toHaveLength(2);
    ReactTestRenderer.act(() => {
      measured[1]!.props.onLayout({ nativeEvent: { layout: { width: 96, height: 44 } } });
      measured[0]!.props.onLayout({ nativeEvent: { layout: { width: 44, height: 44 } } });
    });
    expect(sides(tree).map(s => s.minWidth)).toEqual([96, 96]);
  });

  test('a title given as a node keeps the touch-target sides, so it is not squeezed', () => {
    const tree = render(
      <ScreenHeader
        title={<View testID="custom-title" />}
        onBack={() => {}}
        right={<View testID="three-actions" />}
      />,
    );
    const measured = tree.root.findAll(
      n => typeof n.type === 'string' && typeof n.props.onLayout === 'function',
    );
    ReactTestRenderer.act(() => {
      measured[1]!.props.onLayout({ nativeEvent: { layout: { width: 132, height: 44 } } });
    });
    expect(sides(tree).map(s => s.minWidth)).toEqual([44, 44]);
  });
});

describe.each([
  ['blue', 'light'],
  ['blue', 'dark'],
  ['green', 'light'],
] as const)('HomeHeader, the %s theme in %s', (look, mode) => {
  const m = themeTokens(mode, look);
  const inTheme = (element: React.ReactElement) =>
    render(
      <ThemeProvider mode={mode} look={look}>
        {element}
      </ThemeProvider>,
    );

  /** The bar: the host row that holds the title. */
  function bar(tree: ReactTestRenderer.ReactTestRenderer) {
    const title = tree.root.find(
      n => typeof n.type === 'string' && n.props.accessibilityRole === 'header',
    );
    let row = title.parent!;
    while (typeof row.type !== 'string') row = row.parent!;
    return { title, row };
  }

  test('one bar at least the header height: the title at the start, the actions at the end of the same line, the status line under the bar, no hairline', () => {
    const tree = inTheme(
      <HomeHeader
        title="Settings"
        testID="home"
        right={<View testID="action" />}
        statusLine={<Text testID="status">Connecting</Text>}
      />,
    );
    const hosts = tree.root.findAll(n => typeof n.type === 'string');
    expect(hosts[0]!.props.testID).toBe('home');
    expect(StyleSheet.flatten(hosts[0]!.props.style).paddingHorizontal).toBe(
      m.layout.gutter,
    );

    const { title, row } = bar(tree);
    expect(StyleSheet.flatten(row.props.style)).toMatchObject({
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: m.layout.headerHeight,
    });
    // The title comes first in the bar and takes the room the actions leave.
    const inBar = row.findAll(n => typeof n.type === 'string');
    const action = inBar.findIndex(n => n.props.testID === 'action');
    expect(inBar.indexOf(title)).toBeLessThan(action);
    expect(StyleSheet.flatten(title.props.style).flex).toBe(1);
    // The status line stands under the bar, not in it.
    expect(row.findAll(n => n.props.testID === 'status')).toHaveLength(0);
    expect(hosts.findIndex(n => n.props.testID === 'status')).toBeGreaterThan(
      hosts.indexOf(row),
    );
    // No hairline anywhere in the header.
    for (const node of hosts) {
      const style = StyleSheet.flatten(node.props.style) as Record<string, unknown> | undefined;
      expect(style?.borderBottomWidth ?? 0).toBe(0);
      expect(style?.borderTopWidth ?? 0).toBe(0);
    }
  });

  test('the title: largeTitle in inkStrong, a header, one line that shrinks to fit, growing to 1.3x', () => {
    const tree = inTheme(<HomeHeader title="Calls" />);
    const { title, row } = bar(tree);
    expect(StyleSheet.flatten(title.props.style)).toMatchObject({
      ...m.type.largeTitle,
      color: m.color.inkStrong,
    });
    expect(title.props.children).toBe('Calls');
    expect(title.props.numberOfLines).toBe(1);
    expect(title.props.adjustsFontSizeToFit).toBe(true);
    expect(title.props.minimumFontScale).toBe(0.7);
    expect(title.props.maxFontSizeMultiplier).toBe(1.3);
    // Without an action the bar is still there, so every root title sits at
    // one height.
    expect(StyleSheet.flatten(row.props.style).minHeight).toBe(m.layout.headerHeight);
  });
});

test('HomeHeader draws its title in the role it is given: brandCompact for the product’s name', () => {
  // The two roles share their values today; a distinct brandCompact proves
  // the header reads the role it is handed.
  const distinct = { ...t.type.brandCompact, letterSpacing: -0.9 };
  const replaced = jest.replaceProperty(t.type, 'brandCompact', distinct);
  try {
    const tree = render(<HomeHeader title="Tacendum" titleRole="brandCompact" />);
    const title = tree.root.find(
      n => typeof n.type === 'string' && n.props.accessibilityRole === 'header',
    );
    expect(StyleSheet.flatten(title.props.style)).toMatchObject({
      ...distinct,
      color: t.color.inkStrong,
    });
    const plain = render(<HomeHeader title="Calls" />);
    const plainTitle = plain.root.find(
      n => typeof n.type === 'string' && n.props.accessibilityRole === 'header',
    );
    expect(StyleSheet.flatten(plainTitle.props.style).letterSpacing).toBe(
      t.type.largeTitle.letterSpacing,
    );
  } finally {
    replaced.restore();
  }
});

describe.each(['light', 'dark'] as const)('IdentityRow in %s', mode => {
  const m = themeTokens(mode);

  test('stands on its cell’s ground with no fill of its own, and keeps its height, gutter and hairline', () => {
    const tree = render(
      <ThemeProvider mode={mode}>
        <View>
          <IdentityRow label="My ID" value="01KYDBSSDJSPC9J0E5N2AWMJ5Y" first />
          <IdentityRow label="Safety number" value="12345 67890" />
        </View>
      </ThemeProvider>,
    );
    const rows = tree.root
      .findAll(n => typeof n.type === 'string')
      .map(n => StyleSheet.flatten(n.props.style) as Record<string, unknown> | undefined)
      .filter(s => s?.minHeight === m.layout.rowHeight);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row!.backgroundColor ?? 'transparent').toBe('transparent');
      expect(row!.paddingHorizontal).toBe(m.layout.gutter);
    }
    expect(rows[0]!.borderTopWidth).toBe(0);
    expect(rows[1]).toMatchObject({
      borderTopWidth: m.hairline,
      borderTopColor: m.color.lineSoft,
    });
  });
});

describe('IdentityRow spells an ID in its groups of four', () => {
  const ID = '01KYDBSSDJSPC9J0E5N2AWMJ5Y';

  test('an ID shown grouped is spoken exactly as the bare ID', () => {
    const shown = profileIdText(ID);
    // Precondition: the value really is grouped, with white space in it.
    expect(shown).not.toBe(ID);
    expect(/\s/.test(shown)).toBe(true);

    const tree = render(
      <IdentityRow label="My ID" value={shown} valueTestID="id" spellValue />,
    );
    const value = tree.root.find(
      n => typeof n.type === 'string' && n.props.testID === 'id',
    );
    expect(value.props.accessibilityLabel).toBe(spellId(ID));
    expect(value.props.children).toBe(shown);
  });

  test.each([
    ['leading Copy', { label: 'Copy', onPress: jest.fn() }, { label: 'Share', onPress: jest.fn() }, false],
    ['trailing Copy', undefined, { label: 'Copy', onPress: jest.fn() }, false],
    ['Share without Copy', undefined, { label: 'Share', onPress: jest.fn() }, true],
    ['no actions', undefined, undefined, true],
  ] as const)('selection with %s', (_kind, leadingAction, action, selectable) => {
    const tree = render(
      <IdentityRow
        label="My ID"
        value={profileIdText(ID)}
        valueTestID="id"
        leadingAction={leadingAction}
        action={action}
      />,
    );
    const value = tree.root.find(n => typeof n.type === 'string' && n.props.testID === 'id');
    expect(value.props.selectable).toBe(selectable);
  });

  test('a bare ID is spoken as before', () => {
    const tree = render(
      <IdentityRow label="Their ID" value={ID} valueTestID="id" spellValue />,
    );
    const value = tree.root.find(
      n => typeof n.type === 'string' && n.props.testID === 'id',
    );
    expect(value.props.accessibilityLabel).toBe(spellId(ID));
  });
});

/**
 * A button's label that wraps at a large text size stays centred: its lines
 * stand under one another in the middle of the button, not at its start.
 * Nothing else about the label changes.
 */
describe.each(['light', 'dark'] as const)('a wrapped button label, in %s', mode => {
  const m = themeTokens(mode);
  const inMode = (element: React.ReactElement) =>
    render(<ThemeProvider mode={mode}>{element}</ThemeProvider>);

  test('PrimaryButton centres its label and keeps its role, ink, limit and height', () => {
    const tree = inMode(
      <PrimaryButton label="Create account" onPress={() => {}} testID="create" />,
    );
    const button = pressable(tree, 'create');
    const words = StyleSheet.flatten(label(button).props.style);
    expect(words.textAlign).toBe('center');
    expect(words).toMatchObject({ ...m.type.button, color: m.color.onPine });
    expect(label(button).props.maxFontSizeMultiplier).toBe(1.6);
    expect(restStyle(button).minHeight).toBe(m.layout.buttonHeight);
  });

  test('OutlineButton centres its label at both sizes and beside a leading glyph', () => {
    const tree = inMode(
      <View>
        <OutlineButton label="Scan a QR code" onPress={() => {}} testID="regular" />
        <OutlineButton
          label="Scan a QR code"
          size="compact"
          onPress={() => {}}
          testID="compact"
        />
        <OutlineButton
          label="Scan a QR code"
          leading={<Icon name="qr-code-outline" size={20} color={m.color.pine} />}
          onPress={() => {}}
          testID="leading"
        />
      </View>,
    );
    for (const [id, role, floor] of [
      ['regular', m.type.button, m.layout.buttonHeight],
      ['compact', m.type.buttonCompact, m.layout.touchTarget],
      ['leading', m.type.button, m.layout.buttonHeight],
    ] as const) {
      const button = pressable(tree, id);
      const words = StyleSheet.flatten(label(button).props.style);
      expect([id, words.textAlign]).toEqual([id, 'center']);
      expect(words).toMatchObject({ ...role, color: m.color.pine });
      expect(label(button).props.maxFontSizeMultiplier).toBe(1.6);
      expect(restStyle(button).minHeight).toBe(floor);
    }
  });
});
