// Conversation styles cached by theme. This module imports no screens, so
// rendering helpers can share the same stylesheet without reverse imports.
import { StyleSheet } from 'react-native';
import { type Theme } from '../theme';

/**
 * The thread's styles, per theme: spacing
 * from `t.space`, floors from `t.layout`, built once per token set and
 * shared by every component in this file. A WeakMap rather than a
 * per-component useMemo because MessageRowInner mounts by the dozen — one
 * StyleSheet per theme, never one per row. The token sets are module
 * constants in theme.ts, so the map holds at most four entries.
 *
 * Values that are SIZES — a 44pt floor, a 32pt arrow box, a 3pt rule — are
 * sizes, not spacing, and stay as they were (the floor is `t.layout`'s).
 * The 1pt optical nudges under a tick and a chip line stay literal too:
 * the scale has no 1, and 2 is not what the eye wanted there.
 */
/** The built sheet every component in the thread reads. */
export type ThreadStyles = ReturnType<typeof makeStyles>;

const stylesByTheme = new WeakMap<Theme, ThreadStyles>();
export function stylesFor(t: Theme): ThreadStyles {
  let s = stylesByTheme.get(t);
  if (!s) {
    s = makeStyles(t);
    stylesByTheme.set(t, s);
  }
  return s;
}

function makeStyles(t: Theme) {
  const { space, layout } = t;
  const controlShadow = {
    shadowColor: t.color.mediaBlack,
    shadowOffset: { width: 0, height: space.s1 },
    shadowOpacity: t.scheme === 'dark' ? 0.23 : 0.1,
    shadowRadius: space.s2,
  };
  return StyleSheet.create({
    root: { flex: 1 },
    peerControl: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.s4,
      minHeight: layout.touchTarget,
      alignSelf: 'stretch',
    },
    peerText: { flex: 1, minWidth: 0 },
    safetySubtitle: { flexDirection: 'row', alignItems: 'center', gap: space.s2 },
    safetySubtitleText: { flexShrink: 1 },
    headerActions: { flexDirection: 'row', alignItems: 'center' },
    safetyControl: {
      width: layout.touchTarget,
      minHeight: layout.touchTarget,
      alignItems: 'center',
      justifyContent: 'center',
    },
    safetyPanel: { paddingVertical: space.s6, borderBottomWidth: 1 },
    safetyTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    safetyClose: {
      minWidth: layout.touchTarget,
      minHeight: layout.touchTarget,
      alignItems: 'flex-end',
      justifyContent: 'center',
    },
    safetyStatusRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: space.s5,
    },
    safetyStatusRule: {
      width: 3,
      alignSelf: 'stretch',
      minHeight: 15,
      marginRight: space.s5,
    },
    safetyGrid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: space.s4 },
    // A third of the row at default size; the group text is free to wrap
    // within it rather than being shrunk to fit.
    safetyCell: { width: '33.333%' },
    safetyHint: { marginTop: space.s4 },
    /** The panel's ⓘ, under the action row. */
    safetyAbout: { marginTop: space.s2 },
    safetyActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: space.s6,
    },
    textAction: {
      minHeight: layout.touchTarget,
      justifyContent: 'center',
      paddingHorizontal: space.s4,
      marginHorizontal: -space.s4,
    },
    timeline: { flex: 1, backgroundColor: t.color.chatBackground },
    backdrop: {
      ...StyleSheet.absoluteFill,
      backgroundColor: t.color.chatBackground,
    },
    listContent: { paddingHorizontal: layout.gutter, paddingBottom: space.s7 },
    typingBubble: {
      flexDirection: 'row',
      gap: space.s2,
      alignSelf: 'flex-start',
      marginTop: space.s5,
      padding: space.s6,
      backgroundColor: t.color.bubbleIn,
      borderRadius: t.radius.bubble,
      borderBottomStartRadius: t.radius.tail,
    },
    typingDot: {
      width: 7,
      height: 7,
      borderRadius: t.radius.circle,
      backgroundColor: t.color.bubbleInMeta,
    },
    dayChip: {
      alignSelf: 'center',
      maxWidth: '100%',
      textAlign: 'center',
      marginTop: space.s8,
      marginBottom: space.s6,
      paddingHorizontal: space.s5,
      paddingVertical: space.s3,
      borderRadius: t.radius.circle,
      overflow: 'hidden',
      backgroundColor: t.color.bubbleIn,
    },
    encryptionNotice: {
      alignSelf: 'center',
      maxWidth: '80%',
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: space.s3,
      marginTop: space.s4,
      marginBottom: space.s5,
      paddingVertical: space.s3,
      paddingHorizontal: space.s4,
      borderRadius: t.radius.note,
      backgroundColor: t.color.bubbleIn,
    },
    encryptionText: { textAlign: 'center', flexShrink: 1 },
    unreadLine: { marginVertical: space.s4, paddingVertical: space.s3 },
    eventLine: {
      marginVertical: space.s3,
      paddingHorizontal: space.s5,
      alignItems: 'center',
    },
    noticeTarget: {
      alignSelf: 'stretch',
      minHeight: layout.touchTarget,
      paddingVertical: space.s4,
      justifyContent: 'center',
    },
    // Never place a warning, attribution or event directly on the image.
    eventText: {
      ...t.type.compactBody,
      textAlign: 'center',
      color: t.color.inkMuted,
      backgroundColor: t.color.bubbleIn,
      borderRadius: t.radius.note,
      overflow: 'hidden',
      paddingHorizontal: space.s4,
      paddingVertical: space.s3,
    },
    /** The AI tag's explanation, under the encryption notice. */
    aiTagInfo: { marginBottom: space.s5, backgroundColor: t.color.paperLayer },
    emptyThread: {
      alignItems: 'center',
      marginTop: space.s7,
      marginBottom: space.s8,
    },
    emptyTitle: { marginTop: space.s7, textAlign: 'center' },
    emptyBody: { marginTop: space.s4, textAlign: 'center', maxWidth: 280 },
    bubble: { borderWidth: 1, borderRadius: t.radius.bubble },
    messageMeta: {
      alignSelf: 'flex-end',
      maxWidth: '100%',
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.s2,
    },
    metaClock: { flexShrink: 1, textAlign: 'right' },
    inlineMeta: { position: 'absolute', end: 0, bottom: 0 },
    mediaMeta: {
      position: 'absolute',
      end: space.s3,
      bottom: space.s3,
      maxWidth: '90%',
      paddingHorizontal: space.s3,
      paddingVertical: space.s1,
      borderRadius: t.radius.button,
      backgroundColor: t.color.mediaHud,
    },
    messageText: { flexShrink: 1 },
    /** A web address inside a bubble: underlined as well as inked, so the
     * affordance never rests on colour alone. */
    linkSpan: { textDecorationLine: 'underline' },
    quote: {
      borderStartWidth: 3,
      paddingStart: space.s4,
      justifyContent: 'center',
      marginBottom: space.s4,
    },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      borderWidth: StyleSheet.hairlineWidth,
      paddingLeft: space.s5,
      paddingRight: space.s3,
      paddingVertical: space.s4,
      overflow: 'hidden',
    },
    chipBar: {
      width: 2,
      borderRadius: 1,
      alignSelf: 'stretch',
      marginRight: space.s4,
    },
    chipBody: { flex: 1, flexShrink: 1 },
    chipText: { marginTop: 1 },
    chipCancel: {
      width: layout.touchTarget,
      height: layout.touchTarget,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tombstone: {
      borderWidth: StyleSheet.hairlineWidth,
      paddingHorizontal: space.s5,
      paddingVertical: space.s4,
    },
    tombstoneText: { flexShrink: 1, fontStyle: 'italic' },
    /** The group gap — the same step a bubble opens a run with. */
    failedOut: {
      marginTop: space.s5,
      paddingHorizontal: space.s4,
      backgroundColor: t.color.paperLayer,
      borderRadius: t.radius.drawer,
    },
    failedBubble: { alignSelf: 'flex-end' },
    failedActions: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      alignItems: 'center',
      gap: space.s6,
    },
    metaRight: {
      alignSelf: 'flex-end',
      marginTop: space.s2,
      marginRight: space.s2,
      backgroundColor: t.color.paperLayer,
      paddingHorizontal: space.s3,
      paddingVertical: space.s1,
      borderRadius: t.radius.tail,
      overflow: 'hidden',
    },
    photoFallback: { alignItems: 'center', justifyContent: 'center' },
    photoFallbackText: { marginTop: space.s4 },
    photoRetry: {
      minHeight: layout.touchTarget,
      justifyContent: 'center',
      paddingHorizontal: space.s5,
    },
    reactionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s2, marginTop: space.s3 },
    reactionChip: {
      minHeight: layout.touchTarget,
      minWidth: layout.touchTarget,
      flexDirection: 'row',
      gap: space.s2,
      borderWidth: 1,
      paddingHorizontal: space.s3,
      alignItems: 'center',
      justifyContent: 'center',
    },
    rail: {
      marginTop: space.s3,
      maxWidth: '100%',
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: space.s2,
      borderTopWidth: t.hairline,
      borderTopLeftRadius: t.radius.drawer,
      borderTopRightRadius: t.radius.drawer,
    },
    railChoice: {
      width: layout.touchTarget,
      minHeight: layout.touchTarget,
      alignItems: 'center',
      justifyContent: 'center',
    },
    actionStrip: {
      minHeight: layout.touchTarget,
      maxWidth: '100%',
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: space.s5,
      borderBottomWidth: t.hairline,
      borderBottomLeftRadius: t.radius.drawer,
      borderBottomRightRadius: t.radius.drawer,
    },
    actionDetail: { flexShrink: 1, marginRight: space.s4 },
    actionButtons: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: space.s3,
      maxWidth: '100%',
    },
    actionButton: {
      minHeight: layout.touchTarget,
      minWidth: layout.touchTarget,
      justifyContent: 'center',
      alignItems: 'center',
    },
    /** The provenance line above a relayed row. Indented to the bubble it
     * annotates, so it reads as belonging to that message and not as a
     * standalone system notice. */
    sharedTag: {
      marginTop: space.s4,
      marginBottom: space.s1,
      marginHorizontal: space.s6,
      paddingHorizontal: space.s4,
      backgroundColor: t.color.paperLayer,
    },
    /** An outsider's message: full width with a slate
     * accent bar — deliberately NOT the bubble shape, so it cannot be read as
     * a member speaking even with the tag line cropped. */
    outsiderRow: {
      marginVertical: space.s3,
      paddingHorizontal: space.s5,
      paddingVertical: space.s4,
      borderLeftWidth: 3,
      alignSelf: 'stretch',
    },
    outsiderText: { marginTop: space.s2 },
    /** The authenticated author over an inbound run's first bubble. */
    /** The line above a bubble: author label and/or the AI marker. A row so
     * the badge sits beside the name when both render; flex-start so an
     * unlabelled agent bubble's lone badge hugs the bubble's edge. */
    authorLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.s3,
      alignSelf: 'flex-start',
      marginBottom: space.s1,
      borderRadius: t.radius.small,
      paddingHorizontal: space.s2,
      paddingVertical: space.s1,
      backgroundColor: t.color.bubbleIn,
    },
    authorLabel: { marginLeft: space.s2, flexShrink: 1 },
    mismatchRow: {
      backgroundColor: t.color.paperLayer,
      paddingVertical: space.s4,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderBottomWidth: StyleSheet.hairlineWidth,
      alignItems: 'flex-start',
    },
    jumpRow: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: space.s4,
    },
    errorActions: {
      borderLeftWidth: 2,
      flexDirection: 'row',
      justifyContent: 'flex-end',
      alignItems: 'center',
      gap: space.s6,
    },
    /** "Preparing photo…": a white row on the white thread, edged top and
     * bottom by hairlines the way offlineRow is. */
    progressRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.s4,
      paddingVertical: space.s4,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderBottomWidth: StyleSheet.hairlineWidth,
    },
    offlineRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.s3,
      paddingVertical: space.s4,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderBottomWidth: StyleSheet.hairlineWidth,
    },
    offlineMark: { width: 6, height: 6 },
    offlineText: { flex: 1 },
    banner: {
      borderTopWidth: 2,
      borderLeftWidth: 3,
      paddingVertical: space.s5,
    },
    bannerTitleRow: { flexDirection: 'row', alignItems: 'center', gap: space.s5 },
    bannerTitle: { flex: 1 },
    bannerBody: { marginTop: space.s3 },
    bannerActions: { flexDirection: 'row', gap: space.s5, marginTop: space.s5 },
    bannerButton: {
      minHeight: layout.touchTarget,
      borderWidth: 1,
      paddingHorizontal: space.s6,
      alignItems: 'center',
      justifyContent: 'center',
    },
    alertSquare: {
      width: 24,
      height: 24,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    composerWrap: {
      backgroundColor: t.color.chatBackground,
      paddingHorizontal: layout.gutter,
      paddingVertical: space.s4,
    },
    floatingTray: { backgroundColor: 'transparent', gap: space.s3 },
    /** The bottom inset under a tray, in the tray's ground (TrayInsetGround). */
    trayInsetGround: {
      position: 'absolute',
      left: 0,
      right: 0,
      backgroundColor: t.color.chatBackground,
    },
    counter: {
      alignSelf: 'flex-end',
      paddingHorizontal: space.s4,
      backgroundColor: t.color.paperLayer,
      borderRadius: t.radius.small,
      overflow: 'hidden',
    },
    drawer: {
      borderWidth: 1,
      overflow: 'hidden',
      paddingTop: space.s6,
      paddingBottom: space.s5,
    },
    attachDrawer: { borderRadius: t.radius.drawer, paddingBottom: space.s3 },
    drawerGrid: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: 0 },
    drawerAction: {
      flexBasis: '50%',
      minHeight: layout.rowHeight,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: space.s3,
      paddingHorizontal: space.s2,
      gap: space.s2,
    },
    drawerDisc: {
      width: layout.actionDisc,
      height: layout.actionDisc,
      borderRadius: t.radius.circle,
      alignItems: 'center',
      justifyContent: 'center',
    },
    drawerLabel: { textAlign: 'center' },
    /** The drawer's ⓘ, aligned with the grid's own gutter. */
    drawerAbout: { paddingHorizontal: space.s6, marginTop: space.s2 },
    voiceBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.s5,
      backgroundColor: t.color.paperLayer,
      padding: space.s3,
      borderRadius: t.radius.drawer,
    },
    voiceLevelTrack: { flex: 1, height: 4, borderRadius: 2, overflow: 'hidden' },
    /** A voice message's progress line over its duration and label, beside
     * the play control. It takes the width of what it holds, at least 132,
     * and never a share of the row: a zero basis that grows is measured at
     * one width and laid out at another, and the row then stands shorter
     * than the lines it holds. */
    voiceBody: { flexShrink: 1, minWidth: 132, gap: space.s2 },
    voiceTrack: { height: 3, borderRadius: 2, overflow: 'hidden' },
    voiceTrackFill: { height: 3, borderRadius: 2 },
    voiceMetaRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: space.s4,
    },
    /** The label beside the duration wraps within the width left to it. */
    voiceLabel: { flexShrink: 1 },
    voiceLevelFill: { height: 4, borderRadius: 2 },
    emojiRow: { paddingHorizontal: space.s4, alignItems: 'center' },
    emojiChoice: {
      width: layout.touchTarget,
      minHeight: layout.touchTarget,
      alignItems: 'center',
      justifyContent: 'center',
    },
    /** The member picker: list padding replaces the drawer's grid padding. */
    mentionDrawer: { paddingTop: space.s3, paddingBottom: space.s2 },
    /** One person: a circle and a name. minHeight (never height) so scaled
     * text grows the row — the no-clipping rule the room header tests pin. */
    mentionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.s5,
      paddingHorizontal: space.s6,
      paddingVertical: space.s2,
    },
    mentionName: { flexShrink: 1 },
    mentionChipRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: space.s3,
      paddingHorizontal: space.s2,
      paddingBottom: space.s3,
    },
    mentionChip: {
      flexDirection: 'row',
      alignItems: 'center',
      borderWidth: 1,
      paddingLeft: space.s5,
      minHeight: layout.touchTarget,
      maxWidth: '100%',
    },
    mentionChipCancel: {
      minWidth: layout.touchTarget,
      minHeight: layout.touchTarget,
      alignItems: 'center',
      justifyContent: 'center',
    },
    /** A mention in a bubble: weight beside the '@' glyph — the ink is the
     * theme's, applied inline, and never the only signal. */
    mentionSpan: { fontWeight: t.type.bodyStrong.fontWeight },
    composer: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      columnGap: space.s4,
    },
    composerIcon: {
      width: layout.touchTarget,
      height: layout.touchTarget,
      alignItems: 'center',
      justifyContent: 'center',
    },
    composerAttach: {
      ...controlShadow,
      width: layout.sendDisc,
      height: layout.sendDisc,
      borderRadius: t.radius.circle,
      backgroundColor: t.color.paperLayer,
    },
    composerField: {
      ...controlShadow,
      flex: 1,
      minWidth: 0,
      backgroundColor: t.color.paperLayer,
      borderRadius: t.radius.composer,
    },
    composerEmoji: {
      position: 'absolute',
      end: space.s1,
      bottom: (layout.composerHeight - layout.touchTarget) / 2,
    },
    composerInput: {
      minWidth: 0,
      minHeight: layout.composerHeight,
      maxHeight: layout.composerMaxHeight,
      borderRadius: t.radius.composer,
      paddingVertical: space.s3,
      paddingStart: space.s6,
      paddingEnd: layout.touchTarget + space.s2,
    },
    sendDisc: {
      ...controlShadow,
      width: layout.sendDisc,
      height: layout.sendDisc,
      borderRadius: t.radius.circle,
      borderWidth: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
  });
}
