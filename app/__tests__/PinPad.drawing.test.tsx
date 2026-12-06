/**
 * The keypad, drawn the way a phone's own passcode screen draws it, in both
 * modes: round keys of one size, a digit on a filled key, delete and submit
 * as glyphs on no fill, and a row of dots, outlined while empty and filled
 * once entered. Nothing in the drawing tells one code from another of the
 * same length.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { ThemeProvider, themeTokens } from '../src/theme';
import { Icon } from '../src/ui/Icon';
import { PinPad } from '../src/ui/PinPad';

type Style = Record<string, unknown>;

function render(mode: 'light' | 'dark', value: string) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode}>
        <PinPad value={value} onChange={jest.fn()} onSubmit={jest.fn()} />
      </ThemeProvider>,
    );
  });
  return tree;
}

function unmount(tree: ReactTestRenderer.ReactTestRenderer) {
  ReactTestRenderer.act(() => tree.unmount());
}

/** A key's host view, unpressed. */
function key(tree: ReactTestRenderer.ReactTestRenderer, testID: string): Style {
  const host = tree.root.findAll(
    n => typeof n.type === 'string' && n.props.testID === testID,
  )[0]!;
  return StyleSheet.flatten(host.props.style) as Style;
}

/** The dots of the dot row, in order. */
function dots(tree: ReactTestRenderer.ReactTestRenderer): Style[] {
  const row = tree.root.find(
    n => n.type === View && typeof n.props.accessibilityLabel === 'string' &&
      /digits entered$/.test(n.props.accessibilityLabel),
  );
  return row
    .findAll(n => typeof n.type === 'string')
    .slice(1)
    .map(n => StyleSheet.flatten(n.props.style) as Style);
}

describe.each(['light', 'dark'] as const)('in %s', mode => {
  const t = themeTokens(mode);

  test('a digit stands on a round key filled with the Surface, with no outline', () => {
    const tree = render(mode, '');
    for (let d = 0; d <= 9; d++) {
      const style = key(tree, `pin-key-${d}`);
      expect([d, style.backgroundColor]).toEqual([d, t.color.paperSheet]);
      expect(style.borderRadius).toBe(t.radius.circle);
      expect(style.aspectRatio).toBe(1);
      expect(style.borderWidth ?? 0).toBe(0);
    }
    for (const digit of tree.root.findAllByType(Text)) {
      expect(StyleSheet.flatten(digit.props.style).color).toBe(t.color.inkStrong);
    }
    unmount(tree);
  });

  test('delete and submit carry their glyphs on no fill, at the size of the table', () => {
    const tree = render(mode, '1234');
    for (const id of ['pin-del', 'pin-submit']) {
      const style = key(tree, id);
      expect([id, style.backgroundColor]).toEqual([id, 'transparent']);
      expect(style.borderWidth ?? 0).toBe(0);
    }
    for (const glyph of tree.root.findAllByType(Icon)) {
      expect(glyph.props.size).toBe(t.layout.icon.tab);
    }
    unmount(tree);
  });

  test('an empty dot is outlined in the control outline, an entered dot is filled', () => {
    const tree = render(mode, '12');
    const row = dots(tree);
    expect(row).toHaveLength(4);
    for (const dot of row.slice(0, 2)) {
      expect(dot.backgroundColor).toBe(t.color.inkStrong);
      expect(dot.borderColor).toBe(t.color.inkStrong);
    }
    for (const dot of row.slice(2)) {
      expect(dot.backgroundColor).toBe('transparent');
      expect(dot.borderColor).toBe(t.color.lineField);
    }
    unmount(tree);
  });

  test('two codes of the same length draw the same keypad', () => {
    const a = render(mode, '1357');
    const b = render(mode, '7531');
    expect(JSON.stringify(b.toJSON())).toBe(JSON.stringify(a.toJSON()));
    unmount(a);
    unmount(b);
  });
});
