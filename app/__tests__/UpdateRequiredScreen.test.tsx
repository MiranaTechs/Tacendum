/**
 * The update wall, drawn: a centred glyph (the product's mark), the title in
 * the display type, the sentence in the body type, and one filled button
 * when the policy carried a store link; "Check again" stays a text action.
 */
import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { ThemeProvider, themeTokens, type Theme, type TypeRole } from '../src/theme';
import { UpdateRequiredScreen } from '../src/screens/UpdateRequiredScreen';
import { BrandMark } from '../src/ui/BrandMark';
import { PrimaryButton, TextAction } from '../src/ui/primitives';
import { UPDATE_COPY } from '../src/updateGateCopy';

type Style = Record<string, unknown>;

function expectRole(style: Style, t: Theme, role: TypeRole): void {
  const want = t.type[role] as Style;
  for (const key of ['fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'fontFamily']) {
    expect([role, key, style[key]]).toEqual([role, key, want[key]]);
  }
}

function render(mode: 'light' | 'dark', url?: string) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode}>
        <UpdateRequiredScreen
          {...(url ? { url } : {})}
          onCheckAgain={jest.fn()}
        />
      </ThemeProvider>,
    );
  });
  return tree;
}

function text(tree: ReactTestRenderer.ReactTestRenderer, words: string) {
  const found = tree.root
    .findAllByType(Text)
    .filter(n => React.Children.toArray(n.props.children).join('') === words);
  expect(found).toHaveLength(1);
  return found[0]!;
}

describe.each(['light', 'dark'] as const)('in %s', mode => {
  const t = themeTokens(mode);

  test('a centred glyph, the title in display with the 1.3x limit, the sentence in body', () => {
    const tree = render(mode, 'https://apps.apple.com/app/id0');
    const content = tree.root.find(
      n => n.props.testID === 'update-required' && typeof n.props.contentContainerStyle !== 'undefined',
    );
    expect(
      (StyleSheet.flatten(content.props.contentContainerStyle) as Style).alignItems,
    ).toBe('center');
    expect(tree.root.findAllByType(BrandMark)).toHaveLength(1);

    const title = text(tree, UPDATE_COPY.title);
    const titleStyle = StyleSheet.flatten(title.props.style) as Style;
    expectRole(titleStyle, t, 'display');
    expect(titleStyle.textAlign).toBe('center');
    expect(titleStyle.color).toBe(t.color.inkStrong);
    expect(title.props.maxFontSizeMultiplier).toBe(1.3);
    expect(title.props.accessibilityRole).toBe('header');

    const body = StyleSheet.flatten(text(tree, UPDATE_COPY.body).props.style) as Style;
    expectRole(body, t, 'body');
    ReactTestRenderer.act(() => tree.unmount());
  });

  test('one filled button when there is a store link, none without; Check again is a text action', () => {
    const linked = render(mode, 'https://apps.apple.com/app/id0');
    expect(linked.root.findAllByType(PrimaryButton).map(n => n.props.testID)).toEqual([
      'update-open-store',
    ]);
    expect(linked.root.findAllByType(TextAction).map(n => n.props.testID)).toEqual([
      'update-check-again',
    ]);
    ReactTestRenderer.act(() => linked.unmount());

    const bare = render(mode);
    expect(bare.root.findAllByType(PrimaryButton)).toHaveLength(0);
    expect(bare.root.findAll(n => n.props.testID === 'update-where')).not.toHaveLength(0);
    ReactTestRenderer.act(() => bare.unmount());
  });
});
