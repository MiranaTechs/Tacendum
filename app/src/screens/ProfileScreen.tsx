import React, { useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  // Deprecated in core but still shipped (the StartChatScreen trade): a
  // paste target is the whole point of an id.
  Clipboard,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { ProfileRow } from '../db';
import { DEVICE_NOUN } from '../deviceNoun';
import { useKeyboardInset } from '../keyboardInset';
import * as lock from '../lock';
import {
  AVATAR_PHOTO,
  PickCancelled,
  PickDenied,
  PickUnavailable,
  pickImage,
  type PickSource,
} from '../media';
import { messaging } from '../messaging';
import { shareIdMessage } from '../peerId';
import { deleteAccount, pendingDeletionPhase } from '../registration';
import { session } from '../session';
import { useTheme } from '../theme';
import { Avatar } from '../ui/Avatar';
import { MachineDeletionPanel } from '../ui/LegacyAgentsSection';
import { PinPad } from '../ui/PinPad';
import {
  IdentityRow,
  InlineError,
  InlineNotice,
  ScreenHeader,
  TextAction,
} from '../ui/primitives';
import { QrPanel } from '../ui/QrPanel';
import { shareWithAnchor } from '../ui/shareWithAnchor';
// The QR's two words come from the Open a room deck, never from a second
// literal here: it is the same action on two screens, and the same action
// must never get two different sentences.
import { COPY as START_CHAT_COPY } from './StartChatScreen';

interface Props {
  profile: ProfileRow;
  onBack: () => void;
  onProfileChanged: (profile: ProfileRow) => void;
  onOpenSettings: () => void;
  onSignedOut: () => void;
  /** The delete left its request stored, so the next unlock would carry it
   * on: the app takes over with its protected cover. `cause` is what the
   * delete failed with. */
  onDeletionPending?: (cause: unknown) => void;
}

const NAME_MAX = 40;
const ABOUT_MAX = 140;

/** How long the save confirmation holds the page before it clears itself. */
const NOTICE_MS = 3000;

/**
 * Every visible string, in one place. A profile is the surface where "no
 * directory, no public account" has to be said in plain words rather than
 * implied, so the copy is as load-bearing as the layout.
 */
const COPY = {
  title: 'Your profile',
  edit: 'Edit',
  noName: 'Add a name',
  // "About line" is the field's implementation name; nobody says it.
  noAbout: 'Say something about yourself',
  sharing:
    'Only the people you chat with can see this. There is no public profile page.',
  // There is no Phone row any more: an account is a keypair, not a number, so the ID is the only identifier this screen
  // has to show — and the only one there is to hand anybody.
  idLabel: 'Tacendum ID',
  copyId: 'Copy',
  shareId: 'Share',
  // Byte-identical to StartChatScreen.tsx — the same copy action must never
  // get two different sentences.
  copied:
    'Copied. Paste it into a text — or read it out loud, four letters at a time.',
  settings: 'Settings',
  signOut: 'Delete account',
  // There is no sign-out: chats exist only on this phone, so a "log out and
  // come back" promise is one the architecture cannot keep. Deletion is the
  // honest exit, and the copy owns every consequence.
  // The device is named in the
  // platform's own words via the token, here and twice below.
  signOutConfirm: `Deleting your account erases your rooms, photos, and profile from this ${DEVICE_NOUN}, and retires your Tacendum ID. Setting up again, even on this same ${DEVICE_NOUN}, creates a new ID with no old rooms. There is no backup. Other people keep their copies of your messages, and other linked devices keep their own accounts and data.`,
  confirmSignOut: 'Delete my account',
  keepSignedIn: 'Keep my account',
  editTitle: 'Edit profile',
  cancel: 'Cancel',
  save: 'Save',
  choosePhoto: 'Choose photo',
  takePhoto: 'Take photo',
  removePhoto: 'Remove photo',
  nameLabel: 'Name',
  namePlaceholder: 'How people know you',
  aboutLabel: 'About',
  aboutPlaceholder: 'A short line about you',
  privacy:
    'Tacendum can’t see any of this. When you save, your name, photo, and about go out privately to everyone you already chat with.',
  saved: 'Saved. Sending it to your rooms now.',
  photoUnreadable: 'Tacendum couldn’t read that photo. Choose another one.',
  photosDenied:
    'Tacendum doesn’t have access to your photos. You can turn it on in Settings.',
  cameraDenied:
    'Tacendum doesn’t have access to your camera. You can turn it on in Settings.',
  cameraUnavailable: `This ${DEVICE_NOUN} doesn’t have a camera available.`,
  openSettings: 'Open Settings',
  saveFailed: 'Your profile wasn’t saved. Try again.',
  savedOffline: `Saved on this ${DEVICE_NOUN}. Your rooms get the update when you’re back on.`,
  // Server-first contract: if the server was never reached, nothing local was
  // destroyed either — the account is exactly as it was.
  signOutFailed:
    'Tacendum couldn’t confirm deletion. Your local data is still here. Try again when you’re back on.',
  cleanupPending:
    'Your account was deleted, but this device still needs to finish clearing its data. Try again.',
  /** The App Lock code before the one irreversible verb on this screen: an
   * unlocked phone handed over for a moment must not be enough to delete
   * the account. The verdict sentences are the Settings flow's, byte for
   * byte. */
  deleteCodePrompt: 'Enter your code to delete.',
  deleteWrongCode: 'Wrong code.',
  deleteCooldown: 'Too many tries. Wait a bit, then try again.',
  deleteCheckFailed: 'Something went wrong. Nothing was deleted — try again.',
  /** A 429 on the delete: account deletion and machine disconnects share one
   * allowance on the server. The server's wait, held to at least a second,
   * and a minute when it gave none. */
  deleteRateLimited: (seconds: number | null) =>
    `Wait ${Math.max(1, seconds ?? 60)} s before deleting again.`,
} as const;

/** Whether a failed delete left its request stored and armed, so that the
 * next unlock would carry it on. A read that fails counts as stored. */
async function deletionRequestStored(): Promise<boolean> {
  try {
    return (await pendingDeletionPhase()) === 'requested';
  } catch {
    return true;
  }
}

/**
 * What a peer will actually receive: one line, no leading or trailing space.
 * A pasted paragraph or a run of returns is a formatting accident, not a
 * choice, and every surface that renders a name gives it a single line.
 */
function normalize(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * Your profile, and the inline edit state that lives inside it. Editing is not
 * a second screen and not a modal: the same page swaps its header actions and
 * grows fields, so nothing ever floats above the paper.
 */
export function ProfileScreen({
  profile,
  onBack,
  onProfileChanged,
  onOpenSettings,
  onSignedOut,
  onDeletionPending,
}: Props) {
  const t = useTheme();
  // THE keyboard mechanism: the
  // avoiding-view component this screen carried measured its own frame
  // through the transformed RouteTransition it renders inside, which defeats
  // that measurement — the same reason the thread dropped its own. One
  // mechanism, applied as paddingBottom on the root.
  const keyboardInset = useKeyboardInset();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(profile.displayName);
  const [about, setAbout] = useState(profile.about);
  const [avatarB64, setAvatarB64] = useState(profile.avatarB64);
  const [focused, setFocused] = useState<'name' | 'about' | null>(null);
  const [saving, setSaving] = useState(false);
  // A permission denial carries an action; an unreadable file does not, so the
  // two cannot share a bare string.
  const [photoError, setPhotoError] = useState<{
    message: string;
    settings?: boolean;
  } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Your code, behind one tap. Closed on entry, and closed is what keeps
   * the panel lazy — an encode failure must not reach the screen that also
   * holds Delete account. */
  const [qrOpen, setQrOpen] = useState(false);
  const [confirmingSignOut, setConfirmingSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  /** The re-entrancy latch, synchronous where the STATE above is not: two
   * submit affordances now call `confirmSignOut` (the pad's ⏎ and the
   * outline confirm), and two taps in one tick both read `signingOut ===
   * false` before React re-renders — two verifies burn two of the five free
   * attempts on one mistyped code, and the right code deletes twice. Same
   * fix Settings carries for the same reason (submitPin), and the
   * LockScreen precedent before it. `signingOut` stays, for the UI. */
  const signingOutRef = useRef(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  /** The server refused the delete because the account still has machines:
   * the count it gave in its latest refusal, and how many refusals this
   * confirm panel has had. Null until the first one; cleared when the panel
   * closes. */
  const [crewBlock, setCrewBlock] = useState<{
    serverCount: number | null;
    refusals: number;
  } | null>(null);
  /**
   * Whether App Lock guards the delete: read at mount and again when the
   * panel opens; the session override wins over the Keychain so a duress
   * session tells ONE story. `null` until read — the confirm
   * waits for the answer rather than guessing. */
  const [deleteLockOn, setDeleteLockOn] = useState<boolean | null>(null);
  const [deleteCode, setDeleteCode] = useState('');
  const readDeleteLock = () => {
    void lock
      .status()
      .then(s => setDeleteLockOn(session.lockUi.enabled ?? s.enabled))
      // Unreadable: fail CLOSED — ask for the code; a verify that cannot
      // read the store lands on deleteCheckFailed, and nothing is deleted.
      .catch(() => setDeleteLockOn(true));
  };
  useEffect(readDeleteLock, []);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    [],
  );

  // InlineNotice announces itself, so announcing here as well says it twice.
  const showNotice = (message: string) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = setTimeout(() => setNotice(null), NOTICE_MS);
  };

  /** The Share action's Pressable, so the iPad popover points at it. */
  const shareAnchor = useRef<View>(null);

  const shareId = async () => {
    try {
      // The system activity sheet is OS UI, not app content in a Modal. It
      // rejects when the sheet is dismissed, which is not a failure.
      // `message` only, never a `url`: the id is a bare ULID everywhere.
      await shareWithAnchor(
        { message: shareIdMessage(profile.userId) },
        shareAnchor,
      );
    } catch {
      // Dismissed: nothing to report and nothing to recover.
    }
  };

  const copyId = () => {
    // The bare id, and no pasteboard expiry (contrast pasteboard.ts): an id
    // is an address, not a secret — the whole point is that it gets pasted.
    Clipboard.setString(profile.userId);
    showNotice(COPY.copied);
  };

  const openEdit = () => {
    setName(profile.displayName);
    setAbout(profile.about);
    setAvatarB64(profile.avatarB64);
    setPhotoError(null);
    setSaveError(null);
    setNotice(null);
    setConfirmingSignOut(false);
    setSignOutError(null);
    setEditing(true);
  };

  const cancelEdit = () => {
    setEditing(false);
    setPhotoError(null);
    setSaveError(null);
    setFocused(null);
  };

  /** Read by the system-back handler, which is registered once and must see
   * what is open — and reach the current Cancel — at the moment of the
   * press, not at subscription. */
  const editingRef = useRef(false);
  const savingRef = useRef(false);
  const confirmingSignOutRef = useRef(false);
  const cancelEditRef = useRef(cancelEdit);
  editingRef.current = editing;
  savingRef.current = saving;
  confirmingSignOutRef.current = confirmingSignOut;
  cancelEditRef.current = cancelEdit;

  useEffect(() => {
    // ANDROID SYSTEM BACK closes what is open before it leaves the profile
    //. The router's handler (App.tsx)
    // pops the route on every press, and the edit form is the case that
    // makes this a defect rather than a preference: while editing, the
    // header's Back is REPLACED by Cancel, so the system button is the only
    // other exit on the screen — and it left the profile altogether,
    // discarding the draft on the way out. Now it does what the Cancel that
    // took Back's place does.
    //
    // THE CONFIRMATION FIRST. Editing and the sign-out panel cannot both be
    // open — `openEdit` closes the panel — but the order is stated rather
    // than assumed, because the panel is the layered question and the form
    // is the page under it.
    //
    // MID-FLIGHT, THE PRESS IS SWALLOWED. Both surfaces disable their own
    // Cancel while a save or a sign-out is in flight, and the system button
    // has to refuse the same way (RegisterScreen's precedent):
    // yielding here would pop the route out from under a delete that is
    // still running. It consumes the press and changes nothing.
    //
    // The sign-out half reads `signingOutRef` — the file's own synchronous
    // latch — and not a mirror of the `signingOut` STATE. That is the same
    // reason the latch exists at all: `confirmSignOut` sets it and only then
    // asks React to render, so a press landing in that tick reads `false`
    // from any state mirror and closes the panel while `deleteAccount` runs.
    // The latch is cleared in every failure branch and only the success path
    // leaves it set, where the account is gone and the screen with it.
    //
    // With nothing open it yields (`false`) and the router pops as it always
    // did. Refs, not state: registered once, and a press can land before a
    // state has flushed. On iOS `BackHandler` is inert, so this registers
    // unconditionally.
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        if (confirmingSignOutRef.current) {
          if (signingOutRef.current) return true;
          setConfirmingSignOut(false);
          setSignOutError(null);
          setCrewBlock(null);
          return true;
        }
        if (editingRef.current) {
          if (savingRef.current) return true;
          cancelEditRef.current();
          return true;
        }
        return false;
      },
    );
    return () => subscription.remove();
  }, []);

  const choosePhoto = async (source: PickSource) => {
    try {
      const picked = await pickImage(source, AVATAR_PHOTO);
      setAvatarB64(picked.base64);
      setPhotoError(null);
    } catch (err) {
      // Backing out of the picker is not a failure. Anything else is reported
      // in our own words: the picker's message names files and formats.
      if (err instanceof PickCancelled) return;
      // A denial has to be told apart from a bad file: "choose another one"
      // when the person was never shown anything to choose sends them nowhere.
      if (err instanceof PickDenied) {
        setPhotoError({
          message:
            err.source === 'camera' ? COPY.cameraDenied : COPY.photosDenied,
          settings: true,
        });
        return;
      }
      if (err instanceof PickUnavailable) {
        setPhotoError({ message: COPY.cameraUnavailable });
        return;
      }
      setPhotoError({ message: COPY.photoUnreadable });
    }
  };

  const nextName = normalize(name);
  const nextAbout = normalize(about);
  const dirty =
    nextName !== profile.displayName ||
    nextAbout !== profile.about ||
    avatarB64 !== profile.avatarB64;

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    // Read before the await: this is the connection the card ships over, and
    // by the time saveProfile resolves the socket may have moved on.
    const offline = messaging.wsState !== 'open';
    try {
      // saveProfile persists locally first and then shares the card with every
      // conversation, swallowing sharing failures (a profile must never block
      // a message). Awaiting the whole call is therefore the only way to learn
      // whether the local write — the part edit mode depends on — succeeded.
      const saved = await messaging.saveProfile({
        displayName: nextName,
        about: nextAbout,
        avatarB64,
      });
      if (!saved) throw new Error('profile missing after save');
      setName(saved.displayName);
      setAbout(saved.about);
      setAvatarB64(saved.avatarB64);
      setEditing(false);
      setFocused(null);
      onProfileChanged(saved);
      showNotice(offline ? COPY.savedOffline : COPY.saved);
    } catch {
      setSaveError(COPY.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  const confirmSignOut = async () => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setSigningOut(true);
    setSignOutError(null);
    // THE CODE BEFORE THE VERB: a REAL session accepts only the real
    // verdict — the give-away code opens nothing real, exactly as in
    // Settings; a DURESS session accepts either, and `deleteAccount`
    // itself runs the decoy-wipe branch there (registration.ts) — the
    // coerced delete looks like it worked. A cooldown is said as one.
    if (deleteLockOn !== false) {
      let verdict: lock.LockVerdict;
      try {
        verdict = await lock.verify(deleteCode);
      } catch {
        setSignOutError(COPY.deleteCheckFailed);
        signingOutRef.current = false;
        setSigningOut(false);
        return;
      }
      setDeleteCode('');
      if (verdict.verdict === 'cooldown') {
        setSignOutError(COPY.deleteCooldown);
        signingOutRef.current = false;
        setSigningOut(false);
        return;
      }
      if (verdict.verdict === 'fail' || (session.mode === 'real' && verdict.verdict !== 'real')) {
        setSignOutError(COPY.deleteWrongCode);
        signingOutRef.current = false;
        setSigningOut(false);
        return;
      }
    }
    try {
      await deleteAccount();
      onSignedOut();
    } catch (error) {
      const failure = error as {
        name?: string;
        status?: number;
        retryAfterSeconds?: number | null;
        serverCount?: number | null;
        disarmed?: boolean;
      } | null;
      if (failure?.name === 'CrewNotEmptyError' && failure.disarmed !== false) {
        // Nothing was deleted and nothing is pending: the panel below lists
        // the machines to disconnect first.
        const serverCount = failure.serverCount ?? null;
        setCrewBlock(prev => ({ serverCount, refusals: (prev?.refusals ?? 0) + 1 }));
        setSignOutError(null);
      } else if (failure?.name === 'CrewNotEmptyError') {
        // Refused for machines, but this device could not record that, so
        // the request is still armed: retiring machines now could let it
        // delete the account at a later unlock. No machine action here; the
        // app's protected cover takes over until the request is disarmed.
        setSignOutError(null);
        onDeletionPending?.(error);
      } else {
        // A lost response does not prove that DELETE never reached the server.
        // Essential local cleanup has its own retry state after confirmation.
        const cleanupPending = failure?.name === 'AccountCleanupPendingError';
        const rateLimited = failure?.name === 'ApiRequestError' && failure.status === 429;
        setSignOutError(
          cleanupPending
            ? COPY.cleanupPending
            : rateLimited
              ? COPY.deleteRateLimited(failure.retryAfterSeconds ?? null)
              : COPY.signOutFailed,
        );
        // A request still stored is one the next unlock would carry on:
        // closing this panel would not keep the account. The app's cover
        // takes over, with Try again and Keep my account.
        if (cleanupPending || (await deletionRequestStored())) onDeletionPending?.(error);
      }
      signingOutRef.current = false;
      setSigningOut(false);
    }
  };

  const hasName = profile.displayName !== '';
  const hasAbout = profile.about !== '';
  /** The confirm waits for the lock answer, and — with the lock on — for a
   * code the pad would accept (4+ digits), so it never fires a verify that
   * can only burn an attempt. */
  const confirmDisabled =
    signingOut || deleteLockOn === null || (deleteLockOn && deleteCode.length < 4);

  // Collapsing the hero text into one button would otherwise silence the name
  // and the about line, so both are spoken before the action.
  const heroLabel = hasName
    ? `${profile.displayName}. ${hasAbout ? `${profile.about}. ` : ''}Edit your profile`
    : 'Add your name and a line about you';

  /** The design input states, in one place so both fields cannot drift apart. */
  const fieldSurface = (field: 'name' | 'about') => ({
    backgroundColor: t.color.paperSheet,
    borderColor: focused === field ? t.color.pine : t.color.lineField,
    borderWidth: focused === field ? 2 : 1,
  });

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: t.color.paperGround, paddingBottom: keyboardInset },
      ]}
    >
      {editing ? (
        <View
          style={[
            styles.editHeader,
            {
              // minHeight, not height: at an accessibility text size the
              // Cancel/Save labels grow and a fixed 56pt box clips them.
              minHeight: t.layout.headerHeight,
              borderBottomWidth: t.hairline,
              borderBottomColor: t.color.lineSoft,
            },
          ]}
        >
          <HeaderAction
            label={COPY.cancel}
            width={64}
            onPress={cancelEdit}
            disabled={saving}
            testID="profile-cancel"
          />
          <View style={styles.editHeaderCenter}>
            <Text
              accessibilityRole="header"
              numberOfLines={1}
              style={[t.type.screenTitle, { color: t.color.inkStrong }]}
            >
              {COPY.editTitle}
            </Text>
          </View>
          <HeaderAction
            label={COPY.save}
            width={56}
            onPress={() => void save()}
            disabled={!dirty || saving}
            busy={saving}
            testID="profile-save"
          />
        </View>
      ) : (
        <ScreenHeader
          title={COPY.title}
          onBack={onBack}
          backLabel="Back"
          testIDBack="profile-back"
          right={
            <HeaderAction
              label={COPY.edit}
              width={52}
              onPress={openEdit}
              testID="profile-edit"
            />
          }
        />
      )}

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingHorizontal: t.layout.gutter },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[styles.column, { maxWidth: t.layout.contentMax }]}>
          {editing ? (
            <>
              <View style={styles.hero}>
                <Avatar
                  peerId={profile.userId}
                  displayName={name}
                  photoB64={avatarB64}
                  size={104}
                  monogramSize={t.type.screenTitle.fontSize}
                />
                <View style={styles.photoActions}>
                  <PhotoAction
                    label={COPY.choosePhoto}
                    onPress={() => void choosePhoto('library')}
                    testID="profile-choose-photo"
                  />
                  <View style={styles.actionGap} />
                  <PhotoAction
                    label={COPY.takePhoto}
                    onPress={() => void choosePhoto('camera')}
                    testID="profile-take-photo"
                  />
                </View>
                {avatarB64 !== '' ? (
                  <Pressable
                    onPress={() => {
                      setAvatarB64('');
                      setPhotoError(null);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={COPY.removePhoto}
                    testID="profile-remove-photo"
                    style={({ pressed }) => [
                      styles.removePhoto,
                      {
                        minHeight: t.layout.touchTarget,
                        borderRadius: t.radius.button,
                        backgroundColor: pressed
                          ? t.color.dangerWash
                          : 'transparent',
                      },
                    ]}
                  >
                    <Text
                      style={[t.type.buttonCompact, { color: t.color.danger }]}
                    >
                      {COPY.removePhoto}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              {photoError ? (
                <>
                  <InlineError
                    message={photoError.message}
                    testID="profile-photo-error"
                  />
                  {photoError.settings ? (
                    <Pressable
                      onPress={() => void Linking.openSettings()}
                      accessibilityRole="button"
                      accessibilityLabel={COPY.openSettings}
                      testID="profile-open-photo-settings"
                      style={({ pressed }) => [
                        styles.settingsLink,
                        {
                          minHeight: t.layout.touchTarget,
                          borderRadius: t.radius.button,
                          backgroundColor: pressed
                            ? t.color.pineWash
                            : 'transparent',
                        },
                      ]}
                    >
                      <Text
                        style={[t.type.buttonCompact, { color: t.color.pine }]}
                      >
                        {COPY.openSettings}
                      </Text>
                    </Pressable>
                  ) : null}
                </>
              ) : null}

              <View style={styles.fields}>
                <FieldLabel
                  label={COPY.nameLabel}
                  count={`${name.length}/${NAME_MAX}`}
                />
                <TextInput
                  value={name}
                  onChangeText={setName}
                  onFocus={() => setFocused('name')}
                  onBlur={() => setFocused(null)}
                  editable={!saving}
                  maxLength={NAME_MAX}
                  placeholder={COPY.namePlaceholder}
                  placeholderTextColor={t.color.inkMuted}
                  keyboardAppearance={t.scheme}
                  selectionColor={t.color.pine}
                  cursorColor={t.color.pine}
                  accessibilityLabel={COPY.nameLabel}
                  autoCapitalize="words"
                  autoCorrect={false}
                  returnKeyType="done"
                  testID="profile-name-input"
                  style={[
                    t.type.input,
                    styles.field,
                    styles.nameField,
                    {
                      borderRadius: t.radius.button,
                      color: t.color.inkStrong,
                    },
                    fieldSurface('name'),
                  ]}
                />

                <FieldLabel
                  label={COPY.aboutLabel}
                  count={`${about.length}/${ABOUT_MAX}`}
                  marginTop={20}
                />
                <TextInput
                  value={about}
                  onChangeText={setAbout}
                  onFocus={() => setFocused('about')}
                  onBlur={() => setFocused(null)}
                  editable={!saving}
                  maxLength={ABOUT_MAX}
                  multiline
                  numberOfLines={3}
                  placeholder={COPY.aboutPlaceholder}
                  placeholderTextColor={t.color.inkMuted}
                  keyboardAppearance={t.scheme}
                  selectionColor={t.color.pine}
                  cursorColor={t.color.pine}
                  accessibilityLabel={COPY.aboutLabel}
                  testID="profile-about-input"
                  style={[
                    t.type.input,
                    styles.field,
                    styles.aboutField,
                    {
                      borderRadius: t.radius.button,
                      color: t.color.inkStrong,
                    },
                    fieldSurface('about'),
                  ]}
                />
              </View>

              <View
                style={[
                  styles.privacy,
                  {
                    backgroundColor: t.color.paperLayer,
                    borderLeftColor: t.color.pine,
                  },
                ]}
              >
                <Text style={[t.type.compactBody, { color: t.color.inkBody }]}>
                  {COPY.privacy}
                </Text>
              </View>

              {saveError ? (
                <InlineError message={saveError} testID="profile-error" />
              ) : null}
            </>
          ) : (
            <>
              <View style={styles.hero}>
                <Pressable
                  onPress={openEdit}
                  accessibilityRole="button"
                  accessibilityLabel="Edit your profile"
                  style={({ pressed }) => [
                    styles.avatarTarget,
                    {
                      borderRadius: t.radius.circle,
                      backgroundColor: pressed
                        ? t.color.pineWash
                        : 'transparent',
                    },
                  ]}
                >
                  <Avatar
                    peerId={profile.userId}
                    displayName={profile.displayName}
                    photoB64={profile.avatarB64}
                    size={104}
                    monogramSize={t.type.screenTitle.fontSize}
                  />
                </Pressable>
                {/* `Add a name` is an imperative verb in the placeholder
                    treatment iOS uses for tappable empty states, so the whole
                    block is the control rather than only the avatar above it.
                    The sharing note is deliberately outside the label: it is
                    reference text, not something to hear on every focus. */}
                <Pressable
                  onPress={openEdit}
                  accessibilityRole="button"
                  accessibilityLabel={heroLabel}
                  testID="profile-edit-hero"
                  style={({ pressed }) => [
                    styles.heroText,
                    {
                      marginHorizontal: -t.layout.gutter,
                      paddingHorizontal: t.layout.gutter,
                      borderRadius: t.radius.button,
                      backgroundColor: pressed
                        ? t.color.pineWash
                        : 'transparent',
                    },
                  ]}
                >
                  <Text
                    numberOfLines={2}
                    style={[
                      t.type.screenTitle,
                      styles.heroName,
                      {
                        color: hasName ? t.color.inkStrong : t.color.inkMuted,
                      },
                    ]}
                  >
                    {hasName ? profile.displayName : COPY.noName}
                  </Text>
                  <Text
                    numberOfLines={3}
                    style={[
                      t.type.body,
                      styles.heroAbout,
                      { color: hasAbout ? t.color.inkBody : t.color.inkMuted },
                    ]}
                  >
                    {hasAbout ? profile.about : COPY.noAbout}
                  </Text>
                  <Text
                    style={[
                      t.type.compactBody,
                      styles.heroSharing,
                      { color: t.color.inkMuted },
                    ]}
                  >
                    {COPY.sharing}
                  </Text>
                </Pressable>
              </View>

              {notice ? (
                <InlineNotice message={notice} tone="pine" marginTop={16} />
              ) : null}

              {/* Full-bleed sheet: each row keeps its own 16pt padding, so
                  the labels still line up with the rest of the column. */}
              <View
                style={[
                  styles.identity,
                  {
                    marginHorizontal: -t.layout.gutter,
                    backgroundColor: t.color.paperSheet,
                    borderColor: t.color.lineSoft,
                    borderTopWidth: t.hairline,
                    borderBottomWidth: t.hairline,
                  },
                ]}
              >
                {/* An ID nobody can look up has to be handed over somehow, and
                    reading 26 characters aloud is not it. */}
                <IdentityRow
                  label={COPY.idLabel}
                  value={profile.userId}
                  first
                  valueTestID="profile-user-id"
                  spellValue
                  leadingAction={{
                    label: COPY.copyId,
                    onPress: copyId,
                    testID: 'copy-profile-user-id',
                  }}
                  action={{
                    label: COPY.shareId,
                    onPress: () => void shareId(),
                    testID: 'share-profile-user-id',
                    anchorRef: shareAnchor,
                  }}
                />
                {/* The picture of the same id, under the written one — the
                    order this product uses everywhere: the 26 characters
                    survive a phone call, the picture survives a text.
                    Mounted only while open (QrPanel's own property), and the
                    panel brings its own helper, share action and ⓘ, so
                    nothing here explains the picture a second time. */}
                {/* The sheet is full-bleed, so this block re-adds the
                    column's gutter like every other child of it — the panel
                    is a bordered, rounded card and its own width maths
                    subtracts a gutter it expects to be there. The disclosure
                    keeps 8pt less, because TextAction spends 8pt of its own
                    on the pressed wash: net, its LABEL starts on the same
                    column as the ID label above it. */}
                <View
                  testID="profile-qr-disclosure"
                  style={{ paddingHorizontal: t.layout.gutter - 8 }}
                >
                  <TextAction
                    label={
                      qrOpen ? START_CHAT_COPY.qrHide : START_CHAT_COPY.qrShow
                    }
                    onPress={() => setQrOpen(open => !open)}
                    testID="profile-show-qr"
                  />
                </View>
                {qrOpen ? (
                  <View
                    testID="profile-qr-inset"
                    style={{
                      paddingHorizontal: t.layout.gutter,
                      paddingBottom: t.space.s5,
                    }}
                  >
                    <QrPanel id={profile.userId} />
                  </View>
                ) : null}
              </View>

              {/* Settings entry: the same full-bleed sheet idiom as the
                  identity block above it. */}
              <View
                style={[
                  styles.identity,
                  {
                    marginHorizontal: -t.layout.gutter,
                    backgroundColor: t.color.paperSheet,
                    borderColor: t.color.lineSoft,
                    borderTopWidth: t.hairline,
                    borderBottomWidth: t.hairline,
                  },
                ]}
              >
                <Pressable
                  onPress={onOpenSettings}
                  accessibilityRole="button"
                  accessibilityLabel={COPY.settings}
                  testID="profile-open-settings"
                  style={({ pressed }) => [
                    styles.settingsRow,
                    {
                      minHeight: t.layout.rowHeight,
                      paddingHorizontal: t.layout.gutter,
                      backgroundColor: pressed
                        ? t.color.paperInset
                        : 'transparent',
                    },
                  ]}
                >
                  <Text style={[t.type.rowTitle, { color: t.color.inkStrong }]}>
                    {COPY.settings}
                  </Text>
                  <Text style={[t.type.iconGlyph, { color: t.color.inkMuted }]}>
                    ›
                  </Text>
                </Pressable>
              </View>

              <View
                style={[
                  styles.signOut,
                  {
                    borderTopWidth: t.hairline,
                    borderTopColor: t.color.lineSoft,
                  },
                ]}
              >
                <Pressable
                  onPress={() => {
                    setConfirmingSignOut(true);
                    setDeleteCode('');
                    readDeleteLock();
                  }}
                  disabled={confirmingSignOut}
                  accessibilityRole="button"
                  accessibilityLabel={COPY.signOut}
                  accessibilityState={{ expanded: confirmingSignOut }}
                  testID="profile-sign-out"
                  style={({ pressed }) => [
                    styles.signOutAction,
                    {
                      minHeight: t.layout.buttonHeight,
                      borderRadius: t.radius.button,
                      // A destructive press is the same neutral highlight as
                      // every press: the red words carry the danger, and no
                      // press reads as reassurance.
                      backgroundColor: pressed
                        ? t.color.dangerWash
                        : 'transparent',
                    },
                  ]}
                >
                  <Text style={[t.type.button, { color: t.color.danger }]}>
                    {COPY.signOut}
                  </Text>
                </Pressable>

                {confirmingSignOut ? (
                  <View
                    style={[
                      styles.confirm,
                      {
                        backgroundColor: t.color.paperLayer,
                        borderLeftColor: t.color.danger,
                      },
                    ]}
                  >
                    <Text
                      style={[t.type.compactBody, { color: t.color.inkBody }]}
                    >
                      {COPY.signOutConfirm}
                    </Text>
                    {deleteLockOn === true ? (
                      <>
                        <Text
                          style={[t.type.body, styles.deletePrompt, { color: t.color.inkBody }]}
                          testID="profile-delete-code-prompt"
                        >
                          {COPY.deleteCodePrompt}
                        </Text>
                        <PinPad
                          value={deleteCode}
                          onChange={next => {
                            setSignOutError(null);
                            setDeleteCode(next);
                          }}
                          onSubmit={() => void confirmSignOut()}
                          disabled={signingOut}
                          submitLabel={COPY.confirmSignOut}
                        />
                      </>
                    ) : null}
                    <View style={styles.confirmActions}>
                      <Pressable
                        onPress={() => {
                          setConfirmingSignOut(false);
                          setSignOutError(null);
                          setCrewBlock(null);
                        }}
                        disabled={signingOut}
                        accessibilityRole="button"
                        accessibilityLabel={COPY.keepSignedIn}
                        testID="profile-keep-signed-in"
                        style={({ pressed }) => [
                          styles.confirmAction,
                          {
                            minHeight: t.layout.touchTarget,
                            borderRadius: t.radius.button,
                            backgroundColor: pressed
                              ? t.color.pineWash
                              : 'transparent',
                          },
                        ]}
                      >
                        <Text
                          style={[
                            t.type.buttonCompact,
                            {
                              color: signingOut
                                ? t.color.inkMuted
                                : t.color.pine,
                            },
                          ]}
                        >
                          {COPY.keepSignedIn}
                        </Text>
                      </Pressable>
                      <View style={styles.actionGap} />
                      <Pressable
                        onPress={() => void confirmSignOut()}
                        disabled={confirmDisabled}
                        accessibilityRole="button"
                        // Not the same word as the control that opened this
                        // panel: a confirmation has to name its consequence.
                        accessibilityLabel={COPY.confirmSignOut}
                        accessibilityState={{ disabled: confirmDisabled }}
                        testID="profile-sign-out-confirm"
                        style={({ pressed }) => [
                          styles.confirmAction,
                          {
                            minHeight: t.layout.touchTarget,
                            borderRadius: t.radius.button,
                            borderWidth: 1,
                            borderColor: confirmDisabled
                              ? t.color.lineSoft
                              : t.color.danger,
                            backgroundColor: confirmDisabled
                              ? t.color.paperInset
                              : pressed
                                ? t.color.dangerWash
                                : 'transparent',
                          },
                        ]}
                      >
                        <Text
                          style={[
                            t.type.buttonCompact,
                            {
                              color: confirmDisabled
                                ? t.color.inkMuted
                                : t.color.danger,
                            },
                          ]}
                        >
                          {COPY.confirmSignOut}
                        </Text>
                      </Pressable>
                    </View>
                    {signOutError ? (
                      <InlineError
                        message={signOutError}
                        testID="sign-out-error"
                        // A sheet on the confirm panel.
                        surface={t.color.paperSheet}
                      />
                    ) : null}
                    {crewBlock !== null ? (
                      <MachineDeletionPanel
                        serverCount={crewBlock.serverCount}
                        lockOn={deleteLockOn === true}
                        refusals={crewBlock.refusals}
                        onAllDisconnected={() => setSignOutError(null)}
                      />
                    ) : null}
                  </View>
                ) : null}
              </View>
            </>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

/** Header text action. Disabled is muted ink on the same paper, never fade. */
function HeaderAction({
  label,
  width,
  onPress,
  disabled,
  busy,
  testID,
}: {
  label: string;
  width: number;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  testID: string;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, busy: !!busy }}
      testID={testID}
      style={({ pressed }) => [
        styles.headerAction,
        {
          width,
          minHeight: t.layout.touchTarget,
          borderRadius: t.radius.button,
          backgroundColor:
            pressed && !disabled ? t.color.pineWash : 'transparent',
        },
      ]}
    >
      <Text
        style={[
          t.type.buttonCompact,
          styles.centerText,
          { color: disabled ? t.color.inkMuted : t.color.pine },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** One of the two equal photo-source actions. Outline, not fill: neither one
 * is the page's primary action — Save is. */
function PhotoAction({
  label,
  onPress,
  testID,
}: {
  label: string;
  onPress: () => void;
  testID: string;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
      style={({ pressed }) => [
        styles.photoAction,
        {
          minHeight: t.layout.touchTarget,
          borderRadius: t.radius.button,
          borderWidth: 1,
          borderColor: pressed ? t.color.pineLine : t.color.lineStrong,
          backgroundColor: pressed ? t.color.pineWash : t.color.paperSheet,
        },
      ]}
    >
      <Text
        style={[
          t.type.buttonCompact,
          styles.centerText,
          { color: t.color.pine },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** Field label on the left, character count on the right, on one baseline. */
function FieldLabel({
  label,
  count,
  marginTop = 0,
}: {
  label: string;
  count: string;
  marginTop?: number;
}) {
  const t = useTheme();
  return (
    <View style={[styles.fieldLabelRow, { marginTop }]}>
      <Text style={[t.type.utilityLabel, { color: t.color.inkMuted }]}>
        {label}
      </Text>
      {/* Decorative: VoiceOver reads the field's own value and limit. */}
      <Text
        accessibilityElementsHidden
        importantForAccessibility="no"
        style={[t.type.counter, { color: t.color.inkMuted }]}
      >
        {count}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  settingsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  scroll: { flex: 1 },
  scrollContent: { flexGrow: 1, paddingBottom: 32, alignItems: 'center' },
  column: { width: '100%' },

  editHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
  },
  editHeaderCenter: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  headerAction: { alignItems: 'center', justifyContent: 'center' },
  centerText: { textAlign: 'center' },

  hero: { marginTop: 24, alignItems: 'center' },
  avatarTarget: {
    width: 112,
    height: 112,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // The 16pt gap under the avatar is split across the margin and the padding so
  // the pressed wash starts below the avatar's own target rather than at it.
  heroText: {
    alignSelf: 'stretch',
    alignItems: 'center',
    marginTop: 8,
    paddingVertical: 8,
  },
  heroName: { textAlign: 'center' },
  heroAbout: { marginTop: 6, maxWidth: 320, textAlign: 'center' },
  heroSharing: { marginTop: 12, maxWidth: 320, textAlign: 'center' },
  settingsLink: {
    alignSelf: 'flex-start',
    justifyContent: 'center',
    paddingHorizontal: 8,
    // Keeps the label optically on the gutter despite its own hit padding.
    marginLeft: -8,
  },

  // The two actions sit 24 from the screen edge; the column already holds 16.
  photoActions: {
    flexDirection: 'row',
    alignSelf: 'stretch',
    marginTop: 12,
    marginHorizontal: 8,
  },
  photoAction: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  actionGap: { width: 8 },
  removePhoto: {
    marginTop: 8,
    minWidth: 120,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },

  fields: { marginTop: 28 },
  fieldLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  field: { marginTop: 8, paddingHorizontal: 14 },
  nameField: { minHeight: 52 },
  aboutField: {
    minHeight: 92,
    maxHeight: 120,
    paddingTop: 14,
    paddingBottom: 12,
  },

  privacy: { marginTop: 20, borderLeftWidth: 2, padding: 12 },

  identity: { marginTop: 28 },

  signOut: { marginTop: 32 },
  signOutAction: { alignItems: 'center', justifyContent: 'center' },
  deletePrompt: { marginTop: 12, marginBottom: 8, textAlign: 'center' },
  confirm: { borderLeftWidth: 3, padding: 12 },
  confirmActions: { flexDirection: 'row', marginTop: 10 },
  confirmAction: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
});
