import { GroundProvider } from '../ui/ground';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  applyGroupDel,
  applyRosterWrite,
  applySettingsWrite,
  effectiveDisappearSec,
  foldRoster,
  ownerOnlyPolicy,
  unconditionalPolicy,
  verdictFor,
  GROUP_MAX_MEMBERS,
} from '@tacendum/shared/group-fold';
import { DISAPPEAR, DISAPPEAR_OPTIONS_ROOM, disappearLabel } from '../blocking';
import * as db from '../db';
import { DEVICE_NOUN } from '../deviceNoun';
import { messaging, type RoomMemberRefusedError } from '../messaging';
import { personName, sanitizeDisplayName } from '../person';
import {
  SAFETY_COPY,
  SAFETY_STATUS,
  safetyStateFor,
  type SafetyState,
} from '../safety';
import { AGENT_TAG } from '../agentTag';
import { session } from '../session';
import { useTheme } from '../theme';
import { AgentBadge } from '../ui/AgentBadge';
import { Avatar } from '../ui/Avatar';
import { Icon, type IconName } from '../ui/Icon';
import { InfoDisclosure } from '../ui/InfoDisclosure';
import { InlineError, OutlineButton, ScreenHeader, TextAction } from '../ui/primitives';
import {
  groupedCell,
  groupedHeading,
  groupedList,
  groupedRow,
  groupedRowBody,
} from '../ui/recipes';
import { RoomMark } from '../ui/RoomMark';
import { useCoalescedSubscribe } from '../ui/useCoalescedSubscribe';

interface Props {
  groupId: string;
  me: db.ProfileRow;
  onBack: () => void;
  /** Open one member's profile — their safety number and block control live
   * there. Optional like the thread's onStartCall: absent, rows inform. */
  onOpenMember?: (peerId: string) => void;
  /** The room is gone from this device (local delete, or delete for
   * everyone). The thread behind this screen no longer exists. */
  onRoomGone?: () => void;
}

/**
 * The room summary takes the WORST member state, under
 * safety.ts's precedence for the alarming states — changed > mismatched >
 * none — with ONE deliberate inversion at the bottom: `unchecked` outranks
 * `matched` here, although safety.ts ranks them the other way around for a
 * single conversation. That inversion is the rule itself: a summary
 * that read as all-checked while one member was unchecked would be the
 * "verified room" badge this section exists to make impossible. `matched` is
 * reachable only when EVERY member is matched.
 */
export function worstSafetyState(
  states: readonly SafetyState[],
): SafetyState {
  const severity: readonly SafetyState[] = [
    'changed',
    'mismatched',
    'none',
    'unchecked',
    'matched',
  ];
  for (const state of severity) {
    if (states.includes(state)) return state;
  }
  // An empty room summarises as "nothing has been checked", never as matched.
  return 'unchecked';
}

/** The summary sentence per worst state. None of these may ever say
 * "verified" — a safety number is between two people. */
export const ROOM_SAFETY_SUMMARY: Record<SafetyState, string> = {
  changed:
    'Someone’s safety number changed. Nothing sends to them until you review it.',
  // A roster finding, not a pair state — the
  // room's per-pair summary never mints it today, but the record must stay
  // total so the new state cannot render as a missing sentence.
  deviceAdded: 'Someone here added a device. Its safety number is new.',
  mismatched: 'A safety number here didn’t match when it was compared.',
  none: 'You don’t have a safety number with everyone here yet.',
  unchecked: 'You haven’t checked everyone here yet.',
  matched: 'You’ve compared safety numbers with everyone in this group.',
};

/** People-facing copy. The quoted sentences are contractual: the honest-limit
 * pair, the block residual, and the timer
 * line are design-verbatim, and the delete-for-everyone confirm body
 * cannot promise more, because
 * someone who already has the messages can keep them. Where the designed
 * sentence says "phone" for a device this copy cannot see, the device-noun
 * pass renders "device"; the substance is verbatim. */
export const ROOM_COPY = {
  title: 'Group',
  people: (n: number) => (n === 1 ? 'Just you' : `${n} people`),
  /** Appended to `people` when the room holds members as AI agents: they
   * are counted apart from the people. */
  agents: (n: number) => (n === 1 ? ' · 1 AI agent' : ` · ${n} AI agents`),
  runBy: (name: string) => `${name} created this group.`,
  /** In place of `runBy` when the owner is a machine one of this user's
   * devices recorded. Only the owner's roster changes count, and an earlier
   * version of that machine's software can still send one, which this phone
   * applies; nobody else can change who is here. Never shown on the strength
   * of a tag or a sharing grant, which can name a person. */
  machineOwns:
    'Only the machine account that created this group can change its membership. You can leave or start a new group.',
  youRunIt: 'You created this group.',
  ownerBadge: 'Group creator',
  youBadge: 'You',

  membersTitle: 'Members',
  memberRowLabel: (name: string, state: string) => `${name}. ${state}`,

  /** The share-history offer. Sharing NOTHING is
   * the effortless path: it is the first action, it needs no decision, and
   * dismissing the panel shares nothing. Sharing is a deliberate act
   * with a stated extent, never a consequence of adding someone. */
  shareTitle: (name: string) => `Send ${name} some of what was said before?`,
  /** Says the cost plainly, because the people whose words move cannot be
   * asked. No ⓘ: this is a warning, not teaching copy. */
  shareBody:
    'They can’t see anything from before you added them unless you send it. Everyone in the group will see that you shared messages and how many you chose.',
  shareNone: 'Send nothing',
  shareSome: 'Send the last 50',
  shareMore: 'Send the last 200',
  shareDone: (n: number, name: string) =>
    n === 1 ? `Sent 1 message to ${name}.` : `Sent ${n} messages to ${name}.`,
  shareEmpty: 'There was nothing left to send — messages already gone stay gone.',

  rosterInfoLabel: 'Who can add and remove members',
  honestLimit:
    'Only the group creator can add or remove members. Anyone can leave whenever they like.',
  honestLimitInfo:
    'Removing someone tells everyone’s device to stop sending to them. It can’t stop their device from sending to yours — blocking is what does that.',
  noReadReceipts: 'Groups don’t send read receipts.',

  safetyInfoLabel: 'Why there is no group number',
  safetyInfo:
    'A safety number is between two people, so a group can never have one and there is no such thing as a group that checks out as a whole. Open each person to compare yours with theirs.',

  add: 'Add someone',
  addNobody: 'Everyone you talk to is already here.',
  addFull: (max: number) =>
    `This group is full. It can have up to ${max} members.`,
  remove: 'Remove',
  /** The inline confirm: a Remove is as social and as
   * announced as Leave — everyone's device is told, the removed person's
   * included — so it asks the way Leave and both deletes do. Add
   * afterwards is a fresh invitation, never a restore,
   * and the body says so. */
  removeConfirmTitle: (name: string) => `Remove ${name} from this group?`,
  removeConfirmBody: 'Everyone’s device is told to stop sending to them, theirs included. Adding them again sends a new invitation — it doesn’t bring back what they missed.',
  removeConfirm: 'Remove',
  removeFailed: 'Tacendum couldn’t change that. Try again.',

  leave: 'Leave this group',
  leaveConfirmTitle: 'Leave this group?',
  // The device is named in the platform's
  // own words via the token, here and in the five room-copy strings below.
  leaveConfirmBody: `Your ${DEVICE_NOUN} stops sending here and the others see that you left. The chat stays on this ${DEVICE_NOUN} until you delete it — and if you’re invited back, it arrives as an invitation only you can accept.`,
  leaveConfirm: 'Leave',
  cancel: 'Cancel',
  leftAnnounce: 'You left this group.',

  deleteLocal: 'Delete chat from this device',
  deleteLocalInfoLabel: 'What deleting here does',
  deleteLocalInfo: `This deletes the chat from this ${DEVICE_NOUN} only — nobody else is told, and you don’t have to leave first. If you’re still in the group, the chat comes back with its next message.`,
  deleteLocalConfirmTitle: `Delete this chat from this ${DEVICE_NOUN}?`,
  deleteLocalConfirm: 'Delete',

  deleteEveryone: 'Delete for everyone',
  deleteEveryoneConfirmTitle: 'Delete this chat for everyone?',
  /** The confirm copy, noun-neutralized. */
  deleteEveryoneConfirmBody:
    'Asks everyone’s device to delete this chat. People keep anything they already saved, and a device that stays offline longer than a month keeps its copy.',
  deleteEveryoneConfirm: 'Delete for everyone',

  timerTitle: 'Disappearing messages',
  /** verbatim. */
  timerRule:
    'Any member can make messages disappear sooner. Nobody can make them last longer for anyone else.',
  timerStatus: (label: string) =>
    `Messages here disappear after ${label.toLowerCase()}.`,
  timerOff: 'Messages here stay until someone deletes them.',
  timerYours: 'Your own timer. The chat uses the shortest timer any member set.',
  /**
   * Why the chips are off once you have left: a disabled control must
   * say so, in words, not merely refuse the tap. */
  timerLeft: 'You can’t set the timer because you’re no longer in this group.',

  blockTitle: 'Blocking',
  blockLead:
    'You block people, not groups. Open someone’s profile in the group to block them. If you block a member, you can still read the chat but can’t send to it.',
  blockInfoLabel: 'What a block can’t do here',
  /** The residual, verbatim. */
  blockResidual:
    'A block can’t make you invisible in a group you share. Other people quote you and react to you, and they read their copies.',

  failed: 'Tacendum couldn’t do that. Try again.',
  /** An Add refused because the app recognizes the person as an AI agent.
   * Nothing is sent, but a sequence number may already be reserved. */
  addAgentRefused: (name: string) =>
    `Tacendum no longer works with AI agents, so ${name} can’t be added to this group.`,
  /** The records that decide it could not be read when the Add was made. */
  addMemberUnchecked: (name: string) =>
    `Tacendum couldn’t check whether ${name} can join, so they weren’t added. Try again.`,
  /** The same records could not be read when the Add list was drawn, so
   * nobody is offered on a guess. */
  addUnchecked: 'Tacendum couldn’t check who can join this group. Try again.',
  /** The apply stood, the fan-out did not (a relock or a database refusal
   * between them). "Couldn't do that" would be a lie — it DID happen on this
   * device — so this says what is true and how to repair it: redoing the
   * change is a fresh write in the same lane, which applies and sends. */
  sendFailed: `That change was made on this ${DEVICE_NOUN} but couldn’t be sent to the group. Try the change again to send it to the other members.`,
  /** Same split for Delete for everyone, where there is no redo: the room —
   * roster included — is already gone from this device, so the delete
   * cannot be recomposed. Best-effort was already the button's promise. */
  deleteSendFailed: `The chat is gone from this ${DEVICE_NOUN}, but Tacendum couldn’t send the request to delete it for everyone. Other members’ devices keep the chat.`,

} as const;

/** Which inline question is open. Remove carries the member it is about, so
 * two Remove controls can never share one open question. */
type Confirming =
  | 'none'
  | 'leave'
  | 'deleteLocal'
  | 'deleteEveryone'
  | { kind: 'remove'; id: string };

/**
 * Binds an action to the session and the workspace it starts in. A relock or
 * an unlock during one of its waits ends it at the next check, before it
 * writes anything into whichever workspace is open by then, and it fails the
 * way any failed action here does.
 */
function captureWorkspace(): () => void {
  const sameSession = session.captureIdentity();
  const workspace = db.activeWorkspace();
  return () => {
    if (!sameSession() || db.activeWorkspace() !== workspace) {
      throw new Error(ROOM_COPY.failed);
    }
  };
}

/**
 * A room's roster surface: the member list with
 * per-member safety state, the worst-state summary, the named owner, the
 * owner-only Add/Remove, Leave for everyone, both deletes, the timer, and
 * the block explainer's group variant.
 *
 * There is deliberately NO Hand over control, NO frozen banner and NO
 * owner-liveness indicator of any kind (simplified deliberately): an absent
 * owner is not a state this product models — the room carries on, and only
 * add/remove stop happening, because the one writer they count from has
 * stopped writing. Tests assert the absence; a control growing back here is
 * deleted machinery returning.
 *
 * THE WIRE SEAM, stated rather than implied: every roster/settings action
 * here runs the SHARED APPLY LAYER ("transitions in the shared apply
 * layer, not screen handlers") against this phone's own store, handed as the
 * closure to `messaging.fanOutMembership`, which gates it (block before
 * apply), applies it, and then writes the exact wire envelope as the
 * thread's announcement row together with one outbox leg per folded member
 * in one transaction. The screen composes the envelope and the apply; the
 * seam owns the row, the legs, the ledger and the pacing.
 */
export function GroupProfileScreen({
  groupId,
  me,
  onBack,
  onOpenMember,
  onRoomGone,
}: Props) {
  const t = useTheme();
  const [group, setGroup] = useState<db.GroupRow | null>(null);
  const [chat, setChat] = useState<db.ChatRow | null>(null);
  const [slots, setSlots] = useState<db.GroupMemberSlotRow[]>([]);
  const [settings, setSettings] = useState<db.GroupSettingsSlotRow[]>([]);
  const [chats, setChats] = useState<Map<string, db.ChatRow>>(new Map());
  /** The members this room holds as AI agents (messaging.roomAgentIdsFor:
   * a recorded machine, the room's own member list, or the marker their
   * messages here carried). They wear the AI agent tag and are counted
   * apart; nothing else about them changes here. */
  const [roomAgents, setRoomAgents] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  /** Machines one of this user's own devices recorded after the server
   * confirmed them: this device's machine record and a linked device's
   * machine list. The only signal that may say an AI agent ran the room. */
  const [confirmedMachines, setConfirmedMachines] = useState<
    ReadonlySet<string>
  >(() => new Set());
  /** memberId -> safety number, null while none exists. */
  const [numbers, setNumbers] = useState<Map<string, string | null>>(new Map());
  const [confirming, setConfirming] = useState<Confirming>('none');
  const [adding, setAdding] = useState(false);
  const [candidates, setCandidates] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  /** Read by the system-back handler, which is registered once and must see
   * what is open at the moment of the press, not at subscription. */
  const confirmingRef = useRef<Confirming>('none');
  const busyRef = useRef(false);
  confirmingRef.current = confirming;

  const cancelConfirmation = () => {
    if (!busyRef.current) setConfirming('none');
  };

  useEffect(() => {
    // ANDROID SYSTEM BACK closes the question that is open before it leaves
    // the room. The router's handler
    // (App.tsx) pops the route on every press, so backing out of Leave,
    // Delete room, Delete for everyone or Remove somebody threw the person
    // out of the roster instead, question dropped. RN asks the most recent
    // subscriber first and stops at the first `true`; the router subscribed
    // once at app mount and this screen mounts later, so it is asked first.
    //
    // ONE CASE, NOT FOUR, because `confirming` is one state: this screen
    // asks at most one of these questions at a time by construction (each
    // control sets the state the others read), and Remove even carries the
    // member it is about so two Remove controls cannot share one open
    // question. There is no ordering to state because there is never a
    // second thing open.
    //
    // MID-FLIGHT, THE PRESS IS SWALLOWED. Every one of these confirmations
    // disables its own Cancel while the write is going (`busy`), and the
    // system button refuses the same way: a leave or a delete for
    // everyone must not have the route
    // popped out from under it.
    //
    // With nothing open it yields (`false`) and the router pops as it always
    // did. Refs, not state: registered once, and a press can land before a
    // state has flushed. On iOS `BackHandler` is inert, so this registers
    // unconditionally.
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        if (confirmingRef.current === 'none') return false;
        if (busyRef.current) return true;
        setConfirming('none');
        return true;
      },
    );
    return () => subscription.remove();
  }, []);
  /** Who was just added and is being offered history, or null. Cleared by
   * every exit including "Send nothing", so the offer cannot linger and be
   * answered later against a roster that has moved on. */
  const [sharePrompt, setSharePrompt] = useState<string | null>(null);
  /** The outcome of a share, stated rather than assumed. */
  const [shared, setShared] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void (async () => {
      const [g, c, s, cfg, all, agentIds, recognised] = await Promise.all([
        db.getGroup(groupId),
        db.getChat(groupId),
        db.listGroupMemberSlots(groupId),
        db.listGroupSettingsSlots(groupId),
        db.listChats(),
        // Local reads only; nothing here asks the server.
        messaging.roomAgentIdsFor(groupId).catch(() => new Set<string>()),
        db.listRecognisedAgents().catch(() => []),
      ]);
      setGroup(g);
      setChat(c);
      setSlots(s);
      setSettings(cfg);
      setChats(new Map(all.map(row => [row.peerId, row])));
      setRoomAgents(agentIds);
      setConfirmedMachines(
        new Set(
          recognised
            .filter(agent => agent.source !== 'grant')
            .map(agent => agent.peerId),
        ),
      );
    })().catch(() => {});
  }, [groupId]);

  // ONE coalesced re-read per notify burst: subscribed raw, every receipt,
  // frame and socket transition re-ran the seven reads above while a
  // backlog drained.
  useCoalescedSubscribe(refresh);

  const fold = group
    ? foldRoster(group.ownerId, slots, ownerOnlyPolicy)
    : null;
  const members = fold ? [...fold.members] : [];
  const isOwner = group !== null && group.ownerId === me.userId;
  const amIn = fold !== null && verdictFor(fold, me.userId) === 'in';
  const others = members.filter(id => id !== me.userId);
  /** Whether a member wears the AI agent tag. Self never does. */
  const isAgent = (id: string): boolean =>
    id !== me.userId && roomAgents.has(id);
  const agentCount = members.filter(isAgent).length;
  /** The owner is a machine a device of this user recorded. */
  const ownerIsMachine =
    group !== null &&
    group.ownerId !== me.userId &&
    confirmedMachines.has(group.ownerId);
  // Per-member safety numbers, so `none` versus `unchecked` is honest. Keyed
  // on the joined ids so a roster change reloads exactly once.
  const othersKey = others.join(',');
  useEffect(() => {
    let live = true;
    void (async () => {
      const next = new Map<string, string | null>();
      for (const id of othersKey === '' ? [] : othersKey.split(',')) {
        next.set(
          id,
          await messaging.getSafetyNumber(id).catch(() => null),
        );
      }
      if (live) setNumbers(next);
    })();
    return () => {
      live = false;
    };
  }, [othersKey]);

  const nameFor = useCallback(
    (id: string): string => {
      if (id === me.userId) return 'You';
      const row = chats.get(id);
      return personName(id, row?.displayName, row?.localName);
    },
    [chats, me.userId],
  );

  const stateFor = useCallback(
    (id: string): SafetyState =>
      safetyStateFor({
        blocked: messaging.isPeerBlocked(id),
        safety: numbers.get(id) ?? null,
        checkedAt: chats.get(id)?.safetyCheckedAt ?? null,
        mismatchAt: chats.get(id)?.safetyMismatchAt ?? null,
      }),
    [chats, numbers],
  );

  const memberStates = others.map(stateFor);
  const summaryState = worstSafetyState(memberStates);
  const summaryTone = SAFETY_STATUS[summaryState];

  // The anchor's name is peer-chosen free text like a card: sanitized
  // per layer, so a name that is nothing but marks falls to the noun.
  const roomName =
    sanitizeDisplayName(chat?.localName) ||
    sanitizeDisplayName(group?.name) ||
    'This group';
  const ownerName = group ? nameFor(group.ownerId) : '';

  /** A destructive or roster write must fail loudly, never silently — the
   * peer profile's block-write contract, not its note-keeping one. */
  const run = (work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFailed(null);
    void (async () => {
      try {
        await work();
      } catch {
        setFailed(ROOM_COPY.failed);
      } finally {
        busyRef.current = false;
        setBusy(false);
        refresh();
      }
    })();
  };

  /**
   * One roster transition: `fanOutMembership` runs its gates (block above
   * everything, BEFORE the apply — a write it refuses must not fork this
   * phone's roster from everyone else's), then the shared apply layer
   * against this phone's store via the closure, then writes the thread's
   * announcement row — direction 'out', MY authenticated id as authorId —
   * together with one outbox leg per folded member in ONE transaction. A
   * declined or stale apply returns false and nothing is announced or sent
   * by this operation.
   *
   * WHEN THE APPLY SUCCEEDS AND THE SEND STILL FAILS, the user is told, in
   * two different shapes because the truths differ:
   *  - a per-member failure settles as a failed ledger leg. The thread
   *    shows "Not delivered to N of M" under an outgoing room message or
   *    inside the announcement's own event row. An identity-change skip
   *    raises the room banner naming the affected members.
   *  - the whole enqueue failing (a relock mid-action, a database refusal)
   *    throws AFTER the local change stood, so the generic "couldn't do
   *    that" would be a lie — ROOM_COPY.sendFailed says exactly what
   *    happened and that redoing the change re-sends it (a redo is a fresh
   *    seq in the same lane: it applies and fans again).
   */
  const writeRoster = async (memberId: string, state: 'in' | 'out') => {
    const assertCurrent = captureWorkspace();
    // Someone joining is checked against the records as they are now, before
    // anything is reserved: the Add list can be older than a record that
    // makes them an AI agent. Removing someone, leaving and my own rejoin
    // are never checked, so all three keep working whatever the records say.
    if (state === 'in' && memberId !== me.userId) {
      await messaging.checkNewRoomMembers(groupId, [memberId]);
    }
    assertCurrent();
    const seq = await db.reserveGroupSeq(groupId, 'writer');
    // No roster write from this app classes a member as an AI agent. Claims
    // the room already holds are kept (fanOutMembership carries them to a
    // newcomer), but a member added here is never classed.
    let appliedLocally = false;
    try {
      await messaging.fanOutMembership(
        groupId,
        { tcm: 'grp.roster', g: groupId, m: memberId, s: state, n: seq },
        {
          apply: async () => {
            const store = await db.loadGroupStore(groupId);
            assertCurrent();
            const applied = applyRosterWrite(
              store,
              me.userId,
              {
                writerId: me.userId,
                memberId,
                seq,
                state,
              },
              ownerOnlyPolicy,
            );
            await store.persist();
            appliedLocally = applied.outcome === 'applied';
            return appliedLocally;
          },
        },
      );
    } catch (err) {
      if (appliedLocally) {
        setFailed(ROOM_COPY.sendFailed);
        return;
      }
      throw err;
    }
  };

  const leave = () =>
    run(async () => {
      await writeRoster(me.userId, 'out');
      setConfirming('none');
      AccessibilityInfo.announceForAccessibilityWithOptions(
        ROOM_COPY.leftAnnounce,
        { queue: true },
      );
    });

  const removeMember = (memberId: string) =>
    run(async () => {
      await writeRoster(memberId, 'out');
      // Only a write that stood closes the question (Leave's own posture):
      // a failure leaves it open beside the error, so the person can retry
      // or step back without re-finding the row.
      setConfirming('none');
    });

  const addMember = (memberId: string) =>
    run(async () => {
      if (members.length >= GROUP_MAX_MEMBERS) {
        setFailed(ROOM_COPY.addFull(GROUP_MAX_MEMBERS));
        return;
      }
      try {
        await writeRoster(memberId, 'in');
      } catch (err) {
        if ((err as { name?: string } | null)?.name !== 'RoomMemberRefusedError') {
          throw err;
        }
        // Nothing was sent, but the final check may follow sequence reservation.
        // Closing the Add list makes it reread the records when reopened.
        setAdding(false);
        setFailed(
          (err as RoomMemberRefusedError).reason === 'ai_agent'
            ? ROOM_COPY.addAgentRefused(nameFor(memberId))
            : ROOM_COPY.addMemberUnchecked(nameFor(memberId)),
        );
        return;
      }
      setAdding(false);
      // Only AFTER the add lands, so the offer never implies a membership
      // write that failed.
      //
      // The `isOwner` test is belt-and-braces and is UNREACHABLE today: the
      // Add affordance is itself owner-only, so a non-owner never arrives
      // here. Stated because a mutation deleting it survives the suite, and a
      // surviving mutation with no explanation reads as an untested rule. The
      // enforcement point is `messaging.shareHistory`, which refuses a
      // non-owner outright and IS tested — a screen is not a security
      // boundary.
      if (isOwner) setSharePrompt(memberId);
    });

  /**
   * Relay history to someone just added (a stated extent, chosen).
   * Failure is reported, never swallowed: the room has already been told the
   * share was happening, so a silent stall would leave everyone believing the
   * newcomer can see words they cannot.
   */
  const shareHistory = (memberId: string, extent: number) =>
    run(async () => {
      setSharePrompt(null);
      const result = await messaging.shareHistory(groupId, memberId, extent);
      setShared(
        result.shared === 0
          ? ROOM_COPY.shareEmpty
          : ROOM_COPY.shareDone(result.shared, nameFor(memberId)),
      );
    });

  const openAdd = () =>
    run(async () => {
      const all = await db.listChats();
      // AI agents are never offered: neither the accounts this user's devices
      // recorded as agents, nor anyone this room holds as an agent — an agent
      // re-added here would arrive as an unclassed member. A read that fails
      // offers nobody: it is not "no agents here".
      let agents: Set<string>;
      try {
        agents = new Set<string>([
          ...(await db.listRecognisedAgents()).map(a => a.peerId),
          ...(await messaging.roomAgentIdsFor(groupId)),
        ]);
      } catch {
        setFailed(ROOM_COPY.addUnchecked);
        return;
      }
      const ids: string[] = [];
      for (const row of all) {
        if (row.peerId === groupId) continue;
        if (members.includes(row.peerId)) continue;
        if (agents.has(row.peerId)) continue;
        // A person, not a room: rooms have an anchor, people never do.
        if ((await db.getGroup(row.peerId)) !== null) continue;
        ids.push(row.peerId);
      }
      setCandidates(ids);
      setAdding(true);
    });

  const deleteLocal = () =>
    run(async () => {
      // deleteChat's precedent exactly: the conversation goes, the
      // anchor and slots stay, so the room can return on its next message.
      await db.deleteGroup(groupId);
      setConfirming('none');
      onRoomGone?.();
    });

  const deleteEveryone = () =>
    run(async () => {
      // The owner's own counted grp.del through the shared apply layer:
      // 'purged' clears the store, and persist() runs the full purge —
      // anchor, slots, counters, conversation — and never the blocks.
      // The send rides fanOutMembership, which snapshots the folded
      // membership BEFORE the closure purges it and parents the legs outside
      // the room, so the purge cannot eat the very frames announcing it. A
      // counted grp.del renders nothing locally, so there is no
      // announcement row and no thread ledger to point at — which is why a
      // send failure here gets its own copy: the room is gone from this
      // device either way, and pretending otherwise would be worse.
      const assertCurrent = captureWorkspace();
      const seq = await db.reserveGroupSeq(groupId, 'writer');
      let purged = false;
      try {
        await messaging.fanOutMembership(
          groupId,
          { tcm: 'grp.del', g: groupId, n: seq },
          {
            apply: async () => {
              const store = await db.loadGroupStore(groupId);
              assertCurrent();
              const result = applyGroupDel(store, {
                writerId: me.userId,
                seq,
              });
              if (result !== 'purged') return false;
              await store.persist();
              purged = true;
              return true;
            },
          },
        );
      } catch (err) {
        if (purged) {
          setFailed(ROOM_COPY.deleteSendFailed);
          setConfirming('none');
          onRoomGone?.();
          return;
        }
        throw err;
      }
      if (!purged) {
        setFailed(ROOM_COPY.failed);
        return;
      }
      setConfirming('none');
      onRoomGone?.();
    });

  const mySlotSeconds =
    settings.find(s => s.writerId === me.userId)?.disappearSec ?? 0;
  const effectiveSeconds = fold
    ? effectiveDisappearSec(settings, fold, unconditionalPolicy)
    : 0;
  const effectiveLabel = disappearLabel(effectiveSeconds);

  const setTimer = (seconds: number) =>
    run(async () => {
      // Announced only when actually applied — messaging.ts:2370's rule —
      // which is exactly what the closure returning false enforces. The same
      // apply-succeeded-but-send-failed split as writeRoster.
      const assertCurrent = captureWorkspace();
      const seq = await db.reserveGroupSeq(groupId, 'writer');
      let appliedLocally = false;
      try {
        await messaging.fanOutMembership(
          groupId,
          { tcm: 'grp.set', g: groupId, s: seconds, n: seq },
          {
            apply: async () => {
              const store = await db.loadGroupStore(groupId);
              assertCurrent();
              const applied = applySettingsWrite(
                store,
                { writerId: me.userId, seq, disappearSec: seconds },
                unconditionalPolicy,
              );
              await store.persist();
              appliedLocally = applied === 'applied';
              return appliedLocally;
            },
          },
        );
      } catch (err) {
        if (appliedLocally) {
          setFailed(ROOM_COPY.sendFailed);
          return;
        }
        throw err;
      }
    });

  // Owner first, then me, then everyone else by label — the owner is roster
  // state, so the roster surface is where they are named.
  const ordered = [...members].sort((a, b) => {
    const rank = (id: string) =>
      id === group?.ownerId ? 0 : id === me.userId ? 1 : 2;
    return rank(a) - rank(b) || nameFor(a).localeCompare(nameFor(b));
  });

  // The side margin of everything outside a cell: headings, sentences and
  // the information lines stand on the same edge as the cells.
  const edge = { marginHorizontal: t.layout.gutter };
  /** The hairline over a block that stands under another in the same cell,
   * from the text's left edge to the cell's end, as between rows. */
  const underRow = {
    marginLeft: t.space.s6,
    borderTopWidth: t.hairline,
    borderTopColor: t.color.lineSoft,
  };
  /** The spoken name of a member; the AI agent tag rides it, from the
   * member's id alone, never from the shape of its name. */
  const spokenName = (id: string) =>
    isAgent(id) ? `${nameFor(id)}, ${AGENT_TAG.spokenClause}` : nameFor(id);
  /** Whether Leave is a row of the last cell, so Delete knows if it is first. */
  const leaveShown = amIn;
  /** The two or three answers of a question, side by side, the first label on
   * the question's edge despite the action's own padding. */
  const showAdd = isOwner && amIn && !adding;
  const confirmRowSpace = {
    gap: t.space.s6,
    marginTop: t.space.s2,
    marginLeft: -t.space.s4,
  };

  return (
  <GroundProvider ground="grouped">
    <View style={[styles.root, groupedList(t)]}>
      <ScreenHeader
        title={ROOM_COPY.title}
        onBack={onBack}
        backLabel="Back"
        testIDBack="group-profile-back"
        right={
          <View
            style={{
              width: t.layout.touchTarget,
              height: t.layout.touchTarget,
            }}
          />
        }
      />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: t.space.s9 },
        ]}
      >
        <View style={[styles.column, { maxWidth: t.layout.contentMax }]}>
          <View style={[styles.hero, edge, { marginTop: t.space.s8 }]}>
            {/* THE room signal at hero size: a person's circle carries
                initials, a room's carries the people icon — the same mark
                the chat list row and the thread header draw, so the
                identity does not flip between the list and the one screen
                that is about the room. Hidden from VoiceOver like the disc
                it replaces: the name beneath it, and the header's "Group",
                carry the words. */}
            <RoomMark
              roomId={groupId}
              name={roomName}
              size={t.layout.avatar.hero}
              testID="room-hero-mark"
            />
            <Text
              {...heroNameFit(roomName)}
              style={[
                t.type.display,
                styles.centred,
                { marginTop: t.space.s5, color: t.color.inkStrong },
              ]}
              testID="room-name"
            >
              {roomName}
            </Text>
            <Text
              style={[
                t.type.secondary,
                styles.heroLine,
                { marginTop: t.space.s2, color: t.color.inkMuted },
              ]}
              testID="room-people-line"
            >
              {ROOM_COPY.people(members.length - agentCount) +
                (agentCount > 0 ? ROOM_COPY.agents(agentCount) : '')}
            </Text>
            {group ? (
              <Text
                style={[
                  t.type.secondary,
                  styles.heroLine,
                  { marginTop: t.space.s2, color: t.color.inkMuted },
                ]}
                testID="room-owner-line"
              >
                {isOwner
                  ? ROOM_COPY.youRunIt
                  : ownerIsMachine
                    ? ROOM_COPY.machineOwns
                    : ROOM_COPY.runBy(ownerName)}
              </Text>
            ) : null}
          </View>

          {/* Members: the summary first, then each person in one cell with
              their own state, and Add at the end of the cell. The ⓘ under
              the cell explains who can use Add and Remove — shown to
              EVERYONE, because a control that silently fails for non-owners
              would be the worst of both models. */}
          <View style={{ marginTop: t.space.s8 }}>
            <Text accessibilityRole="header" style={groupedHeading(t)}>
              {ROOM_COPY.membersTitle}
            </Text>

            {others.length > 0 ? (
              <Text
                style={[
                  t.type.secondary,
                  edge,
                  {
                    marginBottom: t.space.s4,
                    color: t.color[summaryTone.ink],
                  },
                ]}
                testID={`room-safety-summary-${summaryState}`}
              >
                {ROOM_SAFETY_SUMMARY[summaryState]}
              </Text>
            ) : null}

            <View style={groupedCell(t)}>
              {/* Adding people: the first action in the members’ cell. */}
              {showAdd ? (
                <ActionRow
                  label={ROOM_COPY.add}
                  icon="person-add-outline"
                  onPress={openAdd}
                  disabled={busy}
                  testID="room-add"
                  first
                />
              ) : null}
              {ordered.map((id, index) => {
                const isMe = id === me.userId;
                const first = !showAdd && index === 0;
                const state = isMe ? null : stateFor(id);
                const tone = state ? SAFETY_STATUS[state] : null;
                const stateLabel = state ? SAFETY_COPY[state].label : '';
                const removing =
                  typeof confirming === 'object' &&
                  confirming.kind === 'remove' &&
                  confirming.id === id;
                return (
                  <React.Fragment key={id}>
                    <View
                      style={[groupedRow(t), { minHeight: t.layout.rowHeight }]}
                      testID={`member-${id}`}
                    >
                      <Pressable
                        onPress={
                          !isMe && onOpenMember ? () => onOpenMember(id) : undefined
                        }
                        disabled={isMe || !onOpenMember}
                        testID={`member-open-${id}`}
                        accessibilityRole="button"
                        accessibilityLabel={
                          isMe
                            ? 'You'
                            : ROOM_COPY.memberRowLabel(spokenName(id), stateLabel)
                        }
                        style={({ pressed }) => [
                          styles.memberBody,
                          pressed && { backgroundColor: t.color.pineWash },
                        ]}
                      >
                        <View style={{ marginRight: t.space.s5 }}>
                          <Avatar
                            peerId={id}
                            displayName={
                              isMe
                                ? me.displayName
                                : chats.get(id)?.localName ||
                                  chats.get(id)?.displayName ||
                                  null
                            }
                            photoB64={isMe ? me.avatarB64 : chats.get(id)?.avatarB64}
                            size={t.layout.avatar.person}
                          />
                        </View>
                        {/* The hairline between rows runs on this box's top
                            edge, so it starts at the name. */}
                        <View
                          style={[
                            groupedRowBody(t, first),
                            { minHeight: t.layout.rowHeight, gap: t.space.s4 },
                          ]}
                        >
                          <View style={styles.memberText}>
                            <Text
                              numberOfLines={1}
                              style={[t.type.body, { color: t.color.inkStrong }]}
                            >
                              {nameFor(id)}
                            </Text>
                            {!isMe && tone ? (
                              <Text
                                style={[
                                  t.type.secondary,
                                  { color: t.color[tone.ink] },
                                ]}
                                testID={`member-state-${id}`}
                              >
                                {stateLabel}
                              </Text>
                            ) : null}
                          </View>
                          {/* The marks at the row's end. */}
                          {id === group?.ownerId ? (
                            <Text
                              numberOfLines={1}
                              adjustsFontSizeToFit
                              minimumFontScale={0.7}
                              style={[
                                t.type.secondary,
                                styles.mark,
                                { color: t.color.inkMuted },
                              ]}
                              testID={`owner-badge-${id}`}
                            >
                              {ROOM_COPY.ownerBadge}
                            </Text>
                          ) : null}
                          {isAgent(id) ? (
                            // The stored name stays the name; the tag says
                            // what it is. From the member's id alone: a member
                            // whose display name merely looks like an agent's
                            // gets no tag.
                            <AgentBadge
                              label={AGENT_TAG.rosterBadge}
                              testID={`agent-badge-${id}`}
                            />
                          ) : null}
                        </View>
                      </Pressable>
                      {isOwner && !isMe ? (
                        // The same hairline continues over Remove to the
                        // cell's end.
                        <View
                          style={[
                            styles.rowEnd,
                            {
                              paddingRight: t.space.s4,
                              borderTopWidth: first ? 0 : t.hairline,
                              borderTopColor: t.color.lineSoft,
                            },
                          ]}
                        >
                          <TextAction
                            label={ROOM_COPY.remove}
                            onPress={() => setConfirming({ kind: 'remove', id })}
                            disabled={busy || removing}
                            testID={`member-remove-${id}`}
                          />
                        </View>
                      ) : null}
                    </View>
                    {/* The Remove question, in Leave's inline shape,
                        under the row it is about: the question, what it
                        means, an outlined Remove in danger and the text
                        action that keeps them. Only the confirm writes the
                        roster; the first tap opened this and nothing else. */}
                    {removing ? (
                      <View
                        style={[
                          underRow,
                          {
                            // Under the name it is about.
                            marginLeft:
                              t.space.s6 + t.layout.avatar.person + t.space.s5,
                            paddingVertical: t.space.s5,
                            paddingRight: t.space.s6,
                          },
                        ]}
                        testID={`member-remove-question-${id}`}
                      >
                        <Text style={[t.type.bodyStrong, { color: t.color.inkStrong }]}>
                          {ROOM_COPY.removeConfirmTitle(nameFor(id))}
                        </Text>
                        <Text
                          style={[
                            t.type.compactBody,
                            { marginTop: t.space.s4, color: t.color.inkBody },
                          ]}
                        >
                          {ROOM_COPY.removeConfirmBody}
                        </Text>
                        <View style={{ marginTop: t.space.s4, gap: t.space.s2 }}>
                          <OutlineButton
                            label={ROOM_COPY.removeConfirm}
                            tone="danger"
                            onPress={() => removeMember(id)}
                            disabled={busy}
                            testID={`member-remove-confirm-${id}`}
                          />
                          <TextAction
                            label={ROOM_COPY.cancel}
                            onPress={cancelConfirmation}
                            disabled={busy}
                            testID={`member-remove-cancel-${id}`}
                          />
                        </View>
                      </View>
                    ) : null}
                  </React.Fragment>
                );
              })}
            </View>

            {/* Who can be added, in a cell of their own under the members,
                each with Add at the row's end. */}
            {isOwner && amIn && adding ? (
              <>
                <View style={[groupedCell(t), { marginTop: t.space.s5 }]}>
                  {candidates.length === 0 ? (
                    <Text
                      style={[
                        t.type.secondary,
                        { padding: t.space.s6, color: t.color.inkMuted },
                      ]}
                    >
                      {ROOM_COPY.addNobody}
                    </Text>
                  ) : (
                    candidates.map((id, index) => (
                      <View
                        key={id}
                        style={[groupedRow(t), { minHeight: t.layout.rowHeight }]}
                      >
                        <View style={{ marginRight: t.space.s5 }}>
                          <Avatar
                            peerId={id}
                            displayName={
                              chats.get(id)?.localName ||
                              chats.get(id)?.displayName ||
                              null
                            }
                            photoB64={chats.get(id)?.avatarB64}
                            size={t.layout.avatar.person}
                          />
                        </View>
                        <View
                          style={[
                            groupedRowBody(t, index === 0),
                            { minHeight: t.layout.rowHeight, paddingRight: t.space.s4 },
                          ]}
                        >
                          <Text
                            numberOfLines={1}
                            style={[
                              t.type.body,
                              styles.memberText,
                              { color: t.color.inkStrong },
                            ]}
                          >
                            {nameFor(id)}
                          </Text>
                          <TextAction
                            label="Add"
                            onPress={() => addMember(id)}
                            disabled={busy}
                            testID={`room-add-${id}`}
                          />
                        </View>
                      </View>
                    ))
                  )}
                </View>
                <View style={[styles.textActionOut, edge, { marginLeft: t.layout.gutter - t.space.s4 }]}>
                  <TextAction
                    label={ROOM_COPY.cancel}
                    onPress={() => setAdding(false)}
                    disabled={busy}
                    testID="room-add-cancel"
                  />
                </View>
              </>
            ) : null}

            {/* The share-history offer. Owner only,
                because only the owner can share; shown after the add lands,
                so it never implies a roster write that failed. Sending
                nothing is FIRST and needs no decision — sharing is the
                deliberate act, not the default. */}
            {sharePrompt !== null && isOwner ? (
              <View
                style={[edge, { marginTop: t.space.s5 }]}
                testID="room-share-prompt"
              >
                <Text style={[t.type.bodyStrong, { color: t.color.inkStrong }]}>
                  {ROOM_COPY.shareTitle(nameFor(sharePrompt))}
                </Text>
                <Text
                  style={[
                    t.type.compactBody,
                    { marginTop: t.space.s4, color: t.color.inkBody },
                  ]}
                >
                  {ROOM_COPY.shareBody}
                </Text>
                <View style={[styles.confirmRow, confirmRowSpace]}>
                  <TextAction
                    label={ROOM_COPY.shareNone}
                    onPress={() => setSharePrompt(null)}
                    disabled={busy}
                    testID="room-share-none"
                  />
                  <TextAction
                    label={ROOM_COPY.shareSome}
                    onPress={() => shareHistory(sharePrompt, 50)}
                    disabled={busy}
                    testID="room-share-50"
                  />
                  <TextAction
                    label={ROOM_COPY.shareMore}
                    onPress={() => shareHistory(sharePrompt, 200)}
                    disabled={busy}
                    testID="room-share-200"
                  />
                </View>
              </View>
            ) : null}
            {shared !== null ? (
              <Text
                testID="room-share-result"
                style={[
                  t.type.compactBody,
                  edge,
                  { marginTop: t.space.s4, color: t.color.inkBody },
                ]}
              >
                {shared}
              </Text>
            ) : null}

            <View style={[edge, { marginTop: t.space.s2 }]}>
              <InfoDisclosure
                label={ROOM_COPY.rosterInfoLabel}
                lines={[
                  ROOM_COPY.honestLimit,
                  ROOM_COPY.honestLimitInfo,
                  // Teaching copy for the AI agent tag, only when the roster
                  // actually wears one — the ⓘ teaches what is on screen.
                  ...(agentCount > 0 ? [AGENT_TAG.rosterInfo] : []),
                ]}
                testID="room-roster-info"
              />
              <InfoDisclosure
                label={ROOM_COPY.safetyInfoLabel}
                lines={[ROOM_COPY.safetyInfo]}
                testID="room-safety-info"
              />
            </View>
            <Footnote>{ROOM_COPY.noReadReceipts}</Footnote>
          </View>

          {/* The timer: MY slot is the control, the MINIMUM is the room. What
              the group's timer is now and my choices in one cell, the rules
              under it. */}
          <View style={{ marginTop: t.space.s8 }}>
            <Text accessibilityRole="header" style={groupedHeading(t)}>
              {ROOM_COPY.timerTitle}
            </Text>
            <View style={[groupedCell(t), { padding: t.space.s6 }]}>
              <Text
                style={[t.type.body, { color: t.color.inkBody }]}
                testID="room-timer-status"
              >
                {effectiveLabel === null
                  ? ROOM_COPY.timerOff
                  : ROOM_COPY.timerStatus(effectiveLabel)}
              </Text>
              {/* Five chips, wrapping — the room list stops one short of the
                  1:1 list because the room wire does. Pinned as a contract in
                  GroupProfile.test.tsx. */}
              <View
                style={[styles.timerRow, { gap: t.space.s4, marginTop: t.space.s5 }]}
                testID="room-timer-row"
              >
                {DISAPPEAR_OPTIONS_ROOM.map(option => {
                  const active = option.seconds === mySlotSeconds;
                  // Off for good once I have left: the chips say so to
                  // VoiceOver AND to the eye — the Surface with a gray edge and
                  // muted ink, never opacity or a fill — and a line beneath
                  // says why. `busy` disables the tap but keeps the live look:
                  // a write in flight is not a reason the person needs telling.
                  const locked = !amIn;
                  const disabled = busy || locked;
                  return (
                    <Pressable
                      key={option.seconds}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active, disabled }}
                      accessibilityLabel={option.label}
                      testID={`room-timer-${option.seconds}`}
                      disabled={disabled}
                      onPress={() => setTimer(option.seconds)}
                      style={({ pressed }) => [
                        styles.timerChip,
                        {
                          minHeight: t.layout.touchTarget,
                          paddingHorizontal: t.space.s5,
                          borderRadius: t.radius.button,
                          // The Surface at rest, selected or locked: the edge
                          // and the label carry the state; only a press fills it.
                          backgroundColor:
                            pressed && !active
                              ? t.color.paperInset
                              : t.color.paperSheet,
                          borderColor:
                            active && !locked ? t.color.pineLine : t.color.lineSoft,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          t.type.compactStrong,
                          {
                            color: locked
                              ? t.color.inkMuted
                              : active
                                ? t.color.pine
                                : t.color.inkBody,
                          },
                        ]}
                      >
                        {option.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            {!amIn ? (
              <Footnote testID="room-timer-locked">{ROOM_COPY.timerLeft}</Footnote>
            ) : null}
            <Footnote>{ROOM_COPY.timerYours}</Footnote>
            <Footnote>{ROOM_COPY.timerRule}</Footnote>
            <Footnote>{DISAPPEAR.limit}</Footnote>
          </View>

          {/* Blocking, said honestly for a shared room: there is nothing to
              press here, only what a block can and cannot do. */}
          <View style={{ marginTop: t.space.s8 }}>
            <Text accessibilityRole="header" style={groupedHeading(t)}>
              {ROOM_COPY.blockTitle}
            </Text>
            <Text
              style={[t.type.compactBody, edge, { color: t.color.inkMuted }]}
            >
              {ROOM_COPY.blockLead}
            </Text>
            <View style={[edge, { marginTop: t.space.s2 }]}>
              <InfoDisclosure
                label={ROOM_COPY.blockInfoLabel}
                lines={[ROOM_COPY.blockResidual]}
                testID="room-block-info"
              />
            </View>
          </View>

          {/* Leaving and deleting, the last cell: each a destructive row that
              opens its own question in place. Leave is sovereign — every
              member, always, owner included; nothing can gate it. */}
          <View style={[groupedCell(t), { marginTop: t.space.s8 }]}>
            {amIn ? (
              confirming === 'leave' ? (
                <View style={{ padding: t.space.s6 }}>
                  <Text style={[t.type.bodyStrong, { color: t.color.inkStrong }]}>
                    {ROOM_COPY.leaveConfirmTitle}
                  </Text>
                  <Text
                    style={[
                      t.type.compactBody,
                      { marginTop: t.space.s4, color: t.color.inkBody },
                    ]}
                  >
                    {ROOM_COPY.leaveConfirmBody}
                  </Text>
                  <View style={{ marginTop: t.space.s4, gap: t.space.s2 }}>
                    <OutlineButton
                      label={ROOM_COPY.leaveConfirm}
                      tone="danger"
                      onPress={leave}
                      disabled={busy}
                      testID="room-leave-confirm"
                    />
                    <TextAction
                      label={ROOM_COPY.cancel}
                      onPress={cancelConfirmation}
                      disabled={busy}
                      testID="room-leave-cancel"
                    />
                  </View>
                </View>
              ) : (
                <DestructiveRow
                  label={ROOM_COPY.leave}
                  onPress={() => setConfirming('leave')}
                  disabled={busy}
                  testID="room-leave"
                  first
                />
              )
            ) : null}

            {confirming === 'deleteLocal' ? (
              <View
                style={[
                  leaveShown ? underRow : { marginLeft: t.space.s6 },
                  { paddingVertical: t.space.s6, paddingRight: t.space.s6 },
                ]}
              >
                <Text style={[t.type.bodyStrong, { color: t.color.inkStrong }]}>
                  {ROOM_COPY.deleteLocalConfirmTitle}
                </Text>
                <Text
                  style={[
                    t.type.compactBody,
                    { marginTop: t.space.s4, color: t.color.inkBody },
                  ]}
                >
                  {ROOM_COPY.deleteLocalInfo}
                </Text>
                <View style={{ marginTop: t.space.s4, gap: t.space.s2 }}>
                  <OutlineButton
                    label={ROOM_COPY.deleteLocalConfirm}
                    tone="danger"
                    onPress={deleteLocal}
                    disabled={busy}
                    testID="room-delete-confirm"
                  />
                  <TextAction
                    label={ROOM_COPY.cancel}
                    onPress={cancelConfirmation}
                    disabled={busy}
                    testID="room-delete-cancel"
                  />
                </View>
              </View>
            ) : (
              <DestructiveRow
                label={ROOM_COPY.deleteLocal}
                onPress={() => setConfirming('deleteLocal')}
                disabled={busy}
                testID="room-delete"
                first={!leaveShown}
              />
            )}

            {isOwner ? (
              confirming === 'deleteEveryone' ? (
                <View
                  style={[
                    underRow,
                    { paddingVertical: t.space.s6, paddingRight: t.space.s6 },
                  ]}
                >
                  <Text style={[t.type.bodyStrong, { color: t.color.inkStrong }]}>
                    {ROOM_COPY.deleteEveryoneConfirmTitle}
                  </Text>
                  {/* Deletion is best-effort on other
                      people's devices, never a guarantee. */}
                  <Text
                    style={[
                      t.type.compactBody,
                      { marginTop: t.space.s4, color: t.color.inkBody },
                    ]}
                    testID="room-delete-everyone-body"
                  >
                    {ROOM_COPY.deleteEveryoneConfirmBody}
                  </Text>
                  <View style={{ marginTop: t.space.s4, gap: t.space.s2 }}>
                    <OutlineButton
                      label={ROOM_COPY.deleteEveryoneConfirm}
                      tone="danger"
                      onPress={deleteEveryone}
                      disabled={busy}
                      testID="room-delete-everyone-confirm"
                    />
                    <TextAction
                      label={ROOM_COPY.cancel}
                      onPress={cancelConfirmation}
                      disabled={busy}
                      testID="room-delete-everyone-cancel"
                    />
                  </View>
                </View>
              ) : (
                <DestructiveRow
                  label={ROOM_COPY.deleteEveryone}
                  onPress={() => setConfirming('deleteEveryone')}
                  disabled={busy}
                  testID="room-delete-everyone"
                  first={false}
                />
              )
            ) : null}
          </View>
          {!amIn ? (
            <Footnote testID="room-left-note">
              You’re no longer in this group. The chat stays here until you
              delete it.
            </Footnote>
          ) : null}
          <View style={[edge, { marginTop: t.space.s2 }]}>
            <InfoDisclosure
              label={ROOM_COPY.deleteLocalInfoLabel}
              lines={[ROOM_COPY.deleteLocalInfo]}
              testID="room-delete-info"
            />
          </View>

          {failed ? (
            <View style={edge}>
              <InlineError message={failed} testID="room-action-error" />
            </View>
          ) : null}
        </View>
      </ScrollView>
    </View>
  </GroundProvider>
  );
}

/**
 * How a name standing large stays readable at every text size: it grows only
 * to 1.3x, a name of one word stays on one line and shrinks to fit rather than
 * breaking inside the word, and a longer name takes at most two lines.
 */
function heroNameFit(name: string) {
  return /\s/.test(name)
    ? ({ numberOfLines: 2, maxFontSizeMultiplier: 1.3 } as const)
    : ({
        numberOfLines: 1,
        adjustsFontSizeToFit: true,
        minimumFontScale: 0.7,
        maxFontSizeMultiplier: 1.3,
      } as const);
}

/** A sentence under a group that explains it: small print in the muted ink,
 * on the edge the group's heading stands on. */
function Footnote({
  children,
  testID,
}: {
  children: React.ReactNode;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <Text
      {...(testID ? { testID } : {})}
      style={[
        t.type.compactBody,
        {
          marginTop: t.space.s4,
          marginHorizontal: t.layout.gutter,
          color: t.color.inkMuted,
        },
      ]}
    >
      {children}
    </Text>
  );
}

/**
 * A row that starts something: the pale accent disc with its glyph, the label
 * in the accent, at least a list row high. `first` is false for a row under
 * another in the same cell, which draws the hairline from the label's edge.
 */
function ActionRow({
  label,
  icon,
  onPress,
  disabled,
  testID,
  first,
}: {
  label: string;
  icon: IconName;
  onPress: () => void;
  disabled?: boolean;
  testID: string;
  first: boolean;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      testID={testID}
      style={({ pressed }) => [
        groupedRow(t),
        { minHeight: t.layout.rowHeight },
        pressed && !disabled && { backgroundColor: t.color.pineWash },
      ]}
    >
      <View
        style={[
          styles.disc,
          {
            width: t.layout.actionDisc,
            height: t.layout.actionDisc,
            borderRadius: t.radius.circle,
            marginRight: t.space.s5,
            backgroundColor: t.color.accentTint,
          },
        ]}
      >
        <Icon
          name={icon}
          size={t.layout.icon.action}
          color={t.color.onAccentTint}
        />
      </View>
      <View style={[groupedRowBody(t, first), { minHeight: t.layout.rowHeight }]}>
        <Text
          style={[
            t.type.bodyStrong,
            styles.memberText,
            { color: disabled ? t.color.inkMuted : t.color.pine },
          ]}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

/**
 * A row that destroys or cuts something off: the label alone in danger, no
 * chevron. They stand together in the screen's last cell.
 */
function DestructiveRow({
  label,
  onPress,
  disabled,
  testID,
  first,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  testID: string;
  first: boolean;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      testID={testID}
      style={({ pressed }) => [
        groupedRow(t),
        pressed && !disabled && { backgroundColor: t.color.dangerWash },
      ]}
    >
      <View style={groupedRowBody(t, first)}>
        <Text
          style={[
            t.type.body,
            styles.memberText,
            { color: disabled ? t.color.inkMuted : t.color.danger },
          ]}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flex: 1 },
  scrollContent: { flexGrow: 1, alignItems: 'center' },
  column: { width: '100%' },

  hero: { alignItems: 'center' },
  centred: { textAlign: 'center' },
  /** A line under the name: centred, at a reading width. */
  heroLine: { maxWidth: 320, textAlign: 'center' },

  /** The part of a member's row that opens their profile. */
  memberBody: {
    flex: 1,
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
  },
  memberText: { flex: 1, minWidth: 0 },
  /** A mark at the row's end keeps its own width. */
  mark: { flexShrink: 0 },
  /** Remove at the row's end, under the same hairline as the row. */
  rowEnd: { alignSelf: 'stretch', justifyContent: 'center' },
  /** A lone text action under a cell, its label on the edge. */
  textActionOut: { alignSelf: 'flex-start' },

  timerRow: { flexDirection: 'row', flexWrap: 'wrap' },
  timerChip: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },

  confirmRow: { flexDirection: 'row', flexWrap: 'wrap' },
  /** The action disc: its glyph centred. */
  disc: { alignItems: 'center', justifyContent: 'center' },
});
