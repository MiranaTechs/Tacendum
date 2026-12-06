import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  type AccessibilityActionEvent,
  AppState,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { clearMissedCallNotices, useCallState } from '../call';
import {
  callDuration,
  callLabel,
  type CallLogRowData,
} from '../components/CallLogRow';
import * as db from '../db';
import { DEVICE_NOUN } from '../deviceNoun';
import { messaging } from '../messaging';
import { personName, sanitizeDisplayName } from '../person';
import { useTheme, type Theme } from '../theme';
import { timeLabel } from '../time';
import { Avatar } from '../ui/Avatar';
import { Icon } from '../ui/Icon';
import { HomeHeader, InlineError } from '../ui/primitives';

/**
 * Every call, across every conversation — the second tab.
 *
 * The rows are LOCAL, like the per-thread call chips: each side derives its
 * own history from its own state machine and the two never exchange log
 * data, so a peer cannot forge a call into this list or delete one out of
 * it. Names and pictures come from the chats table at render time, so a
 * rename or new photo applies to history retroactively — the list shows who
 * the person IS, not who they were when they called.
 */

interface Props {
  onOpenChat(peerId: string): void;
  /**
   * Resolve with a `callRefusalCopy` sentence when a call is refused, or with
   * nothing when the call succeeds.
   *
   * The shell owns the refusal contract: it is the side that holds
   * `ensurePermissions`' answer and catches `placeCall`'s
   * `CallRefusedError`. This screen only decides where the sentence lands.
   * `void` is still an acceptable return, so a caller that has nothing to
   * report — a test, a surface with no notice — stays valid.
   */
  onCall(
    peerId: string,
    kind: 'audio' | 'video',
  ): void | Promise<string | null | void>;
}

/** The rotor action's name, and the label a screen reader speaks for it. */
const CALL_BACK_ACTION = 'call-back';
const CALL_ROW_ACTIONS = [{ name: CALL_BACK_ACTION, label: 'Call back' }];

interface CallListItem {
  row: db.CallLogRow;
  name: string;
  /**
   * The raw stored name for the disc, kept separate from the resolved `name`:
   * personName's id-fragment fallback is a label, not a name. Handed
   * "…KX7A9QZ2", the disc would take "…" for an initial; handed nothing, it
   * draws the person icon, as it does for everyone with no name.
   */
  rawName: string | null;
  avatarB64: string | null;
  /**
   * The account is one this user's devices recorded as an AI agent. Nothing
   * new is sent to it, so a call to it would be refused at the send; its row
   * offers no call back, like its call record in the conversation.
   */
  noCallBack: boolean;
}

function toRowData(r: db.CallLogRow): CallLogRowData {
  return {
    cid: r.cid,
    direction: r.direction,
    kind: r.kind,
    reason: r.reason,
    connectedAt: r.connectedAt,
    endedAt: r.endedAt,
    missed: r.missed === 1,
  };
}

export function CallsScreen({
  onOpenChat,
  onCall,
}: Props): React.JSX.Element {
  const t = useTheme();
  const styles = useMemo(() => makeStyles(t), [t]);
  const [items, setItems] = useState<CallListItem[]>([]);
  const call = useCallState();
  /**
   * Why the last call did not happen, and a counter beside it.
   *
   * The counter is what re-announces an IDENTICAL repeated refusal: press a
   * blocked peer's button twice and the message never changes, so
   * `InlineError`'s effect would not fire again and the second press would be
   * silent.
   */
  const [refusal, setRefusal] = useState<{ message: string; seq: number } | null>(
    null,
  );
  const refusalSeq = React.useRef(0);
  const startingCall = React.useRef(false);
  const placeCall = useCallback(
    async (peerId: string, kind: 'audio' | 'video') => {
      if (startingCall.current) return;
      startingCall.current = true;
      // Cleared at the tap, not at the answer: the old sentence must not sit
      // under the header describing an attempt that is already over.
      setRefusal(null);
      try {
        const reason = await onCall(peerId, kind);
        if (reason) {
          refusalSeq.current += 1;
          setRefusal({ message: reason, seq: refusalSeq.current });
        }
      } catch {
        // The shell resolves refusals. Never show a thrown error verbatim.
      } finally {
        startingCall.current = false;
      }
    },
    [onCall],
  );

  const refreshSeq = React.useRef(0);
  const refresh = useCallback(() => {
    // Sequenced: mount and the idle-transition effect both fire on first
    // render, and an OLDER snapshot resolving last must not erase the newest
    // call from the list.
    const seq = ++refreshSeq.current;
    void (async () => {
      try {
        const [rows, chats] = await Promise.all([db.listAllCalls(), db.listChats()]);
        if (seq !== refreshSeq.current) return;
        const byPeer = new Map(chats.map(c => [c.peerId, c]));
        setItems(
          rows.map(row => {
            const chat = byPeer.get(row.peerId);
            return {
              row,
              name: personName(row.peerId, chat?.displayName, chat?.localName),
              // personName's own precedence, trims included: an empty-string
              // localName must not shadow a real card name off the disc.
              rawName:
                sanitizeDisplayName(chat?.localName) ||
                sanitizeDisplayName(chat?.displayName) ||
                null,
              avatarB64: chat?.avatarB64 ?? null,
              noCallBack: messaging.recognisedAgentSource(row.peerId) !== undefined,
            };
          }),
        );
      } catch {
        // A closed database (mid-relock) leaves the previous list standing;
        // the next focus or call-end refreshes it.
      }
    })();
  }, []);

  useEffect(refresh, [refresh]);
  /**
   * A REFUSAL DOES NOT SURVIVE THE TRIP IT ASKED FOR.
   *
   * 'Microphone access is off. Turn it on in Settings to make calls.' sends
   * somebody out of the app. They grant it and come back — and without this,
   * the sentence is still sitting under the header saying the opposite of
   * what is now true, for exactly as long as they are acting on it. The next
   * tap clears it, but the next tap is the thing they are deciding whether
   * to make.
   *
   * A tab switch already unmounts this screen, so that path was never the
   * hole; backgrounding was. Only the 'active' transition clears — a
   * notification shade or a pocketed phone leaves the sentence standing,
   * because nothing about the refusal changed while it was down there.
   */
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      if (next === 'active') setRefusal(null);
    });
    return () => sub.remove();
  }, []);
  // Opening this list answers all missed-call notices because their target
  // rows are now visible. Clear notices for every peer together.
  useEffect(() => {
    void clearMissedCallNotices(null);
  }, []);
  // A call that just ended is this screen's newest row.
  const callName = call.name;
  useEffect(() => {
    if (callName === 'idle') refresh();
  }, [callName, refresh]);

  const renderItem = useCallback(
    ({ item }: { item: CallListItem }) => {
      const data = toRowData(item.row);
      const duration = callDuration(data);
      return (
        // Keep redial beside the row: iOS merges an accessible container's
        // subtree into one element, so nesting the redial Pressable inside
        // the labeled row would hide the call action from VoiceOver.
        <View style={styles.rowWrap}>
          <Pressable
            style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
            onPress={() => onOpenChat(item.row.peerId)}
            accessibilityRole="button"
            accessibilityLabel={`${item.name}, ${callLabel(data)}${
              duration ? `, ${duration}` : ''
            }`}
            // …AND the row offers the same call as a rotor action, so both
            // navigation styles reach it: swiping right to the next element
            // finds the button, and someone who never leaves the row finds
            // "Call back" in the actions rotor. A row with no call back
            // offers neither.
            {...(item.noCallBack
              ? {}
              : {
                  accessibilityActions: CALL_ROW_ACTIONS,
                  onAccessibilityAction: (e: AccessibilityActionEvent) => {
                    // The system passes activate/magicTap and friends through
                    // this same prop; anything that is not ours is ignored
                    // (the pip's rule, pipCornerForAction).
                    if (e.nativeEvent.actionName === CALL_BACK_ACTION) {
                      placeCall(item.row.peerId, item.row.kind);
                    }
                  },
                })}
          >
            <Avatar
              peerId={item.row.peerId}
              displayName={item.rawName}
              photoB64={item.avatarB64}
              size={t.layout.avatar.row}
            />
            <View style={styles.rowBody}>
              <Text
                style={[t.type.rowTitle, styles.name, data.missed && styles.missedName]}
                numberOfLines={1}
              >
                {item.name}
              </Text>
              {/* Direction and kind in words — "Outgoing video call, 12:04",
                  "Missed audio call" — so no mark has to carry them. The
                  arrow beside the words points away for a call this side
                  placed and in for one it received; a missed call is told by
                  the danger colour of its name and arrow too. */}
              <View style={styles.detailLine}>
                <Icon
                  name={data.direction === 'out' ? 'arrow-up' : 'arrow-down'}
                  rotation={45}
                  size={t.layout.icon.chevron}
                  color={data.missed ? t.color.danger : t.color.inkMuted}
                  testID={`call-direction-${data.direction}`}
                />
                <Text style={[t.type.secondary, styles.detail]} numberOfLines={1}>
                  {callLabel(data)}
                  {duration ? `, ${duration}` : ''}
                </Text>
              </View>
            </View>
            {/* One line, like the chat list's own timestamp: this Text is a
                flex child of the row beside the name column, and at large
                Dynamic Type a relative time long enough to be measured
                against the space left over wraps to two and drags the row
                open. */}
            <Text style={[t.type.rowMeta, styles.when]} numberOfLines={1}>
              {timeLabel(item.row.startedAt)}
            </Text>
          </Pressable>
          {/* The shared icons, not a typographic stand-in: a handset
              or a camera for the kind of call it places, in pine on a full
              44pt target. */}
          {item.noCallBack ? null : (
            <Pressable
              onPress={() => { void placeCall(item.row.peerId, item.row.kind); }}
              accessibilityRole="button"
              accessibilityLabel={`${
                item.row.kind === 'video' ? 'Video' : 'Audio'
              } call ${item.name}`}
              style={({ pressed }) => [styles.redial, pressed && styles.redialPressed]}
            >
              <Icon
                name={item.row.kind === 'video' ? 'videocam-outline' : 'call-outline'}
                size={t.layout.icon.header}
                color={t.color.pine}
              />
            </Pressable>
          )}
        </View>
      );
    },
    [onOpenChat, placeCall, styles, t],
  );

  return (
    <View style={styles.screen}>
      {/* The reading column: header and rows cap
          at contentMax together, so a medium/expanded pane hands this
          screen an honest width instead of stretching every row across the
          glass. Width only; on phones — and in the wide shell's list pane —
          the cap never engages. */}
      <View style={styles.clamp}>
        {/* The home header the Chats tab shares: the same title
            role and height, so a tab switch changes the word and nothing
            else. */}
        <HomeHeader title="Calls" />
        {/* Refusal copy stays below the header in layout, moving the list
            down. Persistent text remains available to VoiceOver readers
            instead of disappearing before they can reach it. */}
        {refusal && (
          <View style={styles.noticeWrap}>
            <InlineError
              message={refusal.message}
              seq={refusal.seq}
              testID="calls-refusal"
            />
          </View>
        )}
      </View>
      {items.length === 0 ? (
        <View style={[styles.empty, styles.clamp]}>
          <Text style={[t.type.rowTitle, styles.emptyTitle]}>No calls yet</Text>
          <Text style={[t.type.secondary, styles.emptyBody]}>
            {`Calls you make and receive stay on this ${DEVICE_NOUN} — nobody else holds this list, so nobody else can rewrite it.`}
          </Text>
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={item => item.row.cid}
          renderItem={renderItem}
          style={styles.clamp}
          contentContainerStyle={styles.listContent}
        />
      )}
    </View>
  );
}

function makeStyles(t: Theme) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: t.color.paperGround },
    /** Full width until contentMax caps it — the Register/Profile pattern. */
    clamp: { width: '100%', maxWidth: t.layout.contentMax, alignSelf: 'center' },
    listContent: { paddingBottom: t.space.s8 },
    /** The refusal notice sits on the rows' own gutter, not the screen edge. */
    noticeWrap: { paddingHorizontal: t.layout.gutter },
    /** Row and redial side by side, the redial's glyph on the gutter. The
     * wrapper carries NO accessibility props of its own — it is a box, and a
     * box that spoke would put the two elements back inside one. */
    rowWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingRight:
        t.layout.gutter - (t.layout.touchTarget - t.layout.icon.header) / 2,
    },
    // The chat list's row geometry: the row disc, the row height, the words
    // starting at the lists' text inset, and type off the scale — so the two
    // tabs' lists read as one. No line is drawn between rows: they are parted
    // by their height and their circles.
    row: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: t.layout.chatRowHeight,
      paddingLeft: t.layout.gutter,
      paddingRight: t.space.s4,
      paddingVertical: t.space.s4,
    },
    rowPressed: { backgroundColor: t.color.pineWashFaint },
    rowBody: {
      flex: 1,
      minWidth: 0,
      marginLeft: t.layout.separatorInset - t.layout.gutter - t.layout.avatar.row,
    },
    name: { color: t.color.inkStrong },
    missedName: { color: t.color.danger },
    /** The arrow, then the words, on the line under the name. */
    detailLine: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.space.s2,
      marginTop: t.space.s1,
    },
    detail: { color: t.color.inkMuted, flexShrink: 1 },
    /** flexShrink written down rather than left to Yoga's default: it is 0
     * here, not the 1 a reader coming from CSS expects, and the time giving
     * up width to the name column would be the wrong trade. */
    when: { color: t.color.inkMuted, flexShrink: 0, marginLeft: t.space.s4 },
    /** The row's one action: the glyph of the call's kind in pine on a 44pt
     * target, with no disc behind it. A press shows the wash. */
    redial: {
      width: t.layout.touchTarget,
      height: t.layout.touchTarget,
      borderRadius: t.radius.circle,
      alignItems: 'center',
      justifyContent: 'center',
    },
    redialPressed: { backgroundColor: t.color.pineWash },
    empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: t.space.s4 },
    emptyTitle: { color: t.color.inkStrong },
    emptyBody: { color: t.color.inkMuted, textAlign: 'center' },
  });
}
