import { Platform, type TextStyle, type ViewStyle } from 'react-native';
import type { Theme } from '../theme';
import type { Ground } from './ground';
import type { IconName } from './Icon';

/**
 * One definition of the shapes several screens share: a text field, the
 * search field, a card and a grouped list. Each recipe is a function of the
 * live theme (useTheme()) that returns a plain style object, so a screen
 * spreads it into its own style array and both modes follow the tokens.
 *
 * A text input is drawn the way every messenger people know draws one: a
 * filled shape with a placeholder, its resting outline light (lineInput).
 * While focused it stands on the page's own ground inside the accent outline,
 * and an error takes danger, beside the error's own words.
 *
 * A field, the search field and a card take the ground they stand on
 * (ui/ground): on the page their fill is the Surface (paperSheet); on the
 * grouped ground it is the fill of a cell (paperLayer), because there the
 * Surface is all but the ground itself and would show no fill.
 */

/** Space inside a field, a card and a grouped cell, from its edge to its content. */
const INSET = 16;
/** A grouped list's cells sit this far in from the screen's sides. */
const GROUPED_MARGIN = 16;
/** The smallest height of a grouped row, before larger text grows it. */
const GROUPED_ROW_MIN = 52;

/** The fill of a field, the search field or a card on `ground`. */
function fillOn(t: Theme, ground: Ground): string {
  return ground === 'grouped' ? t.color.paperLayer : t.color.paperSheet;
}

/** A text field at rest: the fill for its ground, a light outline, the input type. */
export function field(t: Theme, ground: Ground = 'page'): TextStyle {
  return {
    ...t.type.input,
    color: t.color.inkStrong,
    backgroundColor: fillOn(t, ground),
    borderColor: t.color.lineInput,
    borderWidth: t.hairline,
    borderRadius: t.radius.field,
    minHeight: t.layout.buttonHeight,
    paddingHorizontal: INSET,
  };
}

/**
 * Laid over `field` while the field has focus: the accent outline at the
 * table's focus width (layout.focusOutline), on the page's own ground. The
 * outline grows inward from the resting hairline, so the padding gives back
 * what it takes and the words do not move. A single-line field is centred in
 * its minimum height, so the growth at its top and bottom moves nothing.
 */
export function fieldFocused(t: Theme): ViewStyle {
  return {
    borderColor: t.color.pine,
    borderWidth: t.layout.focusOutline,
    backgroundColor: t.color.paperGround,
    paddingHorizontal: INSET - (t.layout.focusOutline - t.hairline),
  };
}

/**
 * Laid over `field` (and over `fieldFocused`, when focused) while the field
 * holds an error: the outline turns danger at the width it already has. The
 * error's words, under the field, say what is wrong.
 */
export function fieldError(t: Theme): ViewStyle {
  return { borderColor: t.color.danger };
}

/** The placeholder of a text field or the search field: TextInput's placeholderTextColor. */
export function placeholderColor(t: Theme): string {
  return t.color.inkMuted;
}

/**
 * The search field's box: a pill (the search radius and height from the
 * tables) in the fill for its ground, with no outline at rest, a row holding
 * the search glyph and the input, 16 points in from its ends and 10 between
 * glyph and text. A minimum height, never a fixed one, so the largest text
 * size grows the box instead of cutting the text.
 */
export function searchField(t: Theme, ground: Ground = 'page'): ViewStyle {
  return {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: fillOn(t, ground),
    borderRadius: t.radius.search,
    minHeight: t.layout.searchHeight,
    paddingHorizontal: INSET,
  };
}

/** The search field's leading glyph, as Icon props: 20 points in inkMuted. */
export function searchGlyph(t: Theme): {
  name: IconName;
  size: number;
  color: string;
} {
  return { name: 'search-outline', size: 20, color: t.color.inkMuted };
}

/** The text inside the search field: the input type, taking the row's width. */
export function searchInput(t: Theme): TextStyle {
  return {
    ...t.type.input,
    color: t.color.inkStrong,
    flex: 1,
    paddingVertical: 0,
  };
}

/** A card: the fill for its ground, rounded, 16 points of padding, no outline. */
export function card(t: Theme, ground: Ground = 'page'): ViewStyle {
  return {
    backgroundColor: fillOn(t, ground),
    borderRadius: t.radius.card,
    padding: INSET,
  };
}

/** The ground behind a grouped list (Settings): the screen or its scroll view. */
export function groupedList(t: Theme): ViewStyle {
  return { backgroundColor: t.color.groupedGround };
}

/**
 * One group of rows: a rounded paperLayer cell inset from the screen's
 * sides. It clips, so a pressed row's highlight keeps the rounded corners.
 */
export function groupedCell(t: Theme): ViewStyle {
  return {
    backgroundColor: t.color.paperLayer,
    borderRadius: t.radius.card,
    marginHorizontal: GROUPED_MARGIN,
    overflow: 'hidden',
  };
}

/**
 * A row in a group: the pressable row itself, at least 52 points tall. Its
 * leading glyph (if any) comes first, then `groupedRowBody`, which holds the
 * text and the trailing value or chevron.
 */
export function groupedRow(_t: Theme): ViewStyle {
  return {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: GROUPED_ROW_MIN,
    paddingLeft: INSET,
  };
}

/** The box of a grouped row's leading glyph (layout.icon.row) and the space after it. */
export function groupedRowLeading(t: Theme): ViewStyle {
  return {
    width: t.layout.icon.row,
    alignItems: 'center',
    marginRight: INSET,
  };
}

/**
 * The text side of a grouped row. Every row but the first draws the hairline
 * between rows on this box's top edge, so the line starts at the text's left
 * edge, past any leading glyph, and runs to the cell's end.
 */
export function groupedRowBody(t: Theme, first: boolean): ViewStyle {
  return {
    flex: 1,
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: GROUPED_ROW_MIN,
    paddingRight: INSET,
    borderTopWidth: first ? 0 : t.hairline,
    borderTopColor: t.color.lineSoft,
  };
}

/** The heading over a group: sectionTitle in inkMuted, 16 from the side, 8 above the group. */
export function groupedHeading(t: Theme): TextStyle {
  return {
    ...t.type.sectionTitle,
    color: t.color.inkMuted,
    marginHorizontal: GROUPED_MARGIN,
    marginBottom: 8,
  };
}

/**
 * The colours of every on/off switch, as Switch props: drawn as each
 * platform draws its own switch, tinted with the accent. The track is the
 * accent when on. The knob is light in every state, mode and colour theme
 * (mediaInk), so on Android it does not take the accent of the native
 * styles. The off track is quiet, lighter than the on track in light and
 * darker in dark: iOS's own pale fill (paperInset), Android's own line at
 * about a third of the ink (lineStrong).
 */
export function switchColours(t: Theme): {
  trackColor: { false: string; true: string };
  thumbColor: string;
  ios_backgroundColor: string;
} {
  return {
    trackColor: {
      false: Platform.OS === 'android' ? t.color.lineStrong : t.color.paperInset,
      true: t.color.pine,
    },
    thumbColor: t.color.mediaInk,
    ios_backgroundColor: t.color.paperInset,
  };
}
