import React, { createContext, useContext } from 'react';
import { Platform, StyleSheet, type TextStyle } from 'react-native';

/** Tacendum design tokens. Blue is the default colour theme. */

/** Monospace face for text compared character by character: IDs, safety numbers, codes. */
export const mono = Platform.select({
  ios: 'Menlo',
  default: 'monospace',
}) as string;

/** One physical pixel. */
export const hairline = StyleSheet.hairlineWidth;

const color = {
  /** The page behind a screen. */
  paperGround: '#FFFFFF',
  /** Attached panels, trays, sheets, notices (edged by a hairline or rule). */
  paperLayer: '#FFFFFF',
  /** Pressed and disabled fills and tracks, and on iOS an off switch's track. */
  paperInset: '#EAEAEB',
  /**
   * The surface of fields, the composer pill, chips, cards, keys and the QR
   * panel. The QR code itself prints on the light page ground.
   */
  paperSheet: '#EEF2F8',
  /** The ground of the tab bar. */
  barGround: '#F3F6FB',
  /** The ground behind a grouped list (Settings), whose cells are paperLayer. */
  groupedGround: '#F3F6FB',
  /** The ground behind the messages and composer in a conversation. */
  chatBackground: '#E9EEF6',

  /** Titles, names, message text, QR modules, primary glyphs. */
  inkStrong: '#121826',
  /** Body text and author labels (a name circle inks its letters with its own pair: ui/Avatar.tsx). */
  inkBody: '#121826',
  /** Secondary text, placeholders and secondary glyphs. */
  inkMuted: '#566175',
  /** The icon and label of an unselected tab. */
  tabInactive: '#566175',

  /** The accent for the brand and primary actions. */
  pine: '#2450C8',
  pinePressed: '#0042B7',
  /** The accent highlight for a press, selection or mention. */
  pineWash: 'rgba(36,80,200,0.075)',
  /** The same highlight as pineWash. */
  pineWashFaint: 'rgba(36,80,200,0.075)',
  /** The accent outline for selection, actions and brand strokes. */
  pineLine: '#2450C8',
  /**
   * The opaque fill behind an accent glyph on an action disc.
   */
  accentTint: '#DDE6FA',
  /** The glyph on accentTint. */
  onAccentTint: '#13307F',

  /** Dividers, seams, card and chip borders, the incoming bubble's edge. */
  lineSoft: '#E2E7F0',
  /** Drawer borders, the pressed bubble border, a photo avatar's ring. */
  lineStrong: 'rgba(18,24,38,0.30)',
  /**
   * The outline of a control that only its outline identifies: a checkbox,
   * a radio or an unselected chip.
   */
  lineField: 'rgba(18,24,38,0.55)',
  /**
   * The outline of a text input (a text field, the search field, the
   * composer). Fill and placeholder identify the input. The focused outline
   * takes pine.
   */
  lineInput: '#E2E7F0',
  /** The fill of a Settings tile without a category colour. */
  settingsTileNeutral: '#5B6474',
  /** The glyph on a neutral Settings tile. */
  onSettingsTileNeutral: '#FFFFFF',
  /** The tab bar’s top edge. It blends in when it matches the bar. */
  barLine: '#F3F6FB',

  danger: '#C62726',
  /** The shared highlight on a pressed destructive control. */
  dangerWash: 'rgba(36,80,200,0.075)',
  /**
   * Pending and attention states such as connecting and an unchecked safety
   * number. warningMark is the glyph. warningInk is its text partner.
   */
  warningMark: '#5A7A94',
  warningInk: '#41586B',
  /** Delivered tick off the bubble (jumbo, photo rows); read is pine. */
  tickMuted: '#848C9A',

  /** Text and glyphs on a pine or danger fill. */
  onPine: '#FFFFFF',

  /** The ground of a sent message. */
  bubbleOut: '#2450C8',
  /** The words of a sent message. */
  bubbleOutText: '#FFFFFF',
  /** The time and delivery mark of a sent message. */
  bubbleOutMeta: '#D8E0F5',
  /** The ground of a received message. */
  bubbleIn: '#FFFFFF',
  /** The words of a received message. */
  bubbleInText: '#121826',
  /** The time of a received message. */
  bubbleInMeta: '#566175',
  bubbleOutPressed: '#0042B7',
  onBubbleOut: '#FFFFFF',
  /** Secondary lines, edited mark and quote text in an outgoing bubble. */
  onBubbleOutMuted: '#D8E0F5',
  /** Sent and delivered ticks in an outgoing bubble. */
  onBubbleOutTick: '#D8E0F5',
  bubbleOutLine: '#2450C8',
  bubbleOutLinePressed: '#0042B7',
  /** The read tick inside a sent bubble. */
  bubbleOutReadTick: '#C7D8FF',

  /**
   * Media: neutral and mode-invariant, for the surfaces that carry or await
   * video (the photo viewer, a video call, the minimized video window),
   * because video is dark. A voice call is an app screen and uses this
   * palette. This is not a dark mode.
   */
  mediaBlack: '#000000',
  mediaInk: '#FFFFFF',
  mediaInkMuted: '#A3A3A3',
  mediaLine: 'rgba(255,255,255,0.18)',
  /** Call controls over live video, including an entirely white frame. */
  mediaHud: 'rgba(0,0,0,0.88)',
  dangerOnMedia: '#F5725E',
  /** No-photo backdrop and pre-connect ground inside a video surface. */
  mediaWash: 'rgba(255,255,255,0.10)',
  /** The answer disc on every call surface, under a mediaInk label. */
  mediaAccent: '#0E6B45',
  /** End-call and decline discs on every call surface, mediaInk glyph. */
  mediaDanger: '#A82E24',

  /** Name circles: six pairs, the ground of a circle with no photo (Fill) and its letters or icon (Ink). */
  circle1Fill: '#2A7F53',
  circle1Ink: '#FFFFFF',
  circle2Fill: '#3D6BD6',
  circle2Ink: '#FFFFFF',
  circle3Fill: '#B54E24',
  circle3Ink: '#FFFFFF',
  circle4Fill: '#C23F6B',
  circle4Ink: '#FFFFFF',
  circle5Fill: '#8A55C9',
  circle5Ink: '#FFFFFF',
  circle6Fill: '#1F7F8C',
  circle6Ink: '#FFFFFF',
} as const;

/** Every colour table carries the same token names. */
type ColorTokens = Record<keyof typeof color, string>;

/** The default colour theme in dark mode. */
const darkColor: ColorTokens = {
  paperGround: '#0F131B',
  paperLayer: '#1A2130',
  paperInset: '#252931',
  paperSheet: '#1A2130',
  barGround: '#141A26',
  groupedGround: '#0F131B',
  chatBackground: '#0C1018',

  inkStrong: '#E8ECF4',
  inkBody: '#E8ECF4',
  inkMuted: '#9AA4B8',
  tabInactive: '#9AA4B8',

  pine: '#8AA9FF',
  pinePressed: '#9BB9FF',
  pineWash: 'rgba(138,169,255,0.125)',
  pineWashFaint: 'rgba(138,169,255,0.125)',
  pineLine: '#8AA9FF',
  accentTint: '#22325A',
  onAccentTint: '#C9D7FF',

  lineSoft: '#273044',
  lineStrong: 'rgba(232,236,244,0.28)',
  lineField: 'rgba(232,236,244,0.45)',
  lineInput: '#273044',
  settingsTileNeutral: '#5B6474',
  onSettingsTileNeutral: '#FFFFFF',
  barLine: '#141A26',

  danger: '#FF6B66',
  dangerWash: 'rgba(138,169,255,0.125)',
  warningMark: '#6E89A3',
  warningInk: '#93ACC2',
  tickMuted: '#68707F',

  onPine: '#0B1430',

  /** The ground of a sent message. */
  bubbleOut: '#2D57CF',
  /** The words of a sent message. */
  bubbleOutText: '#FFFFFF',
  /** The time and delivery mark of a sent message. */
  bubbleOutMeta: '#F0F3FC',
  /** The ground of a received message. */
  bubbleIn: '#1C2333',
  /** The words of a received message. */
  bubbleInText: '#E8ECF4',
  /** The time of a received message. */
  bubbleInMeta: '#9AA4B8',
  bubbleOutPressed: '#4565E0',
  onBubbleOut: '#FFFFFF',
  onBubbleOutMuted: '#F0F3FC',
  onBubbleOutTick: '#D5DDF5',
  bubbleOutLine: '#2D57CF',
  bubbleOutLinePressed: '#4565E0',
  bubbleOutReadTick: '#C7D8FF',
  /** Media is mode-invariant: the same values as light. */
  mediaBlack: '#000000',
  mediaInk: '#FFFFFF',
  mediaInkMuted: '#A3A3A3',
  mediaLine: 'rgba(255,255,255,0.18)',
  mediaHud: 'rgba(0,0,0,0.88)',
  dangerOnMedia: '#F5725E',
  mediaWash: 'rgba(255,255,255,0.10)',
  mediaAccent: '#0E6B45',
  mediaDanger: '#A82E24',

  /** Name circles: the six pairs of ground (Fill) and letters or icon (Ink), in dark. */
  circle1Fill: '#2A7F53',
  circle1Ink: '#FFFFFF',
  circle2Fill: '#3D6BD6',
  circle2Ink: '#FFFFFF',
  circle3Fill: '#B54E24',
  circle3Ink: '#FFFFFF',
  circle4Fill: '#C23F6B',
  circle4Ink: '#FFFFFF',
  circle5Fill: '#8A55C9',
  circle5Ink: '#FFFFFF',
  circle6Fill: '#1F7F8C',
  circle6Ink: '#FFFFFF',
};

/** The green colour theme, chosen in Settings, shares the default theme’s layout, type and shapes. */
const greenColor: ColorTokens = {
  paperGround: '#FFFFFF',
  paperLayer: '#FFFFFF',
  paperInset: '#E9EAEA',
  paperSheet: '#F1F4F2',
  barGround: '#FFFFFF',
  groupedGround: '#F2F4F3',
  chatBackground: '#FFFFFF',

  inkStrong: '#101614',
  inkBody: '#101614',
  inkMuted: '#5B6763',
  tabInactive: '#5F6B66',

  pine: '#007845',
  pinePressed: '#006937',
  pineWash: 'rgba(0,120,69,0.065)',
  pineWashFaint: 'rgba(0,120,69,0.065)',
  pineLine: '#007845',
  accentTint: '#E1F1E9',
  onAccentTint: '#006439',

  lineSoft: '#E1E6E3',
  lineStrong: 'rgba(16,22,20,0.30)',
  lineField: 'rgba(16,22,20,0.55)',
  lineInput: '#D5DCD8',
  settingsTileNeutral: '#E9EAEA',
  onSettingsTileNeutral: '#5B6763',
  barLine: '#E1E6E3',

  danger: '#CE1F18',
  dangerWash: 'rgba(0,120,69,0.065)',
  warningMark: '#5A7A94',
  warningInk: '#41586B',
  tickMuted: '#868F8C',

  onPine: '#FFFFFF',

  bubbleOut: '#007845',
  bubbleOutText: '#FFFFFF',
  bubbleOutMeta: '#EBF4F0',
  bubbleIn: '#F0F3F1',
  bubbleInText: '#101614',
  bubbleInMeta: '#5B6763',
  bubbleOutPressed: '#006937',
  onBubbleOut: '#FFFFFF',
  onBubbleOutMuted: '#EBF4F0',
  onBubbleOutTick: '#D1E7DE',
  bubbleOutLine: '#007845',
  bubbleOutLinePressed: '#006937',
  bubbleOutReadTick: '#A6F2CB',
  mediaBlack: '#000000',
  mediaInk: '#FFFFFF',
  mediaInkMuted: '#A3A3A3',
  mediaLine: 'rgba(255,255,255,0.18)',
  mediaHud: 'rgba(0,0,0,0.88)',
  dangerOnMedia: '#F5725E',
  mediaWash: 'rgba(255,255,255,0.10)',
  mediaAccent: '#0E6B45',
  mediaDanger: '#A82E24',

  circle1Fill: '#DDF1E5',
  circle1Ink: '#0B6B3F',
  circle2Fill: '#DEE8FA',
  circle2Ink: '#1E4F9E',
  circle3Fill: '#FBEBCF',
  circle3Ink: '#7E4C00',
  circle4Fill: '#F9DFE5',
  circle4Ink: '#9C2646',
  circle5Fill: '#E9E2F8',
  circle5Ink: '#5536A0',
  circle6Fill: '#D7EFF0',
  circle6Ink: '#105E66',
};


const greenDarkColor: ColorTokens = {
  paperGround: '#0F1312',
  paperLayer: '#1B201E',
  paperInset: '#272C2A',
  paperSheet: '#1B201E',
  barGround: '#141917',
  groupedGround: '#0F1312',
  chatBackground: '#0F1312',

  inkStrong: '#EDF2EF',
  inkBody: '#EDF2EF',
  inkMuted: '#9BA7A2',
  tabInactive: '#8E9A95',

  pine: '#46C98A',
  pinePressed: '#59DA9A',
  pineWash: 'rgba(70,201,138,0.14)',
  pineWashFaint: 'rgba(70,201,138,0.14)',
  pineLine: '#46C98A',
  accentTint: '#1D3A2C',
  onAccentTint: '#82D9A9',

  lineSoft: '#29312E',
  lineStrong: 'rgba(237,242,239,0.28)',
  lineField: 'rgba(237,242,239,0.45)',
  lineInput: '#2F3835',
  settingsTileNeutral: '#272C2A',
  onSettingsTileNeutral: '#9BA7A2',
  barLine: '#29312E',

  danger: '#FF6B5E',
  dangerWash: 'rgba(70,201,138,0.14)',
  warningMark: '#6E89A3',
  warningInk: '#93ACC2',
  tickMuted: '#6A7370',

  onPine: '#06140D',

  bubbleOut: '#13714B',
  bubbleOutText: '#FFFFFF',
  bubbleOutMeta: '#F3F8F6',
  bubbleIn: '#222826',
  bubbleInText: '#EDF2EF',
  bubbleInMeta: '#9BA7A2',
  bubbleOutPressed: '#288059',
  onBubbleOut: '#FFFFFF',
  onBubbleOutMuted: '#F3F8F6',
  onBubbleOutTick: '#D0E3DB',
  bubbleOutLine: '#13714B',
  bubbleOutLinePressed: '#288059',
  bubbleOutReadTick: '#9FE8C2',
  mediaBlack: '#000000',
  mediaInk: '#FFFFFF',
  mediaInkMuted: '#A3A3A3',
  mediaLine: 'rgba(255,255,255,0.18)',
  mediaHud: 'rgba(0,0,0,0.88)',
  dangerOnMedia: '#F5725E',
  mediaWash: 'rgba(255,255,255,0.10)',
  mediaAccent: '#0E6B45',
  mediaDanger: '#A82E24',

  circle1Fill: '#1C3A2B',
  circle1Ink: '#82D9A9',
  circle2Fill: '#1E2D47',
  circle2Ink: '#9DBDF7',
  circle3Fill: '#3A2C14',
  circle3Ink: '#F0BE6C',
  circle4Fill: '#42212A',
  circle4Ink: '#F3A1B5',
  circle5Fill: '#2C2445',
  circle5Ink: '#BEA9F3',
  circle6Fill: '#163739',
  circle6Ink: '#86D4D9',
};

/**
 * Interface text uses the platform's system face, the wordmark included.
 * Identifiers, safety numbers and codes use monospace for
 * character-by-character comparison. Both colour themes use this scale.
 */
const type = {
  brandHero: {
    fontSize: 34,
    fontWeight: '700',
    lineHeight: 41,
    letterSpacing: -0.5,
  },
  brandCompact: {
    fontSize: 24,
    fontWeight: '700',
    lineHeight: 30,
    letterSpacing: -0.3,
  },
  display: {
    fontSize: 28,
    fontWeight: '700',
    lineHeight: 34,
    letterSpacing: -0.4,
  },
  /** The title of a tab root (HomeHeader): Calls and Settings. Chats takes brandCompact. */
  largeTitle: {
    fontSize: 24,
    fontWeight: '700',
    lineHeight: 30,
    letterSpacing: -0.3,
  },
  /** The title of a pushed screen (ScreenHeader). */
  screenTitle: {
    fontSize: 17,
    fontWeight: '600',
    lineHeight: 21,
    letterSpacing: -0.2,
  },
  /** The heading over a group of rows, drawn in inkMuted. */
  sectionTitle: {
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 20,
    letterSpacing: -0.1,
  },
  rowTitle: {
    fontSize: 16.5,
    fontWeight: '600',
    lineHeight: 22,
    letterSpacing: -0.2,
  },
  body: { fontSize: 17, fontWeight: '400', lineHeight: 22 },
  bodyStrong: { fontSize: 17, fontWeight: '600', lineHeight: 22 },
  /** A chat-list preview, a Settings value, a line under a name. */
  secondary: { fontSize: 14.5, fontWeight: '400', lineHeight: 20 },
  message: {
    fontSize: 16.5,
    fontWeight: '400',
    lineHeight: 21,
    letterSpacing: -0.2,
  },
  compactBody: { fontSize: 13, fontWeight: '400', lineHeight: 18 },
  compactStrong: { fontSize: 13, fontWeight: '600', lineHeight: 18 },
  button: { fontSize: 17, fontWeight: '600', lineHeight: 22 },
  buttonCompact: { fontSize: 15, fontWeight: '500', lineHeight: 20 },
  input: { fontSize: 17, fontWeight: '400', lineHeight: 22 },
  utilityLabel: { fontSize: 13, fontWeight: '400', lineHeight: 18 },
  utilityData: {
    fontFamily: mono,
    fontSize: 12,
    fontWeight: '400',
    lineHeight: 17,
  },
  timeStatus: {
    fontSize: 11.5,
    fontWeight: '400',
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
  },
  /** A time in the chat and call lists, a call row's line under the name. */
  rowMeta: {
    fontSize: 14,
    fontWeight: '400',
    lineHeight: 19,
    fontVariant: ['tabular-nums'],
  },
  /** The label under a tab's icon. */
  tabLabel: { fontSize: 12, fontWeight: '500', lineHeight: 16 },
  /** The label of the selected tab. */
  tabLabelSelected: { fontSize: 12, fontWeight: '700', lineHeight: 16 },
  /** The unread count on the Chats tab. */
  tabBadge: {
    fontSize: 12,
    fontWeight: '700',
    lineHeight: 19,
    fontVariant: ['tabular-nums'],
  },
  safetyNumber: {
    fontFamily: mono,
    fontSize: 14,
    fontWeight: '400',
    lineHeight: 22,
    fontVariant: ['tabular-nums'],
  },
  verificationCode: {
    fontFamily: mono,
    fontSize: 22,
    fontWeight: '700',
    lineHeight: 30,
    fontVariant: ['tabular-nums'],
  },
  /** A person's own ID shown large. */
  idDisplay: {
    fontFamily: mono,
    fontSize: 22,
    fontWeight: '400',
    lineHeight: 30,
    fontVariant: ['tabular-nums'],
  },
  emojiChoice: { fontSize: 22, fontWeight: '400', lineHeight: 28 },
  counter: {
    fontSize: 11,
    fontWeight: '400',
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
  },
} satisfies Record<string, TextStyle>;

const space = {
  s0: 0,
  s1: 2,
  s2: 4,
  s3: 6,
  s4: 8,
  s5: 12,
  s6: 16,
  s7: 20,
  s8: 24,
  s9: 32,
  s10: 40,
  s11: 48,
  s12: 64,
  s13: 80,
} as const;

const radius = {
  /** A 2-point corner, nearly square. No component reads it at present. */
  room: 2,
  /** The corner of a bubble that faces the same sender's next bubble; small status marks. */
  tail: 6,
  /** Reaction chips, a quoted message, small badges. */
  small: 10,
  /** Buttons. A text input takes `field`, the search field `search`. */
  button: 26,
  /** Attached drawers and panels. */
  drawer: 14,
  /** A message bubble. */
  bubble: 19,
  /** The composer's pill, rounded to half its height. */
  composer: 23,
  circle: 999,
  /** A card, and a grouped list's cell. */
  card: 14,
  /** A text field. */
  field: 12,
  /** The search field. */
  search: 24,
  /** The photo under review in the composer, before it is sent. A photo in the
   * conversation takes its bubble's corners instead. */
  photo: 18,
  /** The day chip in a conversation. */
  dayChip: 9,
  /** The encryption note at the top of a conversation. */
  note: 12,
  /** A checkbox. */
  checkbox: 7,
  /** The pill behind the selected tab's icon. */
  tabPill: 16,
  /** The coloured tile behind a Settings row's glyph. */
  settingsTile: 8,
} as const;

const layout = {
  /** Authenticated screens. */
  gutter: 16,
  /** Landing and registration. */
  gutterWide: 24,
  gutterNarrow: 20,
  /** Width below which the narrow gutter applies. */
  narrowWidth: 340,
  /** The least height of a header's bar: a pushed screen's (ScreenHeader) and a
   * tab root's (HomeHeader). No rule is drawn under either. */
  headerHeight: 60,
  touchTarget: 44,
  buttonHeight: 52,
  rowHeight: 56,
  /** A row of the chat and call lists. */
  chatRowHeight: 74,
  /** Registration and profile reading width. */
  contentMax: 520,

  /**
   * The size-class axis. The Material window-class cuts in
   * dp — RN dp aligns 1:1 — width-driven, never idiom-driven: compact below
   * mediumMin, medium up to expandedMin, expanded from there. Classification
   * itself lives in windowClass.ts (the provider beside this token set),
   * never at a call site. The pane bounds are the wide shell's list-pane
   * range; nothing on the compact path reads them.
   */
  windowClass: {
    mediumMin: 600,
    expandedMin: 840,
    listPaneMin: 320,
    listPaneMax: 360,
  } as const,

  // Proportions that were hard-coded at their call sites. Transcribed
  // unchanged so the thread, chat list, and viewer can share one source.
  /** Bubble ceiling in points, and as a fraction of the viewport. */
  bubbleMaxWidth: 292,
  bubbleMaxRatio: 0.78,
  /** Keeps a one- or two-character message centred instead of lopsided. */
  bubbleMinWidth: 44,
  photoMaxWidth: 248,
  photoRatio: 0.66,
  photoMinHeight: 112,
  photoMaxHeight: 320,
  railWidth: 284,
  railHeight: 52,
  drawerHeight: 64,
  emojiDrawerHeight: 60,
  /**
   * Where the words of a chat or call row begin: 16 gutter + 52 avatar + 13
   * between the avatar and the words.
   */
  separatorInset: 81,
  sendDisc: 46,
  /** The round control at the composer's start. */
  composerDisc: 44,
  /** The avatar sizes the product uses. */
  avatar: {
    room: 32,
    header: 40,
    /** The circle of a Chats or Calls row. */
    row: 52,
    hero: 104,
    /** A person's circle in a picker, a member list or a people list. */
    person: 40,
  } as const,
  /** The search field's height at the default text size: a minimum, so larger text grows it. */
  searchHeight: 48,
  /** The width of a focused field's outline. */
  focusOutline: 2,
  /** The composer pill's height at the default text size: a minimum, so it grows with its text. */
  composerHeight: 46,
  /** The composer pill's greatest height: past it, its text scrolls inside. */
  composerMaxHeight: 110,
  /** The tab bar's height, above the bottom safe-area inset. */
  tabBarHeight: 62,
  /** The pill behind the selected tab's icon. */
  tabPill: { width: 60, height: 32 },
  /** The height of the count on a tab. */
  tabBadge: 19,
  /** The side of the tile behind a Settings row's glyph. */
  settingsTile: 30,
  /** The side of a checkbox. */
  checkbox: 24,
  /**
   * The pale accent disc at the left of a row that starts something: New
   * group, Scan a QR code, Link a device.
   */
  actionDisc: 40,
  /**
   * Glyph sizes: a tab's icon; a header action; the icon at the left of a
   * settings row; the glyph inside an action disc; the disclosure chevron at
   * a row's end.
   */
  icon: {
    tab: 22,
    header: 24,
    row: 24,
    action: 22,
    chevron: 18,
    /** The glyph on a Settings tile. */
    tile: 18,
  } as const,
} as const;

/**
 * Cubic-bezier easing, implemented here rather than via `Easing.bezier`.
 *
 * React Native's version lazily `require`s a submodule the first time it is
 * called. Called from module scope, that require can land after a Jest
 * environment has been torn down, which crashes the run even when every suite
 * passed. A closed-form curve has no such edge and no import cost.
 *
 * x is solved by bisection: monotonic for the control points we use, and 24
 * iterations put the error below a pixel at any duration we animate.
 */
function cubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): (t: number) => number {
  const curve = (a: number, b: number, t: number) => {
    const u = 1 - t;
    return 3 * u * u * t * a + 3 * u * t * t * b + t * t * t;
  };
  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let low = 0;
    let high = 1;
    let mid = t;
    for (let i = 0; i < 24; i++) {
      mid = (low + high) / 2;
      if (curve(x1, x2, mid) < t) low = mid;
      else high = mid;
    }
    return curve(y1, y2, mid);
  };
}

const motion = {
  none: 0,
  press: 100,
  micro: 140,
  surface: 180,
  route: 240,
  attention: 320,
  /** Long-press before the reaction rail opens. */
  longPress: 320,
  easing: cubicBezier(0.22, 0.61, 0.2, 1),
  easingPress: cubicBezier(0.2, 0, 0, 1),
} as const;

const tokens = {
  look: 'blue' as Look,
  color: color as ColorTokens,
  type,
  space,
  radius,
  layout,
  motion,
  hairline,
  mono,
  /** The light or dark mode, for platform controls such as status bars. */
  scheme: 'light' as 'light' | 'dark',
};

const darkTokens = { ...tokens, color: darkColor, scheme: 'dark' as const };
const greenTokens = { ...tokens, look: 'green' as const, color: greenColor, scheme: 'light' as const };
const greenDarkTokens = { ...tokens, look: 'green' as const, color: greenDarkColor, scheme: 'dark' as const };

export type Look = 'blue' | 'green';

/** A component without a provider uses the default theme in light mode. */
const ThemeContext = createContext(tokens);

export function ThemeProvider({
  mode,
  look = 'blue',
  children,
}: {
  mode: 'light' | 'dark';
  look?: Look;
  children: React.ReactNode;
}) {
  return React.createElement(
    ThemeContext.Provider,
    { value: themeTokens(mode, look) },
    children,
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}

/**
 * The token set for a mode and colour theme outside render. Components
 * read the live theme with useTheme().
 */
export function themeTokens(mode: 'light' | 'dark' = 'light', look: Look = 'blue'): Theme {
  if (look === 'green') return mode === 'dark' ? greenDarkTokens : greenTokens;
  return mode === 'dark' ? darkTokens : tokens;
}

export type Theme = typeof tokens;
export type TypeRole = keyof typeof type;
