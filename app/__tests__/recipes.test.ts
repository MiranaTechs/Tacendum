/**
 * The shared style recipes: what each reads from the theme, the sizes it
 * sets, and that every pair of colours it puts together holds its floor in
 * both modes (4.5:1 for words, 3:1 for a glyph or an outline that marks a
 * state, and a visible step for a fill that stands in for an outline).
 */

import { themeTokens } from '../src/theme';
import { ionicons } from '../src/ui/ionicons';
import {
  card,
  field,
  fieldError,
  fieldFocused,
  groupedCell,
  groupedHeading,
  groupedList,
  groupedRow,
  groupedRowBody,
  groupedRowLeading,
  placeholderColor,
  searchField,
  searchGlyph,
  searchInput,
} from '../src/ui/recipes';

/** One sRGB channel, linearised. */
function channel(byte: number): number {
  const s = byte / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of an opaque #rrggbb; anything else throws. */
function luminance(hex: string): number {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) {
    throw new Error(`not an opaque hex colour: ${hex}`);
  }
  return (
    0.2126 * channel(parseInt(hex.slice(1, 3), 16)) +
    0.7152 * channel(parseInt(hex.slice(3, 5), 16)) +
    0.0722 * channel(parseInt(hex.slice(5, 7), 16))
  );
}

/** WCAG contrast ratio, 1:1 to 21:1. */
function contrast(a: unknown, b: unknown): number {
  const [hi, lo] = [luminance(String(a)), luminance(String(b))].sort(
    (x, y) => y - x,
  ) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** The smallest step that shows: a fill standing in for an outline. */
const VISIBLE = 1.05;

test('the contrast helper can fail', () => {
  expect(contrast('#777777', '#808080')).toBeLessThan(1.2);
  expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
  expect(() => contrast('rgba(0,0,0,0.5)', '#FFFFFF')).toThrow();
});

describe.each(['light', 'dark'] as const)('in %s', mode => {
  const t = themeTokens(mode);

  describe('field', () => {
    test('reads the Surface, the input outline, the field radius and the input type', () => {
      expect(field(t)).toEqual({
        ...t.type.input,
        color: t.color.inkStrong,
        backgroundColor: t.color.paperSheet,
        borderColor: t.color.lineInput,
        borderWidth: t.hairline,
        borderRadius: t.radius.field,
        minHeight: t.layout.buttonHeight,
        paddingHorizontal: 16,
      });
      expect(field(t)).not.toHaveProperty('height');
    });

    test('focused: the accent outline at the table focus width, on the page ground; an error: a danger outline at the width it has', () => {
      expect(fieldFocused(t)).toEqual({
        borderColor: t.color.pine,
        borderWidth: t.layout.focusOutline,
        backgroundColor: t.color.paperGround,
        paddingHorizontal: 16 - (t.layout.focusOutline - t.hairline),
      });
      expect(fieldError(t)).toEqual({ borderColor: t.color.danger });
      expect({ ...field(t), ...fieldError(t) }.borderWidth).toBe(t.hairline);
      expect({ ...field(t), ...fieldFocused(t), ...fieldError(t) }).toMatchObject({
        borderColor: t.color.danger,
        borderWidth: t.layout.focusOutline,
      });
    });

    test('the placeholder is the muted ink', () => {
      expect(placeholderColor(t)).toBe(t.color.inkMuted);
    });

    test('the typed text and the placeholder reach 4.5:1 on the fill', () => {
      const fill = field(t).backgroundColor;
      expect(contrast(field(t).color, fill)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(placeholderColor(t), fill)).toBeGreaterThanOrEqual(4.5);
    });

    test('the focused and the error outline reach 3:1 against the fill and the ground', () => {
      const fill = field(t).backgroundColor;
      for (const edge of [fieldFocused(t).borderColor, fieldError(t).borderColor]) {
        expect(contrast(edge, fill)).toBeGreaterThanOrEqual(3);
        expect(contrast(edge, t.color.paperGround)).toBeGreaterThanOrEqual(3);
      }
    });

    test('the fill stands off the ground, since the resting outline is light', () => {
      expect(
        contrast(field(t).backgroundColor, t.color.paperGround),
      ).toBeGreaterThanOrEqual(VISIBLE);
    });
  });

  describe('searchField', () => {
    test('the Surface fill, no outline at rest, the search radius and a minimum height, 16 in from its ends and 10 between glyph and text', () => {
      const box = searchField(t);
      expect(box).toMatchObject({
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: t.color.paperSheet,
        borderRadius: t.radius.search,
        minHeight: t.layout.searchHeight,
        paddingHorizontal: 16,
        gap: 10,
      });
      // A minimum, never a fixed height: larger text grows the box.
      expect(box).not.toHaveProperty('height');
      expect(box).not.toHaveProperty('borderWidth');
      expect(box).not.toHaveProperty('borderColor');
    });

    test('a leading 20-point search glyph in the muted ink, from the icon table', () => {
      const glyph = searchGlyph(t);
      expect(glyph).toEqual({ name: 'search-outline', size: 20, color: t.color.inkMuted });
      expect(ionicons[glyph.name]).toBeTruthy();
    });

    test('the text inside is the input type in the strong ink, taking the row', () => {
      expect(searchInput(t)).toMatchObject({
        ...t.type.input,
        color: t.color.inkStrong,
        flex: 1,
      });
    });

    test('glyph 3:1, words 4.5:1 on the fill, and the fill visible on the ground', () => {
      const fill = searchField(t).backgroundColor;
      expect(contrast(searchGlyph(t).color, fill)).toBeGreaterThanOrEqual(3);
      expect(contrast(searchInput(t).color, fill)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(placeholderColor(t), fill)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(fill, t.color.paperGround)).toBeGreaterThanOrEqual(VISIBLE);
    });
  });

  describe('card', () => {
    test('the Surface fill, the card radius, 16 points of padding and no outline', () => {
      expect(card(t)).toEqual({
        backgroundColor: t.color.paperSheet,
        borderRadius: t.radius.card,
        padding: 16,
      });
    });

    test('every ink drawn on a card reaches 4.5:1 on it, and the card shows on the ground', () => {
      const fill = card(t).backgroundColor;
      for (const ink of ['inkStrong', 'inkBody', 'inkMuted', 'pine', 'danger'] as const) {
        expect([ink, contrast(t.color[ink], fill) >= 4.5]).toEqual([ink, true]);
      }
      expect(contrast(fill, t.color.paperGround)).toBeGreaterThanOrEqual(VISIBLE);
    });
  });

  describe('grouped list', () => {
    test('the ground, the rounded paperLayer cell inset 16 from the sides', () => {
      expect(groupedList(t)).toEqual({ backgroundColor: t.color.groupedGround });
      expect(groupedCell(t)).toEqual({
        backgroundColor: t.color.paperLayer,
        borderRadius: t.radius.card,
        marginHorizontal: 16,
        overflow: 'hidden',
      });
    });

    test('a row is at least 52 points tall and never a fixed height', () => {
      expect(groupedRow(t)).toMatchObject({ minHeight: 52, flexDirection: 'row' });
      expect(groupedRow(t)).not.toHaveProperty('height');
      expect(groupedRowBody(t, true).minHeight).toBe(52);
    });

    test('the hairline between rows is on the text side, so it starts at the text', () => {
      // The row itself draws no line: a line on the row would start at the
      // cell's edge, under the leading glyph.
      expect(groupedRow(t)).not.toHaveProperty('borderTopWidth');
      expect(groupedRowBody(t, false)).toMatchObject({
        borderTopWidth: t.hairline,
        borderTopColor: t.color.lineSoft,
        flex: 1,
      });
      expect(groupedRowBody(t, true).borderTopWidth).toBe(0);
      // A leading glyph's box is the row icon's size, with the gutter after it.
      expect(groupedRowLeading(t)).toMatchObject({
        width: t.layout.icon.row,
        marginRight: 16,
      });
    });

    test('the heading: sectionTitle in the muted ink, 16 from the side, 8 above its group', () => {
      expect(groupedHeading(t)).toEqual({
        ...t.type.sectionTitle,
        color: t.color.inkMuted,
        marginHorizontal: 16,
        marginBottom: 8,
      });
    });

    test('heading 4.5:1 on the ground, row words 4.5:1 in the cell, the cell visible on the ground', () => {
      const ground = groupedList(t).backgroundColor;
      const cell = groupedCell(t).backgroundColor;
      expect(contrast(groupedHeading(t).color, ground)).toBeGreaterThanOrEqual(4.5);
      for (const ink of ['inkStrong', 'inkMuted', 'pine', 'danger'] as const) {
        expect([ink, contrast(t.color[ink], cell) >= 4.5]).toEqual([ink, true]);
      }
      expect(contrast(cell, ground)).toBeGreaterThanOrEqual(VISIBLE);
    });
  });
});

/**
 * A field, the search field and a card stand on the page or on the grouped
 * ground. On the page their fill is the Surface; on the grouped ground it is
 * a cell's fill, since there the Surface is all but the ground itself. The
 * same in both colour themes and both modes.
 */
describe.each([
  ['light', 'blue'],
  ['dark', 'blue'],
  ['light', 'green'],
  ['dark', 'green'],
] as const)('on either ground, in %s %s', (mode, look) => {
  const t = themeTokens(mode, look);
  const fillFor = { page: t.color.paperSheet, grouped: t.color.paperLayer };
  const groundFor = { page: t.color.paperGround, grouped: t.color.groupedGround };

  test.each(['page', 'grouped'] as const)(
    "on the %s ground a field, the search field and a card take that ground's fill",
    ground => {
      expect(field(t, ground).backgroundColor).toBe(fillFor[ground]);
      expect(searchField(t, ground).backgroundColor).toBe(fillFor[ground]);
      expect(card(t, ground).backgroundColor).toBe(fillFor[ground]);
    },
  );

  test('with no ground named, each draws as it does on the page', () => {
    expect(field(t)).toEqual(field(t, 'page'));
    expect(searchField(t)).toEqual(searchField(t, 'page'));
    expect(card(t)).toEqual(card(t, 'page'));
  });

  test.each(['page', 'grouped'] as const)(
    'focused on the %s ground, a field takes the accent outline at the table focus width on the page ground',
    ground => {
      expect({ ...field(t, ground), ...fieldFocused(t) }).toMatchObject({
        borderColor: t.color.pine,
        borderWidth: t.layout.focusOutline,
        backgroundColor: t.color.paperGround,
      });
    },
  );

  test.each(['page', 'grouped'] as const)(
    'on the %s ground the words reach 4.5:1 on the fill and the fill shows on the ground',
    ground => {
      const fill = field(t, ground).backgroundColor;
      expect(contrast(field(t, ground).color, fill)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(placeholderColor(t), fill)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(fill, groundFor[ground])).toBeGreaterThanOrEqual(VISIBLE);
    },
  );

  test('focused, the words reach 4.5:1 on the page ground and the outline 3:1 against it', () => {
    const focused = fieldFocused(t);
    expect(contrast(t.color.inkStrong, focused.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(focused.borderColor, focused.backgroundColor)).toBeGreaterThanOrEqual(3);
  });
});

/**
 * A field keeps its words where they are when it takes focus. Its outline
 * widens from a hairline to the focus width, inward, so the focused field's
 * padding gives back exactly what the outline takes: the space from the
 * field's edge to its words is the same at rest, in focus, and in focus
 * with an error. A single-line field is centred in its minimum height, so
 * the outline growing at the top and bottom moves nothing either.
 */
describe.each([
  ['light', 'blue'],
  ['dark', 'blue'],
  ['light', 'green'],
  ['dark', 'green'],
] as const)('a focused field keeps its words still, in %s %s', (mode, look) => {
  const t = themeTokens(mode, look);
  /** From the field's edge to where its words start, at either side. */
  const inset = (style: { borderWidth?: unknown; paddingHorizontal?: unknown }) =>
    Number(style.borderWidth ?? 0) + Number(style.paddingHorizontal ?? 0);

  test.each(['page', 'grouped'] as const)('on the %s ground', ground => {
    const rest = field(t, ground);
    const focused = { ...rest, ...fieldFocused(t) };
    const focusedError = { ...rest, ...fieldFocused(t), ...fieldError(t) };
    // The outline does widen: the test is about the words, not the outline.
    expect(focused.borderWidth).toBe(t.layout.focusOutline);
    expect(focused.borderWidth).not.toBe(rest.borderWidth);
    expect(inset(focused)).toBeCloseTo(inset(rest), 10);
    expect(inset(focusedError)).toBeCloseTo(inset(rest), 10);
    expect({ ...rest, ...fieldError(t) }.borderWidth).toBe(rest.borderWidth);
  });
});
