import { GroundProvider } from '../ui/ground';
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
import { session } from '../session';
import { useTheme } from '../theme';
import { Avatar } from '../ui/Avatar';
import {
  IdentityRow,
  InlineError,
  InlineNotice,
  ScreenHeader,
  TextAction,
} from '../ui/primitives';
import { QrPanel } from '../ui/QrPanel';
import {
  card,
  field,
  fieldFocused,
  groupedCell,
  groupedList,
  placeholderColor,
} from '../ui/recipes';
import { shareWithAnchor } from '../ui/shareWithAnchor';
// The QR's two words come from the Open a room deck, never from a second
// literal here: it is the same action on two screens, and the same action
// must never get two different sentences.
import { COPY as START_CHAT_COPY } from './StartChatScreen';

interface Props {
  profile: ProfileRow;
  onBack: () => void;
  onProfileChanged: (profile: ProfileRow) => void;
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
    'Copied. Paste it into a message or read it aloud in groups of four characters.',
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
  // A save is local first; sending is an attempt, not a delivery.
  privacy: `Tacendum can’t see any of this. When you save, it’s kept on this ${DEVICE_NOUN} and sent, encrypted, to the people you chat with. Someone who is offline, blocked or unreachable gets it later, or not at all.`,
  saved: 'Saved. Sending it to your chats now.',
  photoUnreadable: 'Tacendum couldn’t read that photo. Choose another one.',
  // The system's settings, named as such: the app's own Settings tab is
  // where this profile is opened from, and it holds no permissions.
  photosDenied:
    'Tacendum doesn’t have access to your photos. You can turn it on in the system settings.',
  cameraDenied:
    'Tacendum doesn’t have access to your camera. You can turn it on in the system settings.',
  cameraUnavailable: `This ${DEVICE_NOUN} doesn’t have a camera available.`,
  openSettings: 'Open system settings',
  saveFailed: 'Your profile wasn’t saved. Try again.',
  savedOffline: `Saved on this ${DEVICE_NOUN}. It’s sent when you’re back online.`,
} as const;

/**
 * What a peer will actually receive: one line, no leading or trailing space.
 * A pasted paragraph or a run of returns is a formatting accident, not a
 * choice, and every surface that renders a name gives it a single line.
 */
function normalize(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Joins the characters of one half of the ID: a space that never breaks. */
const NO_BREAK = '\u00A0';

/**
 * Your ID as this screen shows it: in groups of four, with the one place a
 * line may break after the fourth group. It stays on one line where it fits
 * and otherwise wraps into two balanced lines, four groups and then the
 * rest, so no character is ever left alone on a line. Copy and Share hand
 * over the bare 26 characters, never this.
 */
export function profileIdText(id: string): string {
  const groups = id.match(/.{1,4}/g) ?? [id];
  if (groups.length <= 4) return groups.join(NO_BREAK);
  return `${groups.slice(0, 4).join(NO_BREAK)} ${groups.slice(4).join(NO_BREAK)}`;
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
   * the panel lazy — an encode failure must not reach the rest of the
   * profile. */
  const [qrOpen, setQrOpen] = useState(false);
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
  const cancelEditRef = useRef(cancelEdit);
  editingRef.current = editing;
  savingRef.current = saving;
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
    // MID-FLIGHT, THE PRESS IS SWALLOWED. The form disables its own Cancel
    // while a save is in flight, and the system button has to refuse the
    // same way (RegisterScreen's precedent). It consumes the press and
    // changes nothing.
    //
    // With nothing open it yields (`false`) and the router pops as it always
    // did. Refs, not state: registered once, and a press can land before a
    // state has flushed. On iOS `BackHandler` is inert, so this registers
    // unconditionally.
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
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
    // The workspace the save was made in. Should it close before the answer
    // (a relock, another opening), the answer belongs to it alone: nothing of
    // it is taken, shown or handed on.
    const sameSession = session.captureIdentity();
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
      if (!sameSession()) return;
      setName(saved.displayName);
      setAbout(saved.about);
      setAvatarB64(saved.avatarB64);
      setEditing(false);
      setFocused(null);
      onProfileChanged(saved);
      showNotice(offline ? COPY.savedOffline : COPY.saved);
    } catch {
      if (sameSession()) setSaveError(COPY.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  const hasName = profile.displayName !== '';
  const hasAbout = profile.about !== '';

  // Collapsing the hero text into one button would otherwise silence the name
  // and the about line, so both are spoken before the action.
  const heroLabel = hasName
    ? `${profile.displayName}. ${hasAbout ? `${profile.about}. ` : ''}Edit your profile`
    : 'Add your name and a line about you';

  /** A text field from the shared recipe, outlined in the accent while it
   * has focus — one place, so both fields cannot drift apart. */
  const fieldStyle = (which: 'name' | 'about') => [
    field(t),
    focused === which && fieldFocused(t),
  ];
  // The side margin of everything outside a cell.
  const edge = { marginHorizontal: t.layout.gutter };

  const ground = editing ? 'page' : 'grouped';

  return (
  <GroundProvider ground={ground}>
    <View
      style={[
        styles.root,
        // Editing is drawn as set-up draws it, on the page ground; the
        // profile itself is a grouped list.
        ground === 'grouped' ? groupedList(t) : { backgroundColor: t.color.paperGround },
        { paddingBottom: keyboardInset },
      ]}
    >
      {editing ? (
        <View
          style={[
            styles.editHeader,
            {
              // minHeight, not height: at an accessibility text size the
              // Cancel/Save labels grow and a fixed box clips them.
              minHeight: t.layout.headerHeight,
              paddingHorizontal: t.space.s4,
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
              maxFontSizeMultiplier={1.6}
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
          { paddingBottom: t.space.s9 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[styles.column, { maxWidth: t.layout.contentMax }]}>
          {editing ? (
            <>
              {/* The photo control as set-up draws it: the circle with the
                  photo or the letters, its words under it. */}
              <View style={[styles.hero, edge, { marginTop: t.space.s8 }]}>
                <Avatar
                  peerId={profile.userId}
                  displayName={name}
                  photoB64={avatarB64}
                  size={t.layout.avatar.hero}
                />
                <View style={[styles.photoActions, { marginTop: t.space.s4 }]}>
                  <TextAction
                    label={COPY.choosePhoto}
                    onPress={() => void choosePhoto('library')}
                    testID="profile-choose-photo"
                  />
                  <TextAction
                    label={COPY.takePhoto}
                    onPress={() => void choosePhoto('camera')}
                    testID="profile-take-photo"
                  />
                </View>
                {avatarB64 !== '' ? (
                  <TextAction
                    label={COPY.removePhoto}
                    tone="danger"
                    onPress={() => {
                      setAvatarB64('');
                      setPhotoError(null);
                    }}
                    testID="profile-remove-photo"
                  />
                ) : null}
              </View>
              {photoError ? (
                <View style={edge}>
                  <InlineError
                    message={photoError.message}
                    testID="profile-photo-error"
                  />
                  {photoError.settings ? (
                    <View
                      style={[styles.textActionOut, { marginLeft: -t.space.s4 }]}
                    >
                      <TextAction
                        label={COPY.openSettings}
                        onPress={() => void Linking.openSettings()}
                        testID="profile-open-photo-settings"
                      />
                    </View>
                  ) : null}
                </View>
              ) : null}

              {/* Each editable line: its label above, the shared field under. */}
              <View style={[edge, { marginTop: t.space.s8 }]}>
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
                  placeholderTextColor={placeholderColor(t)}
                  keyboardAppearance={t.scheme}
                  selectionColor={t.color.pine}
                  cursorColor={t.color.pine}
                  accessibilityLabel={COPY.nameLabel}
                  autoCapitalize="words"
                  autoCorrect={false}
                  returnKeyType="done"
                  testID="profile-name-input"
                  style={[...fieldStyle('name'), { marginTop: t.space.s3 }]}
                />

                <FieldLabel
                  label={COPY.aboutLabel}
                  count={`${about.length}/${ABOUT_MAX}`}
                  marginTop={t.space.s7}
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
                  placeholderTextColor={placeholderColor(t)}
                  keyboardAppearance={t.scheme}
                  selectionColor={t.color.pine}
                  cursorColor={t.color.pine}
                  accessibilityLabel={COPY.aboutLabel}
                  testID="profile-about-input"
                  style={[
                    ...fieldStyle('about'),
                    styles.aboutField,
                    {
                      marginTop: t.space.s3,
                      paddingTop: t.space.s5,
                      paddingBottom: t.space.s5,
                    },
                  ]}
                />
              </View>

              {/* What a save does with these lines, in the shared card. */}
              <View
                style={[card(t), edge, { marginTop: t.space.s7 }]}
                testID="profile-privacy"
              >
                <Text style={[t.type.compactBody, { color: t.color.inkBody }]}>
                  {COPY.privacy}
                </Text>
              </View>

              {saveError ? (
                <View style={edge}>
                  <InlineError message={saveError} testID="profile-error" />
                </View>
              ) : null}
            </>
          ) : (
            <>
              <View style={[styles.hero, edge, { marginTop: t.space.s8 }]}>
                <Pressable
                  onPress={openEdit}
                  accessibilityRole="button"
                  accessibilityLabel="Edit your profile"
                  style={({ pressed }) => [
                    styles.avatarTarget,
                    {
                      // The circle with room for the pressed wash around it.
                      width: t.layout.avatar.hero + t.space.s4,
                      height: t.layout.avatar.hero + t.space.s4,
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
                    size={t.layout.avatar.hero}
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
                      // The gap under the circle is split across the margin
                      // and the padding, so the pressed wash starts below it.
                      marginTop: t.space.s4,
                      paddingVertical: t.space.s4,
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
                    {...(hasName
                      ? heroNameFit(profile.displayName)
                      : { numberOfLines: 2, maxFontSizeMultiplier: 1.3 })}
                    style={[
                      t.type.display,
                      styles.centred,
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
                      t.type.secondary,
                      styles.heroLine,
                      { marginTop: t.space.s2, color: t.color.inkMuted },
                    ]}
                  >
                    {hasAbout ? profile.about : COPY.noAbout}
                  </Text>
                  <Text
                    style={[
                      t.type.compactBody,
                      styles.heroLine,
                      { marginTop: t.space.s4, color: t.color.inkMuted },
                    ]}
                  >
                    {COPY.sharing}
                  </Text>
                </Pressable>
              </View>

              {notice ? (
                <View style={edge}>
                  <InlineNotice
                    message={notice}
                    tone="pine"
                    marginTop={t.space.s6}
                  />
                </View>
              ) : null}

              {/* The ID lines, together in one cell. An ID nobody can look up
                  has to be handed over somehow, and reading 26 characters
                  aloud is not it. */}
              <View
                style={[groupedCell(t), { marginTop: t.space.s8 }]}
                testID="profile-id-cell"
              >
                <IdentityRow
                  label={COPY.idLabel}
                  value={profileIdText(profile.userId)}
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
              </View>
              {/* The picture of the same id, under the written one — the
                  order this product uses everywhere: the 26 characters
                  survive a phone call, the picture survives a text.
                  Mounted only while open (QrPanel's own property), and the
                  panel brings its own helper, share action and ⓘ, so
                  nothing here explains the picture a second time. The
                  disclosure keeps 8pt less than the gutter, because
                  TextAction spends 8pt of its own on the pressed wash: net,
                  its LABEL starts on the edge the cell stands on. */}
              <View
                testID="profile-qr-disclosure"
                style={{
                  marginTop: t.space.s2,
                  paddingHorizontal: t.layout.gutter - t.space.s4,
                }}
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
                // The panel's own width maths subtracts the gutter it expects
                // on both sides, so it is inset by exactly that.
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
            </>
          )}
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

/** Header text action. Disabled is muted ink on the same paper, never fade.
 * Its label stays on one line: it shrinks to fit its width rather than
 * breaking, and grows with the system text size only to 1.6x. */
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
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.7}
        maxFontSizeMultiplier={1.6}
        style={[
          t.type.buttonCompact,
          styles.centred,
          { color: disabled ? t.color.inkMuted : t.color.pine },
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
      <Text style={[t.type.secondary, { color: t.color.inkMuted }]}>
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
  scroll: { flex: 1 },
  scrollContent: { flexGrow: 1, alignItems: 'center' },
  column: { width: '100%' },

  editHeader: { flexDirection: 'row', alignItems: 'center' },
  editHeaderCenter: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  headerAction: { alignItems: 'center', justifyContent: 'center' },
  centred: { textAlign: 'center' },

  hero: { alignItems: 'center' },
  avatarTarget: { alignItems: 'center', justifyContent: 'center' },
  heroText: { alignSelf: 'stretch', alignItems: 'center' },
  /** A line under the name: centred, at a reading width. */
  heroLine: { maxWidth: 320, textAlign: 'center' },
  /** A lone text action, its label on the edge. */
  textActionOut: { alignSelf: 'flex-start' },

  /** The photo's two sources, side by side under the circle. */
  photoActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },

  fieldLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  aboutField: { minHeight: 92, maxHeight: 120 },
});
