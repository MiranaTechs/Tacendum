import { foldRoster, ownerOnlyPolicy } from '@tacendum/shared/group-fold';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  findNodeHandle,
  Keyboard,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ACCOUNTS_COPY } from '../accountsCopy';
import { ACCOUNTS_PHONE_COPY } from '../accountsPhoneCopy';
import { ACCOUNTS_USERNAME_COPY } from '../accountsUsernameCopy';
import * as db from '../db';
import { useKeyboardInset } from '../keyboardInset';
import { LINKING_COPY } from '../linkingCopy';
import {
  PickCancelled,
  PickDenied,
  PickTooLarge,
  pickImageFile,
  releasePickedImageFile,
  withPhotoPick,
} from '../media';
import { ID_LENGTH, idAttempt, idProblem } from '../peerId';
import { personName, spellId, spokenPersonName } from '../person';
import { PHONE_UI_ENABLED } from '../phoneUi';
import * as qr from '../qr';
import {
  classifyReach,
  groupId,
  groupIdLines,
  insertedRun,
  smartPastedIds,
  type Reach,
} from '../reachClassifier';
import { session } from '../session';
import { useTheme } from '../theme';
import { useReduceMotion } from '../useReduceMotion';
import { USERNAME_UI_ENABLED } from '../usernameUi';
import { usePaneWidth } from '../windowClass';
import { Avatar } from '../ui/Avatar';
import { Icon } from '../ui/Icon';
import { InfoDisclosure } from '../ui/InfoDisclosure';
import { useCoalescedSubscribe } from '../ui/useCoalescedSubscribe';
import {
  InlineError,
  InlineNotice,
  OutlineButton,
  PrimaryButton,
  TextAction,
} from '../ui/primitives';
import * as recipes from '../ui/recipes';
import { askCameraAgainAndroid, cameraAfterEmptyScan } from './startChat/cameraAccess';
import { FoundCard } from './startChat/FoundCard';
import { ClearGlyph } from './startChat/glyphs';
import { EntryIcon, MyIdSection, StartChatRow, type MyIdCopy } from './startChat/MyIdSection';
import { ReachHint, type ReachHintProps } from './startChat/ReachHint';
import { LOOKUPS_PER_DAY, useReachLookup, type FindPhase, type PreflightFailure } from './startChat/useReachLookup';

interface Props {
  profile: db.ProfileRow;
  onBack: () => void;
  onOpenChat: (peerId: string) => void;
  onStartRoom?: () => void;
  /** "Link an email" from a find answer. Receives the field's text, so the
   * way back can put it in the field again. */
  onOpenAccountEmail?: (draft: string) => void;
  /** The field's text, handed back after the Link-an-email detour. Seeds the
   * field once, as typed text; nothing is looked up until Find. */
  initialDraft?: string;
}

/**
 * Every pin-neutral string on this screen. (The username class's words live
 * in its own deck and are chosen at render time, only under its pin.)
 *
 * The profile and start screens share `qrShow` and `qrHide` so they offer
 * the same words for showing and hiding the QR code.
 */
export const COPY = {
  title: 'New chat',
  cancel: 'Cancel',
  fieldLabel: 'ID or email',
  fieldLabelWithUsername: 'Username, ID or email',
  fieldHint: 'Type it exactly as they gave it to you.',
  newRoom: 'New group',
  people: 'People in your chats',
  clear: 'Clear',

  kindId: 'Tacendum ID',
  theirIdTitle: 'Their ID',
  kindEmail: 'Email',
  kindSelf: 'That’s you',
  selfStatusId: 'My ID',
  selfStatusEmail: 'Your email',
  idCounter: (n: number) => `${n} of ${ID_LENGTH}`,
  idCompleteA11y: 'complete',
  idTooLongA11y: 'too long',
  idHasU: 'An ID never has the letter U',
  emailUnfinished: 'Finish the address',
  unknownHint: 'Not an ID or email yet',
  existingChat: (name: string) => `You already have a chat with ${name}`,
  existingRoom: (name: string | null) =>
    name ? `Your group “${name}”` : 'One of your groups',

  startButton: 'Message',
  openChat: 'Message',
  openChatA11y: (name: string) => `Message ${name}`,
  openRoom: 'Message',
  openRoomA11y: (name: string | null) => (name ? `Message the group ${name}` : 'Message'),
  findButton: 'Find',
  findA11yEmail: 'Find this email',
  findBusy: 'Finding…',
  checkingBusy: 'Checking…',

  pasteFilled: 'Found one ID in what you pasted. Check it with them before you tap Message.',
  qrFilled: 'Read from their QR code. Check the ID with them before you tap Message.',
  pasteMultiple:
    'That text has more than one Tacendum ID. Tacendum won’t guess which one is theirs — paste a message with a single ID.',
  pasteNotAnId:
    'That’s a web link, not a Tacendum ID. An ID is never part of a link — ask them to send it on its own.',
  selfNotice: 'Ask them for theirs, or let them scan your QR code.',
  showMyId: 'Show my QR code',

  errorOwnId: 'That’s your own ID. Ask them for theirs.',
  errorOwnEmail: 'That’s your own email. Ask them for theirs.',
  errorShort: (n: number) =>
    `That’s ${n} of ${ID_LENGTH} characters. Ask them for the whole ID.`,
  errorLong: (n: number) =>
    `That’s ${n} characters — a Tacendum ID is exactly ${ID_LENGTH}.`,
  errorU:
    'A Tacendum ID never contains the letter U. Check that character with them.',
  errorIncomplete: 'Enter the full ID exactly as it was shared with you.',
  errorLocal: 'Couldn’t open this chat. Try again.',
  errorUnknown: 'That isn’t an ID or an email. Check what they sent you.',
  errorEmailShape: 'That email address isn’t complete. Check it with them.',

  // ── Reading their QR ────────────────────────────────────────
  qrScan: 'Scan a QR code',
  qrPick: 'Scan from a photo',
  qrNone:
    'There’s no QR code in that photo. Choose the picture they sent you, or type their ID instead.',
  qrMultiple:
    'That photo has more than one QR code. Tacendum won’t guess which one is theirs — choose a photo with a single code.',
  qrNotAnId:
    'That QR code isn’t a Tacendum ID. It might be a Wi-Fi code or a web link — check you picked the right picture.',
  qrOwnId: 'That’s your own QR code. Ask them for theirs.',
  qrTooBig: 'That photo is too large to read. Choose a smaller one.',
  // Byte-identical to ProfileScreen.tsx — the same iOS condition must never
  // get two different sentences.
  qrPhotosDenied:
    'Tacendum doesn’t have access to your photos. You can turn it on in the system settings.',
  qrUnreadable: 'Tacendum couldn’t read that photo. Choose another one.',
  openSettings: 'Open system settings',
  // The Link-device sentence for the same condition, imported, never retyped.
  cameraFailed: LINKING_COPY.cameraFailed,
  cameraBroken: 'Tacendum couldn’t open the camera. Choose a photo of their QR code instead.',
  cameraRetry: 'Try again',

  // ── How people find each other ──────────────────────────────
  reachInfoLabel: 'How people find each other',
  infoNoDirectory:
    'Tacendum has no public directory. Start with a Tacendum ID or the exact email of someone who chose to be found.',
  infoNoDirectoryWithUsername:
    'Tacendum has no public directory. Start with a Tacendum ID, or use the exact username or email of someone who chose to be found.',
  reachInfoLine2: 'Ask them to open New chat and tap Show my QR code.',
  reachInfoLine3:
    'Scanning or pasting only fills in the field. Check the ID with them before you tap Message.',
  reachInfoScopeEmail:
    'An email finds only someone who verified it and chose to be found. Searches are limited each day.',

  // ── Find answers ────────────────────────────────────────────
  foundDevices: (n: number) => (n === 1 ? 'Account found · 1 device' : `Account found · ${n} devices`),
  foundStartA11y: (label: string) => `Message ${label}`,
  foundAnnounce: (label: string) => `Found ${label}`,
  foundNickname: (name: string) => `Private nickname · ${name}`,
  foundInfoLabel: 'Is this really them?',
  foundInfoEmail: [
    'Finding someone by email shows that an account answers to that address. It doesn’t prove who is holding it.',
    'To be sure it’s them, compare safety numbers in person or on a call. Being found changes who you can reach, never how much they are trusted.',
  ],
  missLine: 'No match. Check what they sent you. They may not have chosen to be found. You can ask for their QR code.',
  missInfoLabel: 'Why might this happen?',
  searchAgain: 'Try again',
  pacedMinute: 'Up to five searches a minute — wait a moment.',
  pacedDay: (n: number) =>
    `This device has sent today’s ${n} searches. Searches are shared by your linked devices and reset at midnight UTC.`,
  missInfoLeadEmail:
    'A miss can mean the email isn’t on Tacendum, its owner hasn’t chosen to be found or is recovering their account — or your searches for today are used up.',
  needsOwnEmail: 'To search, verify an email on your account first.',
  linkEmail: 'Link an email',
  findOffline: ACCOUNTS_COPY.failed,
  retry: 'Try again',

  // ── My ID ───────────────────────────────────────────────────
  myIdTitle: 'My ID',
  myIdSubtitle: 'So someone can add you',
  showOwnId: 'Show my QR code',
  hideOwnId: 'Hide my QR code',
  ownIdHint: 'Read it aloud in groups of four characters.',
  copyId: 'Copy ID',
  copyIdFailed: 'Couldn’t copy your ID. Try again.',
  shareId: 'Share ID',
  copied:
    'Copied. Paste it into a message or read it aloud in groups of four characters.',
  myIdInfoLabel: 'Who should have your ID',
  myIdInfo: [
    'Give your ID only to people you trust. Anyone who has it can start a chat with you.',
    'Share the written ID or let them scan your QR code.',
  ],
  // The share text itself is `shareIdMessage` (peerId.ts): one helper, so
  // every surface sends the ID on a line of its own.

  // ── Your QR (read by ProfileScreen) ─────────────────────────
  qrShow: 'Show QR code',
  qrHide: 'Hide QR code',
} as const;

const MY_ID_COPY: MyIdCopy = {
  title: COPY.myIdTitle,
  subtitle: COPY.myIdSubtitle,
  show: COPY.showOwnId,
  hide: COPY.hideOwnId,
  ownIdHint: COPY.ownIdHint,
  copyId: COPY.copyId,
  shareId: COPY.shareId,
  copied: COPY.copied,
  copyFailed: COPY.copyIdFailed,
  infoLabel: COPY.myIdInfoLabel,
  info: COPY.myIdInfo,
};

/** How long letter-led or unknown text must rest before the row names it:
 * typing an email must not be called a username from its first letter. */
const SETTLE_MS = 600;
/** Room above My ID when an opening scrolls it into view. */
const MY_ID_SCROLL_MARGIN = 16;
/** The clear button's square, and the field's right padding while it shows. */
const CLEAR_SIZE = 44;

/** The grouping `idProblem` ignores, so the count counts what it counts. */
const GROUPING = /[\s\-_.,:;/|()[\]]/g;

function typedLength(raw: string): number {
  return raw.replace(GROUPING, '').length;
}

/** Why an ID was refused, said specifically enough to act on. Judged on the
 * ID ATTEMPT, not the whole field: a sentence pasted around a short ID used
 * to earn "never contains the letter U" — for the U in Tacendum. */
function idError(raw: string): string {
  const attempt = idAttempt(raw);
  const n = typedLength(attempt);
  switch (idProblem(attempt)) {
    case 'u':
      return COPY.errorU;
    case 'short':
      return COPY.errorShort(n);
    case 'long':
      return COPY.errorLong(n);
    default:
      return COPY.errorIncomplete;
  }
}

/**
 * Every way reading a picture can fail, in our own words. The thrown text is
 * never shown — the class is the contract.
 */
function photoError(err: unknown): string {
  if (err instanceof PickDenied) return COPY.qrPhotosDenied;
  if (err instanceof PickTooLarge) return COPY.qrTooBig;
  if (err instanceof qr.QrNoCode) return COPY.qrNone;
  if (err instanceof qr.QrAmbiguous) return COPY.qrMultiple;
  if (err instanceof qr.QrNotAnId) return COPY.qrNotAnId;
  if (err instanceof qr.QrOwnId) return COPY.qrOwnId;
  return COPY.qrUnreadable;
}

/** The one message slot: a notice or an error at the field, a local find
 * refusal, or an error at the photo link with its button. A new one replaces
 * the old, so an error and a notice are never on screen together. */
type Answer =
  | { kind: 'notice'; message: string }
  | {
      kind: 'error';
      at: 'field' | 'photo';
      message: string;
      action?: 'photoSettings' | 'cameraSettings' | 'cameraRetry';
    }
  | { kind: 'invalid'; message: string };

/** What this device already holds for a complete ID, keyed to that ID so a
 * label can never outlive the text it was read for. */
type Existing =
  | { key: string; kind: 'chat'; name: string }
  | { key: string; kind: 'room'; name: string | null };

function selfHint(status: string): ReachHintProps {
  return {
    glyph: 'person',
    label: COPY.kindSelf,
    labelTone: 'strong',
    spoken: `${COPY.kindSelf}, ${status}`,
    status: { text: status, tone: 'muted' },
  };
}

/** The username deck with the sentence the preflight's REFUSED answer reads
 * (U3, 2026-10-08): `eligibilityRefused`, the neutral sentence for the frozen
 * 403 — the caller's budget or a dark flag, never a connection problem. It
 * lives in the deck, which another lane of the same train adds it to; until
 * that key exists this build keeps the connection sentence for both. */
type UsernameDeck = typeof ACCOUNTS_USERNAME_COPY & { readonly eligibilityRefused?: string };

function preflightSentence(reason: PreflightFailure): string {
  const deck: UsernameDeck = ACCOUNTS_USERNAME_COPY;
  if (reason === 'refused' && deck.eligibilityRefused !== undefined) {
    return deck.eligibilityRefused;
  }
  return deck.eligibilityUnavailable;
}

/** The hint row for what the field holds, or null when there is nothing to
 * name. Every string is chosen here; the row only draws it. */
function hintFor(
  reach: Reach,
  context: { focused: boolean; handlesLive: boolean; existing: Existing | null },
): ReachHintProps | null {
  switch (reach.kind) {
    case 'empty':
      return null;
    case 'unknown': {
      const sentence = context.handlesLive
        ? ACCOUNTS_USERNAME_COPY.startChatUnknown
        : COPY.unknownHint;
      return { glyph: null, label: sentence, labelTone: 'muted', spoken: sentence };
    }
    case 'id': {
      if (reach.self) return selfHint(COPY.selfStatusId);
      if (reach.id !== null) {
        const base = {
          glyph: 'id' as const,
          label: COPY.kindId,
          labelTone: 'strong' as const,
          spoken: `${COPY.kindId}, ${COPY.idCompleteA11y}`,
          readback: { label: COPY.theirIdTitle, text: groupIdLines(reach.id), spoken: spellId(reach.id) },
        };
        const known = context.existing;
        if (known) {
          return {
            ...base,
            status: {
              text:
                known.kind === 'chat'
                  ? COPY.existingChat(known.name)
                  : COPY.existingRoom(known.name),
              tone: 'muted',
            },
          };
        }
        return {
          ...base,
          counter: { text: COPY.idCounter(ID_LENGTH), tone: 'pine', check: true },
        };
      }
      if (reach.problem === 'u') {
        return {
          glyph: 'id',
          label: COPY.kindId,
          labelTone: 'strong',
          spoken: `${COPY.kindId}, ${COPY.idHasU}`,
          status: { text: COPY.idHasU, tone: 'danger' },
        };
      }
      if (reach.count > ID_LENGTH) {
        return {
          glyph: 'id',
          label: COPY.kindId,
          labelTone: 'strong',
          spoken: `${COPY.kindId}, ${COPY.idTooLongA11y}`,
          counter: { text: COPY.idCounter(reach.count), tone: 'danger', check: false },
        };
      }
      return {
        glyph: 'id',
        label: COPY.kindId,
        labelTone: 'strong',
        spoken: COPY.kindId,
        counter: { text: COPY.idCounter(reach.count), tone: 'muted', check: false },
      };
    }
    case 'email': {
      if (reach.self) return selfHint(COPY.selfStatusEmail);
      // "Finish the address" stays visible, but is not spoken while the
      // person is still typing it.
      const unfinished = !reach.valid;
      return {
        glyph: 'mail',
        label: COPY.kindEmail,
        labelTone: 'strong',
        spoken:
          unfinished && !context.focused
            ? `${COPY.kindEmail}, ${COPY.emailUnfinished}`
            : COPY.kindEmail,
        ...(unfinished ? { status: { text: COPY.emailUnfinished, tone: 'muted' as const } } : {}),
      };
    }
    case 'handle': {
      if (reach.self) return selfHint(ACCOUNTS_USERNAME_COPY.startChatSelfStatus);
      const rule = reach.normalized === null && reach.label.length >= 3;
      const label = ACCOUNTS_USERNAME_COPY.findClass;
      return {
        glyph: 'person',
        label,
        labelTone: 'strong',
        spoken: rule ? `${label}, ${ACCOUNTS_USERNAME_COPY.startChatHandleRule}` : label,
        ...(rule
          ? { status: { text: ACCOUNTS_USERNAME_COPY.startChatHandleRule, tone: 'muted' as const } }
          : {}),
      };
    }
  }
}

type PersonRow = Pick<db.ChatRow, 'peerId' | 'displayName' | 'localName' | 'avatarB64'> & {
  name: string;
  spokenName: string;
};

function useStartChatPeople(userId: string) {
  const [list, setList] = useState<{
    hasChats: boolean;
    people: PersonRow[];
    knownIds: ReadonlySet<string>;
    members: ReadonlyMap<string, readonly string[]>;
    ownsList: () => boolean;
  } | null>(null);
  const request = useRef(0);
  const workspace = db.activeWorkspace();
  const epoch = session.epoch;
  const refresh = useCallback(() => {
    const seq = ++request.current;
    const ownsSession = session.captureIdentity();
    const ownsList = () =>
      ownsSession() && session.epoch === epoch && db.activeWorkspace() === workspace;
    if (!ownsList() || (session.mode === 'duress') !== (workspace === 'decoy')) return;
    // The chat list uses these local records for the row, group, block and
    // old connection states. Do not offer a writable chat if any is unknown.
    void Promise.allSettled([
      db.listChats(),
      db.listGroups(),
      db.listBlockedPeers(),
      db.listRecognisedAgents(),
    ]).then(([chats, groups, blocked, agents]) => {
      if (seq !== request.current || !ownsList()) return;
      const hasChats = chats.status === 'fulfilled' && chats.value.length > 0;
      let people: PersonRow[] = [];
      if (
        chats.status === 'fulfilled' &&
        groups.status === 'fulfilled' &&
        blocked.status === 'fulfilled' &&
        agents.status === 'fulfilled'
      ) {
        const excluded = new Set([
          userId,
          ...groups.value.map(group => group.groupId),
          ...blocked.value,
          ...agents.value.map(agent => agent.peerId),
        ]);
        people = chats.value
          .filter(row => !excluded.has(row.peerId) && row.identityChangedAt == null)
          .map(({ peerId, displayName, localName, avatarB64 }) => ({
            peerId,
            displayName,
            localName,
            avatarB64,
            name: personName(peerId, displayName, localName),
            spokenName: spokenPersonName(peerId, displayName, localName),
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
      }
      const localGroups = groups.status === 'fulfilled' ? groups.value : [];
      const groupIds = new Set(localGroups.map(group => group.groupId));
      const chatIds = chats.status === 'fulfilled' && groups.status === 'fulfilled'
        ? chats.value.filter(row => !groupIds.has(row.peerId)).map(row => row.peerId)
        : [];
      const snapshot = (members: ReadonlyMap<string, readonly string[]>) => ({
        hasChats,
        people,
        knownIds: new Set([...chatIds, ...Array.from(members.values()).flat()]),
        members,
        ownsList,
      });
      // Keep the last roster of each still-listed group until its read lands.
      setList(previous => ownsList() ? snapshot(new Map(
        previous?.ownsList() ? [...previous.members].filter(([id]) => groupIds.has(id)) : [],
      )) : previous);
      if (localGroups.length === 0) return;
      void Promise.allSettled(localGroups.map(async group => [
        group.groupId,
        foldRoster(group.ownerId, await db.listGroupMemberSlots(group.groupId), ownerOnlyPolicy).members,
      ] as const)).then(rosters => {
        if (seq !== request.current || !ownsList()) return;
        const members = new Map<string, readonly string[]>();
        for (const roster of rosters) {
          if (roster.status === 'fulfilled') members.set(...roster.value);
        }
        setList(snapshot(members));
      });
    });
  }, [userId, workspace, epoch]);
  useCoalescedSubscribe(refresh);
  useEffect(() => () => { request.current += 1; }, []);
  return list?.ownsList() ? list : {
    hasChats: false, people: [], knownIds: undefined, ownsList: () => false,
  };
}

/**
 * Review a typed, pasted or scanned ID before opening a chat. Find runs
 * only on an explicit action, and the result shows the submitted address
 * rather than its resolved ID. A scan or paste fills the field and opens
 * nothing on its own.
 */
export function StartChatScreen({
  profile,
  onBack,
  onOpenChat,
  onStartRoom,
  onOpenAccountEmail,
  initialDraft,
}: Props) {
  const t = useTheme();
  // THE keyboard mechanism (keyboardInset.ts): paddingBottom on the root,
  // because this screen renders inside a transformed route transition that
  // defeats an avoiding view's own-frame measurement.
  const keyboardInset = useKeyboardInset();
  const paneWidth = usePaneWidth();
  const reduceMotion = useReduceMotion();
  // Read at render time: the pin decides which words and which classes exist.
  const handlesLive = USERNAME_UI_ENABLED;
  const fieldLabel = handlesLive ? COPY.fieldLabelWithUsername : COPY.fieldLabel;
  const { hasChats, people, knownIds, ownsList } = useStartChatPeople(profile.userId);
  /** Bumped with every new answer, so an identical repeated failure is
   * announced again (InlineError's effect keys on [message, seq]). */
  const [attempt, setAttempt] = useState(0);
  const bump = useCallback(() => setAttempt(n => n + 1), []);
  const {
    phase,
    selfKeys,
    selfKeysLoaded,
    handleShape,
    supersede,
    find: findTarget,
    retry: retryFind,
    retryEligibility,
    searchAgain,
    openFound,
  } = useReachLookup({ userId: profile.userId, onOpenChat, onOpenFailed: bump });

  /** The field, exactly as typed (never folded or stripped while typing). */
  const [draft, setDraft] = useState(initialDraft ?? '');
  /** Where the characters in the field came from: a code only ever fills the
   * field, so the rail is remembered here and recorded when the person
   * commits. Any change makes it 'manual' — a provenance that survived an
   * edit would vouch for characters nobody scanned. */
  const [draftSource, setDraftSource] = useState<'qr' | 'manual'>('manual');
  const [focused, setFocused] = useState(false);
  const [settled, setSettled] = useState(true);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** What the hint row's kind node said at the last settle (see `hint`). */
  const [settledSpoken, setSettledSpoken] = useState<string | null>(null);
  /** The kind iOS last heard, shared with every mount of the row, so a row
   * that comes back with the same words never says them twice. */
  const announcedKind = useRef<string | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [picking, setPicking] = useState(false);
  const cameraRefusals = useRef(0);
  const [cameraFocusRequest, setCameraFocusRequest] = useState(0);
  const [existing, setExisting] = useState<Existing | null>(null);
  const precheckSeq = useRef(0);
  const openingId = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [myIdOpen, setMyIdOpen] = useState(false);
  const [scrollRequest, setScrollRequest] = useState(0);
  /** Cancel's natural width, measured once laid out: the bar's two sides
   * both take it, so the title stays centred between the screen's edges and
   * Cancel is never squeezed. */
  const [cancelWidth, setCancelWidth] = useState(0);

  const inputRef = useRef<TextInput>(null);
  const scrollRef = useRef<ScrollView>(null);
  /** The lookup notice's sentence: focus lands here when it replaces Find. */
  const missRef = useRef<Text>(null);
  /** The button under the photo answer: focus moves to it when Try again
   * turns into Open Settings in place. */
  const cameraSlotRef = useRef<View>(null);
  const columnY = useRef(0);
  const sectionY = useRef(0);
  const reduceMotionRef = useRef(reduceMotion);
  useEffect(() => {
    reduceMotionRef.current = reduceMotion;
  }, [reduceMotion]);

  const reach = useMemo(
    () => classifyReach(draft, selfKeys, { handleShape: handlesLive ? handleShape : null, knownIds }),
    [draft, selfKeys, handlesLive, handleShape, knownIds],
  );
  const isSelf =
    (reach.kind === 'id' || reach.kind === 'email' || reach.kind === 'handle') && reach.self;
  // Letter-led text could still become an email ("alice" → "alice@…"), so
  // it is named only after the settle; @-led text and emails are named at
  // once.
  const letterLed = reach.kind === 'handle' && !draft.trim().startsWith('@');
  const pending = !settled && (reach.kind === 'unknown' || letterLed);

  const clearSettle = useCallback(() => {
    if (settleTimer.current !== null) {
      clearTimeout(settleTimer.current);
      settleTimer.current = null;
    }
  }, []);
  const restartSettle = useCallback(() => {
    clearSettle();
    setSettled(false);
    settleTimer.current = setTimeout(() => {
      settleTimer.current = null;
      setSettled(true);
    }, SETTLE_MS);
  }, [clearSettle]);
  // Leaving clears the timer, so nothing writes to a screen that is gone.
  useEffect(() => clearSettle, [clearSettle]);

  // The name beside a reviewed ID is a local read,
  // keyed to the ID it answers and sequence-guarded, so a slow answer can
  // never paint a label over different text. It never writes; the commit
  // path reads again, so a label can never change what the press does.
  const existingKey = reach.kind === 'id' && !reach.self ? reach.id : null;
  useEffect(() => {
    precheckSeq.current += 1;
    const seq = precheckSeq.current;
    if (existingKey === null) return;
    void (async () => {
      const room = await db.getGroup(existingKey).catch(() => null);
      if (precheckSeq.current !== seq) return;
      if (room) {
        setExisting({ key: existingKey, kind: 'room', name: room.name ?? null });
        return;
      }
      const chat = await db.getChat(existingKey).catch(() => null);
      if (precheckSeq.current !== seq) return;
      setExisting(
        chat?.localName ? { key: existingKey, kind: 'chat', name: chat.localName } : null,
      );
    })();
  }, [existingKey]);
  useEffect(
    () => () => {
      precheckSeq.current += 1;
    },
    [],
  );
  const existingNow = existing !== null && existing.key === existingKey ? existing : null;

  const showFieldError = useCallback(
    (message: string) => {
      setAnswer({ kind: 'error', at: 'field', message });
      bump();
    },
    [bump],
  );

  const changeDraft = useCallback(
    (next: string) => {
      // Any change is the person's: a pasted ID is theirs to check and
      // commit, the same as a typed one (a paste is not a scan). It is a new
      // attempt, so the last answer and any lookup about older text go.
      setDraftSource('manual');
      setAnswer(null);
      supersede();
      restartSettle();

      // A PASTE is more than one character arriving in one change, detected
      // from what the change inserted and nothing else: the clipboard is
      // never read (`Clipboard.getString` raises the iOS paste prompt, and
      // pasteboard.ts treats every read as a leak surface).
      if (insertedRun(draft, next).length > 1) {
        const pasted = smartPastedIds(
          next, profile.userId, handlesLive ? handleShape : null, ownsList() ? knownIds : undefined,
        );
        if (pasted.ids.length === 1) {
          // The field, not the chat: the 26 characters have to be seen before
          // anything is sent. Grouped in fours, the way their My ID shows it.
          const id = pasted.ids[0]!;
          setDraft(groupId(id));
          // Your own ID gets the self notice instead (it renders on its own).
          if (id !== profile.userId) setAnswer({ kind: 'notice', message: COPY.pasteFilled });
          bump();
          return;
        }
        if (pasted.ids.length > 1 || pasted.inUriOnly) {
          // A refusal never leaves a half-filled field behind, and never
          // picks: taking the first of two is a silent guess, and an ID
          // inside a link is a slug.
          setDraft('');
          setAnswer({
            kind: 'error',
            at: 'field',
            message: pasted.ids.length > 1 ? COPY.pasteMultiple : COPY.pasteNotAnId,
          });
          bump();
          return;
        }
        if (pasted.fill !== null) {
          // No ID, but exactly one address: just that, and Find stays a press.
          setDraft(pasted.fill);
          return;
        }
        // Nothing to read in it: exactly what typing the same text does.
      }
      setDraft(next);
    },
    [draft, profile.userId, handlesLive, handleShape, knownIds, ownsList, supersede, restartSettle, bump],
  );

  const startChat = useCallback(() => {
    // The go key with nothing typed is not an attempt, so it is not an error.
    if (draft.trim() === '') return;
    // The classifier's ID, never a raw extract of the field: an entry with
    // one character too many must never be trimmed to somebody else's ID.
    if (reach.kind !== 'id' || reach.id === null) {
      showFieldError(idError(draft));
      return;
    }
    const peerId = reach.id;
    if (knownIds?.has(peerId) && !ownsList()) return;
    if (peerId === profile.userId) {
      showFieldError(COPY.errorOwnId);
      return;
    }
    if (openingId.current) return;
    openingId.current = true;
    const ownsSession = session.captureIdentity();
    const workspace = db.activeWorkspace();
    const canOpen = () => mounted.current && ownsSession() && db.activeWorkspace() === workspace;
    void (async () => {
      try {
        // Check for a group first. A group opens as-is, without a person row
        // that could replace its conversation or change its provenance.
        const room = await db.getGroup(peerId);
        if (!canOpen()) return;
        if (room === null) {
          await db.getChat(peerId);
          if (!canOpen()) return;
          // Fill missing provenance only. Existing names and origins stay.
          await db.upsertChat(peerId, undefined, draftSource);
        }
        if (!canOpen()) return;
        setAnswer(null);
        Keyboard.dismiss();
        onOpenChat(peerId);
      } catch {
        if (canOpen()) showFieldError(COPY.errorLocal);
      } finally {
        openingId.current = false;
      }
    })();
  }, [draft, reach, knownIds, ownsList, profile.userId, draftSource, onOpenChat, showFieldError]);

  /** Find for the field's email or username, after the local shape checks:
   * a malformed one is refused here and never spends a lookup. Until this
   * device has read who "you" are, nothing is looked up at all: your own
   * address must never spend a search, nor read as a miss. */
  const findReach = useCallback(() => {
    if (!selfKeysLoaded) return;
    if (reach.kind === 'email') {
      if (!reach.valid) {
        setAnswer({ kind: 'invalid', message: COPY.errorEmailShape });
        bump();
        return;
      }
      findTarget({ kind: 'email', label: reach.label });
      return;
    }
    if (reach.kind === 'handle') {
      if (reach.normalized === null) {
        setAnswer({ kind: 'invalid', message: ACCOUNTS_USERNAME_COPY.invalid });
        bump();
        return;
      }
      findTarget({ kind: 'handle', label: reach.label });
    }
  }, [selfKeysLoaded, reach, findTarget, bump]);

  /** The go key and the hardware Return: the field's own action, or the
   * local explanation. It never presses a found card's button. */
  const submit = useCallback(() => {
    clearSettle();
    setSettled(true);
    if (reach.kind === 'empty') return;
    if (isSelf) {
      showFieldError(
        reach.kind === 'id'
          ? COPY.errorOwnId
          : reach.kind === 'email'
            ? COPY.errorOwnEmail
            : ACCOUNTS_USERNAME_COPY.startChatSelfError,
      );
      return;
    }
    if (reach.kind === 'unknown') {
      showFieldError(
        handlesLive ? ACCOUNTS_USERNAME_COPY.startChatErrorUnknown : COPY.errorUnknown,
      );
      return;
    }
    if (reach.kind === 'id') {
      startChat();
      return;
    }
    if (phase.name !== 'idle') return;
    findReach();
  }, [
    clearSettle,
    reach,
    isSelf,
    handlesLive,
    phase.name,
    startChat,
    findReach,
    showFieldError,
  ]);

  const readFromCamera = useCallback(() => {
    if (picking) return;
    setPicking(true);
    void (async () => {
      try {
        const peerId = await qr.readIdFromCamera(profile.userId);
        // The field, not the chat — the 26 characters have to be seen before
        // anything is sent. A fill is the one camera outcome that drops a
        // lookup answer: the answer was about text that is gone.
        setDraft(groupId(peerId));
        setDraftSource('qr');
        setAnswer({ kind: 'notice', message: COPY.qrFilled });
        supersede();
        bump();
      } catch (err) {
        if (err instanceof qr.QrNoCode) {
          // Empty: a cancel, or a refused camera (both scanners report a
          // refusal as a cancel). Only now is the permission read.
          const reason = await cameraAfterEmptyScan();
          // A cancel is silent and changes nothing, a found card included.
          if (reason !== 'refused') return;
          cameraRefusals.current += 1;
          setAnswer({
            kind: 'error',
            at: 'photo',
            message: COPY.cameraFailed,
            action:
              Platform.OS === 'android' && cameraRefusals.current === 1
                ? 'cameraRetry'
                : 'cameraSettings',
          });
          bump();
          return;
        }
        if (err instanceof qr.QrImageUnreadable) {
          // The scanner module itself rejected (rare): not a photo problem.
          setAnswer({ kind: 'error', at: 'photo', message: COPY.cameraBroken });
          bump();
          return;
        }
        setAnswer({ kind: 'error', at: 'photo', message: photoError(err) });
        bump();
      } finally {
        setPicking(false);
      }
    })();
  }, [picking, profile.userId, supersede, bump]);

  /** Android Try again: ask the system directly, on the person's press. */
  const retryCamera = useCallback(() => {
    void (async () => {
      const outcome = await askCameraAgainAndroid();
      if (outcome === 'granted') {
        setAnswer(current =>
          current?.kind === 'error' && current.at === 'photo' ? null : current,
        );
        readFromCamera();
        return;
      }
      if (outcome === 'never') {
        // Android will not ask again: Settings, in place, without launching
        // a scanner that could only be refused.
        setAnswer(current =>
          current?.kind === 'error' && current.at === 'photo'
            ? { ...current, action: 'cameraSettings' }
            : current,
        );
        setCameraFocusRequest(n => n + 1);
      }
      // Still refused: Try again stays.
    })();
  }, [readFromCamera]);

  // The Try again button under the finger just turned into Open Settings:
  // move screen-reader focus to the new button once it has mounted.
  useEffect(() => {
    if (cameraFocusRequest === 0) return;
    const tag = findNodeHandle(cameraSlotRef.current);
    if (tag != null) AccessibilityInfo.setAccessibilityFocus(tag);
  }, [cameraFocusRequest]);

  const readFromPhoto = useCallback(() => {
    if (picking) return;
    setPicking(true);
    void (async () => {
      try {
        const peerId = await withPhotoPick(async () => {
          const file = await pickImageFile('library');
          try {
            return await qr.readIdFromImage(file.uri, profile.userId);
          } finally {
            await releasePickedImageFile(file.uri);
          }
        });
        // The field, not the chat, under the camera's rules.
        setDraft(groupId(peerId));
        setDraftSource('qr');
        setAnswer({ kind: 'notice', message: COPY.qrFilled });
        supersede();
        bump();
      } catch (err) {
        // Backing out of the picker is not a new outcome: bumping here would
        // re-announce the previous answer for a pick that produced nothing.
        if (err instanceof PickCancelled) return;
        setAnswer({
          kind: 'error',
          at: 'photo',
          message: photoError(err),
          ...(err instanceof PickDenied ? { action: 'photoSettings' as const } : {}),
        });
        bump();
      } finally {
        setPicking(false);
      }
    })();
  }, [picking, profile.userId, supersede, bump]);

  const cancel = useCallback(() => {
    supersede();
    onBack();
  }, [onBack, supersede]);

  const clearField = useCallback(() => {
    setDraft('');
    setDraftSource('manual');
    setAnswer(null);
    supersede();
    clearSettle();
    setSettled(true);
    // The button under the finger is gone: keep focus in the field.
    inputRef.current?.focus();
  }, [supersede, clearSettle]);

  const onFieldFocus = useCallback(() => setFocused(true), []);
  const onFieldBlur = useCallback(() => {
    setFocused(false);
    clearSettle();
    setSettled(true);
    // A complete ID is tidied into groups when the person leaves the field.
    // Display only: provenance, the answer and the lookup are untouched.
    if (reach.kind === 'id' && reach.id !== null) {
      const grouped = groupId(reach.id);
      if (draft !== grouped) setDraft(grouped);
    }
  }, [clearSettle, reach, draft]);

  // A lookup notice replaced the Find button that held focus: move focus to
  // the sentence once it has mounted (the found card moves its own).
  useEffect(() => {
    if (
      phase.name !== 'none' &&
      phase.name !== 'needsVerification' &&
      phase.name !== 'unavailable' &&
      phase.name !== 'error' &&
      phase.name !== 'paced'
    ) {
      return;
    }
    const tag = findNodeHandle(missRef.current);
    if (tag != null) AccessibilityInfo.setAccessibilityFocus(tag);
  }, [phase.name]);

  const openMyId = useCallback(() => {
    setMyIdOpen(true);
    setScrollRequest(n => n + 1);
  }, []);
  const toggleMyId = useCallback(() => {
    if (myIdOpen) setMyIdOpen(false);
    else openMyId();
  }, [myIdOpen, openMyId]);
  const showMyIdFromNotice = useCallback(() => {
    Keyboard.dismiss();
    openMyId();
  }, [openMyId]);

  // Every opening of My ID scrolls it into view on the next frame, once the
  // opened section has been laid out so the QR does not open below the fold.
  useEffect(() => {
    if (scrollRequest === 0) return undefined;
    const frame = requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({
        y: Math.max(0, columnY.current + sectionY.current - MY_ID_SCROLL_MARGIN),
        animated: !reduceMotionRef.current,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [scrollRequest]);

  const onSectionLayout = useCallback((y: number) => {
    sectionY.current = y;
  }, []);

  const fieldMessage =
    answer !== null && (answer.kind !== 'error' || answer.at === 'field') ? answer : null;
  const photoMessage =
    answer !== null && answer.kind === 'error' && answer.at === 'photo' ? answer : null;
  const fieldError = fieldMessage !== null && fieldMessage.kind !== 'notice';
  const isId = reach.kind === 'id';
  const showClear = draft !== '';
  // Mono only for an ID, in the face and weight of the safety-number role,
  // and sized from the pane so the 32 grouped characters fit beside the
  // clear button at 390 and wider; below that the read-back, not the field,
  // is what shows the whole ID. No line height: the single-line native field
  // centres its own text.
  const monoSize = paneWidth >= 390 ? 15 : paneWidth >= 364 ? 14 : 13;
  const idFace = {
    fontFamily: t.type.safetyNumber.fontFamily,
    fontWeight: t.type.safetyNumber.fontWeight,
    fontSize: monoSize,
  };
  // The search field is shorter than a touch target; Clear reaches 44 points
  // above and below it.
  const clearSlop = Math.max(0, (t.layout.touchTarget - t.layout.searchHeight) / 2);
  const headerSide = Math.max(t.layout.touchTarget, cancelWidth);
  // THE HINT ROW. Letter-led and unknown text is first named only after the
  // settle, so an email is never called a username from its first letter.
  // Once named, the row stays through every later wait in which the text
  // would still be named the same way: it used to vanish
  // on each keystroke and come back after each pause, so iOS announced the
  // kind again after nearly every letter, Android got a fresh live region
  // each time, and Find and the row below jumped. A wait that would change
  // the words still hides the row until the text settles.
  const named = hintFor(reach, { focused, handlesLive, existing: existingNow });
  const namedSpoken = named?.spoken ?? null;
  useEffect(() => {
    if (!pending) setSettledSpoken(namedSpoken);
  }, [pending, namedSpoken]);
  const hint = !pending || namedSpoken === settledSpoken ? named : null;
  // Emptying the field forgets the last kind iOS heard: a new entry is
  // announced afresh.
  useEffect(() => {
    if (reach.kind === 'empty') announcedKind.current = null;
  }, [reach.kind]);

  const canStart = reach.kind === 'id' && reach.id !== null && !reach.self;
  // Find, like the self notice, shows exactly while the row names the text;
  // and never before this device has read who "you" are.
  const findable =
    hint !== null &&
    !isSelf &&
    selfKeysLoaded &&
    ((reach.kind === 'email' && reach.valid) ||
      (reach.kind === 'handle' && reach.normalized !== null));
  const findBusy = phase.name === 'checking' || phase.name === 'searching';
  const showFind = findable && (phase.name === 'idle' || findBusy);
  const showSelfNotice =
    isSelf && hint !== null && answer === null && phase.name === 'idle';

  const reachInfo = handlesLive
    ? [
        COPY.infoNoDirectoryWithUsername,
        COPY.reachInfoLine2,
        COPY.reachInfoLine3,
        ACCOUNTS_USERNAME_COPY.startChatFindScope,
      ]
    : [COPY.infoNoDirectory, COPY.reachInfoLine2, COPY.reachInfoLine3, COPY.reachInfoScopeEmail];

  const renderLookup = (current: FindPhase): React.ReactNode => {
    switch (current.name) {
      case 'found':
        return (
          <FoundCard
            peerId={current.anchor}
            label={current.label}
            devicesLine={COPY.foundDevices(current.deviceCount)}
            existingLine={current.namedAs ? COPY.foundNickname(current.namedAs) : null}
            buttonLabel={current.namedAs ? COPY.openChat : COPY.startButton}
            buttonA11y={
              current.namedAs
                ? COPY.openChatA11y(current.namedAs)
                : COPY.foundStartA11y(current.label)
            }
            infoLabel={COPY.foundInfoLabel}
            infoLines={
              current.kind === 'email'
                ? COPY.foundInfoEmail
                : ACCOUNTS_USERNAME_COPY.startChatFoundInfo
            }
            onStart={openFound}
            announce={COPY.foundAnnounce(current.label)}
            focusKey={`${current.kind}:${current.label}`}
            error={current.openFailed ? { message: COPY.errorLocal, seq: attempt } : undefined}
          />
        );
      case 'none':
        return (
          <>
            <InlineNotice
              tone="quiet"
              message={COPY.missLine}
              messageRef={missRef}
              action={{
                label: COPY.searchAgain,
                onPress: searchAgain,
                testID: 'discovery-search-again',
              }}
              testID="discovery-no-match"
            />
            <View style={styles.info}>
              <InfoDisclosure
                label={COPY.missInfoLabel}
                lines={
                  current.kind === 'email'
                    ? [
                        COPY.missInfoLeadEmail,
                        ...(PHONE_UI_ENABLED
                          ? ACCOUNTS_PHONE_COPY.discoverExplainEmailBoth
                          : ACCOUNTS_COPY.discoverExplain),
                      ]
                    : [
                        ACCOUNTS_USERNAME_COPY.startChatMissInfoLead,
                        ...ACCOUNTS_USERNAME_COPY.findExplain,
                      ]
                }
                testID="discovery-info"
              />
            </View>
            {current.ownEmailHint ? (
              <InlineNotice
                tone="quiet"
                message={COPY.needsOwnEmail}
                action={
                  onOpenAccountEmail
                    ? {
                        label: COPY.linkEmail,
                        onPress: () => onOpenAccountEmail(draft),
                        testID: 'discovery-link-email',
                      }
                    : undefined
                }
                testID="discovery-needs-own-email"
              />
            ) : null}
          </>
        );
      case 'needsVerification':
        return (
          <>
            <InlineNotice
              tone="quiet"
              message={ACCOUNTS_USERNAME_COPY.startChatNeedsIdentifier}
              messageRef={missRef}
              action={
                onOpenAccountEmail
                  ? {
                      label: ACCOUNTS_USERNAME_COPY.needsIdentifierAction,
                      onPress: () => onOpenAccountEmail(draft),
                      testID: 'discovery-username-link-email',
                    }
                  : undefined
              }
              testID="discovery-username-needs-identifier"
            />
            <View style={styles.info}>
              <InfoDisclosure
                label={ACCOUNTS_USERNAME_COPY.startChatVerifyWhyLabel}
                lines={[ACCOUNTS_USERNAME_COPY.startChatVerifyWhy]}
                testID="discovery-info"
              />
            </View>
          </>
        );
      case 'unavailable':
        return (
          <InlineNotice
            tone="quiet"
            message={preflightSentence(current.reason)}
            messageRef={missRef}
            action={{
              label: ACCOUNTS_USERNAME_COPY.eligibilityRetry,
              onPress: retryEligibility,
              testID: 'discovery-username-eligibility-retry',
            }}
            testID="discovery-username-eligibility-unavailable"
          />
        );
      case 'error':
        return (
          <InlineNotice
            tone="quiet"
            message={COPY.findOffline}
            messageRef={missRef}
            action={{ label: COPY.retry, onPress: retryFind, testID: 'discovery-retry' }}
            testID="discovery-error"
          />
        );
      case 'paced':
        // No action: the minute's brake lifts itself and Find comes back;
        // the day's has nothing a press can change before midnight UTC.
        return (
          <InlineNotice
            tone="quiet"
            message={
              current.scope === 'minute' ? COPY.pacedMinute : COPY.pacedDay(LOOKUPS_PER_DAY)
            }
            messageRef={missRef}
            testID="discovery-paced"
          />
        );
      case 'invalid':
        return (
          <InlineError
            message={handlesLive ? ACCOUNTS_USERNAME_COPY.invalid : COPY.errorEmailShape}
            seq={attempt}
            testID="discovery-invalid"
          />
        );
      default:
        return null;
    }
  };

  const slotLabel = photoMessage?.action === 'cameraRetry' ? COPY.cameraRetry : COPY.openSettings;
  const slotTestID =
    photoMessage?.action === 'cameraRetry'
      ? 'start-chat-camera-retry'
      : photoMessage?.action === 'cameraSettings'
        ? 'start-chat-open-camera-settings'
        : 'start-chat-open-photo-settings';
  const onSlotPress = photoMessage?.action === 'cameraRetry'
    ? retryCamera
    : () => void Linking.openSettings();

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: t.color.paperGround, paddingBottom: keyboardInset },
      ]}
    >
      {/* Cancel at the leading edge, the title centred between the screen's edges. */}
      <View
        testID="start-chat-bar"
        style={[
          styles.header,
          {
            minHeight: t.layout.headerHeight,
          },
        ]}
      >
        <View testID="start-chat-bar-start" style={[styles.headerSide, { minWidth: headerSide }]}>
          <View onLayout={event => setCancelWidth(event.nativeEvent.layout.width)}>
            <TextAction testID="start-chat-back" label={COPY.cancel} onPress={cancel} />
          </View>
        </View>
        <Text
          testID="start-chat-heading"
          accessibilityRole="header"
          maxFontSizeMultiplier={1.6}
          style={[t.type.screenTitle, styles.headerTitle, { color: t.color.inkStrong }]}
        >
          {COPY.title}
        </Text>
        <View testID="start-chat-bar-end" style={[styles.headerSide, { minWidth: headerSide }]} />
      </View>
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[
          styles.content,
          { paddingHorizontal: t.layout.gutter, paddingTop: t.space.s8 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {/* The reading column: sized against the pane it is handed, capped at
            contentMax, so a wide window never stretches the field. */}
        <View
          style={[styles.column, { maxWidth: t.layout.contentMax }]}
          onLayout={event => {
            columnY.current = event.nativeEvent.layout.y;
          }}
        >
          {/* The shared search field, holding its glyph, the input and the
              clear button. It has no outline at rest; focused it takes the
              pine outline, and an error turns that outline danger. */}
          <View
            testID="new-peer-field"
            style={[
              recipes.searchField(t),
              (focused || fieldError) && recipes.fieldFocused(t),
              fieldError && recipes.fieldError(t),
            ]}
          >
            <Icon {...recipes.searchGlyph(t)} />
            <TextInput
              ref={inputRef}
              value={draft}
              onChangeText={changeDraft}
              onFocus={onFieldFocus}
              onBlur={onFieldBlur}
              onSubmitEditing={submit}
              placeholder={fieldLabel}
              placeholderTextColor={recipes.placeholderColor(t)}
              keyboardAppearance={t.scheme}
              selectionColor={t.color.pine}
              cursorColor={t.color.pine}
              accessibilityLabel={fieldLabel}
              accessibilityHint={COPY.fieldHint}
              // `@` on the main layer; no suggestions, autocorrect or
              // autofill, so a stranger's ID is not learned and your own
              // email is never offered.
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              textContentType="none"
              importantForAutofill="no"
              // No autoFocus: a keyboard on entry would cover Scan and My ID.
              multiline={false}
              returnKeyType="go"
              clearButtonMode="never"
              maxFontSizeMultiplier={isId ? 2 : undefined}
              testID="new-peer-input"
              style={[
                isId ? idFace : recipes.searchInput(t),
                styles.input,
                { color: t.color.inkStrong, paddingRight: showClear ? CLEAR_SIZE : 0 },
              ]}
            />
            {showClear ? (
              <Pressable
                testID="new-peer-clear"
                onPress={clearField}
                accessibilityRole="button"
                accessibilityLabel={COPY.clear}
                hitSlop={{ top: clearSlop, bottom: clearSlop }}
                style={({ pressed }) => [
                  styles.clear,
                  { borderRadius: t.radius.button },
                  pressed && { backgroundColor: t.color.pineWash },
                ]}
              >
                <ClearGlyph color={t.color.inkMuted} />
              </Pressable>
            ) : null}
          </View>

          <Text
            testID="start-chat-field-hint"
            accessibilityElementsHidden
            importantForAccessibility="no"
            style={[t.type.secondary, styles.fieldHint, { color: t.color.inkMuted }]}
          >
            {COPY.fieldHint}
          </Text>

          {hint ? <ReachHint {...hint} announced={announcedKind} /> : null}

          {/* ONE MESSAGE SLOT at the field: a notice, an error, or a local
              find refusal; with none, the lookup's answer about this
              text; with none of those, "That's you". */}
          {fieldMessage?.kind === 'notice' ? (
            <InlineNotice
              tone="pine"
              message={fieldMessage.message}
              seq={attempt}
              testID="start-chat-notice"
            />
          ) : null}
          {fieldMessage?.kind === 'error' ? (
            <InlineError
              message={fieldMessage.message}
              seq={attempt}
              testID="start-chat-error"
            />
          ) : null}
          {fieldMessage?.kind === 'invalid' ? (
            <InlineError
              message={fieldMessage.message}
              seq={attempt}
              testID="discovery-invalid"
            />
          ) : null}
          {fieldMessage === null ? renderLookup(phase) : null}
          {showSelfNotice ? (
            <InlineNotice
              tone="quiet"
              message={COPY.selfNotice}
              seq={attempt}
              action={{
                label: COPY.showMyId,
                onPress: showMyIdFromNotice,
                testID: 'start-chat-show-my-id',
              }}
              testID="start-chat-self"
            />
          ) : null}

          {/* The action, only when its press can succeed. */}
          {canStart ? (
            <PrimaryButton
              label={
                existingNow?.kind === 'chat'
                  ? COPY.openChat
                  : existingNow?.kind === 'room'
                    ? COPY.openRoom
                    : COPY.startButton
              }
              accessibilityLabel={
                existingNow?.kind === 'chat'
                  ? COPY.openChatA11y(existingNow.name)
                  : existingNow?.kind === 'room'
                    ? COPY.openRoomA11y(existingNow.name)
                    : COPY.startButton
              }
              onPress={startChat}
              testID="start-chat"
              style={styles.action}
            />
          ) : showFind ? (
            <PrimaryButton
              label={COPY.findButton}
              accessibilityLabel={
                reach.kind === 'handle'
                  ? ACCOUNTS_USERNAME_COPY.startChatFindA11y
                  : COPY.findA11yEmail
              }
              onPress={findReach}
              busy={findBusy}
              busyLabel={phase.name === 'checking' ? COPY.checkingBusy : COPY.findBusy}
              reduceMotion={reduceMotion}
              testID="discovery-search"
              style={styles.action}
            />
          ) : null}

          <View style={styles.entryRows}>
            {hasChats && onStartRoom ? (
              <StartChatRow
                testID="new-room"
                label={COPY.newRoom}
                leading={<EntryIcon name="people-outline" />}
                onPress={() => { if (ownsList()) onStartRoom(); }}
                first
              />
            ) : null}
            <StartChatRow
              testID="scan-qr-camera"
              label={COPY.qrScan}
              leading={<EntryIcon name="scan-outline" disabled={picking} />}
              onPress={readFromCamera}
              disabled={picking}
              first={!(hasChats && onStartRoom)}
            />
            <StartChatRow
              testID="scan-qr-photo"
              label={COPY.qrPick}
              leading={<EntryIcon name="image-outline" disabled={picking} />}
              onPress={readFromPhoto}
              disabled={picking}
            />
          </View>

          {/* The photo anchor: a camera or photo answer renders where the
              eye already is, and never drops the lookup's answer above. */}
          {photoMessage ? (
            <>
              <InlineError
                message={photoMessage.message}
                seq={attempt}
                testID="start-chat-error"
              />
              {photoMessage.action ? (
                <OutlineButton
                  key={photoMessage.action}
                  ref={cameraSlotRef}
                  size="compact"
                  testID={slotTestID}
                  label={slotLabel}
                  onPress={onSlotPress}
                  style={styles.slot}
                />
              ) : null}
            </>
          ) : null}

          <MyIdSection
            id={profile.userId}
            open={myIdOpen}
            onToggle={toggleMyId}
            copy={MY_ID_COPY}
            onSectionLayout={onSectionLayout}
          />

          {people.length > 0 ? (
            <View style={styles.people}>
              {/* A group heading, at the column's edge like the rows under it. */}
              <Text
                testID="start-chat-people-heading"
                accessibilityRole="header"
                style={[recipes.groupedHeading(t), styles.flushHeading]}
              >
                {COPY.people}
              </Text>
              {people.map((person, index) => (
                <StartChatRow
                  key={person.peerId}
                  testID="start-chat-person"
                  label={person.name}
                  accessibilityLabel={person.spokenName}
                  tone="strong"
                  leading={
                    <Avatar
                      peerId={person.peerId}
                      displayName={person.localName ?? person.displayName}
                      photoB64={person.avatarB64}
                      size={t.layout.avatar.person}
                    />
                  }
                  onPress={() => { if (ownsList()) onOpenChat(person.peerId); }}
                  first={index === 0}
                />
              ))}
            </View>
          ) : null}

          <View style={styles.info}>
            <InfoDisclosure
              label={COPY.reachInfoLabel}
              lines={reachInfo}
              testID="start-chat-info"
            />
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // The pushed screens' bar: its sides hold Cancel and its mirror.
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  headerSide: { flexDirection: 'row', alignItems: 'center' },
  headerTitle: { flex: 1, textAlign: 'center', paddingVertical: 8 },
  content: { paddingBottom: 48, alignItems: 'center' },
  /** Full width until contentMax caps it — the Register/Profile pattern. */
  column: { width: '100%' },
  // The input fills the field's height, so a press anywhere on it focuses.
  input: { flex: 1, minWidth: 0, alignSelf: 'stretch', paddingVertical: 0 },
  clear: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: CLEAR_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  action: { marginTop: 12 },
  fieldHint: { marginTop: 8, marginHorizontal: 12 },
  entryRows: { marginTop: 12 },
  people: { marginTop: 20 },
  // The column already stands at the gutter.
  flushHeading: { marginHorizontal: 0 },
  slot: { alignSelf: 'flex-start', marginTop: 8 },
  info: { marginTop: 2 },
});
