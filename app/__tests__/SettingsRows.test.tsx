/**
 * The rows every settings list draws: a switch row, a choice row and an
 * information line, in both modes.
 *
 *  - A switch row and a choice row are settings rows of a grouped list: at
 *    least the grouped row's height, the label in the body type, a second
 *    line in the secondary type and the muted ink, and a hairline in lineSoft
 *    between two rows that starts at the label's left edge.
 *  - A choice row's chips keep the compact button type and the button radius
 *    of the shape table, and their labels stop growing at 1.6x.
 *  - An information line is closed on one row: its glyph and its label. Open,
 *    its sentences are in the secondary type and the muted ink.
 */
import React from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { ThemeProvider, themeTokens, type Theme, type TypeRole } from '../src/theme';
import { ChoiceRow, SwitchRow } from '../src/ui/ChoiceRow';
import { Icon } from '../src/ui/Icon';
import { InfoDisclosure } from '../src/ui/InfoDisclosure';
import { groupedRow, groupedRowBody } from '../src/ui/recipes';

type Style = Record<string, unknown>;

function flat(style: unknown): Style {
  const resolved =
    typeof style === 'function'
      ? (style as (s: { pressed: boolean }) => unknown)({ pressed: false })
      : style;
  return (StyleSheet.flatten(resolved as never) ?? {}) as Style;
}

/** The words of a Text node. */
function words(node: ReactTestRenderer.ReactTestInstance): string {
  return React.Children.toArray(node.props.children).join('');
}

/** A text style carries exactly the role's size, weight, line and spacing. */
function expectRole(style: Style, t: Theme, role: TypeRole): void {
  const want = t.type[role] as Style;
  for (const key of ['fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'fontFamily']) {
    expect([role, key, style[key]]).toEqual([role, key, want[key]]);
  }
}

function mount(
  mode: 'light' | 'dark',
  element: React.JSX.Element,
): ReactTestRenderer.ReactTestRenderer {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(<ThemeProvider mode={mode}>{element}</ThemeProvider>);
  });
  return tree;
}

function unmount(tree: ReactTestRenderer.ReactTestRenderer): void {
  ReactTestRenderer.act(() => tree.unmount());
}

/** The Text whose words are exactly `text`. */
function textNode(
  tree: ReactTestRenderer.ReactTestRenderer,
  text: string,
): ReactTestRenderer.ReactTestInstance {
  const found = tree.root.findAllByType(Text).filter(n => words(n) === text);
  expect(found).toHaveLength(1);
  return found[0]!;
}

/** The nearest host View above `node` whose style draws a top hairline. */
function hairlineAbove(
  node: ReactTestRenderer.ReactTestInstance,
): Style | null {
  let at: ReactTestRenderer.ReactTestInstance | null = node.parent;
  while (at) {
    if (at.type === View || typeof at.type === 'string') {
      const style = flat(at.props.style);
      if (typeof style.borderTopWidth === 'number' && style.borderTopWidth > 0) {
        return style;
      }
    }
    at = at.parent;
  }
  return null;
}

describe.each(['light', 'dark'] as const)('in %s', mode => {
  const t = themeTokens(mode);

  describe('a switch row', () => {
    const row = (first?: boolean) => (
      <SwitchRow
        label="Read receipts"
        value
        onChange={jest.fn()}
        testIDPrefix="row"
        caption="Tells people when you have read their messages."
        {...(first === undefined ? {} : { first })}
      />
    );

    test('is a settings row: at least the grouped row high, the label in body, its line in secondary and the muted ink', () => {
      const tree = mount(mode, row());
      const control = tree.root.findAll(
        n => n.props.testID === 'row-switch' && typeof n.props.style === 'function',
      )[0]!;
      const box = flat(control.props.style);
      expect(box.minHeight).toBe(groupedRow(t).minHeight);
      expect(box.minHeight).toBeGreaterThanOrEqual(52);
      expect(box.paddingLeft).toBe(groupedRow(t).paddingLeft);

      const label = flat(textNode(tree, 'Read receipts').props.style);
      expectRole(label, t, 'body');
      expect(label.color).toBe(t.color.inkStrong);

      const caption = flat(
        textNode(tree, 'Tells people when you have read their messages.').props.style,
      );
      expectRole(caption, t, 'secondary');
      expect(caption.color).toBe(t.color.inkMuted);
      unmount(tree);
    });

    test('the switch stands at the end of the row, after the words', () => {
      const tree = mount(mode, row());
      const body = tree.root.findAll(
        n =>
          n.type === View &&
          flat(n.props.style).flex === 1 &&
          n.findAllByType(Switch).length === 1 &&
          n.findAllByType(Text).length === 2,
      );
      const inner = body[body.length - 1]!;
      const kids = inner.children.filter(
        (c): c is ReactTestRenderer.ReactTestInstance => typeof c !== 'string',
      );
      expect(kids.at(-1)!.findAllByType(Switch)).toHaveLength(1);
      expect(kids[0]!.findAllByType(Text)).toHaveLength(2);
      unmount(tree);
    });

    test('a row under another draws the hairline from its label’s left edge; the first row draws none', () => {
      const first = mount(mode, row());
      expect(hairlineAbove(textNode(first, 'Read receipts'))).toBeNull();
      unmount(first);

      const next = mount(mode, row(false));
      const line = hairlineAbove(textNode(next, 'Read receipts'));
      expect(line).not.toBeNull();
      expect(line!.borderTopWidth).toBe(groupedRowBody(t, false).borderTopWidth);
      expect(line!.borderTopColor).toBe(t.color.lineSoft);
      // The line runs on the box that holds the words, so it starts where
      // they start: the row's own inset, with nothing leading it.
      expect(line!.flex).toBe(1);
      expect(line!.marginLeft).toBeUndefined();
      unmount(next);
    });
  });

  describe('a choice row', () => {
    const row = (first?: boolean) => (
      <ChoiceRow
        label="Auto-lock"
        options={[
          { label: 'Right away', value: 0 },
          { label: '1 min', value: 60 },
          { label: '5 min', value: 300 },
        ]}
        value={60}
        onChange={jest.fn()}
        testIDPrefix="row"
        note="A line under the chips."
        {...(first === undefined ? {} : { first })}
      />
    );

    test('is a settings row: at least the grouped row high, the label in body, its line in secondary and the muted ink', () => {
      const tree = mount(mode, row());
      const outer = tree.root.findAll(
        n => n.type === View && flat(n.props.style).minHeight !== undefined,
      )[0]!;
      expect(flat(outer.props.style).minHeight).toBe(groupedRow(t).minHeight);

      const label = flat(textNode(tree, 'Auto-lock').props.style);
      expectRole(label, t, 'body');
      expect(label.color).toBe(t.color.inkStrong);

      const note = flat(textNode(tree, 'A line under the chips.').props.style);
      expectRole(note, t, 'secondary');
      expect(note.color).toBe(t.color.inkMuted);
      unmount(tree);
    });

    test('its chips keep their testIDs, the compact button type, the table’s button radius and the 1.6x label limit', () => {
      const tree = mount(mode, row());
      for (const [key, text] of [
        ['0', 'Right away'],
        ['60', '1 min'],
        ['300', '5 min'],
      ] as const) {
        const chip = tree.root.findAll(
          n => n.props.testID === `row-${key}` && typeof n.type === 'string',
        )[0]!;
        const box = flat(chip.props.style);
        expect(box.borderRadius).toBe(t.radius.button);
        expect(box.minHeight).toBeGreaterThanOrEqual(t.layout.touchTarget);
        const label = textNode(tree, text);
        expectRole(flat(label.props.style), t, 'buttonCompact');
        expect(label.props.maxFontSizeMultiplier).toBe(1.6);
      }
      unmount(tree);
    });

    test('a row under another draws the hairline from its label’s left edge; the first row draws none', () => {
      const first = mount(mode, row());
      expect(hairlineAbove(textNode(first, 'Auto-lock'))).toBeNull();
      unmount(first);

      const next = mount(mode, row(false));
      const line = hairlineAbove(textNode(next, 'Auto-lock'));
      expect(line).not.toBeNull();
      expect(line!.borderTopColor).toBe(t.color.lineSoft);
      expect(line!.marginLeft).toBeUndefined();
      unmount(next);
    });
  });

  describe('an information line', () => {
    const LINES = ['The first sentence.', 'The second sentence.'];

    test('closed, it is one row: its glyph from the table and its label, and nothing else', () => {
      const tree = mount(
        mode,
        <InfoDisclosure label="What this changes" lines={LINES} testID="info" />,
      );
      const control = tree.root.findAll(
        n => n.props.testID === 'info' && typeof n.props.style === 'function',
      )[0]!;
      expect(flat(control.props.style).flexDirection).toBe('row');
      expect(tree.root.findAllByType(Text).map(words)).toEqual(['What this changes']);
      const glyph = control.findByType(Icon);
      expect(glyph.props.name).toBe('information-circle-outline');
      expect(glyph.props.size).toBe(t.layout.icon.chevron);
      const label = textNode(tree, 'What this changes');
      expectRole(flat(label.props.style), t, 'buttonCompact');
      expect(flat(label.props.style).color).toBe(t.color.pine);
      expect(label.props.maxFontSizeMultiplier).toBe(1.6);
      unmount(tree);
    });

    test('open, its sentences are in the secondary type and the muted ink, in order', () => {
      const tree = mount(
        mode,
        <InfoDisclosure label="What this changes" lines={LINES} testID="info" />,
      );
      const control = tree.root.findAll(
        n => n.props.testID === 'info' && typeof n.props.style === 'function',
      )[0]!;
      ReactTestRenderer.act(() => control.props.onPress());
      expect(tree.root.findAllByType(Text).map(words)).toEqual([
        'What this changes',
        ...LINES,
      ]);
      for (const line of LINES) {
        const style = flat(textNode(tree, line).props.style);
        expectRole(style, t, 'secondary');
        expect(style.color).toBe(t.color.inkMuted);
      }
      unmount(tree);
    });
  });
});
