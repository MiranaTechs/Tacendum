import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AccessibilityInfo,
  BackHandler,
  // Deprecated in core but still shipped (the StartChatScreen trade): a
  // paste target is the whole point of an id.
  Clipboard,
  FlatList,
  Linking,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { BLOCK_COPY as BLOCK } from '../blocking';
import { getSecret, setSecret } from 'tacendum-crypto';
import * as db from '../db';
import * as lock from '../lock';
import { DEVICE_NOUN } from '../deviceNoun';
import { parseEnvelope, previewFor } from '../envelope';
import { loadLeftovers, shouldShowNotice } from '../legacyAgents';
import { messaging } from '../messaging';
import { session } from '../session';
import { isNamingSettled, namingNudgeDue, skipNaming } from '../naming';
import { NAMING_COPY } from '../namingCopy';
import { shareIdMessage } from '../peerId';
import {
  dismissSoftUpdate,
  isSoftUpdateDismissed,
  storeUrl,
  updateGate,
} from '../updateGate';
import { UPDATE_COPY } from '../updateGateCopy';
import {
  personName,
  sanitizeDisplayName,
  spellId,
  spokenPersonName,
} from '../person';
import { groupIdLines } from '../reachClassifier';
import { FIELD_MODE_COPY } from '../fieldModeCopy';
import { useFieldModeActive } from '../useFieldModeActive';
import { useTheme } from '../theme';
import { timeLabel } from '../time';
import { AlpineBackdrop } from '../ui/AlpineBackdrop';
import { Avatar } from '../ui/Avatar';
import { BrandMark } from '../ui/BrandMark';
import { Icon } from '../ui/Icon';
import { InfoDisclosure } from '../ui/InfoDisclosure';
import {
  HomeHeader,
  InlineError,
  InlineNotice,
  OutlineButton,
  PrimaryButton,
  TextAction,
} from '../ui/primitives';
import { QrPanel } from '../ui/QrPanel';
import { QuietRoom } from '../ui/QuietRoom';
import {
  card,
  groupedCell,
  groupedList,
  groupedRow,
  groupedRowBody,
  groupedRowLeading,
  placeholderColor,
  searchField,
  searchGlyph,
  searchInput,
} from '../ui/recipes';
import { RoomMark } from '../ui/RoomMark';
import { shareWithAnchor, type ShareAnchor } from '../ui/shareWithAnchor';
import { useCoalescedSubscribe } from '../ui/useCoalescedSubscribe';

interface Props {
  profile: db.ProfileRow;
  /** The conversation the wide shell's DETAIL pane has open beside this
   * list: that row wears the selected wash and says
   * so to assistive tech. Undefined whenever no detail is open — including
   * always in compact, where the list is never beside its thread. */
  selectedPeerId?: string;
  onOpenChat: (peerId: string) => void;
  onOpenProfile: () => void;
  /** New chat: the header's trailing button on iOS, the round button at
   * the bottom on Android. Reaching someone new lives on its own surface. */
  onStartChat: () => void;
  /** The App Lock nudge's route in: Settings, where the lock lives.
   * Optional — without it the nudge still shows and still says where, it
   * just offers no button that would claim a route it lacks. */
  onOpenAppLock?: () => void;
  /** Settings, for the Field Mode line under the title. Optional
   * for the same reason `onOpenAppLock` is: without it the line still says
   * the true thing, it just offers no control that would claim a route this
   * screen was not given. The host passes
   * `onOpenSettings={() => setRoute({ name: 'settings', from: 'chats' })}`,
   * and `from` is what brings the person back here afterwards. */
  onOpenSettings?: () => void;
  /** Settings' "Old AI connections", for the one-time notice. Without it
   * the notice is not shown: it would offer a review it cannot open. */
  onOpenLegacyAgents?: () => void;
  /** The server refused to delete this account because it still has
   * machines (the app found the deletion stored and asked again). The
   * notice says so in place of the one-time one, whether or not this
   * device lists a machine it can disconnect. */
  deletionRefusedForMachines?: boolean;
}

const COPY = {
  title: 'Tacendum',

  startTitle: 'New chat',
  // The share text itself is `shareIdMessage` (peerId.ts): one helper, so
  // every surface sends the id on a line of its own.

  searchLabel: 'Search chats',
  searchClear: 'Clear search',
  noMatch: 'No chats match',
  noUnread: 'No unread chats',
  noGroups: 'No group chats yet',
  showAll: 'Show all chats',
  previewNone: 'No messages yet',
  previewUnreadable: 'Message couldn’t be opened',
  /** The badge draws the count; the label says it, exactly, past 99 too. */
  unread: (label: string, count: number, preview: string) =>
    `${label}, ${newMessages(count)}, ${preview}`,
  /** A room mentioned YOU (the mentions contract). The @ mark is visual
   * only, so the fact travels in the label — the same rule the room word
   * follows. */
  unreadMention: (label: string, count: number, preview: string) =>
    `${label}, ${newMessages(count)}, you were mentioned, ${preview}`,

  rowActions: 'Chat actions',
  closeActions: 'Close',

  // The two reversible row actions (tablestakes-8). Both are local, neither
  // is ever sent, and neither names a device.
  pin: 'Pin to the top',
  unpin: 'Unpin',
  /** The pinned mark is an icon in a 12pt gutter, so the WORD travels in the
   * row's label — two channels, never the icon alone. */
  pinnedSpoken: (label: string) => `${label}, pinned`,
  markUnread: 'Mark unread',
  markedUnread: 'Marked unread.',
  /** The preview slot's prefix when there is something unsent here. Pine
   * carries it visually; `draftSpoken` carries it for everyone else. */
  draftPrefix: 'Draft',
  draftSpoken: (label: string, text: string) => `${label}, draft, ${text}`,

  // Deleting is local, so the action says where it happens. The device is
  // named in the platform's own words via the token, here and in the group
  // copy below.
  deleteChat: `Delete chat from this ${DEVICE_NOUN}`,
  // What goes is this device's copy, calls included (deleteChat removes the
  // chat's 1:1 call records with its messages): the other person keeps theirs.
  deleteConfirm: `Delete this chat and its calls from this ${DEVICE_NOUN}? Tacendum has no copy to restore. The other person keeps theirs.`,
  keep: 'Keep',
  delete: 'Delete',
  deleted: 'Chat deleted.',
  deleteFailed: 'Tacendum couldn’t delete this chat. Try again.',

  // Groups. Deleting a group is LOCAL — the
  // group lives on for its other members — and the recreate rule is said
  // rather than hidden: the copy must not imply more was removed
  // than was.
  roomFallbackName: 'Group',
  deleteRoom: `Delete group from this ${DEVICE_NOUN}`,
  roomDeleteConfirm:
    `Delete this group from this ${DEVICE_NOUN}? Its messages here are only on this ` +
    `${DEVICE_NOUN} — Tacendum has no copy to restore. The other members keep ` +
    'theirs, and while the group stays active with you in it, it can return.',
  /** The group's own second line. "here" rather than a device noun, and
   * "The group's calls" rather than "your calls": a group-call leg belongs
   * to the group, and deleteGroup takes the group's legs alone. */
  roomDeleteAlsoCalls: 'The group’s calls here go too.',
  roomDeleted: `Group deleted from this ${DEVICE_NOUN}.`,

  /** What VoiceOver hears for a room row. The group's mark is visual
   * only, so the WORD travels in the label — a distinction that exists only
   * visually is not a distinction for everyone. */
  roomSpoken: (label: string) => `${label}, group`,

  // No seat count: a conversation here is one other person or a group full
  // of them, and the empty state may not promise either.
  emptyTitle: 'No chats yet',
  emptyBody: 'Scan someone’s QR code or share your ID to start a chat.',
  showQr: 'Show my QR code',
  hideQr: 'Hide my QR code',
  loadFailed: 'Tacendum couldn’t load the chat list.',
  loadRetry: 'Retry',
  copyId: 'Copy ID',
  shareId: 'Share ID',
  // Byte-identical to StartChatScreen.tsx — the same copy action must never
  // get two different sentences.
  copied:
    'Copied. Paste it into a message or read it aloud in groups of four characters.',
} as const;

/** The Search field is shown as soon as there is one chat to look through. */
const FILTER_FROM = 1;
const SCOPES = [
  { id: 'all', label: 'All chats' },
  { id: 'unread', label: 'Unread' },
  { id: 'groups', label: 'Groups' },
] as const;
type ChatScope = (typeof SCOPES)[number]['id'];

/** The notify-requery coalescing window, the same 80ms the thread and the
 * app's ProfileWatcher hold: long enough to coalesce a draining backlog,
 * short enough that an arriving message still lands before the eye notices
 * (two live panes must not double per-notify SQLite
 * requeries). */
const REFRESH_DEBOUNCE_MS = 80;

/** The pin icon, sized to fit the gap between the name circle and the words. */
const PIN_MARK_SIZE = 12;

/** Past this the unread badge reads "99+"; the row's label keeps the exact
 * number, as the Chats tab's badge does. */
const UNREAD_BADGE_MAX = 99;

function newMessages(count: number): string {
  return count === 1 ? '1 new message' : `${count} new messages`;
}

/** How long the copy confirmation holds — StartChatScreen's own number. */
const COPY_NOTICE_MS = 3000;

/** Android's round New chat button: where it floats and how big it is. The
 * list's bottom inset is derived from these, so the two cannot drift apart. */
const FAB_BOTTOM = 24;
const FAB_SIZE = 56;

/**
 * WHERE THE LIST WAS, LAST TIME SOMEBODY LOOKED AT IT.
 *
 * Module scope, not state and not a ref, precisely because the router keeps
 * no stack (`App.tsx`): this
 * screen UNMOUNTS on every navigation into a conversation and mounts afresh
 * on the way back, so anything held inside the component is gone by the time
 * it would be needed. Opening the thirtieth conversation and backing out
 * returned you to the top of the list, every time.
 *
 * NOT A DURESS TELL, and the guard is what makes that true. An offset is a
 * number with no content; it names nobody and says nothing about what is in
 * the list. But it is still process-scope state, and the one boundary it
 * must not cross is the workspace switch — so `offsetOwner` names the
 * SESSION as well as the account.
 *
 * The account alone does not separate them: a decoy workspace stores the
 * real account's own `userId` (decoy.ts writes it into the decoy profile so
 * the two never drift), so an id-only owner check does not fire on a duress
 * unlock, and the place the owner had scrolled their real list to would be
 * put back under the decoy. `${session.mode}:${userId}` fires on both a
 * change of account and a change of session, which is every crossing there
 * is.
 */
let lastOffset = 0;
let offsetOwner: string | null = null;

/**
 * The conversations this run has PROVEN have something inbound.
 *
 * `canMarkUnread` is the one question the drawer cannot answer from what is
 * already on screen, and the only statement that answers it today is
 * `db.listMessages`, whose own comment calls it deliberately unbounded: it
 * selects every column of every message in the conversation, bodies
 * included, to compute one boolean. Cache known-positive results so
 * reopening the same drawer does not repeatedly read its whole history.
 *
 * ONLY THE `true` ANSWER IS KEPT, and the asymmetry is the design. A
 * conversation that has received something cannot un-receive it, so a true
 * holds for the life of the process. A false can turn true at any moment —
 * that is what an arrival IS — so it is never remembered and the next
 * drawer asks again, which is cheap precisely because a conversation with
 * nothing inbound is the small one.
 *
 * Forgotten with `lastOffset`, on the same owner change and for the same
 * reason: it is a fact about one workspace's conversations, and the decoy
 * shares this account's id.
 *
 * A bulk inbound-peer query could replace this cache and the history read;
 * until such a query exists, cache only facts that remain true.
 */
const inboundSeen = new Set<string>();

/**
 * Who wants the unread counts this list has just read: the Chats tab's
 * count. Each listener is handed the very counts the list draws, in the
 * same moment, so Mark unread, a delete and the list's own marks move the
 * tab's number at once instead of at the next arrival. Only the listeners
 * live here, never a count, so nothing outlives the workspace that is open.
 */
type UnreadListener = (counts: Record<string, number>) => void;
const unreadListeners = new Set<UnreadListener>();

function subscribeUnread(listener: UnreadListener): () => void {
  unreadListeners.add(listener);
  return () => {
    unreadListeners.delete(listener);
  };
}

/**
 * The chat lists on glass, asked to read their marks again. A conversation
 * writes its read mark when it opens and when it closes, and on a wide
 * window this list stands beside it the whole time with no message arriving
 * to wake it. So the conversation calls `refreshUnread` once its mark is
 * written, and the refresh hands the new counts to the Chats tab as every
 * refresh does. A mark that fails to write calls nothing, so the badge and
 * the tab keep the count that is still true. `subscribeRead` is how a list
 * joins, and how anything that shows the counts with no chat list beside
 * the conversation (the rail beside Calls or Settings) can read them too.
 */
const unreadReaders = new Set<() => void>();

function refreshUnread(): void {
  for (const read of unreadReaders) read();
}

function subscribeRead(reader: () => void): () => void {
  unreadReaders.add(reader);
  return () => {
    unreadReaders.delete(reader);
  };
}

/**
 * Which step of a row's attached actions is showing. Blocking gets its own
 * step rather than borrowing `confirm`: the two confirmations say different
 * things, in different tones, and one of them is reversible.
 */
type RowMenu = 'none' | 'actions' | 'confirm' | 'blockConfirm';

/**
 * The single line a conversation shows, with honest fallbacks. `previewFor`
 * runs again here as defence in depth: an envelope that reached the preview
 * column raw must never leak its JSON into the list.
 */
function previewLine(chat: db.ChatRow): string {
  if (chat.lastMessageAt === null) return COPY.previewNone;
  // Newlines collapse rather than truncate: a one-line preview that stops at
  // the first line break hides the rest of a message that did arrive.
  const line = previewFor(chat.lastMessageText ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return line === '' ? COPY.previewUnreadable : line;
}

/**
 * One conversation, plus the actions attached beneath it. Read rows share a
 * divider. An unread row gets a tinted background and a numeric badge.
 *
 * Memoised: every prop is a primitive, a row object the list holds, or a
 * stable callback, so a re-render of the list for one row's drawer, a socket
 * transition or a keystroke in the filter leaves the other rows' trees
 * untouched. `renderItem` below is a `useCallback` for the same reason — an
 * inline arrow handed VirtualizedList a new function every render. */
const ConversationRow = React.memo(function ConversationRowBody({
  chat,
  room,
  unread,
  unreadCount,
  mentioned,
  blocked,
  selected,
  divider,
  menu,
  deleting,
  draft,
  canMarkUnread,
  onOpen,
  onMenu,
  onDelete,
  onBlock,
  onUnblock,
  onPin,
  onMarkUnread,
}: {
  chat: db.ChatRow;
  /** The room anchor when this row IS a room: its name
   * comes from here, never from the peer-profile columns a person fills. */
  room: db.GroupRow | undefined;
  unread: boolean;
  /** How many messages arrived since this chat was last opened, from the
   * same read as `unread`; the badge draws it. */
  unreadCount: number;
  /** An unread message in this ROOM mentions me — WhatsApp's @ badge (the
   * mentions contract). Believed only alongside `room`: a 1:1 has one
   * possible addressee, so "mentioned" is not a fact its row can carry. */
  mentioned: boolean;
  /**
   * This device blocks this person. Read from `blocked_peers`, never from
   * messaging's enforcement Set — that Set is empty in a duress session, where
   * the decoy workspace's own rows are the truth.
   */
  blocked: boolean;
  /** This row's conversation is OPEN in the wide shell's detail pane.
   * False everywhere in compact, so nothing below may change when it is —
   * the wash and the a11y bit both key on true only. */
  selected: boolean;
  divider: boolean;
  /** Which step of this row's actions is showing, if any. */
  menu: RowMenu;
  deleting: boolean;
  /** What is sitting unsent in this conversation's composer, if anything
   *. Undefined is the ordinary case; the preview line is
   * unchanged then. */
  draft: string | undefined;
  /** Whether this conversation has anything inbound to mark, or
   * `undefined` while the answer is still on its way. The row is WITHHELD
   * rather than greyed when there is nothing: `markChatUnread` is a silent
   * no-op with nothing to roll back to. Unknown reserves the space instead
   * — see `heldUnreadSlot`. */
  canMarkUnread: boolean | undefined;
  onOpen: (peerId: string) => void;
  onMenu: (peerId: string, next: RowMenu) => void;
  onDelete: (peerId: string) => Promise<boolean | undefined> | undefined;
  onBlock: (peerId: string) => Promise<boolean>;
  onUnblock: (peerId: string) => Promise<boolean>;
  /** A moment, or null to unpin. */
  onPin: (peerId: string, at: number | null) => Promise<boolean>;
  onMarkUnread: (peerId: string) => Promise<boolean>;
}) {
  const t = useTheme();
  const [failed, setFailed] = useState(false);
  /** Kept apart from the delete pair: two failures must not borrow each
   * other's sentence. */
  const [blockBusy, setBlockBusy] = useState(false);
  const [blockFailed, setBlockFailed] = useState(false);

  // A failure notice belongs to the attempt that produced it, and the row
  // outlives every step of its drawer — it is a FlatList cell, so closing the
  // drawer by long-pressing the row again unmounts nothing. Without this, a
  // failed unblock leaves BLOCK.failed sitting in state, and the next time the
  // drawer is opened InlineError mounts, renders and announces "Tacendum
  // couldn't save that. Try again." to VoiceOver, describing an attempt the
  // person did not just make. Clearing on every step change covers all the
  // exits — the long-press dismissal, the cancel, another row's drawer opening
  // — rather than the one that happened to be noticed.
  useEffect(() => {
    setFailed(false);
    setBlockFailed(false);
  }, [menu]);
  // A room is named by its anchor (localName still outranking — my list, my
  // labels), and NEVER by its ULID: personName's shortId fallback would put
  // a room id on screen, so a nameless room falls back to a word instead.
  // Sanitized at each step (the anchor's name is peer-chosen free
  // text like a card) because the wire schema's min(1) accepts a
  // whitespace-only anchor name, which personName would silently degrade to
  // the room's id. The group's mark draws no letters, so it needs no
  // fallback of its own.
  const label = room
    ? sanitizeDisplayName(chat.localName) ||
      sanitizeDisplayName(room.name) ||
      COPY.roomFallbackName
    : personName(chat.peerId, chat.displayName, chat.localName);
  /**
   * The same row, said out loud. `label` above falls back to
   * `shortId` for somebody who has never shared a name — eight ULID
   * characters, which a screen reader pronounces as invented words, on the
   * row that introduces a stranger. The SPOKEN name spells that tail
   * instead. Rooms are unaffected by construction: a nameless room falls
   * back to a word, never to an id, so the two are the same string there.
   */
  const spokenLabel = room
    ? label
    : spokenPersonName(chat.peerId, chat.displayName, chat.localName);
  const preview = previewLine(chat);
  /** Pinned is a moment on the row, not a flag: `listChats` orders by it, so
   * the row only has to SAY so. */
  const pinned = chat.pinnedAt != null;
  /**
   * The draft, collapsed to the one line this row has — and withheld on a
   * blocked row, which has exactly one thing to say and it is not this
   *. A row that is discarding what this person sends keeps its
   * status.
   */
  const draftLine = blocked ? '' : (draft ?? '').replace(/\s+/g, ' ').trim();
  const showDraft = draftLine !== '';
  /**
   * WHETHER THIS OPENING OF THE DRAWER HAS TO HOLD THE MARK-UNREAD SPACE.
   *
   * `canMarkUnread` is undefined until the read behind it lands, and the
   * drawer paints before that. Inserting the row afterwards pushed Block
   * and Delete down 44pt under a finger already moving; collapsing a
   * placeholder afterwards would pull Delete UP into where Block had been,
   * which is worse. So the decision is frozen at the moment this drawer
   * OPENS: opened without an answer, the space is held for as long as this
   * opening lasts, whichever way the answer goes. Closing the drawer
   * forgets it, and the next opening — with the answer now remembered —
   * paints its final shape immediately.
   */
  const heldUnreadSlot = useRef(false);
  if (menu !== 'actions') {
    heldUnreadSlot.current = false;
  } else if (canMarkUnread === undefined) {
    heldUnreadSlot.current = true;
  }

  /** The name a screen reader hears, plus the two facts that are otherwise
   * only a glyph: room-ness, and pinned-ness. */
  const spokenTitle = (() => {
    const withKind = room ? COPY.roomSpoken(spokenLabel) : spokenLabel;
    return pinned ? COPY.pinnedSpoken(withKind) : withKind;
  })();

  const remove = () => {
    const pending = onDelete(chat.peerId);
    if (!pending) return;
    setFailed(false);
    void pending.then(
      ok => { if (ok === false) setFailed(true); },
      () => setFailed(true),
    );
  };

  /**
   * Both writes go through messaging so the enforcement Set and the screens
   * stay in step; the row only reports what the write did. A failure leaves the
   * row exactly as it was, which is what BLOCK.failed says.
   */
  const runBlockWrite = (work: (peerId: string) => Promise<boolean>) => {
    setBlockBusy(true);
    setBlockFailed(false);
    void work(chat.peerId).then(ok => {
      // Cleared either way, unlike the delete pair above: a deleted row leaves
      // the list, but a blocked one stays and its drawer will be opened again.
      setBlockBusy(false);
      if (!ok) setBlockFailed(true);
    });
  };

  return (
    <View>
      {/* An ordinary tap opens the chat; a long press opens (and closes)
          its actions, as in other messengers. Nothing else sits on the row,
          so the name and the preview have its whole width. */}
      <Pressable
        onPress={() => onOpen(chat.peerId)}
        onLongPress={() =>
          onMenu(chat.peerId, menu === 'none' ? 'actions' : 'none')
        }
        delayLongPress={t.motion.longPress}
        accessibilityRole="button"
        // The rotor action reaches the same drawer without a long press, which
        // VoiceOver cannot perform on a list row.
        accessibilityActions={[{ name: 'actions', label: COPY.rowActions }]}
        onAccessibilityAction={event => {
          if (event.nativeEvent.actionName === 'actions') {
            onMenu(chat.peerId, menu === 'none' ? 'actions' : 'none');
          }
        }}
        accessibilityState={{
          expanded: menu !== 'none',
          // Only ever ADDED: a compact row must render byte-identically,
          // and `selected: false` would be a new prop where there was none.
          ...(selected ? { selected: true } : {}),
        }}
        // Blocked outranks unread: it is the state that changes what this row
        // will and will not do. A room says so in EVERY state — including the
        // quiet one, which for a person stays label-free (their Text children
        // already read correctly) — because the room mark is only visual.
        {...(blocked
          ? {
              accessibilityLabel: BLOCK.rowLabel(spokenTitle, preview),
            }
          : unread || (room && mentioned)
            ? {
                // "you were mentioned" outranks the plain unread sentence:
                // being addressed is the one fact worth adding words for.
                //
                // The TAIL is whatever the preview slot is actually
                // showing, which is the draft when there is one. News
                // outranks a draft in the sentence, but it does not put the
                // incoming message back: the visible slot has already given
                // that line up to the draft, so speaking it would describe a
                // row nobody can see. Same rule as the branch below, one
                // sentence further on.
                accessibilityLabel: (room && mentioned
                  ? COPY.unreadMention
                  : COPY.unread)(
                  spokenTitle,
                  unreadCount,
                  showDraft ? `${COPY.draftPrefix}, ${draftLine}` : preview,
                ),
              }
            : showDraft
              ? {
                  // News outranks a draft — an arrival is about them, a
                  // draft is about me — but a draft outranks the preview it
                  // has replaced on screen, or the two channels would
                  // disagree about what this row is showing.
                  accessibilityLabel: COPY.draftSpoken(spokenTitle, draftLine),
                }
              : room || pinned
                ? {
                    accessibilityLabel: `${spokenTitle}, ${preview}`,
                  }
                : {})}
        testID={`chat-${chat.peerId}`}
        style={({ pressed }) => [
          styles.row,
          {
            minHeight: t.layout.chatRowHeight,
            marginHorizontal: t.space.s4,
            paddingHorizontal: t.space.s5,
            paddingVertical: t.space.s6,
            borderRadius: t.radius.bubble,
            backgroundColor:
              pressed || selected
                ? t.color.pineWash
                : unread
                  ? t.color.paperSheet
                  : 'transparent',
          },
        ]}
      >
        {/* A person's circle carries initials; a room's carries the people
            icon (RoomMark), in the colour its ID picks. The ICON is the
            signal: in a list mixing both, room-ness must not depend on
            reading the name. */}
        {room ? (
          <RoomMark
            roomId={chat.peerId}
            name={chat.localName ?? room.name}
            size={t.layout.avatar.row}
            testID={`room-mark-${chat.peerId}`}
          />
        ) : (
          <Avatar
            peerId={chat.peerId}
            displayName={chat.localName ?? chat.displayName}
            photoB64={chat.avatarB64}
            size={t.layout.avatar.row}
          />
        )}
        {/* The gap beside the circle holds the pinned mark, so the name
            column never shifts between a pinned and an unpinned row. The
            words start at the lists' text inset (layout.separatorInset),
            measured from the avatar's leading edge. */}
        <View
          style={[
            styles.rowGap,
            {
              width:
                t.layout.separatorInset - t.layout.gutter - t.layout.avatar.row,
            },
          ]}
        >
          {pinned ? (
            /* A pin is my own filing, so it is drawn in the muted ink; news
               has its own badge at the other end of the row. The icon is
               frozen against Dynamic Type and hidden from assistive tech:
               the row is ONE element and the WORD rides its label. */
            <Icon
              name="pin-outline"
              size={PIN_MARK_SIZE}
              color={t.color.inkMuted}
              allowFontScaling={false}
              testID={`pin-mark-${chat.peerId}`}
            />
          ) : null}
        </View>
        <View style={styles.rowBody}>
          <View style={styles.rowTopLine}>
            {/* Nobody is given a fabricated name: without a shared or local one
                the person is the tail of their ID, in the same face as any
                name, as New chat shows them. */}
            <Text
              numberOfLines={1}
              style={[
                t.type.rowTitle,
                styles.rowName,
                { color: t.color.inkStrong },
              ]}
            >
              {label}
            </Text>
            {/* The word takes the timestamp's place, and takes it even when
                there has never been a message. A frozen "2 days ago" that
                never moves again tells the row's owner the person went quiet,
                when in fact this device is discarding what they send; the
                word that replaces it is the reason the clock stopped. Same
                face, same column, so the row does not move. */}
            {/* The time is a label beside the name, not body text: it stops
                growing at 1.6x, so at the largest sizes the name keeps the
                width and is not cut to a few letters. */}
            {blocked ? (
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.6}
                style={[
                  t.type.rowMeta,
                  styles.rowTime,
                  { color: t.color.inkMuted },
                ]}
              >
                {BLOCK.rowStatus}
              </Text>
            ) : chat.lastMessageAt !== null ? (
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.6}
                style={[
                  t.type.rowMeta,
                  styles.rowTime,
                  // The time of a chat with news is in the accent, a second
                  // channel beside the badge under it.
                  { color: unread ? t.color.pine : t.color.inkMuted },
                ]}
              >
                {timeLabel(chat.lastMessageAt)}
              </Text>
            ) : null}
          </View>
          {/* Two channels for "new", never colour alone: the badge at the
              end of this line, and the preview in the strong ink where a read
              chat's is muted. */}
          <View style={[styles.rowPreviewLine, { marginTop: t.space.s1 }]}>
            <Text
              numberOfLines={1}
              style={[
                t.type.secondary,
                styles.rowPreview,
                { color: unread ? t.color.inkStrong : t.color.inkMuted },
              ]}
            >
              {/* The conventional shape, and the reason the drafts table was
                  built: the word in pine, then what you left. Two children
                  rather than a fragment, so the line is one text run the row
                  can ellipsize. The row's own weight carries the rest, so a
                  draft on an unread row still reads as unread. */}
              {showDraft ? (
                <Text
                  testID={`draft-prefix-${chat.peerId}`}
                  style={{ color: t.color.pine }}
                >
                  {COPY.draftPrefix}
                </Text>
              ) : null}
              {showDraft ? ` ${draftLine}` : preview}
            </Text>
            {/* WhatsApp's @ badge: an unread message in this room mentions
                YOU. Rooms only, and re-verified by the screen against the
                parsed envelope's `who` — never against a body's claim. The
                glyph scales with text; the WORD rides the row's label. */}
            {room && mentioned ? (
              <View
                testID={`mention-badge-${chat.peerId}`}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[
                  styles.mentionBadge,
                  {
                    backgroundColor: 'transparent',
                    borderColor: t.color.pineLine,
                    borderRadius: t.radius.circle,
                    minWidth: t.type.tabBadge.lineHeight,
                    minHeight: t.type.tabBadge.lineHeight,
                    paddingHorizontal: t.space.s2,
                  },
                ]}
              >
                <Text style={[t.type.tabBadge, { color: t.color.pine }]}>
                  @
                </Text>
              </View>
            ) : null}
            {/* Where people look for it: at the right, under the time, a
                pill in the accent carrying how many arrived since the chat
                was last opened. Drawn, not spoken: the row's label says the
                number. */}
            {unread ? (
              <View
                testID={`unread-badge-${chat.peerId}`}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[
                  styles.unreadBadge,
                  {
                    backgroundColor: t.color.pine,
                    borderRadius: t.radius.circle,
                    paddingHorizontal: t.space.s3,
                    minWidth: t.type.tabBadge.lineHeight,
                    minHeight: t.type.tabBadge.lineHeight,
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.6}
                  style={[t.type.tabBadge, { color: t.color.onPine }]}
                >
                  {unreadCount > UNREAD_BADGE_MAX
                    ? `${UNREAD_BADGE_MAX}+`
                    : String(unreadCount)}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
        {divider ? (
          <View
            testID={`chat-divider-${chat.peerId}`}
            style={{
              position: 'absolute',
              left: t.space.s5 + t.layout.separatorInset - t.layout.gutter,
              right: t.space.s5,
              bottom: 0,
              height: t.hairline,
              backgroundColor: t.color.lineSoft,
            }}
          />
        ) : null}
      </Pressable>

      {/* The actions are a grouped list under the row: the filing actions
          in one cell, Delete in a cell of its own, Close in the last. */}
      {menu === 'actions' ? (
        <View
          testID={`chat-drawer-${chat.peerId}`}
          style={[
            styles.rowDrawer,
            groupedList(t),
            { paddingVertical: t.space.s4, gap: t.space.s4 },
          ]}
        >
          {blocked ? (
            <>
              <View style={groupedCell(t)}>
                {/* PIN LIVES IN BOTH DRAWERS, and it has to. `listChats`
                    orders pinned rows first whatever else is true of them, so
                    a conversation you pinned and then blocked sits at the top
                    of your home screen permanently — and every other route
                    back is unblock, unpin, block again. Same control, same
                    testID, same label as the unblocked branch; it leads here
                    because "reversible above irreversible" has only one
                    irreversible thing left to be above, and unblocking is the
                    subject of this drawer, not its filing. */}
                <Pressable
                  onPress={() =>
                    void onPin(chat.peerId, pinned ? null : Date.now())
                  }
                  accessibilityRole="button"
                  accessibilityLabel={pinned ? COPY.unpin : COPY.pin}
                  testID={`chat-${pinned ? 'unpin' : 'pin'}-${chat.peerId}`}
                  style={({ pressed }) => [
                    groupedRow(t),
                    pressed && { backgroundColor: t.color.pineWash },
                  ]}
                >
                  <View style={groupedRowLeading(t)}>
                    <Icon
                      name="pin-outline"
                      size={t.layout.icon.row}
                      color={t.color.pine}
                    />
                  </View>
                  <View style={groupedRowBody(t, true)}>
                    <Text style={[t.type.body, { color: t.color.inkStrong }]}>
                      {pinned ? COPY.unpin : COPY.pin}
                    </Text>
                  </View>
                </Pressable>
                <Pressable
                  onPress={() => runBlockWrite(onUnblock)}
                  disabled={blockBusy}
                  accessibilityRole="button"
                  accessibilityLabel={BLOCK.unblock}
                  accessibilityState={{ disabled: blockBusy }}
                  testID={`chat-unblock-${chat.peerId}`}
                  style={({ pressed }) => [
                    groupedRow(t),
                    pressed && { backgroundColor: t.color.pineWash },
                  ]}
                >
                  <View style={groupedRowLeading(t)}>
                    <Icon
                      name="hand-left-outline"
                      size={t.layout.icon.row}
                      color={blockBusy ? t.color.inkMuted : t.color.pine}
                    />
                  </View>
                  <View style={groupedRowBody(t, false)}>
                    <Text
                      style={[
                        t.type.body,
                        {
                          color: blockBusy ? t.color.inkMuted : t.color.inkStrong,
                        },
                      ]}
                    >
                      {BLOCK.unblock}
                    </Text>
                  </View>
                </Pressable>
              </View>
              {/* No Delete row while blocked, deliberately. `blocked_peers` is
                  its own table so deleting a conversation cannot silently
                  unblock the person it was with — which means deleting here
                  would leave a live block with no surface left to reverse it.
                  The note under the cell starts where the words in it do. */}
              <Text
                style={[
                  t.type.compactBody,
                  {
                    paddingHorizontal: t.space.s9,
                    color: t.color.inkMuted,
                  },
                ]}
              >
                {BLOCK.drawerBlockedNote}
              </Text>
              {blockFailed ? (
                <View style={{ paddingHorizontal: t.layout.gutter }}>
                  <InlineError
                    message={BLOCK.failed}
                    testID={`chat-unblock-error-${chat.peerId}`}
                    surface={t.color.paperSheet}
                  />
                </View>
              ) : null}
            </>
          ) : (
            <>
              {/* Reversible above irreversible, so the two filing actions
                  lead: pinning and marking unread change where a row sits
                  and what it says, and both are undone by doing them again
                  (tablestakes-8). Neither is ever sent — the person pinned
                  is never told. */}
              <View style={groupedCell(t)}>
                <Pressable
                  onPress={() =>
                    void onPin(chat.peerId, pinned ? null : Date.now())
                  }
                  accessibilityRole="button"
                  accessibilityLabel={pinned ? COPY.unpin : COPY.pin}
                  testID={`chat-${pinned ? 'unpin' : 'pin'}-${chat.peerId}`}
                  style={({ pressed }) => [
                    groupedRow(t),
                    pressed && { backgroundColor: t.color.pineWash },
                  ]}
                >
                  <View style={groupedRowLeading(t)}>
                    <Icon
                      name="pin-outline"
                      size={t.layout.icon.row}
                      color={t.color.pine}
                    />
                  </View>
                  <View style={groupedRowBody(t, true)}>
                    <Text style={[t.type.body, { color: t.color.inkStrong }]}>
                      {pinned ? COPY.unpin : COPY.pin}
                    </Text>
                  </View>
                </Pressable>
                {/* WITHHELD, never greyed: with nothing inbound there is
                    nothing to roll the clock back to, and a control that does
                    nothing is the same defect as one that claims something.
                    While the answer is still on its way the SPACE is held
                    instead (see `heldUnreadSlot`), so Block and Delete never
                    move under a finger already travelling to them. */}
                {canMarkUnread === true ? (
                  <Pressable
                    onPress={() => void onMarkUnread(chat.peerId)}
                    accessibilityRole="button"
                    accessibilityLabel={COPY.markUnread}
                    testID={`chat-markunread-${chat.peerId}`}
                    style={({ pressed }) => [
                      groupedRow(t),
                      pressed && { backgroundColor: t.color.pineWash },
                    ]}
                  >
                    <View style={groupedRowLeading(t)}>
                      <Icon
                        name="chatbubble-outline"
                        size={t.layout.icon.row}
                        color={t.color.pine}
                      />
                    </View>
                    <View style={groupedRowBody(t, false)}>
                      <Text style={[t.type.body, { color: t.color.inkStrong }]}>
                        {COPY.markUnread}
                      </Text>
                    </View>
                  </Pressable>
                ) : heldUnreadSlot.current ? (
                  // Exactly a row's height, so nothing under it moves when the
                  // answer lands.
                  <View
                    testID={`chat-markunread-hold-${chat.peerId}`}
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    style={{ minHeight: groupedRow(t).minHeight }}
                  />
                ) : null}
                {/* Blocking is protective, not destructive, so it takes the
                    pine wash: two stacked red rows read as one
                    undifferentiated hazard. A ROOM offers no Block at all —
                    blocking a room is not a thing ; a member is blocked
                    from their own conversation, and leaving is the room-shaped
                    act. */}
                {room === undefined ? (
                  <Pressable
                    onPress={() => onMenu(chat.peerId, 'blockConfirm')}
                    accessibilityRole="button"
                    accessibilityLabel={BLOCK.action}
                    testID={`chat-block-${chat.peerId}`}
                    style={({ pressed }) => [
                      groupedRow(t),
                      pressed && { backgroundColor: t.color.pineWash },
                    ]}
                  >
                    <View style={groupedRowLeading(t)}>
                      <Icon
                        name="hand-left-outline"
                        size={t.layout.icon.row}
                        color={t.color.pine}
                      />
                    </View>
                    <View style={groupedRowBody(t, false)}>
                      <Text style={[t.type.body, { color: t.color.inkStrong }]}>
                        {BLOCK.action}
                      </Text>
                    </View>
                  </Pressable>
                ) : null}
              </View>
              {/* The one destructive action, in a cell of its own. */}
              <View style={groupedCell(t)}>
                <Pressable
                  onPress={() => onMenu(chat.peerId, 'confirm')}
                  accessibilityRole="button"
                  accessibilityLabel={room ? COPY.deleteRoom : COPY.deleteChat}
                  testID={`chat-delete-${chat.peerId}`}
                  style={({ pressed }) => [
                    groupedRow(t),
                    pressed && { backgroundColor: t.color.dangerWash },
                  ]}
                >
                  <View style={groupedRowLeading(t)}>
                    <Icon
                      name="trash-outline"
                      size={t.layout.icon.row}
                      color={t.color.danger}
                    />
                  </View>
                  <View style={groupedRowBody(t, true)}>
                    <Text style={[t.type.body, { color: t.color.danger }]}>
                      {room ? COPY.deleteRoom : COPY.deleteChat}
                    </Text>
                  </View>
                </Pressable>
              </View>
            </>
          )}
          {/* The way out that a long press again, or Back on Android, also
              gives: here for everyone who does not know those. Last, in a
              cell of its own, as an action sheet's Cancel is. */}
          <View style={groupedCell(t)}>
            <Pressable
              onPress={() => onMenu(chat.peerId, 'none')}
              accessibilityRole="button"
              accessibilityLabel={COPY.closeActions}
              testID={`chat-drawer-close-${chat.peerId}`}
              style={({ pressed }) => [
                groupedRow(t),
                pressed && { backgroundColor: t.color.pineWash },
              ]}
            >
              <View style={groupedRowLeading(t)}>
                <Icon name="close" size={t.layout.icon.row} color={t.color.pine} />
              </View>
              <View style={groupedRowBody(t, true)}>
                <Text style={[t.type.body, { color: t.color.inkStrong }]}>
                  {COPY.closeActions}
                </Text>
              </View>
            </Pressable>
          </View>
        </View>
      ) : null}

      {menu === 'blockConfirm' ? (
        // A cell of the grouped list the actions stood in, with the slate
        // outlined button, never the danger one: this is the person's own
        // settled decision, not an alarm about something gone wrong.
        <View style={[groupedList(t), { paddingVertical: t.space.s4 }]}>
          <View
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            testID={`chat-block-panel-${chat.peerId}`}
            style={[groupedCell(t), { padding: t.space.s6 }]}
          >
            <Text style={[t.type.bodyStrong, { color: t.color.inkStrong }]}>
              {BLOCK.confirmQuestion}
            </Text>
            <Text
              style={[
                t.type.body,
                styles.rowConfirmBody,
                { color: t.color.inkBody },
              ]}
            >
              {BLOCK.confirmBody}
            </Text>
            <View style={styles.confirmActions}>
              <TextAction
                label={BLOCK.cancel}
                // Leaving the confirmation takes its failure notice with it —
                // the step-change effect above clears it on the way out.
                onPress={() => onMenu(chat.peerId, 'none')}
                disabled={blockBusy}
                testID={`chat-block-cancel-${chat.peerId}`}
              />
              {/* The kit's outlined button in its warning tone:
                  slate, never red — a block is the person's own settled
                  decision, not an alarm. */}
              <OutlineButton
                label={BLOCK.confirm}
                tone="warning"
                size="compact"
                onPress={() => runBlockWrite(onBlock)}
                disabled={blockBusy}
                testID={`chat-block-confirm-${chat.peerId}`}
                style={styles.confirmDelete}
              />
            </View>
            {blockFailed ? (
              <InlineError
                message={BLOCK.failed}
                testID={`chat-block-error-${chat.peerId}`}
                // A sheet on the panel, like every nested error in this row.
                surface={t.color.paperSheet}
              />
            ) : null}
          </View>
        </View>
      ) : null}

      {menu === 'confirm' ? (
        <View style={[groupedList(t), { paddingVertical: t.space.s4 }]}>
          <View style={[groupedCell(t), { padding: t.space.s6 }]}>
            {/* Deleting is final and local, and the copy must not imply it stops
                them reaching you: an inbound message recreates the row. The
                room variant says the room-shaped truths — other members keep
                their copies, and a live room you are still in can return
                (the recreate rule, stated rather than discovered). */}
            <Text style={[t.type.body, { color: t.color.inkBody }]}>
              {room ? COPY.roomDeleteConfirm : COPY.deleteConfirm}
            </Text>
            {/* A group's calls go too, said rather than discovered later in
                Calls: a second line, because the group's question is anchored
                in the copy inventory. A person's question names the calls
                itself, so it has no second line. */}
            {room ? (
              <Text
                testID={`chat-delete-calls-${chat.peerId}`}
                style={[
                  t.type.body,
                  styles.rowConfirmAlso,
                  { color: t.color.inkBody },
                ]}
              >
                {COPY.roomDeleteAlsoCalls}
              </Text>
            ) : null}
            <View style={styles.confirmActions}>
              <TextAction
                label={COPY.keep}
                onPress={() => onMenu(chat.peerId, 'none')}
                disabled={deleting}
                testID={`chat-keep-${chat.peerId}`}
              />
              <OutlineButton
                label={COPY.delete}
                tone="danger"
                size="compact"
                onPress={remove}
                disabled={deleting}
                testID={`chat-delete-confirm-${chat.peerId}`}
                style={styles.confirmDelete}
              />
            </View>
            {failed ? (
              <InlineError
                message={COPY.deleteFailed}
                testID={`chat-delete-error-${chat.peerId}`}
                // A sheet on the panel, like every nested error in this row.
                surface={t.color.paperSheet}
              />
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
});

/**
 * Search over the chats already on this device. Called Search because that
 * is the word people know; it is still a filter. It matches the private
 * nickname, the shared name, a group's name and a run of the ID, exactly as
 * the list always has, and it sends nothing anywhere: no request is made,
 * so nothing outside this device learns what was typed.
 *
 * The shared search field stands on an opaque layer over the mountain.
 * The box is the search field's height; the input and the
 * clear control keep 44-point targets by reaching past its top and bottom,
 * so the box does not grow when text appears.
 */
function FilterField({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}) {
  const t = useTheme();
  const glyph = searchGlyph(t);
  const reach = -(t.layout.touchTarget - t.layout.searchHeight) / 2;
  return (
    <View style={[styles.filterWrap, { paddingHorizontal: t.space.s7 }]}>
      <View
        style={[
          searchField(t),
          {
            backgroundColor: t.color.paperLayer,
            borderWidth: 1,
            borderColor: t.color.lineInput,
            borderRadius: t.radius.bubble,
          },
        ]}
      >
        <Icon {...glyph} />
        <TextInput
          value={value}
          onChangeText={onChange}
          placeholder={COPY.searchLabel}
          placeholderTextColor={placeholderColor(t)}
          keyboardAppearance={t.scheme}
          selectionColor={t.color.pine}
          cursorColor={t.color.pine}
          accessibilityLabel={COPY.searchLabel}
          autoCapitalize="none"
          autoCorrect={false}
          testID="chat-filter"
          style={[
            searchInput(t),
            { minHeight: t.layout.touchTarget, marginVertical: reach },
          ]}
        />
        {/* One clear control on both platforms, so iOS's own is not added. */}
        {value !== '' ? (
          <Pressable
            onPress={() => onChange('')}
            accessibilityRole="button"
            accessibilityLabel={COPY.searchClear}
            testID="chat-filter-clear"
            style={({ pressed }) => [
              styles.filterClear,
              {
                width: t.layout.touchTarget,
                height: t.layout.touchTarget,
                marginVertical: reach,
                // The glyph sits as far in from the end as the search glyph
                // does from the start.
                marginRight: -(t.layout.touchTarget - glyph.size) / 2,
                borderRadius: t.radius.circle,
                backgroundColor: pressed ? t.color.pineWash : 'transparent',
              },
            ]}
          >
            <Icon name="close-circle" size={glyph.size} color={glyph.color} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/** Counts conversations, like the Chats tab, rather than summing messages. */
function ScopePicker({
  selected,
  unreadCount,
  onSelect,
}: {
  selected: ChatScope;
  unreadCount: number;
  onSelect: (scope: ChatScope) => void;
}) {
  const t = useTheme();
  return (
    <View
      style={[
        styles.scopeRow,
        { paddingHorizontal: t.space.s7, gap: t.space.s4 },
      ]}
    >
      {SCOPES.map(({ id, label }) => {
        const active = id === selected;
        const count = id === 'unread' ? unreadCount : 0;
        return (
          <Pressable
            key={id}
            testID={`inbox-scope-${id}`}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={
              count > 0
                ? `${label}, ${count} ${count === 1 ? 'chat' : 'chats'}`
                : label
            }
            onPress={() => onSelect(id)}
            style={[styles.scopeTarget, { minHeight: t.layout.touchTarget }]}
          >
            {({ pressed }) => (
              <View
                style={[
                  styles.scopePill,
                  {
                    borderRadius: t.radius.circle,
                    backgroundColor: active
                      ? pressed
                        ? t.color.bubbleOutPressed
                        : t.color.bubbleOut
                      : pressed
                        ? t.color.accentTint
                        : t.color.paperSheet,
                  },
                ]}
              >
                <Text
                  style={[
                    t.type.buttonCompact,
                    styles.scopeLabel,
                    { color: active ? t.color.onBubbleOut : t.color.inkMuted },
                  ]}
                >
                  {label}
                </Text>
                {count > 0 ? (
                  <View
                    style={[
                      styles.scopeBadge,
                      {
                        borderRadius: t.radius.circle,
                        backgroundColor: t.color.accentTint,
                      },
                    ]}
                  >
                    <Text style={[t.type.tabBadge, { color: t.color.onAccentTint }]}>
                      {count > UNREAD_BADGE_MAX ? `${UNREAD_BADGE_MAX}+` : count}
                    </Text>
                  </View>
                ) : null}
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

function EncryptionNote() {
  const t = useTheme();
  return (
    <View style={styles.encryptionNote}>
      <Icon name="lock-closed-outline" size={14} color={t.color.inkMuted} />
      <Text style={[t.type.compactBody, styles.noteText, { color: t.color.inkMuted }]}>
        Messages and calls are{' '}
        <Text style={[t.type.compactStrong, { color: t.color.pine }]}>
          end-to-end encrypted
        </Text>
      </Text>
    </View>
  );
}

/**
 * Zero chats: what the list is for, and the two ways to start one — New chat
 * reaches someone else; Show my QR code lets someone reach you, because with
 * no directory they need your ID too. The QR code, the ID written in groups
 * of four, Copy ID and Share ID open in place, on demand. The `chats` route
 * is covered during screen capture exactly as the profile and New chat are,
 * the surfaces that already show the ID.
 */
function EmptyChats({
  profile,
  onShare,
  onStartChat,
  nudge,
}: {
  profile: db.ProfileRow;
  /** Called with the pressed control's ref: the button lives here and the
   * share call lives in the parent, so the anchor travels with the press. */
  onShare: (anchor: ShareAnchor) => void;
  onStartChat: () => void;
  /** The naming nudge when it is owed (null otherwise), mounted under the
   * buttons: the parent owns whether it shows, since the same card heads
   * the list once there are conversations. */
  nudge: React.ReactNode;
}) {
  const t = useTheme();
  /** The Share ID button, so the iPad popover points at it. */
  const shareAnchor = useRef<View>(null);
  /** Closed on every visit: the list is for reaching people, and the code
   * is shown when someone asks for it. */
  const [qrOpen, setQrOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );
  const copyId = useCallback(() => {
    // The bare id, and no pasteboard expiry (contrast pasteboard.ts): an id
    // is an address, not a secret — the whole point is that it gets pasted.
    // A copy is not a share site (all five of those go through
    // `shareWithAnchor`).
    Clipboard.setString(profile.userId);
    setCopied(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), COPY_NOTICE_MS);
  }, [profile.userId]);
  const toggleQr = useCallback(() => {
    // A confirmation belongs to the panel it confirms: closing takes it away.
    setCopied(false);
    setQrOpen(open => !open);
  }, []);
  return (
    <View style={styles.emptyState}>
      {/* Decorative: the title below is the surface's sentence. */}
      <QuietRoom />
      <Text
        style={[
          t.type.rowTitle,
          styles.emptyTitle,
          { color: t.color.inkStrong },
        ]}
        accessibilityRole="header"
      >
        {COPY.emptyTitle}
      </Text>
      <Text
        style={[
          t.type.secondary,
          styles.emptyBody,
          { color: t.color.inkMuted },
        ]}
      >
        {COPY.emptyBody}
      </Text>

      <View style={styles.emptyActions}>
        <PrimaryButton
          label={COPY.startTitle}
          onPress={onStartChat}
          testID="empty-new-chat"
        />
        {/* An action row: the pale disc with the QR glyph, the words in
            the accent. */}
        <Pressable
          onPress={toggleQr}
          accessibilityRole="button"
          accessibilityLabel={qrOpen ? COPY.hideQr : COPY.showQr}
          accessibilityState={{ expanded: qrOpen }}
          testID="empty-show-qr"
          style={({ pressed }) => [
            styles.emptyQrButton,
            {
              minHeight: t.layout.rowHeight,
              borderRadius: t.radius.button,
              backgroundColor: pressed ? t.color.pineWash : 'transparent',
            },
          ]}
        >
          <View
            testID="empty-show-qr-disc"
            style={[
              styles.actionDisc,
              {
                width: t.layout.actionDisc,
                height: t.layout.actionDisc,
                borderRadius: t.radius.circle,
                backgroundColor: t.color.accentTint,
              },
            ]}
          >
            <Icon
              name="qr-code-outline"
              size={t.layout.icon.action}
              color={t.color.onAccentTint}
            />
          </View>
          <Text
            style={[t.type.bodyStrong, styles.emptyQrLabel, { color: t.color.pine }]}
          >
            {qrOpen ? COPY.hideQr : COPY.showQr}
          </Text>
        </Pressable>
      </View>

      {qrOpen ? (
        <View testID="empty-qr" style={styles.emptyQr}>
          {/* The written ID first, the picture under it: the order every
              surface that shows the ID uses, so the panel's "the ID above"
              is true here too. Monospace, because these characters are
              compared one by one. */}
          <Text
            selectable
            testID="empty-own-id"
            accessibilityLabel={spellId(profile.userId)}
            maxFontSizeMultiplier={2}
            style={[
              t.type.idDisplay,
              styles.emptyOwnId,
              { color: t.color.inkStrong },
            ]}
          >
            {groupIdLines(profile.userId)}
          </Text>
          <View style={styles.emptyIdActions}>
            <TextAction
              label={COPY.copyId}
              onPress={copyId}
              testID="empty-copy-id"
            />
            <TextAction
              ref={shareAnchor}
              label={COPY.shareId}
              onPress={() => onShare(shareAnchor)}
              testID="empty-share-id"
            />
          </View>
          {copied ? (
            <InlineNotice
              tone="pine"
              message={COPY.copied}
              testID="empty-id-copied"
            />
          ) : null}
          {/* Mounted only while open, so the code is drawn on request. Display
              only: the first screen offers no picture to send, so nothing is
              written to a file here. */}
          <QrPanel id={profile.userId} shareable={false} />
        </View>
      ) : null}

      {nudge}
    </View>
  );
}

/**
 * The one-time naming nudge: an account
 * registered before the naming moment existed never saw the step, so the
 * list asks once — under the empty state while there is nobody here yet, and as
 * the list's head once there is, because an EXISTING nameless account (the
 * population the nudge exists for) already has conversations. The parent
 * owns the owed/settled state; either control here settles it durably
 * (workspace-scoped, so a duress session answers into the decoy file) and
 * it never shows again.
 */
function NamingNudge({
  placement,
  onAdd,
  onSkip,
}: {
  placement: 'empty' | 'list';
  /** The profile-screen entry: it already knows how to edit a name, so
   * the nudge points there rather than growing a field. */
  onAdd: () => void;
  onSkip: () => void;
}) {
  const t = useTheme();
  return (
    <View
      testID="naming-nudge"
      style={[
        card(t),
        placement === 'empty'
          ? styles.nudgeEmpty
          : [styles.nudgeList, { marginHorizontal: t.layout.gutter }],
      ]}
    >
      <Text
        accessibilityRole="header"
        style={[t.type.bodyStrong, { color: t.color.inkStrong }]}
      >
        {NAMING_COPY.title}
      </Text>
      <Text
        style={[t.type.body, styles.nudgeBody, { color: t.color.inkBody }]}
      >
        {NAMING_COPY.nudgeBody}
      </Text>
      <InfoDisclosure
        label={NAMING_COPY.infoLabel}
        lines={NAMING_COPY.infoLines}
        testID="naming-nudge-info"
      />
      <View style={styles.nudgeActions}>
        <TextAction
          label={NAMING_COPY.nudgeAdd}
          onPress={onAdd}
          testID="naming-nudge-add"
        />
        <TextAction
          label={NAMING_COPY.skip}
          onPress={onSkip}
          testID="naming-nudge-skip"
        />
      </View>
    </View>
  );
}

/**
 * The one-time App Lock invitation. Nothing else says the app can be
 * locked: the lock lives in Settings, and a person who never opens Settings
 * never learns that their chats are exactly as private as the phone's own
 * lock. The list says it once, as a row under the Search field — never an
 * alert: an InlineNotice announces on every mount, and this list mounts on
 * every return to it. What a lock code does is explained where it is set
 * up, not here.
 *
 * Owed while App Lock is off and nothing has answered, and shown only at
 * the head of a list that has a chat: a first visit to an empty list is for
 * starting one. Either control settles it durably in the Keychain — the
 * store the lock's own state lives in (lock.ts), and the store every other
 * small device preference uses (readReceipts.ts, pushConsent.ts).
 * Device-scoped on purpose: the lock is this device's, so the answer is
 * too. Never in a duress session: one exists only under a lock that is on,
 * and the session check says so outright. */
const LOCK_NUDGE_COPY = {
  title: 'Add a lock code',
  body: 'Asked for whenever Tacendum opens.',
  where: 'Turn it on in Settings › Privacy and security › App Lock, whenever you like.',
  open: 'Set up',
  /** The close control's name: it draws an icon, so this is what it says. */
  skip: 'Not now',
} as const;

const LOCK_NUDGE_KEY = 'lockNudge.dismissed';

/**
 * The one-time notice that an earlier version left AI-agent connections on
 * this device, and the way to them. Shown while there is something worth
 * acting on (legacyAgents.shouldShowNotice) and until it is answered once:
 * Review and Not now both settle it, in this workspace's own records. Never
 * in a duress session.
 */
const LEGACY_NOTICE_COPY = {
  title: 'Tacendum no longer works with AI agents',
  body: 'Disconnect what earlier versions set up.',
  review: 'Review',
  skip: 'Not now',
  /** The same slot after the server refused to delete the account because
   * it still has machines. It has no Not now: it stands while the refusal
   * does. */
  refusedTitle: 'Your account wasn’t deleted',
  refusedBody: 'Disconnect your machines first, then delete it again.',
  /** The refusal when this device lists no machine it could disconnect: the
   * one the server counts is retired from its computer, or waits. */
  refusedUnseen: `This account still has a machine connected that this ${DEVICE_NOUN} has no record of. Retire it from the computer it runs on — the steps are in Tacendum’s source code: Settings › About › Source code. If you can’t, deleting this account has to wait for a change on Tacendum’s side.`,
} as const;

async function legacyNoticeDue(): Promise<boolean> {
  if (session.mode !== 'real') return false;
  // An unreadable answer counts as answered: a notice that cannot settle
  // must not show.
  const dismissed = await db.loadLegacyNoticeDismissed().catch(() => 1);
  if (dismissed !== null) return false;
  return shouldShowNotice();
}

/**
 * Which refusal notice the server's machine refusal gets, or null outside a
 * real session. `review`: this device lists a machine it can disconnect (or
 * cannot read its list, which Settings then says), so the notice leads
 * there. `unseen`: it lists none, so the notice says where the machine is
 * retired instead. Either way the refusal is shown.
 */
async function refusalNoticeKind(): Promise<'review' | 'unseen' | null> {
  if (session.mode !== 'real') return null;
  try {
    const left = await loadLeftovers();
    return left.machines.some(m => m.state === 'connected' || m.state === 'possible')
      ? 'review'
      : 'unseen';
  } catch {
    return 'review';
  }
}

function LegacyNotice({
  title = LEGACY_NOTICE_COPY.title,
  body = LEGACY_NOTICE_COPY.body,
  onReview,
  onSkip,
}: {
  title?: string;
  body?: string;
  /** Absent, the notice offers no Review. */
  onReview?: () => void;
  /** Absent, the notice offers no Not now. */
  onSkip?: () => void;
}) {
  const t = useTheme();
  return (
    <View
      testID="legacy-ai-notice"
      style={[
        card(t),
        styles.nudgeList,
        { marginHorizontal: t.layout.gutter },
      ]}
    >
      <Text
        accessibilityRole="header"
        style={[t.type.bodyStrong, { color: t.color.inkStrong }]}
      >
        {title}
      </Text>
      <Text
        style={[t.type.body, styles.nudgeBody, { color: t.color.inkBody }]}
      >
        {body}
      </Text>
      <View style={styles.nudgeActions}>
        {onReview ? (
          <TextAction
            label={LEGACY_NOTICE_COPY.review}
            onPress={onReview}
            testID="legacy-ai-review"
          />
        ) : null}
        {onSkip ? (
          <TextAction
            label={LEGACY_NOTICE_COPY.skip}
            onPress={onSkip}
            testID="legacy-ai-dismiss"
          />
        ) : null}
      </View>
    </View>
  );
}

async function lockNudgeDue(): Promise<boolean> {
  if (session.mode !== 'real') return false;
  if ((await lock.status()).enabled) return false;
  return (await getSecret(LOCK_NUDGE_KEY)) !== '1';
}

function settleLockNudge(): Promise<void> {
  return setSecret(LOCK_NUDGE_KEY, '1');
}

/**
 * The store build the soft update card is owed for, or null.
 *
 * Read straight off the gate singleton rather than through `checkNow`, which
 * is the right shape (this list must not dial anything) and was, on its own,
 * how a real session's answer reached the decoy: the singleton outlives a
 * relock. The getter it reads now refuses a non-real session, and `relock()`
 * clears the answer as well, so the card can only ever be raised by the
 * session that earned it.
 */
async function softUpdateDue(): Promise<number | null> {
  const latest = updateGate.softLatestBuild;
  if (latest === undefined) return null;
  return (await isSoftUpdateDismissed(latest)) ? null : latest;
}

function LockNudge({
  onOpen,
  onSkip,
}: {
  /** The route into Settings, when the host wired one. */
  onOpen: (() => void) | undefined;
  onSkip: () => void;
}) {
  const t = useTheme();
  return (
    <View
      testID="lock-nudge"
      style={[
        styles.lockRow,
        {
          minHeight: t.layout.chatRowHeight,
          paddingLeft: t.layout.gutter,
        },
      ]}
    >
      {/* A settings row: the glyph in pine with no tile behind it, standing
          where a chat's circle stands, so the words line up with the names
          under them. */}
      <View style={[styles.lockRowMark, { width: t.layout.avatar.row }]}>
        <Icon
          name="lock-closed-outline"
          size={t.layout.icon.row}
          color={t.color.pine}
        />
      </View>
      {/* The words start where the names under them start. No line is
          drawn under the row, as none is drawn between the chats. */}
      <View
        testID="lock-nudge-rest"
        style={[
          styles.lockRowRest,
          {
            marginLeft:
              t.layout.separatorInset - t.layout.gutter - t.layout.avatar.row,
          },
        ]}
      >
        <View style={[styles.lockRowBody, { paddingVertical: t.space.s4 }]}>
          <Text style={[t.type.body, { color: t.color.inkStrong }]}>
            {LOCK_NUDGE_COPY.title}
          </Text>
          <Text style={[t.type.secondary, { color: t.color.inkMuted }]}>
            {LOCK_NUDGE_COPY.body}
          </Text>
          {onOpen ? null : (
            // No button can promise a route this screen was not given, so the
            // words carry the way instead.
            <Text style={[t.type.secondary, { color: t.color.inkMuted }]}>
              {LOCK_NUDGE_COPY.where}
            </Text>
          )}
        </View>
        {onOpen ? (
          <TextAction
            label={LOCK_NUDGE_COPY.open}
            onPress={onOpen}
            testID="lock-nudge-open"
          />
        ) : null}
        <Pressable
          onPress={onSkip}
          accessibilityRole="button"
          accessibilityLabel={LOCK_NUDGE_COPY.skip}
          testID="lock-nudge-skip"
          style={({ pressed }) => [
            styles.lockRowClose,
            {
              width: t.layout.touchTarget,
              minHeight: t.layout.touchTarget,
              borderRadius: t.radius.circle,
              backgroundColor: pressed ? t.color.pineWash : 'transparent',
            },
          ]}
        >
          <Icon
            name="close"
            size={t.layout.icon.chevron}
            color={t.color.inkMuted}
          />
        </Pressable>
      </View>
    </View>
  );
}

/**
 * The soft update card. The gate said this build
 * still works and a newer one is on the store, so this is a nudge and never
 * a wall: the naming nudge's slot and shape, one quiet card, dismissible.
 *
 * DISMISSED PER `latestBuild`, not per install. A flag would silence every
 * future release after one "Not now"; the VALUE means the next release asks
 * exactly once more, and the one after that once more again.
 *
 * Never in a duress session, for free: the gate refuses to check there, so
 * there is no decision for this card to render.
 */
function UpdateNudge({
  placement,
  url,
  onSkip,
}: {
  placement: 'empty' | 'list';
  /** The store link, when the policy carried one. No link, no button —
   * the same rule the update wall follows. */
  url: string | undefined;
  onSkip: () => void;
}) {
  const t = useTheme();
  return (
    <View
      testID="update-nudge"
      style={[
        card(t),
        placement === 'empty'
          ? styles.nudgeEmpty
          : [styles.nudgeList, { marginHorizontal: t.layout.gutter }],
      ]}
    >
      <Text
        accessibilityRole="header"
        style={[t.type.bodyStrong, { color: t.color.inkStrong }]}
      >
        {UPDATE_COPY.nudgeTitle}
      </Text>
      <Text
        style={[t.type.body, styles.nudgeBody, { color: t.color.inkBody }]}
      >
        {UPDATE_COPY.nudgeBody}
      </Text>
      <View style={styles.nudgeActions}>
        {url ? (
          <TextAction
            label={UPDATE_COPY.nudgeOpen}
            onPress={() => {
              void Linking.openURL(url).catch(() => undefined);
            }}
            testID="update-nudge-open"
          />
        ) : null}
        <TextAction
          label={UPDATE_COPY.nudgeSkip}
          onPress={onSkip}
          testID="update-nudge-skip"
        />
      </View>
    </View>
  );
}

/**
 * Chat list: who you talk to, and the only way to reach someone new. Tacendum
 * has no directory, so the start-chat panel is permanent furniture rather than
 * a hidden compose action — an id typed by hand is the entire address book.
 */
export function ChatListScreen({
  profile,
  selectedPeerId,
  onOpenChat,
  onOpenProfile,
  onStartChat,
  onOpenAppLock,
  onOpenSettings,
  onOpenLegacyAgents,
  deletionRefusedForMachines = false,
}: Props) {
  const t = useTheme();
  // Rows and their Room anchors are one snapshot. On failure keep the last
  // good snapshot rather than treating a missing answer as an empty list.
  const [{ chats, rooms, listState }, setList] = useState<{
    chats: db.ChatRow[];
    rooms: Map<string, db.GroupRow>;
    listState: 'loading' | 'ready' | 'failed';
  }>({ chats: [], rooms: new Map(), listState: 'loading' });
  const [unread, setUnread] = useState<Record<string, number>>({});
  /** What is sitting unsent in each conversation, in the
   * `unreadCounts` shape and read the same way: one whole-table statement
   * per refresh, never one per row. */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  /**
   * Which conversations have anything inbound to mark unread, learned
   * one at a time when a drawer opens.
   *
   * THE HONEST COST, STATED. There is no bulk "has this chat ever received
   * anything" read, and every cheap approximation is wrong in a case people
   * actually hit: the newest row being outbound just means you replied last.
   * So the answer is read exactly, for one conversation, at the moment
   * somebody opens its drawer — the same posture the delete routing takes
   * with its press-time anchor re-check — and it is skipped entirely when
   * the row is already unread, which is inbound by definition. A bulk read
   * could replace these per-conversation reads; until then, read the
   * actual inbound state rather than estimating it.
   */
  const [inbound, setInbound] = useState<Record<string, boolean>>({});
  /** Rooms whose unread messages mention ME — the @ badge (the mentions
   * contract). Decided HERE, against the parsed envelope's `who` and my
   * own account id: the db read hands over bodies, never judgements, so a
   * body that merely wears a mention's shape cannot light the badge. */
  const [mentioned, setMentioned] = useState<Set<string>>(new Set());
  const [wsState, setWsState] = useState(messaging.wsState);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<ChatScope>('all');
  /**
   * Who this device blocks, read from the database rather than from messaging's
   * enforcement Set: the Set is empty in a duress session, where the decoy
   * workspace's own `blocked_peers` rows are what this list must render.
   */
  const [blockedIds, setBlockedIds] = useState<Set<string>>(new Set());
  /**
   * Whether the lock-screen mirror is out of step with the block list. Read from messaging's durable-seeded flag on every
   * refresh, so the warning is VISIBLE — not a one-off announcement — and
   * still standing after a relaunch, on the first screen anyone comes back
   * to. In duress the decoy workspace's own marker answers, which is never
   * set, so the decoy shows nothing it could not explain.
   */
  const [mirrorStale, setMirrorStale] = useState(
    messaging.isBlockNotificationMirrorStale(),
  );
  const [menu, setMenu] = useState<{
    peerId: string;
    step: 'actions' | 'confirm' | 'blockConfirm';
  } | null>(null);
  const deleteInFlight = useRef(false);
  const [deleting, setDeleting] = useState(false);

  /** Read by the system-back handler, which is registered once and must see
   * what is open at the moment of the press, not at subscription. */
  const menuRef = useRef(menu);
  menuRef.current = menu;

  useEffect(() => {
    // ANDROID SYSTEM BACK closes the drawer that is open before it leaves
    // the home screen. The router's
    // handler (App.tsx) answers every press, and on the home route that
    // press exits the app — so a person who opened a row's drawer, or the
    // delete or block question inside it, and pressed Back to dismiss it
    // was closing Tacendum instead. That is the worst version of this bug
    // in the app, because it is the screen a person is on most.
    //
    // ONE PRESS CLOSES THE WHOLE DRAWER, not one step of it. Both questions
    // inside it — "Delete" and "Block" — cancel to `none` rather than back
    // to the actions row (`chat-keep-*`, `chat-block-cancel-*`), so a
    // back-to-actions step here would be a motion the screen's own controls
    // do not have. The state is one object with one open row in it, which
    // is why this is one case and not three.
    //
    // With nothing open it yields (`false`) and the router does what it
    // always did. Refs, not state: registered once, and a press can land
    // before a state has flushed. On iOS `BackHandler` is inert
    // (RegisterScreen's precedent), so this registers
    // unconditionally.
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        if (menuRef.current === null) return false;
        if (deleteInFlight.current) return true;
        setMenu(null);
        return true;
      },
    );
    return () => subscription.remove();
  }, []);

  // Revoke the list's opening at unmount, before any late result can reach
  // the tab. A relock also revokes it even if the list is still on screen.
  const listOpening = useRef<(() => boolean) | null>(null);
  useLayoutEffect(() => {
    const { epoch, mode } = session;
    const workspace = db.activeWorkspace();
    listOpening.current = () =>
      session.epoch === epoch && session.mode === mode && db.activeWorkspace() === workspace;
    return () => {
      listOpening.current = null;
    };
  }, []);

  /** Apply a result only while this list still owns the opening and no
   * newer refresh has started. */
  const refreshSeq = useRef(0);
  const refresh = useCallback(() => {
    const opening = listOpening.current;
    if (!opening?.()) return;
    const sameSession = session.captureIdentity();
    const seq = ++refreshSeq.current;
    const current = () =>
      listOpening.current === opening && opening() &&
      sameSession() && seq === refreshSeq.current;
    // Both reads are needed: without anchors a Room can look like a person.
    void Promise.all([db.listChats(), db.listGroups()]).then(
      ([rows, anchors]) => {
        if (!current()) return;
        const drawn = new Set(rows.map(row => row.peerId));
        setList({
          chats: rows,
          rooms: new Map(anchors
            .filter(anchor => drawn.has(anchor.groupId))
            .map(anchor => [anchor.groupId, anchor] as const)),
          listState: 'ready',
        });
      },
      () => {
        if (current()) setList(previous => ({ ...previous, listState: 'failed' }));
      },
    );
    void db.unreadCounts().then(
      counts => {
        if (!current()) return;
        setUnread(counts);
        for (const listener of unreadListeners) listener(counts);
      },
      () => {
        // Marks are an enhancement: a list without them still works.
      },
    );
    void db.listDrafts().then(
      byPeer => {
        if (current()) setDrafts(byPeer);
      },
      () => {
        // The unread mark's own quiet posture: a list without draft
        // prefixes still shows every conversation.
      },
    );
    void db.unreadRoomBodies().then(
      byRoom => {
        if (!current()) return;
        const hit = new Set<string>();
        for (const [peerId, bodies] of Object.entries(byRoom)) {
          for (const body of bodies) {
            // parseEnvelope, not the row's shape: parse-permissive on the
            // way in, but the badge itself asserts a fact ("you were
            // mentioned"), so only a well-formed mention whose `who` names
            // MY account may light it. `@you` rendering makes the same
            // check in the thread; the two can therefore never disagree.
            const envelope = parseEnvelope(body);
            if (
              envelope?.tcm === 'mention' &&
              envelope.who.includes(profile.userId)
            ) {
              hit.add(peerId);
              break;
            }
          }
        }
        setMentioned(hit);
      },
      () => {
        // The unread marks' own quiet posture: a list that cannot read the
        // table still shows every conversation.
      },
    );
    void db.listBlockedPeers().then(
      ids => {
        if (current()) setBlockedIds(new Set(ids));
      },
      () => {
        // Same quiet posture as the unread marks: a list that cannot read the
        // table still shows every conversation, and enforcement does not live
        // here anyway.
      },
    );
    setWsState(messaging.wsState);
    setMirrorStale(messaging.isBlockNotificationMirrorStale());
    // My own id is the mention check's constant; everything else here reads
    // fresh on every call.
  }, [profile.userId]);

  // ONE COALESCED REQUERY WINDOW per notify burst.
  // Under the wide shell this list is LIVE beside an open thread, and
  // messaging.notify() fires on every receipt, inbound frame, socket
  // transition and attachment tick — subscribed raw, a draining backlog
  // cost one full list requery (listChats + listGroups + three more reads)
  // PER notify, doubled against the thread's own requeries.
  // useCoalescedSubscribe gives the profile and composer screens the same
  // coalescing behavior; the
  // screen's own mutations (delete/block/unblock) keep calling refresh()
  // directly and are not delayed.
  useCoalescedSubscribe(refresh, REFRESH_DEBOUNCE_MS);
  // A conversation's read mark, written beside this list, reads it again.
  useEffect(() => subscribeRead(refresh), [refresh]);

  // Colour alone cannot carry connection state, so the marker always travels
  // with the word.
  const connection = {
    open: { label: 'Connected', mark: t.color.pine, ink: t.color.inkMuted },
    connecting: {
      label: 'Connecting…',
      mark: t.color.warningMark,
      ink: t.color.warningInk,
    },
    closed: {
      // Named consequence, not a state: nothing typed is lost while closed.
      label: 'Offline — sends when you reconnect',
      mark: t.color.warningMark,
      ink: t.color.inkMuted,
    },
  }[wsState];

  /**
   * FIELD MODE, ON THE FIRST SCREEN. Derived from the same
   * getters Settings reads, so it cannot go stale and cannot disagree with
   * the chip; the router is not keep-alive, so this list remounts on every
   * return from Settings and the read is taken again.
   *
   * The precedence under the title is a strict order: a connection problem
   * outranks everything, then Field Mode, then nothing. In a coerced session
   * the derivation lands on Off — the same answer the Settings chip gives at
   * the same moment — so this line is the same fact at a second address, not
   * a new one, and adds no discriminator.
   */
  const fieldModeOn = useFieldModeActive();
  const showFieldMode = wsState === 'open' && fieldModeOn;

  const openChat = useCallback(
    (peerId: string) => {
      setMenu(null);
      // The thread reads the previous stamp before it clears unread state.
      // Writing here races that read, including in the retained wide pane.
      onOpenChat(peerId);
    },
    [onOpenChat],
  );

  const shareSelfId = useCallback(
    (anchor: ShareAnchor) => {
      void (async () => {
        try {
          // `message` only: adding a `url` makes iOS rank Safari above
          // Messages, and this id is meant for one person, not a post.
          await shareWithAnchor(
            { message: shareIdMessage(profile.userId) },
            anchor,
          );
        } catch {
          // Dismissing the sheet is not a failure.
        }
      })();
    },
    [profile.userId],
  );

  /**
   * The unread counts and the conversations already asked about, held as
   * refs so `changeMenu` can stay IDENTITY-STABLE. The
   * memoised row compares its props: a callback rebuilt whenever unread or
   * inbound changed would re-render every row in the list each time a
   * drawer opened, which is the exact defect the memo exists to prevent —
   * and `ChatListScreen.test.tsx` catches it.
   */
  const unreadRef = useRef(unread);
  useEffect(() => {
    unreadRef.current = unread;
  }, [unread]);
  const askedInbound = useRef(new Set<string>());
  const changeMenu = useCallback((peerId: string, next: RowMenu) => {
    if (deleteInFlight.current) return;
    setMenu(next === 'none' ? null : { peerId, step: next });
    // The one question the drawer cannot answer from what is already on
    // screen. Asked once per conversation per mount, and never for a
    // row that is already unread — unread IS inbound.
    if (next !== 'actions') return;
    if ((unreadRef.current[peerId] ?? 0) > 0) return;
    // Already proven, this run (see `inboundSeen`). Set in the same handler
    // as the menu itself, so the two land in one render and the drawer's
    // first paint is already the final one.
    if (inboundSeen.has(peerId)) {
      setInbound(prev =>
        prev[peerId] === true ? prev : { ...prev, [peerId]: true },
      );
      return;
    }
    if (askedInbound.current.has(peerId)) return;
    askedInbound.current.add(peerId);
    void db
      .listMessages(peerId)
      .then(rows => {
        const answered = rows.some(row => row.direction === 'in');
        if (answered) inboundSeen.add(peerId);
        setInbound(prev => ({ ...prev, [peerId]: answered }));
      })
      .catch(() => {
        // Unreadable means unknown, and unknown withholds: the row is never
        // offered on a guess. Asking again is allowed — the failure was the
        // read's, not the conversation's.
        askedInbound.current.delete(peerId);
      });
  }, []);

  /**
   * Pin, or unpin with null. Local to this workspace like everything else on
   * a chats row — never sent, so the person pinned is never told, and a pin
   * made under duress pins a decoy row while nothing real moves.
   */
  const pinChat = useCallback(
    async (peerId: string, at: number | null) => {
      try {
        await db.setPinned(peerId, at);
      } catch {
        return false;
      }
      setMenu(null);
      refresh();
      return true;
    },
    [refresh],
  );

  /**
   * Put the mark back on a conversation I have already read. This device
   * only: `syncThreadRead` propagates READ to my siblings and there is no
   * inverse envelope — a fact, not a defect, and nothing here claims
   * otherwise.
   */
  const markUnread = useCallback(
    async (peerId: string) => {
      try {
        await db.markChatUnread(peerId);
      } catch {
        return false;
      }
      setMenu(null);
      refresh();
      // Queued so it survives the drawer leaving the tree, the same way the
      // delete and block announcements are.
      AccessibilityInfo.announceForAccessibilityWithOptions(COPY.markedUnread, {
        queue: true,
      });
      return true;
    },
    [refresh],
  );

  const deleteChat = useCallback(
    async (peerId: string) => {
      const opening = listOpening.current;
      if (!opening?.()) return;
      const sameSession = session.captureIdentity();
      const current = () => opening() && sameSession();
      let isRoom: boolean;
      try {
        // Routed on the anchor read NOW, not on render-time state: a room
        // must reach deleteGroup and NEVER deleteChat
        // — deleteChat on a room id deletes the room's messages
        // but spares its queued fan-out legs (their peerId is a MEMBER, not
        // the room, and `localMsgId IS NULL` protects them), so they keep
        // transmitting after the room is gone. deleteGroup finds the legs
        // through localMsgId and takes them with the room.
        isRoom = (await db.getGroup(peerId)) !== null;
        if (!current()) return;
        await (isRoom ? db.deleteGroup(peerId) : db.deleteChat(peerId));
        if (!current()) return;
        // The purge erased this conversation's outbox rows; drop their
        // in-flight entries so they do not keep the retry timer armed.
        await messaging.pruneInflight();
      } catch {
        return current() ? false : undefined;
      }
      if (!current()) return;
      setMenu(null);
      refresh();
      // Queued so the announcement survives the row leaving the tree.
      AccessibilityInfo.announceForAccessibilityWithOptions(
        isRoom ? COPY.roomDeleted : COPY.deleted,
        { queue: true },
      );
      return true;
    },
    [refresh],
  );

  const confirmDelete = useCallback(
    (peerId: string) => {
      if (deleteInFlight.current) return;
      deleteInFlight.current = true;
      setDeleting(true);
      return deleteChat(peerId).finally(() => {
        deleteInFlight.current = false;
        setDeleting(false);
      });
    },
    [deleteChat],
  );

  /**
   * Both writes go through messaging, never straight to the database: messaging
   * owns the hot-path Set that actually suppresses the beacons, and its
   * notify() is what makes the open thread agree with this list.
   */
  const blockPeer = useCallback(
    async (peerId: string) => {
      try {
        await messaging.blockPeer(peerId);
      } catch {
        return false;
      }
      setMenu(null);
      refresh();
      // The block IS enforced in-app, but if its lock-screen mirror
      // could not be written the announcement must say so rather than claim a
      // silence this device cannot yet keep.
      const partial = messaging.isBlockNotificationMirrorStale();
      // Queued so it survives the drawer leaving the tree.
      AccessibilityInfo.announceForAccessibilityWithOptions(
        partial ? BLOCK.partialMirror : BLOCK.blockedAnnounce,
        { queue: true },
      );
      return true;
    },
    [refresh],
  );

  const unblockPeer = useCallback(
    async (peerId: string) => {
      try {
        await messaging.unblockPeer(peerId);
      } catch {
        return false;
      }
      setMenu(null);
      refresh();
      // unblockPeer now awaits its mirror reconcile, so
      // this read is the settled truth — and an unblock the lock screen has
      // not heard about must not be announced as ordinary success while the
      // extension keeps silencing the person the owner just let back in.
      const partial = messaging.isBlockNotificationMirrorStale();
      AccessibilityInfo.announceForAccessibilityWithOptions(
        partial ? BLOCK.partialUnblockMirror : BLOCK.unblockedAnnounce,
        { queue: true },
      );
      return true;
    },
    [refresh],
  );

  // The one-time naming nudge: owed while the account is nameless AND
  // unanswered, whatever the list holds. Read once per mount — the answer
  // only ever moves one way. The App Lock nudge is read in the same pass and
  // committed in the same batch, so the two answers land together: naming
  // first, and the lock nudge never paints for a frame before the naming
  // answer arrives to hide it.
  const [nudge, setNudge] = useState(false);
  const [lockNudge, setLockNudge] = useState(false);
  /** The one-time notice about what earlier versions left (see
   * LegacyNotice). Read once per mount; answering it settles it. */
  const [legacyNotice, setLegacyNotice] = useState(false);
  useEffect(() => {
    let live = true;
    void legacyNoticeDue().then(
      due => {
        if (live) setLegacyNotice(due);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  /** The refusal variant of that notice: shown while the deletion refusal
   * stands, whatever this device lists (see refusalNoticeKind). Read once
   * per mount. */
  const [refusedNotice, setRefusedNotice] = useState<'review' | 'unseen' | null>(null);
  useEffect(() => {
    if (!deletionRefusedForMachines) {
      setRefusedNotice(null);
      return;
    }
    let live = true;
    void refusalNoticeKind().then(
      kind => {
        if (live) setRefusedNotice(kind);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [deletionRefusedForMachines]);
  const settleLegacyNotice = useCallback(() => {
    setLegacyNotice(false);
    void db.saveLegacyNoticeDismissed(Date.now()).catch(() => undefined);
  }, []);
  const reviewLegacyAgents = useCallback(() => {
    // Opening the section IS the one showing, as for the other notices.
    settleLegacyNotice();
    onOpenLegacyAgents?.();
  }, [onOpenLegacyAgents, settleLegacyNotice]);
  /** The store build the soft update card is owed for, or null. Read in the
   * same pass and committed in the same batch as the other two, so the
   * three answers land together and no card paints for a frame before a
   * higher-priority one arrives to hide it. */
  const [softUpdate, setSoftUpdate] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      const naming = namingNudgeDue(profile, false)
        ? namingNudgeDue(
            profile,
            // An unreadable answer counts as answered: a nudge that cannot
            // settle must not show.
            await isNamingSettled().catch(() => true),
          )
        : false;
      const lockDue = await lockNudgeDue().catch(() => false);
      const softLatest = await softUpdateDue();
      if (!live) return;
      setNudge(naming);
      setLockNudge(lockDue);
      setSoftUpdate(softLatest);
    })();
    // The gate's answer can arrive AFTER this list mounted — the foreground
    // check is throttled to once per six hours and lands whenever it lands
    // — so the card is re-read on a decision change rather than at mount
    // only. The other two nudges have no such event: their answers are on
    // disk before the list exists.
    const off = updateGate.subscribe(() => {
      void (async () => {
        const softLatest = await softUpdateDue();
        if (live) setSoftUpdate(softLatest);
      })();
    });
    return () => {
      live = false;
      off();
    };
  }, [profile]);
  const skipSoftUpdate = useCallback(() => {
    const latest = softUpdate;
    setSoftUpdate(null);
    if (latest !== null) void dismissSoftUpdate(latest).catch(() => undefined);
  }, [softUpdate]);
  const settleNudge = useCallback(() => {
    setNudge(false);
    void skipNaming().catch(() => undefined);
  }, []);
  const addName = useCallback(() => {
    // Opening the profile IS the one showing: the nudge has done its job
    // whether or not a name gets saved there.
    settleNudge();
    onOpenProfile();
  }, [onOpenProfile, settleNudge]);
  const skipLockNudge = useCallback(() => {
    setLockNudge(false);
    void settleLockNudge().catch(() => undefined);
  }, []);
  const openAppLock = useMemo(
    () =>
      onOpenAppLock
        ? () => {
            // Same rule as addName: the one showing is spent by opening
            // Settings, whether or not a code gets set there.
            skipLockNudge();
            onOpenAppLock();
          }
        : undefined,
    [onOpenAppLock, skipLockNudge],
  );

  const filtering = chats.length >= FILTER_FROM;
  const trimmedQuery = query.trim();

  const selectScope = useCallback((next: ChatScope) => {
    if (deleteInFlight.current) return;
    setMenu(null);
    setScope(next);
  }, []);

  // After deleting the last chat there is no filter bar. A new chat should
  // be visible as soon as it arrives, even if a filter was selected before.
  useEffect(() => {
    if (listState === 'ready' && !filtering) {
      setScope('all');
      setQuery('');
    }
  }, [filtering, listState]);

  const matches = useMemo(() => {
    if (!filtering || trimmedQuery === '') return chats;
    // Rows already on this device only. Uppercased so a typed id tail matches
    // the stored id; no request is ever made. A room matches on its anchor's
    // name — the name its row actually shows.
    const needle = trimmedQuery.toUpperCase();
    return chats.filter(
      chat =>
        (chat.localName ?? '').toUpperCase().includes(needle) ||
        (chat.displayName ?? '').toUpperCase().includes(needle) ||
        (rooms.get(chat.peerId)?.name ?? '').toUpperCase().includes(needle) ||
        chat.peerId.includes(needle),
    );
  }, [chats, filtering, rooms, trimmedQuery]);

  // Filter the already ordered snapshot, keeping pinned chats first. The
  // Unread count reflects a typed search without changing the tab's total.
  const unreadMatches = useMemo(
    () => matches.filter(chat => (unread[chat.peerId] ?? 0) > 0),
    [matches, unread],
  );
  const visible = useMemo(() => {
    if (scope === 'unread') return unreadMatches;
    if (scope === 'groups') return matches.filter(chat => rooms.has(chat.peerId));
    return matches;
  }, [matches, rooms, scope, unreadMatches]);

  // The header element MUST keep its identity across renders that do not
  // change it, or FlatList remounts the filter and the keyboard drops mid-word.
  const header = useMemo(
    () =>
      chats.length === 0 ? null : (
        <View>
          {/* The naming nudge heads a list that already has conversations:
              the existing nameless account is exactly who it is for. */}
          {nudge ? (
            <NamingNudge placement="list" onAdd={addName} onSkip={settleNudge} />
          ) : lockNudge ? null : softUpdate !== null ? (
            // Last in the chain on purpose: naming and the lock code are
            // one-time asks about this account's own safety, and a newer
            // build on the store can wait a launch behind either.
            <UpdateNudge
              placement="list"
              url={storeUrl(updateGate.policy)}
              onSkip={skipSoftUpdate}
            />
          ) : null}
          {/* No list heading and no New group entry: the tab already names
              the list, and New chat offers New group. */}
          {filtering ? (
            <>
              <FilterField value={query} onChange={setQuery} />
              <ScopePicker
                selected={scope}
                unreadCount={unreadMatches.length}
                onSelect={selectScope}
              />
            </>
          ) : null}
          {/* The lock code invitation is a row under the Search field, after
              the naming nudge's answer, as before. */}
          {!nudge && lockNudge ? (
            <LockNudge onOpen={openAppLock} onSkip={skipLockNudge} />
          ) : null}
        </View>
      ),
    [
      addName,
      chats.length,
      filtering,
      lockNudge,
      nudge,
      openAppLock,
      query,
      scope,
      selectScope,
      settleNudge,
      skipLockNudge,
      skipSoftUpdate,
      softUpdate,
      unreadMatches.length,
    ],
  );

  // blockedIds belongs here or FlatList will not repaint the row whose time
  // column and drawer both depend on it; rooms for the same reason — an
  // anchor arriving after the first paint renames the row.
  const listExtra = useMemo(
    () => ({
      menu,
      unread,
      blockedIds,
      rooms,
      mentioned,
      selectedPeerId,
      drafts,
      inbound,
    }),
    [
      menu,
      unread,
      blockedIds,
      rooms,
      mentioned,
      selectedPeerId,
      drafts,
      inbound,
    ],
  );
  /** Where New chat lives: Android keeps the round button at the bottom;
   * iOS puts a button at the header's trailing edge. Read at render, like
   * every other platform branch in the app. */
  const composeAsFab = Platform.OS === 'android';
  /** An empty list's own New chat button replaces both compose controls.
   * Only a successful empty read counts: while the list loads, or after a
   * failed read, the compose control stays so a chat can always be started. */
  const emptyShown = listState === 'ready' && chats.length === 0;
  const listInset = useMemo(() => {
    // Only a floating button needs the list to end above it.
    const clearance = composeAsFab
      ? FAB_BOTTOM + FAB_SIZE + t.space.s6
      : t.space.s6;
    return { paddingBottom: clearance, indicator: { bottom: clearance } };
  }, [composeAsFab, t]);

  /**
   * SCROLL MEMORY, in three parts.
   *
   * The offset is remembered in module scope (see `lastOffset`), forgotten
   * when the account changes, and put back EXACTLY ONCE — after the first
   * render that actually has rows. Once, not on every requery: a restore
   * per refresh would fight the person's own scrolling for as long as a
   * backlog takes to drain, which is precisely when someone is scrolling.
   *
   * `scrollToOffset` on the ref rather than the `contentOffset` prop: the
   * prop's Android support is not something to bet a release on, and the
   * list clamps an offset past its own end, so a shorter list simply lands
   * at its end instead of somewhere impossible.
   *
   * That same clamp is why the restore is armed by the effect and FIRED
   * from `onContentSizeChange`: before the list has measured, its content
   * size is zero and every offset clamps to the top.
   */
  const listRef = useRef<FlatList<db.ChatRow>>(null);
  const restored = useRef(false);
  /** Armed by the effect below, drained by `onContentSizeChange`. */
  const pendingRestore = useRef(false);
  // Read at the first render of this mount, before any effect can restore
  // from it: a different account — or the same account's other session —
  // inherits nothing. Guarded by its own ref so a re-render cannot re-zero
  // an offset this session has since written.
  const ownerChecked = useRef(false);
  if (!ownerChecked.current) {
    ownerChecked.current = true;
    const owner = `${session.mode}:${profile.userId}`;
    if (offsetOwner !== owner) {
      offsetOwner = owner;
      lastOffset = 0;
      inboundSeen.clear();
    }
  }
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      lastOffset = event.nativeEvent.contentOffset.y;
    },
    [],
  );
  const rowCount = visible.length;
  useEffect(() => {
    if (restored.current || listState !== 'ready' || rowCount === 0) return;
    restored.current = true;
    if (lastOffset > 0) pendingRestore.current = true;
  }, [listState, rowCount]);
  /**
   * WHERE THE RESTORE ACTUALLY FIRES. The effect above only ARMS it.
   *
   * A scroll offset set against a list that has not measured yet is a no-op:
   * the underlying scroll view clamps every offset to its own content size,
   * and at the commit that first has rows that size is still zero. Firing
   * there is how "comes back where you left it" silently stops holding on a
   * device while every jest assertion stays green — jest can see the call
   * and can never see where it landed. So the number waits here, for the
   * first report of a real content height, and is put back exactly once.
   */
  const onContentSizeChange = useCallback((_width: number, height: number) => {
    if (!pendingRestore.current || height <= 0) return;
    pendingRestore.current = false;
    listRef.current?.scrollToOffset({ offset: lastOffset, animated: false });
  }, []);

  // Stable across renders: the memoised row skips when its
  // props are unchanged, and that needs the callbacks — these five are
  // already useCallbacks — and this function to keep their identity.
  const renderRow = useCallback(
    ({ item, index }: { item: db.ChatRow; index: number }) => (
      <ConversationRow
        chat={item}
        room={rooms.get(item.peerId)}
        unread={(unread[item.peerId] ?? 0) > 0}
        unreadCount={unread[item.peerId] ?? 0}
        mentioned={mentioned.has(item.peerId)}
        blocked={blockedIds.has(item.peerId)}
        selected={item.peerId === selectedPeerId}
        divider={
          index < visible.length - 1 &&
          !unread[item.peerId] &&
          !unread[visible[index + 1]!.peerId]
        }
        menu={menu?.peerId === item.peerId ? menu.step : 'none'}
        deleting={deleting && menu?.peerId === item.peerId}
        draft={drafts[item.peerId]}
        // Unread IS inbound, so the question only reaches the read rows —
        // and undefined means "not answered yet", which the row reserves the
        // space for rather than guessing at.
        canMarkUnread={
          (unread[item.peerId] ?? 0) > 0 ? true : inbound[item.peerId]
        }
        onOpen={openChat}
        onMenu={changeMenu}
        onDelete={confirmDelete}
        onBlock={blockPeer}
        onUnblock={unblockPeer}
        onPin={pinChat}
        onMarkUnread={markUnread}
      />
    ),
    [
      blockPeer,
      blockedIds,
      changeMenu,
      confirmDelete,
      deleting,
      drafts,
      inbound,
      markUnread,
      menu,
      mentioned,
      openChat,
      pinChat,
      rooms,
      selectedPeerId,
      unblockPeer,
      unread,
      visible,
    ],
  );

  return (
    <View style={[styles.root, { backgroundColor: t.color.paperGround }]}>
      <AlpineBackdrop variant="inbox" />
      <HomeHeader
        title={COPY.title}
        titleRole="display"
        leading={
          <View
            style={[
              styles.appTile,
              { backgroundColor: t.color.bubbleOut, borderRadius: t.radius.small },
            ]}
          >
            <BrandMark size={7} color={t.color.onBubbleOut} />
          </View>
        }
        statusLine={
          /* Connection status needs attention only when it is not open. Keep the
             wrapper and its ws-<state> testID mounted for observation, but
             hide an empty wrapper from assistive technology so it does not
             add a meaningless navigation stop. */
          <View
            style={styles.connection}
            testID={`ws-${wsState}`}
            {...(wsState === 'open' && !showFieldMode
              ? {
                  accessibilityElementsHidden: true,
                  importantForAccessibility: 'no-hide-descendants' as const,
                }
              : {})}
          >
            {wsState === 'open' ? null : (
              <>
                <View
                  testID="ws-mark"
                  style={[
                    styles.connectionMark,
                    {
                      borderRadius: t.radius.tail,
                      backgroundColor: connection.mark,
                    },
                  ]}
                />
                <Text
                  numberOfLines={1}
                  style={[t.type.compactBody, { color: connection.ink }]}
                >
                  {connection.label}
                </Text>
              </>
            )}
            {showFieldMode ? (
              /* Pressable when the host wired a route, plain words when it
                 did not — the LockNudge's rule: no control may promise a
                 door this screen was not given. */
              <Pressable
                {...(onOpenSettings
                  ? {
                      onPress: onOpenSettings,
                      accessibilityRole: 'button' as const,
                      accessibilityLabel: FIELD_MODE_COPY.homeAction,
                    }
                  : {})}
                testID="home-fieldmode"
                style={({ pressed }) => [
                  styles.fieldMode,
                  {
                    borderRadius: t.radius.tail,
                    backgroundColor: pressed
                      ? t.color.pineWash
                      : 'transparent',
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={[t.type.compactBody, { color: t.color.pine }]}
                >
                  {FIELD_MODE_COPY.homeLabel}
                </Text>
              </Pressable>
            ) : null}
          </View>
        }
        right={
          composeAsFab || emptyShown ? null : (
            <Pressable
              onPress={onStartChat}
              accessibilityRole="button"
              accessibilityLabel={COPY.startTitle}
              testID="new-chat-header"
              style={({ pressed }) => [
                styles.headerCompose,
                {
                  width: t.layout.touchTarget,
                  height: t.layout.touchTarget,
                  borderRadius: t.radius.circle,
                  backgroundColor: pressed ? t.color.bubbleOutPressed : t.color.bubbleOut,
                },
              ]}
            >
              <Icon
                name="create-outline"
                size={t.layout.icon.header}
                color={t.color.onBubbleOut}
              />
            </Pressable>
          )
        }
      />

      {/* The standing, VISIBLE form of the partial-mirror
          warning. The announcements above speak once, to VoiceOver, at the
          moment of the action; this stays for everyone, survives a relaunch
          (the flag is durable-seeded), and leaves with the reconcile that
          finally rewrites the file. */}
      {mirrorStale ? (
        <View style={{ paddingHorizontal: t.layout.gutter }}>
          <InlineError message={BLOCK.mirrorStale} testID="block-mirror-stale" />
        </View>
      ) : null}

      {refusedNotice !== null ? (
        <View style={[styles.clamp, { maxWidth: t.layout.contentMax }]}>
          <LegacyNotice
            title={LEGACY_NOTICE_COPY.refusedTitle}
            body={
              refusedNotice === 'unseen'
                ? LEGACY_NOTICE_COPY.refusedUnseen
                : LEGACY_NOTICE_COPY.refusedBody
            }
            // Settings holds nothing to act on for a machine this device
            // has no record of, so that notice leads nowhere.
            {...(refusedNotice === 'review' && onOpenLegacyAgents
              ? { onReview: onOpenLegacyAgents }
              : {})}
          />
        </View>
      ) : legacyNotice && onOpenLegacyAgents ? (
        <View style={[styles.clamp, { maxWidth: t.layout.contentMax }]}>
          <LegacyNotice
            onReview={reviewLegacyAgents}
            onSkip={settleLegacyNotice}
          />
        </View>
      ) : null}

      {listState === 'failed' ? (
        <View style={[styles.clamp, { maxWidth: t.layout.contentMax, paddingHorizontal: t.layout.gutter }]}>
          <InlineError message={COPY.loadFailed} />
          <View style={styles.loadAction}>
            <TextAction
              label={COPY.loadRetry}
              testID="rooms-load-retry"
              onPress={() => {
                setList(previous => ({ ...previous, listState: 'loading' }));
                refresh();
              }}
            />
          </View>
        </View>
      ) : null}

      <FlatList
        data={visible}
        extraData={listExtra}
        // THE READING COLUMN. Width only, and the
        // same clamp CallsScreen uses, so switching tabs changes the word
        // and not the measure. It never engages below 520pt, so no phone
        // moves; on a medium window — iPad portrait, Split View, most
        // Android tablets in portrait, the class that gets no pane
        // projection at all — 72pt rows stop being painted across the whole
        // glass. The FAB is deliberately OUTSIDE this: it hangs off the
        // window, or it drifts into the middle of a tablet's screen.
        style={[styles.clamp, { maxWidth: t.layout.contentMax }]}
        keyExtractor={chat => chat.peerId}
        keyboardShouldPersistTaps="handled"
        // On Android the round button floats over the list's bottom edge:
        // the content ends one FAB-clearance above it, so the last row — and
        // the Block/Delete drawer it opens — scrolls clear of the disc
        // instead of sitting under it. The indicator is inset by the same
        // amount.
        contentContainerStyle={listInset}
        scrollIndicatorInsets={listInset.indicator}
        ListHeaderComponent={header}
        ListFooterComponent={visible.length > 0 ? EncryptionNote : null}
        ref={listRef}
        // The place the list was left, written cheaply and restored once
        //. 100 ms is the same window the refresh coalescing holds:
        // often enough that a fast flick is remembered accurately, rare
        // enough that scrolling costs nothing.
        onScroll={onScroll}
        scrollEventThrottle={100}
        // The restore's real trigger: an offset set before the list has a
        // content size is clamped to nothing (see `onContentSizeChange`).
        onContentSizeChange={onContentSizeChange}
        ListEmptyComponent={
          // Only a successful read can tell us what is empty. A
          // filter that matched nothing is a different question and only
          // reachable once there are rows, so it sits inside the gate.
          listState !== 'ready' ? null : filtering && trimmedQuery !== '' ? (
            // The empty state is reserved for genuinely having nobody; a
            // search that matched nothing is not that. It offers the one
            // thing that can help: starting the chat that is not here.
            <View style={styles.noMatch} testID="chat-search-empty">
              <Text
                style={[
                  t.type.body,
                  styles.noMatchLine,
                  { color: t.color.inkMuted },
                ]}
              >
                {COPY.noMatch}
              </Text>
              <TextAction
                label={COPY.startTitle}
                onPress={onStartChat}
                testID="chat-search-new-chat"
              />
            </View>
          ) : filtering && scope !== 'all' ? (
            <View style={styles.noMatch} testID="inbox-scope-empty">
              <Text
                style={[
                  t.type.body,
                  styles.noMatchLine,
                  { color: t.color.inkMuted },
                ]}
              >
                {scope === 'unread' ? COPY.noUnread : COPY.noGroups}
              </Text>
              <TextAction
                label={COPY.showAll}
                onPress={() => selectScope('all')}
                testID="inbox-scope-reset"
              />
            </View>
          ) : (
            <EmptyChats
              profile={profile}
              onShare={shareSelfId}
              onStartChat={onStartChat}
              nudge={
                nudge ? (
                  <NamingNudge
                    placement="empty"
                    onAdd={addName}
                    onSkip={settleNudge}
                  />
                ) : softUpdate !== null ? (
                  // No App Lock card here: it waits for the first chat.
                  <UpdateNudge
                    placement="empty"
                    url={storeUrl(updateGate.policy)}
                    onSkip={skipSoftUpdate}
                  />
                ) : null
              }
            />
          )
        }
        renderItem={renderRow}
      />

      {/* Android's way to reach someone new. A flat pine circle on the
          paper — no shadow, no float; it reads as furniture, not a layer. */}
      {composeAsFab && !emptyShown ? (
        <Pressable
          onPress={onStartChat}
          accessibilityRole="button"
          accessibilityLabel={COPY.startTitle}
          testID="new-chat-fab"
          style={({ pressed }) => [
            styles.fab,
            {
              right: t.layout.gutter,
              borderRadius: t.radius.circle,
              backgroundColor: pressed ? t.color.pinePressed : t.color.pine,
            },
          ]}
        >
          {/* Frozen against Dynamic Type (the Icon default): the disc is a
              fixed 56pt, and the label carries the meaning at any size. */}
          <Icon
            name="create-outline"
            size={t.layout.icon.header}
            color={t.color.onPine}
          />
        </Pressable>
      ) : null}
    </View>
  );
}

/** The Chats tab subscribes here to the counts each refresh reads. */
ChatListScreen.subscribeUnread = subscribeUnread;
/** A conversation calls this once its read mark is written. */
ChatListScreen.refreshUnread = refreshUnread;
/** Who reads the counts again when it does. */
ChatListScreen.subscribeRead = subscribeRead;

const styles = StyleSheet.create({
  root: { flex: 1 },
  appTile: {
    width: 34,
    height: 34,
    marginRight: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },

  connection: { flexDirection: 'row', alignItems: 'center', marginTop: 2 },
  connectionMark: { width: 6, height: 6, marginRight: 6 },
  /** The Field Mode line's own press box, inside the status row. Negative
   * inset so the words stay on the header's grid while the target grows. */
  fieldMode: { marginLeft: -6, paddingHorizontal: 6, paddingVertical: 2 },

  filterWrap: { paddingTop: 12, paddingBottom: 12 },
  filterClear: { alignItems: 'center', justifyContent: 'center' },
  scopeRow: { flexDirection: 'row', flexWrap: 'wrap', paddingBottom: 10 },
  scopeTarget: { justifyContent: 'center', maxWidth: '100%' },
  scopePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  scopeLabel: { flexShrink: 1 },
  scopeBadge: { minWidth: 19, paddingHorizontal: 4, alignItems: 'center' },
  encryptionNote: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    padding: 20,
  },
  noteText: { flexShrink: 1, textAlign: 'center' },

  row: { flexDirection: 'row', alignItems: 'center' },
  rowGap: { alignItems: 'center' },
  rowBody: { flex: 1 },
  /** The name and the time on one baseline. */
  rowTopLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  rowName: { flexShrink: 1 },
  rowTime: { marginLeft: 8 },
  rowPreviewLine: { flexDirection: 'row', alignItems: 'center' },
  rowPreview: { flex: 1 },
  /** minWidth/minHeight, never a fixed box: the @ glyph scales with the
   * person's text size and the pill grows around it instead of clipping. */
  mentionBadge: {
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 8,
  },
  /** A floor, never a fixed box, so the number grows with the person's text
   * size and "99+" fits; one digit gives a round badge. */
  unreadBadge: {
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 8,
  },

  rowDrawer: { width: '100%' },
  /** The second confirm line sits under the first, in the same measure. */
  rowConfirmAlso: { marginTop: 6 },
  rowConfirmBody: { marginTop: 8 },
  confirmActions: { flexDirection: 'row', alignItems: 'center', marginTop: 12 },
  /** The kit's compact OutlineButton beside the TextAction: only the gap
   * between them is this screen's. */
  confirmDelete: { marginLeft: 8 },

  noMatch: { marginTop: 24, alignItems: 'center' },
  noMatchLine: { textAlign: 'center' },
  loadAction: { alignItems: 'flex-start' },

  /** Full width until contentMax caps it — CallsScreen's own expression. */
  clamp: { width: '100%', alignSelf: 'center' },

  fab: {
    position: 'absolute',
    bottom: FAB_BOTTOM,
    width: FAB_SIZE,
    height: FAB_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  /** The header's New chat button. */
  headerCompose: {
    alignItems: 'center',
    justifyContent: 'center',
  },

  emptyState: { marginTop: 40, alignItems: 'center' },
  emptyTitle: { marginTop: 20, textAlign: 'center' },
  emptyBody: { marginTop: 8, width: 280, textAlign: 'center' },
  emptyActions: { marginTop: 20, width: 280, gap: 12 },
  /** An action row: the disc, then the words, centred under the button. */
  emptyQrButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingHorizontal: 16,
  },
  actionDisc: { alignItems: 'center', justifyContent: 'center' },
  emptyQrLabel: { flexShrink: 1 },
  emptyQr: { marginTop: 20, width: 280 },
  /** The ID's own type, large enough to read out one group of four at a time. */
  emptyOwnId: { textAlign: 'center' },
  emptyIdActions: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 4,
    marginTop: 4,
  },

  lockRow: { flexDirection: 'row', alignItems: 'stretch' },
  lockRowMark: { alignItems: 'center', justifyContent: 'center' },
  /** The words, Set up and Not now, beside the glyph. */
  lockRowRest: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  lockRowBody: { flex: 1 },
  lockRowClose: { alignItems: 'center', justifyContent: 'center' },

  nudgeEmpty: { marginTop: 24, width: 280 },
  nudgeList: { marginTop: 8, marginBottom: 12 },
  nudgeBody: { marginTop: 6, marginBottom: 4 },
  nudgeActions: { flexDirection: 'row', gap: 4, marginLeft: -8, marginTop: 4 },
});
