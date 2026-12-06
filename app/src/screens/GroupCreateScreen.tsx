import React, { useCallback, useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { GROUP_MAX_MEMBERS } from '@tacendum/shared/group-envelope';
import { applyGroupNew, ownerOnlyPolicy } from '@tacendum/shared/group-fold';
import * as db from '../db';
import { encodeEnvelope } from '../envelope';
import { messaging, type RoomMemberRefusedError } from '../messaging';
import { nextMsgId } from '../msgid';
import { personName } from '../person';
import { session } from '../session';
import { useTheme } from '../theme';
import { Icon } from '../ui/Icon';
import { Avatar } from '../ui/Avatar';
import { InlineError, PrimaryButton, ScreenHeader, TextAction } from '../ui/primitives';
import * as recipes from '../ui/recipes';
import { RoomMark } from '../ui/RoomMark';
import { useCoalescedSubscribe } from '../ui/useCoalescedSubscribe';

interface Props {
  profile: db.ProfileRow;
  onBack: () => void;
  /** Open the room's thread once it exists. */
  onOpenRoom: (groupId: string) => void;
}

const COPY = {
  title: 'New group',
  intro:
    'A group is a shared chat for the people you choose. Members can see messages sent while they’re in the group.',

  nameLabel: 'Group name',
  namePlaceholder: 'What to call it',

  membersLabel: 'Members',
  /** The cap counts YOU (`ms` includes the creator), and the counter
   * says so rather than letting 11 read as a full room of 11. */
  seatCount: (taken: number) =>
    `${taken} of ${GROUP_MAX_MEMBERS}, including you`,
  capReached: `A group can have up to ${GROUP_MAX_MEMBERS} members, including you.`,
  identityChanged:
    'Their safety number changed. Review it in your chat with them before adding them.',
  /** The group the identity-changed rows sit under, at the bottom of the
   * list: a seat that cannot be taken yet is not shuffled in among the
   * ones that can. */
  needsReview: 'Needs review',
  /** Someone this device blocks is left off the list without a row — the
   * one line that says so, shown only when it actually happened. */
  blockedOmitted: 'People you’ve blocked aren’t listed.',
  /** The chip's VoiceOver name: the chip IS the un-pick. */
  removePick: (name: string) => `Remove ${name}`,
  noContacts:
    'You can only add people you already have a chat with. Tap New chat in Chats to start one.',

  create: 'Create group',
  creating: 'Creating…',

  aboutToggle: 'About groups',
  // What the UI says must be exactly what the
  // design does. Two facts, behind the ⓘ, in the vault tone.
  // The person reading this screen is the one creating the group, and the
  // role does not pass to anyone else.
  aboutAuthority:
    'Only you will be able to add or remove members: a group stays with its creator. Anyone can leave whenever they like.',
  // The framing, which must not be softened: the room — name, roster,
  // contents — is hidden from the server; the fan-out is not, and an
  // operator who wants the member list gets it. Never claim more or less.
  aboutServer:
    'Tacendum encrypts the group name, member list and messages. Each member gets an encrypted ' +
    'copy. The server still sees where each copy goes, so someone who runs it can work out who’s in the group.',

  nameNeeded: 'Give the group a name first.',
  memberNeeded: 'Pick at least one person.',
  /** Under a Create button that is off for both reasons at once. The
   * single-reason lines above serve when only one is missing. */
  createHint: 'Name the group and pick at least one person.',
  createFailed: 'Tacendum couldn’t create this group. Try again.',
  inviteFailed: (names: string) =>
    `The group was made, but the invitation to ${names} couldn’t be sent.`,
  openAnyway: 'Open the group',
  /** Someone picked is recorded as an AI agent by the time Create is pressed
   * (createRoom's check). They are unpicked, and nothing was made. */
  agentRefused: (names: string) =>
    `Tacendum no longer works with AI agents, so ${names} can’t join. The group wasn’t created.`,
  /** The records that decide who may join could not be read when Create was
   * pressed. Nothing was made. */
  membersUnchecked:
    'Tacendum couldn’t check who can join, so the group wasn’t created. Try again.',
  /** The same records could not be read when the list was drawn, so nobody
   * is offered on a guess. */
  listUnchecked: 'Tacendum couldn’t check who can join a group. Try again later.',
} as const;

/** A pick's checkbox: its outline, and its tick as a share of its side. */
const CHECKBOX_EDGE = 1.5;
const TICK_SHARE = 0.75;

/** One picked-or-pickable person, resolved once at load. */
interface Candidate {
  chat: db.ChatRow;
  /** A changed safety number keeps the seat empty until it is reviewed —
   * fanOut would only skip their legs loudly anyway, so the
   * honest place to stop is before they are on the roster at all. */
  identityChanged: boolean;
}

export interface RoomCreateResult {
  groupId: string;
  /** Members whose invitation could not be sent. They are on the roster —
   * the roster is the owner's claim — but nothing reached their phone. */
  failed: { peerId: string; reason: string }[];
}

/**
 * Make a room: mint its id, anchor it with MYSELF as owner, seed the roster,
 * and send each member the `grp.new` — all through machinery that already
 * exists, composed here rather than re-implemented.
 *
 *  - The id is a fresh ULID from the platform RNG (`nextMsgId`). Never in
 *    `SendFrame.to`: it only ever rides inside ciphertext.
 *  - The anchor + roster + chats row land through the SAME apply path a
 *    receiver runs (`applyGroupNew` over `loadGroupStore`), so the creator's
 *    phone holds exactly what every member's phone will hold — one code
 *    path, not a creator-shaped copy of it. The apply rides INSIDE
 *    `fanOutMembership`'s gates→apply→compose order, so a refused room is
 *    refused before anything is anchored.
 *  - The invitations are ONE room-scoped fan-out (`fanOutMembership`): one
 *    announcement row in the room itself, one outbox leg per member, one
 *    transaction. The previous seam — the encoded `grp.new` pushed through
 *    `messaging.sendText` per member — was honest but wrong in exactly the
 *    way its own comment predicted: each invitation was a 1:1-scoped
 *    envelope, so every member's PRIVATE thread on this phone grew an
 *    out-row and a "New group" preview, and those legs survived
 *    `deleteGroup` because nothing tied them to the room. The room-scoped
 *    fan-out leaves no row in any 1:1 thread, its legs die with the room,
 *    and the legs share the pacing budget instead of bursting.
 *
 * Gate order mirrors `fanOut`: the block check runs before ANY
 * allocation — nothing minted, nothing written, for a room that would
 * contain someone this device blocks. Read from `blocked_peers`, not from
 * messaging's enforcement Set, so a duress session answers from the decoy
 * workspace's own truth. Then who may join is checked
 * (messaging.checkNewRoomMembers), also before any allocation: someone this
 * app treats as an AI agent at this moment, or a record that cannot be
 * read, refuses the room, whatever the picker showed when it drew its list.
 */
export async function createRoom(
  selfId: string,
  name: string,
  memberIds: string[],
): Promise<RoomCreateResult> {
  // Bound to the session and workspace it starts in. A relock or an unlock
  // during any wait below ends it before its next read or write, so nothing
  // of this group reaches whichever workspace is open by then.
  const sameSession = session.captureIdentity();
  const workspace = db.activeWorkspace();
  const assertCurrent = (): void => {
    if (!sameSession() || db.activeWorkspace() !== workspace) {
      throw new Error(COPY.createFailed);
    }
  };
  const nm = name.trim();
  const members = [...new Set(memberIds)].filter(id => id !== selfId);
  if (nm === '') throw new Error(COPY.nameNeeded);
  if (members.length === 0) throw new Error(COPY.memberNeeded);
  // GROUP_MAX_MEMBERS in the composer, not only the schema:
  // the schema bounds what a peer's grp.new may carry; this bounds what
  // THIS phone will mint. The +1 is me — `ms` includes the creator.
  if (members.length + 1 > GROUP_MAX_MEMBERS) {
    throw new Error(COPY.capReached);
  }
  for (const memberId of members) {
    assertCurrent();
    if ((await db.getBlockedAt(memberId)) !== null) {
      // Same refusal class as fanOut's gate 2: a room containing
      // someone you blocked is read-only from birth, so it is never made.
      throw new Error(COPY.createFailed);
    }
  }
  // Decided from the records as they are now, not from the picker's list:
  // a linked device's machine list, a Disconnect or a room message can make
  // someone an AI agent in between. Throws RoomMemberRefusedError with
  // nothing minted, reserved, written or sent.
  assertCurrent();
  await messaging.checkNewRoomMembers(null, members);

  assertCurrent();
  const groupId = await nextMsgId();
  assertCurrent();
  const roster = [selfId, ...members];
  // A new room classes nobody as an AI agent (no `ic`): the check above lets
  // none join, and the picker below never offers one.
  // Compose-time validation BEFORE any write (envelope.ts's invariant: an
  // envelope this build cannot parse must never be encodable). A refused
  // name or roster throws here, with the database untouched.
  encodeEnvelope({ tcm: 'grp.new', g: groupId, nm, ms: roster, n: 1 });

  const seq = await db.reserveGroupSeq(groupId, 'writer');
  assertCurrent();

  // One room-scoped fan-out: the seam runs its gates, then the apply below
  // (anchor + roster + presence through the receiver's own apply path), then
  // writes the room's own first row — the same attributed grp.new row a
  // member's phone writes at accept, so the thread opens on "New
  // room" — together with every invitation leg in ONE transaction. A member
  // whose invitation cannot be composed becomes a settled failed leg, never
  // a stranded fan-out (the skip rule), and the roster keeps their seat:
  // the roster is the owner's claim, and silently shrinking it would be
  // The exact omission.
  const result = await messaging.fanOutMembership(
    groupId,
    { tcm: 'grp.new', g: groupId, nm, ms: roster, n: seq },
    {
      apply: async () => {
        assertCurrent();
        const store = await db.loadGroupStore(groupId);
        assertCurrent();
        store.anchorName = nm;
        applyGroupNew(
          store,
          selfId,
          {
            writerId: selfId,
            members: roster,
            seq,
          },
          ownerOnlyPolicy,
        );
        await store.persist();
        return true;
      },
    },
  );

  const failed: RoomCreateResult['failed'] = [
    ...(result?.skipped ?? []).map(peerId => ({
      peerId,
      reason: COPY.identityChanged,
    })),
    ...(result?.failed ?? []).map(peerId => ({
      peerId,
      reason: 'not sent',
    })),
  ];
  return { groupId, failed };
}

/**
 * The hairline between two candidates. A module-level component, not an
 * arrow in the FlatList prop: defined during render, React saw a new
 * component type every render and remounted every separator — and lint
 * said so. */
function CandidateSeparator(): React.JSX.Element {
  const t = useTheme();
  return (
    <View
      testID="room-separator"
      style={{
        // From the name's left edge: past the person's circle and the space
        // after it.
        marginLeft: t.layout.avatar.person + t.space.s5,
        height: t.hairline,
        backgroundColor: t.color.lineSoft,
      }}
    />
  );
}

/**
 * Name the room, pick its people, create it.
 * The pick list is the chat list minus rooms (a room cannot join a room) and
 * minus anyone this device blocks; a changed safety number shows, disabled,
 * with its reason — a seat that silently failed would be the exact tell.
 */
export function GroupCreateScreen({ profile, onBack, onOpenRoom }: Props) {
  const t = useTheme();
  const [name, setName] = useState('');
  const [focused, setFocused] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [about, setAbout] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Set when the room exists but some invitation could not be sent, so the
   * error can offer the room instead of stranding the person here. */
  const [createdId, setCreatedId] = useState<string | null>(null);
  /** How many conversations were left off the list because this device
   * blocks the person: the one number the omission line needs. Counted from
   * the rows actually skipped, not from `blocked_peers` — a blocked id with
   * no conversation was never a candidate. */
  const [omittedBlocked, setOmittedBlocked] = useState(0);
  /** The records that say who is an AI agent could not be read at the last
   * look. No list is drawn from that read: an earlier list stays (Create
   * checks again anyway), and with none the list says why it is empty. */
  const [listUnchecked, setListUnchecked] = useState(false);

  const refresh = useCallback(() => {
    void (async () => {
      const [chats, blocked, agents] = await Promise.all([
        db.listChats(),
        db.listBlockedPeers().catch(() => [] as string[]),
        // A failed read is not "no agents here".
        db.listRecognisedAgents().catch(() => null),
      ]);
      if (agents === null) {
        setListUnchecked(true);
        return;
      }
      setListUnchecked(false);
      const blockedSet = new Set(blocked);
      // Accounts this user's devices recorded as AI agents are never offered.
      const agentSet = new Set(agents.map(a => a.peerId));
      const rows: Candidate[] = [];
      let omitted = 0;
      for (const chat of chats) {
        if (blockedSet.has(chat.peerId)) {
          omitted += 1;
          continue;
        }
        if (agentSet.has(chat.peerId)) continue;
        // A room is not a person: rows with an anchor never appear here.
        if ((await db.getGroup(chat.peerId).catch(() => null)) !== null) {
          continue;
        }
        rows.push({
          chat,
          identityChanged: chat.identityChangedAt !== null,
        });
      }
      // The pickable rows first, in the chat list's own order; the
      // identity-changed rows after them, in theirs. A stable sort, so
      // nothing inside either group moves.
      rows.sort((a, b) => Number(a.identityChanged) - Number(b.identityChanged));
      setCandidates(rows);
      setOmittedBlocked(omitted);
    })();
  }, []);

  /** Where the "Needs review" group starts, or -1 with nobody to review. */
  const reviewFrom = useMemo(
    () => candidates.findIndex(c => c.identityChanged),
    [candidates],
  );

  // ONE coalesced re-read per notify burst: subscribed raw, every receipt,
  // frame and socket transition re-ran the listChats + a getGroup per row
  // above while a backlog drained.
  useCoalescedSubscribe(refresh);

  // The composer's half of the bound: at the cap, unpicked rows close.
  const seatsTaken = picked.size + 1;
  const full = seatsTaken >= GROUP_MAX_MEMBERS;

  const toggle = useCallback(
    (peerId: string) => {
      setError(null);
      setPicked(current => {
        const next = new Set(current);
        if (next.has(peerId)) {
          next.delete(peerId);
        } else {
          if (next.size + 1 >= GROUP_MAX_MEMBERS) return current;
          next.add(peerId);
        }
        return next;
      });
    },
    [],
  );

  const nameFor = useCallback(
    (peerId: string) => {
      const row = candidates.find(c => c.chat.peerId === peerId);
      return row
        ? personName(peerId, row.chat.displayName, row.chat.localName)
        : personName(peerId);
    },
    [candidates],
  );

  /** The picks as chips, in pick order: the list scrolls, the strip does
   * not, so the whole roster is visible beside the counter. */
  const chips = useMemo(
    () => [...picked].map(peerId => ({ peerId, name: nameFor(peerId) })),
    [nameFor, picked],
  );

  const create = useCallback(() => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void (async () => {
      let result: RoomCreateResult;
      try {
        result = await createRoom(profile.userId, name, [...picked]);
      } catch (err) {
        setBusy(false);
        const refusal =
          (err as { name?: string } | null)?.name === 'RoomMemberRefusedError'
            ? (err as RoomMemberRefusedError)
            : null;
        if (refusal?.reason === 'ai_agent') {
          // Off the picks, and off the list once it is drawn again from the
          // records that refused them.
          const refused = new Set(refusal.agentIds);
          setPicked(current => new Set([...current].filter(id => !refused.has(id))));
          setError(COPY.agentRefused(refusal.agentIds.map(nameFor).join(', ')));
          refresh();
          return;
        }
        setError(
          refusal
            ? COPY.membersUnchecked
            : err instanceof Error
              ? err.message
              : COPY.createFailed,
        );
        return;
      }
      if (result.failed.length > 0) {
        // The room exists; the failure is named, never absorbed.
        setBusy(false);
        setCreatedId(result.groupId);
        setError(
          COPY.inviteFailed(
            result.failed.map(f => nameFor(f.peerId)).join(', '),
          ),
        );
        return;
      }
      onOpenRoom(result.groupId);
    })();
  }, [busy, name, nameFor, onOpenRoom, picked, profile.userId, refresh]);

  const header = useMemo(
    () => (
      <View>
        {/* The room's mark: the circle with the people icon that every
            room row and the room profile draw, at hero size, whatever the
            name field holds. There is no id yet (it is minted at create),
            so the preview takes the colour pair an empty id picks. Visual
            only: the field beneath it carries the words. */}
        <View style={styles.preview}>
          <RoomMark
            roomId=""
            name={name}
            size={t.layout.avatar.hero}
            testID="room-preview-mark"
          />
        </View>
        <View style={styles.labelled}>
          <Text style={[t.type.secondary, { color: t.color.inkMuted }]}>
            {COPY.nameLabel}
          </Text>
          <TextInput
            value={name}
            onChangeText={next => {
              setName(next);
              setError(current => (current === null ? current : null));
            }}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder={COPY.namePlaceholder}
            placeholderTextColor={recipes.placeholderColor(t)}
            keyboardAppearance={t.scheme}
            selectionColor={t.color.pine}
            cursorColor={t.color.pine}
            accessibilityLabel={COPY.nameLabel}
            autoCorrect={false}
            // The wire bound (group-envelope's name schema), enforced where
            // the typing happens rather than discovered at encode time.
            maxLength={80}
            returnKeyType="done"
            testID="room-name-input"
            style={[recipes.field(t), focused && recipes.fieldFocused(t)]}
          />
        </View>

        <Text
          style={[t.type.secondary, styles.intro, { color: t.color.inkMuted }]}
        >
          {COPY.intro}
        </Text>
        <Pressable
          onPress={() => setAbout(open => !open)}
          accessibilityRole="button"
          accessibilityLabel={COPY.aboutToggle}
          accessibilityState={{ expanded: about }}
          testID="room-about"
          style={({ pressed }) => [
            styles.aboutToggle,
            {
              minHeight: t.layout.touchTarget,
              borderRadius: t.radius.button,
              backgroundColor: pressed ? t.color.pineWash : 'transparent',
            },
          ]}
        >
          <Text style={[t.type.buttonCompact, { color: t.color.pine }]}>
            {COPY.aboutToggle}
          </Text>
        </Pressable>
        {about ? (
          <View testID="room-about-body">
            {[COPY.aboutAuthority, COPY.aboutServer].map(line => (
              <Text
                key={line}
                style={[
                  t.type.secondary,
                  styles.aboutLine,
                  { color: t.color.inkMuted },
                ]}
              >
                {line}
              </Text>
            ))}
          </View>
        ) : null}

        {/* The heading over the people, the count of seats at its end. */}
        <View style={styles.membersRow}>
          <Text
            testID="room-members-heading"
            style={[recipes.groupedHeading(t), styles.flushHeading]}
          >
            {COPY.membersLabel}
          </Text>
          <Text
            style={[t.type.rowMeta, { color: full ? t.color.pine : t.color.inkMuted }]}
            testID="room-seat-count"
          >
            {COPY.seatCount(seatsTaken)}
          </Text>
        </View>
        {full ? (
          <Text
            style={[
              t.type.compactBody,
              styles.capNote,
              { color: t.color.inkMuted },
            ]}
            testID="room-cap-note"
          >
            {COPY.capReached}
          </Text>
        ) : null}
        {omittedBlocked > 0 ? (
          <Text
            style={[
              t.type.compactBody,
              styles.blockedNote,
              { color: t.color.inkMuted },
            ]}
            testID="room-blocked-note"
          >
            {COPY.blockedOmitted}
          </Text>
        ) : null}
        {chips.length > 0 ? (
          <View style={styles.picks} testID="room-picks">
            {chips.map(chip => (
              <Pressable
                key={chip.peerId}
                onPress={() => toggle(chip.peerId)}
                accessibilityRole="button"
                accessibilityLabel={COPY.removePick(chip.name)}
                testID={`room-chip-${chip.peerId}`}
                // 44pt effective on a 32pt pill — the reaction chips'
                // discipline: the box plus 6 of slop is exactly 44.
                hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                style={({ pressed }) => [
                  styles.chip,
                  {
                    borderRadius: t.radius.circle,
                    borderColor: t.color.pineLine,
                    backgroundColor: pressed
                      ? t.color.paperInset
                      : t.color.paperSheet,
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={[t.type.buttonCompact, { color: t.color.pine }]}
                >
                  {chip.name}
                </Text>
                <View style={styles.chipMark}>
                  <Icon name="close" size={15} color={t.color.inkMuted} />
                </View>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    ),
    [about, chips, focused, full, name, omittedBlocked, seatsTaken, t, toggle],
  );

  /** Why Create is off, in one line under it — or nothing once it is on,
   * while it is working, or while the room already exists and the footer
   * is saying something more important. */
  const missingName = name.trim() === '';
  const missingPeople = picked.size === 0;
  const createHint =
    busy || createdId !== null || error !== null
      ? null
      : missingName && missingPeople
        ? COPY.createHint
        : missingName
          ? COPY.nameNeeded
          : missingPeople
            ? COPY.memberNeeded
            : null;

  return (
    <View style={[styles.root, { backgroundColor: t.color.paperGround }]}>
      <ScreenHeader title={COPY.title} onBack={onBack} testIDBack="room-back" />
      <FlatList
        data={candidates}
        extraData={{ picked, full, reviewFrom }}
        keyExtractor={row => row.chat.peerId}
        keyboardShouldPersistTaps="handled"
        // The reading column: the list and its
        // footer cap at contentMax like Register/Profile, so a
        // medium/expanded pane hands this screen an honest width. Width
        // only — the main axis is untouched; on phones the cap never
        // engages.
        style={[styles.clamp, { maxWidth: t.layout.contentMax }]}
        // First paint carries at least a full room's worth of rows: the cap
        // is 12, and a pick list whose 11th row only mounts on scroll would
        // make the cap unreachable-looking on short lists.
        initialNumToRender={GROUP_MAX_MEMBERS}
        contentContainerStyle={{
          paddingTop: 8,
          paddingBottom: 12,
          paddingHorizontal: t.layout.gutter,
        }}
        ListHeaderComponent={header}
        ItemSeparatorComponent={CandidateSeparator}
        ListEmptyComponent={
          listUnchecked ? (
            <InlineError message={COPY.listUnchecked} testID="room-list-unchecked" />
          ) : (
            <Text
              style={[
                t.type.compactBody,
                styles.noContacts,
                { color: t.color.inkMuted },
              ]}
            >
              {COPY.noContacts}
            </Text>
          )
        }
        renderItem={({ item, index }) => {
          const selected = picked.has(item.chat.peerId);
          const closed = item.identityChanged || (full && !selected);
          return (
            <View>
              {index === reviewFrom ? (
                <Text
                  accessibilityRole="header"
                  style={[
                    recipes.groupedHeading(t),
                    styles.flushHeading,
                    styles.reviewLabel,
                  ]}
                  testID="room-needs-review"
                >
                  {COPY.needsReview}
                </Text>
              ) : null}
              <Pressable
                onPress={() => toggle(item.chat.peerId)}
                disabled={closed}
                accessibilityRole="button"
                accessibilityState={{ selected, disabled: closed }}
                accessibilityLabel={personName(
                  item.chat.peerId,
                  item.chat.displayName,
                  item.chat.localName,
                )}
                testID={`room-pick-${item.chat.peerId}`}
                style={({ pressed }) => [
                  styles.candidate,
                  {
                    minHeight: t.layout.rowHeight,
                    backgroundColor: pressed
                      ? t.color.pineWash
                      : 'transparent',
                  },
                ]}
              >
                <Avatar
                  peerId={item.chat.peerId}
                  displayName={item.chat.localName ?? item.chat.displayName}
                  photoB64={item.chat.avatarB64}
                  size={t.layout.avatar.person}
                />
                <Text
                  numberOfLines={1}
                  style={[
                    t.type.body,
                    styles.candidateName,
                    {
                      marginLeft: t.space.s5,
                      color: closed && !selected
                        ? t.color.inkMuted
                        : t.color.inkStrong,
                    },
                  ]}
                >
                  {personName(
                    item.chat.peerId,
                    item.chat.displayName,
                    item.chat.localName,
                  )}
                </Text>
                {/* The checkbox at the row's end: the field edge while the
                    seat is open, pine with an onPine tick once taken. */}
                <View
                  style={[
                    styles.seat,
                    {
                      width: t.layout.checkbox,
                      height: t.layout.checkbox,
                      borderRadius: t.radius.checkbox,
                      borderColor: selected ? t.color.pine : t.color.lineField,
                      backgroundColor: selected ? t.color.pine : 'transparent',
                    },
                  ]}
                  {...(selected
                    ? { testID: `room-picked-${item.chat.peerId}` }
                    : {})}
                >
                  {selected ? (
                    <Icon
                      name="checkmark"
                      size={Math.round(t.layout.checkbox * TICK_SHARE)}
                      color={t.color.onPine}
                    />
                  ) : null}
                </View>
              </Pressable>
              {item.identityChanged ? (
                <Text
                  style={[
                    t.type.compactBody,
                    styles.identityNote,
                    {
                      // Under the name, from its left edge.
                      marginLeft: t.layout.avatar.person + t.space.s5,
                      color: t.color.warningInk,
                    },
                  ]}
                >
                  {COPY.identityChanged}
                </Text>
              ) : null}
            </View>
          );
        }}
      />
      <View
        style={[
          styles.footer,
          styles.clamp,
          { maxWidth: t.layout.contentMax, paddingHorizontal: t.layout.gutter },
        ]}
      >
        {error ? (
          <InlineError message={error} testID="room-create-error" />
        ) : null}
        {createdId !== null ? (
          <TextAction
            label={COPY.openAnyway}
            onPress={() => onOpenRoom(createdId)}
            testID="room-open-anyway"
          />
        ) : null}
        <PrimaryButton
          label={COPY.create}
          busyLabel={COPY.creating}
          onPress={create}
          busy={busy}
          disabled={missingName || missingPeople || createdId !== null}
          testID="room-create"
          style={styles.createButton}
        />
        {createHint !== null ? (
          <Text
            style={[
              t.type.compactBody,
              styles.createHint,
              { color: t.color.inkMuted },
            ]}
            testID="room-create-hint"
          >
            {createHint}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  /** Full width until contentMax caps it — the Register/Profile pattern. */
  clamp: { width: '100%', alignSelf: 'center' },
  aboutToggle: {
    alignSelf: 'flex-start',
    justifyContent: 'center',
    paddingHorizontal: 8,
    marginLeft: -8,
  },
  aboutLine: { marginBottom: 8 },
  /** The live RoomMark, centred above the name field. */
  preview: { marginTop: 8, alignItems: 'center' },
  /** The name's label close over its field. */
  labelled: { marginTop: 20, gap: 6 },
  /** What a group is, as the line under the field. */
  intro: { marginTop: 8 },
  membersRow: {
    marginTop: 20,
    marginBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  // The list already stands at the gutter, and the row spaces itself.
  flushHeading: { marginHorizontal: 0, marginBottom: 0 },
  capNote: { marginBottom: 8 },
  blockedNote: { marginBottom: 8 },
  /** The chip strip: wraps, never scrolls. */
  picks: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 32,
    paddingHorizontal: 12,
    borderWidth: 1,
  },
  chipMark: { marginLeft: 6 },
  /** Heads the identity-changed group at the list's tail. */
  reviewLabel: { marginTop: 16, marginBottom: 8 },
  candidate: { flexDirection: 'row', alignItems: 'center' },
  candidateName: { flex: 1 },
  seat: {
    borderWidth: CHECKBOX_EDGE,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 8,
  },
  identityNote: { marginBottom: 8 },
  noContacts: { marginTop: 12 },
  footer: { paddingTop: 8, paddingBottom: 12 },
  createButton: { marginTop: 8 },
  createHint: { marginTop: 8, textAlign: 'center' },
});
