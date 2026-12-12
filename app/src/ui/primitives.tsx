import React, { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaFrame, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme';
import { useWindowClass } from '../windowClass';
import { useGround } from './ground';
import { Icon } from './Icon';

/**
 * The small set of controls every screen shares, so a button, a header, and a
 * rule are identical everywhere. Depth is surface + outline only: nothing here
 * casts a shadow or floats above the page.
 */

/** A button label grows with the system text size up to this, then stops. */
const BUTTON_LABEL_MAX_SCALE = 1.6;

/**
 * The top inset above a header whose screen stands on the grouped ground,
 * and the bottom inset under a pushed one.
 *
 * The app's root paints the safe area's top inset in the page's ground. On
 * the grouped ground (the screen's root wrapped in a grouped GroundProvider)
 * that would leave a band of the page's ground above the header, where the
 * screen should be one ground to its top edge. So the header paints the
 * inset itself, in groupedGround, two ways:
 *
 *  - a view drawn upward from the header over the inset, as wide as the
 *    header. It assumes the header is the first thing on its screen, at the
 *    top of the safe area, as every header is. In a wide window each pane's
 *    header paints only its own part.
 *  - the status bar's colour, for as long as the header is shown, with the
 *    icons' tone of the mode. That is what shows where the platform draws
 *    the status bar outside the app's window; where the app draws under the
 *    status bar the colour is not used and the view above covers the inset.
 *    In a wide window there is one status bar over two panes that may stand
 *    on different grounds, so it is left as the root sets it.
 *
 * The root paints the bottom inset, the strip beside the home indicator, in
 * the page's ground as well. Under a tab root the tab bar paints its own
 * ground there to the screen's edge, so the tabs' header draws nothing at
 * the bottom. A pushed screen has no tab bar, so its header (`pushed`) also
 * paints that strip in groupedGround:
 *
 *  - a view as wide as the header, placed from the safe-area frame (the
 *    root's): counted from the header's top, at the top of the safe area as
 *    above, it starts where the bottom inset starts and ends at the frame's
 *    foot. In a wide window each pane's header paints only its own part.
 *  - it follows the frame and the insets, not the screen: a screen that
 *    lifts its content for the keyboard leaves it under the keyboard, and
 *    where the window itself shrinks for the keyboard the frame and the
 *    inset follow it. The header stands above the screen's scroll view, as
 *    every header does, so scrolling does not move it.
 *  - with no bottom inset (no home indicator, or an Android navigation bar
 *    outside the app's window) it draws nothing, and such a bar keeps its
 *    own colour.
 *
 * Neither strip covers a side inset of a landscape window: each is as wide
 * as its header, and the root paints the side insets.
 *
 * On the page's ground it draws nothing and leaves the status bar alone.
 */
function HeaderInsetGround({
  pushed = false,
}: {
  /** The screen is pushed over the tabs, with no tab bar under it. */
  pushed?: boolean;
}): React.JSX.Element | null {
  const t = useTheme();
  const ground = useGround();
  const { top, bottom } = useSafeAreaInsets();
  const frame = useSafeAreaFrame();
  const windowClass = useWindowClass();
  if (ground !== 'grouped') return null;
  return (
    <>
      {top > 0 ? (
        <View
          testID="header-inset-ground"
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: -top,
            height: top,
            backgroundColor: t.color.groupedGround,
          }}
        />
      ) : null}
      {pushed && bottom > 0 ? (
        <View
          testID="header-bottom-inset-ground"
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: frame.height - bottom - top,
            height: bottom,
            backgroundColor: t.color.groupedGround,
          }}
        />
      ) : null}
      {windowClass !== 'expanded' ? (
        <StatusBar
          backgroundColor={t.color.groupedGround}
          barStyle={t.scheme === 'dark' ? 'light-content' : 'dark-content'}
        />
      ) : null}
    </>
  );
}

/** Screen header: at least layout.headerHeight, no rule under it, the title
 * centred between the screen's edges, the arrow-back glyph in inkStrong at
 * the header glyph size in a 44pt target at the left, an optional action at
 * the right. On the grouped ground it paints the top inset above it and the
 * bottom inset of its screen, which has no tab bar (HeaderInsetGround).
 *
 * A text title is centred between the edges, not between the two controls:
 * both sides take the width of the wider one, so a wide action at the right
 * does not push the title off centre. It grows with the system text size to
 * 1.6x; a title of one word stays on one line and shrinks to fit rather than
 * breaking inside the word, and a longer one may take two lines. A title
 * given as a node (the conversation's name and circle) takes the space
 * between the controls. */
export function ScreenHeader({
  title,
  titleRole = 'screenTitle',
  onBack,
  backLabel = 'Back',
  right,
  testIDBack,
}: {
  title?: React.ReactNode;
  titleRole?: 'screenTitle' | 'brandCompact';
  onBack?: () => void;
  backLabel?: string;
  right?: React.ReactNode;
  testIDBack?: string;
}) {
  const t = useTheme();
  // The natural width of each side's content, measured once laid out.
  const [leftWidth, setLeftWidth] = useState(0);
  const [rightWidth, setRightWidth] = useState(0);
  const sideWidth =
    typeof title === 'string'
      ? Math.max(t.layout.touchTarget, leftWidth, rightWidth)
      : t.layout.touchTarget;
  const oneWord = typeof title === 'string' && !/\s/.test(title.trim());
  return (
    <View style={[styles.header, { minHeight: t.layout.headerHeight }]}>
      <HeaderInsetGround pushed />
      <View style={[styles.headerSide, { minWidth: sideWidth }]}>
        <View
          style={styles.headerSideContent}
          onLayout={e => setLeftWidth(e.nativeEvent.layout.width)}
        >
          {onBack ? (
            <Pressable
              onPress={onBack}
              accessibilityRole="button"
              accessibilityLabel={backLabel}
              style={({ pressed }) => [
                styles.iconTarget,
                pressed && { backgroundColor: t.color.pineWash },
              ]}
              {...(testIDBack ? { testID: testIDBack } : {})}
            >
              {/* An icon, not text: its meaning is carried by
                  accessibilityLabel, and it keeps its size at every text size
                  so the 44pt target holds. */}
              <Icon
                name="arrow-back"
                size={t.layout.icon.header}
                color={t.color.inkStrong}
              />
            </Pressable>
          ) : null}
        </View>
      </View>
      <View style={styles.headerCenter}>
        {typeof title === 'string' ? (
          <Text
            style={[t.type[titleRole], { color: t.color.inkStrong }]}
            accessibilityRole="header"
            maxFontSizeMultiplier={1.6}
            {...(oneWord
              ? { numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.7 }
              : { numberOfLines: 2 })}
          >
            {title}
          </Text>
        ) : (
          title
        )}
      </View>
      <View
        style={[
          styles.headerSide,
          styles.headerSideTrailing,
          { minWidth: sideWidth },
        ]}
      >
        <View
          style={styles.headerSideContent}
          onLayout={e => setRightWidth(e.nativeEvent.layout.width)}
        >
          {right}
        </View>
      </View>
    </View>
  );
}

/**
 * The tab roots' header (Chats, Calls, Settings), the top bar of the
 * messengers people know: one bar at least layout.headerHeight high, the
 * title at the start and the trailing actions at the end of the same line,
 * with no rule under it, so switching tabs changes the word and nothing
 * else. The title takes `titleRole` (largeTitle unless given; the Chats tab
 * uses display beside the app tile) in inkStrong. It stays on one
 * line: it shrinks to fit rather than breaking a word, and grows with the
 * system text size only to 1.3x.
 *
 * `statusLine` is the optional line under the bar (a connection problem, or
 * Field Mode). `right` is the optional control at the bar's trailing end;
 * the caller gives it its own label, its glyph and its 44pt target. The bar
 * is there with or without it, so every root's title sits at the same
 * height. The header draws no avatar: the profile is reached from Settings,
 * not from a home tab. On the grouped ground (the Settings root) it paints
 * the top inset above it (HeaderInsetGround) and leaves the bottom inset to
 * the tab bar. */
export function HomeHeader({
  title,
  titleRole = 'largeTitle',
  leading,
  statusLine,
  right,
  testID,
}: {
  title: string;
  titleRole?: 'largeTitle' | 'brandCompact' | 'display';
  leading?: React.ReactNode;
  statusLine?: React.ReactNode;
  right?: React.ReactNode;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <View
      style={[styles.homeHeader, { paddingHorizontal: t.layout.gutter }]}
      {...(testID ? { testID } : {})}
    >
      <HeaderInsetGround />
      <View style={[styles.homeHeaderBar, { minHeight: t.layout.headerHeight }]}>
        {leading}
        <Text
          style={[t.type[titleRole], styles.homeHeaderTitle, { color: t.color.inkStrong }]}
          accessibilityRole="header"
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          maxFontSizeMultiplier={1.3}
        >
          {title}
        </Text>
        {right ? <View style={styles.homeHeaderActions}>{right}</View> : null}
      </View>
      {statusLine ?? null}
    </View>
  );
}

/** Full-bleed primary action. Disabled is a recessed surface, never opacity.
 *
 * Busy renders the busyLabel BESIDE the spinner, never instead of it (the
 * identity-redesign designer note: "Busy label: 'Creating your identity…'
 * with spinner, spinner suppressed under Reduce Motion" — a spinner alone
 * says only that something spins). VoiceOver announces the busy label too.
 *
 * The ref lands on the Pressable itself — an accessibility element — so a
 * caller restoring VoiceOver focus after a modal dismissal has a real target,
 * not a wrapper the traversal skips.
 *
 * `accessibilityLabel` is for a button whose words need their object to make
 * sense out loud ("Open room" says "Open room with Mira"); it is spoken only
 * while the button is not busy, so the busy label still announces the wait. */
export const PrimaryButton = React.forwardRef<
  View,
  {
    label: string;
    onPress: () => void;
    disabled?: boolean;
    busy?: boolean;
    busyLabel?: string;
    reduceMotion?: boolean;
    testID?: string;
    style?: StyleProp<ViewStyle>;
    accessibilityLabel?: string;
    /** Why the button is dark, for a screen reader (the proof pass,
     * 2026-10-08): a disabled submit says nothing on its own, so the date a
     * cool-down ends rides here. */
    accessibilityHint?: string;
    /** How far the label grows with the system text size; 1.6x unless given. */
    maxFontSizeMultiplier?: number;
  }
>(function PrimaryButtonInner(
  {
    label,
    onPress,
    disabled,
    busy,
    busyLabel,
    reduceMotion,
    testID,
    style,
    accessibilityLabel,
    accessibilityHint,
    maxFontSizeMultiplier = BUTTON_LABEL_MAX_SCALE,
  },
  ref,
) {
  const t = useTheme();
  const inactive = disabled || busy;
  const shown = busy ? (busyLabel ?? label) : label;
  const spoken = busy ? shown : (accessibilityLabel ?? shown);
  return (
    <Pressable
      ref={ref}
      onPress={onPress}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      accessibilityState={{ disabled: !!inactive, busy: !!busy }}
      {...(accessibilityHint ? { accessibilityHint } : {})}
      {...(testID ? { testID } : {})}
      style={({ pressed }) => [
        styles.primaryButton,
        {
          minHeight: t.layout.buttonHeight,
          borderRadius: t.radius.button,
          backgroundColor: disabled
            ? t.color.paperInset
            : pressed
              ? t.color.pinePressed
              : t.color.pine,
          borderWidth: disabled ? 1 : 0,
          borderColor: t.color.lineSoft,
        },
        style,
      ]}
    >
      {busy && !reduceMotion ? (
        <ActivityIndicator color={t.color.onPine} />
      ) : null}
      <Text
        style={[
          t.type.button,
          styles.buttonLabel,
          { color: disabled ? t.color.inkMuted : t.color.onPine },
        ]}
        maxFontSizeMultiplier={maxFontSizeMultiplier}
      >
        {shown}
      </Text>
    </Pressable>
  );
});

/**
 * A plain label, the words alone with no rule on either side, in inkMuted.
 * `role` says which label it is: `utilityLabel` (the default) is a group
 * heading, left-aligned at the caller's padding in the sectionTitle type;
 * `timeStatus` is the conversation's date line, centred in the timeStatus
 * type.
 */
export function RuledLabel({
  label,
  marginTop = 0,
  marginBottom = 0,
  minHeight,
  height,
  role = 'utilityLabel',
  heading = false,
}: {
  label: string;
  marginTop?: number;
  marginBottom?: number;
  /** Row floor; defaults to the label's own line box (date dividers). */
  minHeight?: number;
  /** @deprecated Alias of minHeight — a label row must be able to grow. */
  height?: number;
  /** A group heading (the default), or the conversation's date line. */
  role?: 'utilityLabel' | 'timeStatus';
  /**
   * Offer this row to the VoiceOver rotor's Headings navigator — a section
   * label on a long scroll (Settings has eight, and reaching Appearance
   * otherwise means swiping past every row above it).
   *
   * It makes the row an accessibility ELEMENT as well as giving it the role,
   * and it has to: a View is not enumerable unless `accessible` says so, and
   * RN never derives that from the role (`View.js` maps `aria-*` and nothing
   * else). A header trait alone is a stop the rotor never offers and a node
   * TalkBack never focuses — it focuses the Text inside and says nothing
   * about a heading. Making the row the element is the shape the thread's
   * unread divider and round header already use, and the label VoiceOver
   * reads is composed from the Text within.
   *
   * Opt-in, and it must stay opt-in: this same component draws the thread's
   * date dividers and Register's consent labels, where a heading per day
   * would flood the rotor the prop exists to make useful. Each screen owner
   * passes it for its own sections.
   */
  heading?: boolean;
}) {
  const t = useTheme();
  const floor = minHeight ?? height;
  const dateLine = role === 'timeStatus';
  return (
    <View
      {...(heading
        ? ({ accessible: true, accessibilityRole: 'header' } as const)
        : {})}
      style={[
        styles.labelRow,
        { marginTop, marginBottom },
        floor !== undefined && { minHeight: floor },
      ]}
    >
      <Text
        style={[
          dateLine ? t.type.timeStatus : t.type.sectionTitle,
          {
            color: t.color.inkMuted,
            textAlign: dateLine ? 'center' : 'left',
          },
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

/** A pine (or danger) text action sized to the 44pt target: Copy, Share,
 * Skip. The padding gives the pressed wash a shape; callers with a gutter to
 * respect wrap it and spend the overhang themselves.
 *
 * The ref lands on the Pressable itself (the PrimaryButton pattern): a share
 * site hands it to `shareWithAnchor` so the iPad popover points at the
 * control that was pressed rather than floating mid-window.
 *
 * `singleLine` keeps the words on one line, shrinking them to fit rather
 * than wrapping; `accessibilityLabel` is spoken in place of the visible
 * words. Without them the action draws and speaks its label as it is. */
export const TextAction = React.forwardRef<
  View,
  {
    label: string;
    onPress: () => void;
    testID?: string;
    tone?: 'pine' | 'danger';
    disabled?: boolean;
    /** How far the label grows with the system text size; 1.6x unless given. */
    maxFontSizeMultiplier?: number;
    /** One line, shrinking to fit, where the action must not wrap. */
    singleLine?: boolean;
    /** Spoken in place of the visible words. */
    accessibilityLabel?: string;
  }
>(function TextActionInner(
  {
    label,
    onPress,
    testID,
    tone = 'pine',
    disabled,
    maxFontSizeMultiplier = BUTTON_LABEL_MAX_SCALE,
    singleLine,
    accessibilityLabel,
  },
  ref,
) {
  const t = useTheme();
  const ink = tone === 'danger' ? t.color.danger : t.color.pine;
  const wash = tone === 'danger' ? t.color.dangerWash : t.color.pineWash;
  return (
    <Pressable
      ref={ref}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled }}
      {...(testID ? { testID } : {})}
      style={({ pressed }) => [
        styles.textAction,
        {
          minHeight: t.layout.touchTarget,
          borderRadius: t.radius.button,
          backgroundColor: pressed ? wash : 'transparent',
        },
      ]}
    >
      <Text
        style={[
          t.type.buttonCompact,
          { color: disabled ? t.color.inkMuted : ink },
        ]}
        maxFontSizeMultiplier={maxFontSizeMultiplier}
        {...(singleLine
          ? { numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.7 }
          : {})}
      >
        {label}
      </Text>
    </Pressable>
  );
});

/**
 * The outlined action: a considered step, never a filled button. One shape
 * in three tones — danger for the irreversible (accepting an identity
 * change, recording a mismatch, a delete), warning for a person's own
 * settled decision (a block, a revoke — slate, never red, because safety.ts
 * already assigns warningMark to "a thing to do, not a thing gone wrong"),
 * pine for a plain secondary step — and two sizes: the 52pt button, and the
 * 44pt compact one a row's inline confirm uses beside a TextAction.
 *
 * The peer profile, the room profile and the chat list each drew this
 * button privately, with different paddings and different disabled logic,
 * each comment insisting locality would stop a third screen using it for
 * something alarming — by which point three screens already had. Disabled
 * is a recessed surface with muted ink (the house rule, never opacity), and
 * the pressed wash never paints on a disabled control.
 *
 * `leading` is an optional glyph before the label (Scan, Copy ID, Share ID).
 * Only when one is given does the button lay out as a row with a gap and let
 * the label shrink, so every button without one renders exactly as before.
 * The ref lands on the Pressable itself (the PrimaryButton pattern), so a
 * caller can move screen-reader focus to the button that just replaced
 * another one in place.
 */
export const OutlineButton = React.forwardRef<
  View,
  {
    label: string;
    tone?: 'pine' | 'danger' | 'warning';
    size?: 'regular' | 'compact';
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
    style?: StyleProp<ViewStyle>;
    leading?: React.ReactNode;
    /** How far the label grows with the system text size; 1.6x unless given. */
    maxFontSizeMultiplier?: number;
  }
>(function OutlineButtonInner(
  {
    label,
    tone = 'pine',
    size = 'regular',
    onPress,
    disabled,
    testID,
    style,
    leading,
    maxFontSizeMultiplier = BUTTON_LABEL_MAX_SCALE,
  },
  ref,
) {
  const t = useTheme();
  const line =
    tone === 'danger'
      ? t.color.danger
      : tone === 'warning'
        ? t.color.warningMark
        : t.color.pineLine;
  const ink =
    tone === 'danger'
      ? t.color.danger
      : tone === 'warning'
        ? t.color.warningInk
        : t.color.pine;
  const wash =
    tone === 'danger'
      ? t.color.dangerWash
      : tone === 'warning'
        ? t.color.paperInset
        : t.color.pineWash;
  const compact = size === 'compact';
  const withLeading = leading !== undefined && leading !== null;
  const labelText = (
    <Text
      style={[
        compact ? t.type.buttonCompact : t.type.button,
        styles.buttonLabel,
        ...(withLeading ? [styles.outlineButtonLabelShrink] : []),
        { color: disabled ? t.color.inkMuted : ink },
      ]}
      maxFontSizeMultiplier={maxFontSizeMultiplier}
    >
      {label}
    </Text>
  );
  return (
    <Pressable
      ref={ref}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      {...(testID ? { testID } : {})}
      style={({ pressed }) => [
        compact ? styles.outlineButtonCompact : styles.outlineButton,
        // Spread, not `cond && style`: a button with no glyph keeps exactly
        // the style array it always had.
        ...(withLeading ? [styles.outlineButtonLeading] : []),
        {
          minHeight: compact ? t.layout.touchTarget : t.layout.buttonHeight,
          borderRadius: t.radius.button,
          borderWidth: 1,
          borderColor: disabled ? t.color.lineSoft : line,
          backgroundColor: disabled
            ? t.color.paperInset
            : pressed && !disabled
              ? wash
              : 'transparent',
        },
        style,
      ]}
    >
      {/* No glyph: the single label child the button always had. */}
      {withLeading ? (
        <>
          {leading}
          {labelText}
        </>
      ) : (
        labelText
      )}
    </Pressable>
  );
});

/** Inline error that occupies layout space and is announced. Never a toast. */
export function InlineError({
  message,
  testID,
  marginTop = 8,
  paddingHorizontal = 10,
  seq,
  surface,
}: {
  message: string;
  testID?: string;
  marginTop?: number;
  paddingHorizontal?: number;
  /** Bump to re-announce an identical repeated failure. */
  seq?: number;
  /**
   * Background override, for an error nested in a panel with its own
   * surface. The default is paperLayer, white in light: the danger rule and
   * the danger ink carry the error, never a tinted fill.
   */
  surface?: string;
}) {
  const t = useTheme();
  // accessibilityLiveRegion is Android-only; on iOS an appearing error is
  // silent unless it is announced explicitly. Queueing keeps the announcement
  // from being dropped when it lands during a route change or a keystroke.
  //
  // iOS ONLY, for the same reason: on Android the live region below already
  // reads this node to TalkBack, and RN maps the announce to
  // TYPE_ANNOUNCEMENT, so an ungated call is the same error spoken twice.
  // The app's own precedent, twice: PinPad.tsx's announceCount and
  // CallScreen.tsx both announce only on iOS, with this note beside them.
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    AccessibilityInfo.announceForAccessibilityWithOptions(message, {
      queue: true,
    });
  }, [message, seq]);

  return (
    <View
      accessibilityLiveRegion="polite"
      accessibilityRole="alert"
      {...(testID ? { testID } : {})}
      style={[
        styles.inlineNotice,
        {
          marginTop,
          paddingHorizontal,
          borderLeftColor: t.color.danger,
          backgroundColor: surface ?? t.color.paperLayer,
        },
      ]}
    >
      <Text style={[t.type.compactBody, { color: t.color.danger }]}>
        {message}
      </Text>
    </View>
  );
}

/**
 * A text button attached to a notice or an identity row. Recovery lives next
 * to the thing that failed, never in a floating overlay.
 */
export interface InlineAction {
  label: string;
  onPress: () => void;
  testID?: string;
  /** Lands on the action's Pressable, so a Share action can anchor the iPad
   * popover to the control that was pressed. Wired by IdentityRow; other hosts may ignore it. */
  anchorRef?: React.Ref<View>;
}

/** Inline positive/neutral notice sharing the error's ruled anatomy. */
export function InlineNotice({
  message,
  tone = 'quiet',
  marginTop = 8,
  paddingHorizontal = 10,
  action,
  testID,
  seq,
  messageRef,
  announce = true,
}: {
  message: string;
  tone?: 'quiet' | 'pine';
  marginTop?: number;
  paddingHorizontal?: number;
  /** Optional recovery affordance rendered under the text. */
  action?: InlineAction;
  testID?: string;
  /** Bump to re-announce an identical repeated notice. */
  seq?: number;
  /** Lands on the message Text, so a caller can move screen-reader focus to
   * the sentence when the notice replaces the control that held focus. */
  messageRef?: React.Ref<Text>;
  /** False for a STATIC notice — a rule, a dated window, a standing fact
   * the screen renders on every open (the proof pass, 2026-10-08): it
   * reads in the rotor like any text and is never queued as an alert, so
   * opening a screen with three standing notices no longer speaks three
   * announcements before the person has moved. Default true: a notice that
   * ANSWERS something the person did is announced, as before. */
  announce?: boolean;
}) {
  const t = useTheme();
  // accessibilityLiveRegion is Android-only, so without this every notice in
  // the app is silent on iOS — and iOS is therefore the only platform that
  // should fire it. On Android the live region speaks this node already and
  // the announce (TYPE_ANNOUNCEMENT) would speak over it. Same gate, same
  // reason, as InlineError above and PinPad's announceCount.
  useEffect(() => {
    if (!announce || Platform.OS !== 'ios') return;
    AccessibilityInfo.announceForAccessibilityWithOptions(message, {
      queue: true,
    });
  }, [message, seq, announce]);

  return (
    <View
      {...(announce ? { accessibilityLiveRegion: 'polite' as const, accessibilityRole: 'alert' as const } : {})}
      {...(testID ? { testID } : {})}
      style={[
        styles.inlineNotice,
        {
          marginTop,
          paddingHorizontal,
          borderLeftColor: tone === 'pine' ? t.color.pine : t.color.lineStrong,
          backgroundColor: t.color.paperLayer,
        },
      ]}
    >
      <Text ref={messageRef} style={[t.type.compactBody, { color: t.color.inkBody }]}>
        {message}
      </Text>
      {action ? (
        <Pressable
          onPress={action.onPress}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          {...(action.testID ? { testID: action.testID } : {})}
          style={({ pressed }) => [
            styles.inlineActionBlock,
            { borderRadius: t.radius.button },
            pressed && { backgroundColor: t.color.pineWash },
          ]}
        >
          <Text style={[t.type.compactStrong, { color: t.color.pine }]}>
            {action.label}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Label + value row used by both profile screens. It stands in a grouped
 * cell and draws no fill of its own: the cell's ground is its ground. */
export function IdentityRow({
  label,
  value,
  first,
  valueTestID,
  spellValue,
  leadingAction,
  action,
}: {
  label: string;
  value: string;
  first?: boolean;
  valueTestID?: string;
  /** Spell the value in four-character chunks for VoiceOver (ULIDs, codes). */
  spellValue?: boolean;
  /** Optional second text button rendered BEFORE `action` — Copy beside
   * Share, in the order StartChatScreen's own-id row already uses. */
  leadingAction?: InlineAction;
  /** Optional right-aligned text button, e.g. Copy or Share. */
  action?: InlineAction;
}) {
  const t = useTheme();
  const { fontScale } = useWindowDimensions();
  // Below the first iOS accessibility size, so the switch happens before the
  // 104pt label column and a 26-character ULID collide, not after.
  const stacked = fontScale > 1.35;

  return (
    <View
      style={[
        styles.identityRow,
        {
          minHeight: t.layout.rowHeight,
          paddingHorizontal: t.layout.gutter,
          borderTopWidth: first ? 0 : t.hairline,
          borderTopColor: t.color.lineSoft,
        },
        stacked && styles.identityRowStacked,
      ]}
    >
      <Text
        style={[
          t.type.utilityLabel,
          stacked ? null : styles.identityLabel,
          { color: t.color.inkMuted },
        ]}
      >
        {label}
      </Text>
      <Text
        selectable={leadingAction?.label !== 'Copy' && action?.label !== 'Copy'}
        style={[
          t.type.utilityData,
          stacked ? styles.identityValueStacked : styles.identityValue,
          { color: t.color.inkStrong },
        ]}
        // A monospace ID is a data grid: 2x stays transcribable where 3.1x is
        // unreadable at any layout.
        maxFontSizeMultiplier={2}
        {...(spellValue ? { accessibilityLabel: spellOut(value) } : {})}
        {...(valueTestID ? { testID: valueTestID } : {})}
      >
        {value}
      </Text>
      {[leadingAction, action].map(item =>
        item ? (
          <Pressable
            key={item.label}
            ref={item.anchorRef}
            onPress={item.onPress}
            accessibilityRole="button"
            accessibilityLabel={item.label}
            {...(item.testID ? { testID: item.testID } : {})}
            style={({ pressed }) => [
              styles.inlineActionInline,
              { borderRadius: t.radius.button },
              pressed && { backgroundColor: t.color.pineWash },
            ]}
          >
            <Text style={[t.type.buttonCompact, { color: t.color.pine }]}>
              {item.label}
            </Text>
          </Pressable>
        ) : null,
      )}
    </View>
  );
}

/**
 * VoiceOver pronounces a bare ULID as a word. Grouping into fours and then
 * separating every character makes it dictatable one chunk at a time. White
 * space is stripped first, so an ID shown in its groups (joined by no-break
 * spaces) is spoken in the same groups of four as the bare ID.
 */
function spellOut(value: string) {
  return value
    .replace(/\s+/g, '')
    .replace(/(.{4})/g, '$1 ')
    .trim()
    .split('')
    .join(' ');
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  headerSide: { minWidth: 44, flexDirection: 'row', alignItems: 'center' },
  // Trailing controls hug the right edge of their side.
  headerSideTrailing: { justifyContent: 'flex-end' },
  // A side's content at its natural width, measured to balance the sides.
  headerSideContent: { flexDirection: 'row', alignItems: 'center' },
  homeHeader: { paddingBottom: 4 },
  // The title and the actions on one line.
  homeHeaderBar: { flexDirection: 'row', alignItems: 'center' },
  // The title takes the room the actions leave.
  homeHeaderTitle: { flex: 1 },
  // The trailing actions, at the end of the title's line.
  homeHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  headerCenter: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  iconTarget: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
  },
  // Row layout so the busy spinner sits beside the label, not in its place.
  primaryButton: {
    width: '100%',
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  // The label's own line box sets the row's height; a floor centres it.
  labelRow: { justifyContent: 'center' },
  inlineNotice: {
    borderLeftWidth: 2,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  inlineActionBlock: {
    minHeight: 44,
    justifyContent: 'center',
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    marginLeft: -8,
  },
  inlineActionInline: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 8,
    marginRight: -8,
  },
  identityRow: { flexDirection: 'row', alignItems: 'center' },
  identityRowStacked: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    paddingVertical: 12,
  },
  identityLabel: { width: 104 },
  identityValue: { flex: 1 },
  identityValueStacked: { alignSelf: 'stretch' },
  textAction: { justifyContent: 'center', paddingHorizontal: 8 },
  outlineButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  outlineButtonCompact: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  // Only for a button given a leading glyph: the glyph beside the label.
  outlineButtonLeading: { flexDirection: 'row', gap: 8 },
  outlineButtonLabelShrink: { flexShrink: 1 },
  /** A label that wraps at a large text size keeps its lines in the middle
   * of the button rather than at its start. */
  buttonLabel: { textAlign: 'center' },
});
