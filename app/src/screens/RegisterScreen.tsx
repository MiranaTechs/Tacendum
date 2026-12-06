import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  AppState,
  BackHandler,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ApiRequestError } from '../api';
import {
  forgetUnansweredNotificationQuestion,
  notificationQuestionAsked,
  notificationQuestionUnanswered,
  requestNotificationPermission,
} from '../call';
import type { ProfileRow } from '../db';
import { DEVICE_NOUN, DEVICE_SLOT_CLASS } from '../deviceNoun';
import { useKeyboardInset } from '../keyboardInset';
import {
  AVATAR_PHOTO,
  PickCancelled,
  PickDenied,
  pickImage,
} from '../media';
import { NAME_MAX, normalizeName, saveSetUpProfile } from '../naming';
import { PHONE_UI_ENABLED } from '../phoneUi';
import { registerAccount } from '../registration';
import { session } from '../session';
import { USERNAME_UI_ENABLED } from '../usernameUi';
import { useTheme } from '../theme';
import { Avatar } from '../ui/Avatar';
import { Icon } from '../ui/Icon';
import {
  InlineError,
  PrimaryButton,
  ScreenHeader,
  TextAction,
} from '../ui/primitives';
import * as recipes from '../ui/recipes';
import { useReduceMotion } from '../useReduceMotion';
import { usePaneWidth } from '../windowClass';
import { PRIVACY_URL, TERMS_URL } from '../version';

interface Props {
  /**
   * Called once, the moment the account exists, with the row registration
   * stored: calls and messaging get ready from it straight away. `settled`
   * resolves, and never rejects, with the profile as the set-up step left it
   * once the name and photo have been saved; that is when Chats may open.
   */
  onRegistered: (profile: ProfileRow, settled: Promise<ProfileRow>) => void;
  onBack: () => void;
  /**
   * The update check, run again immediately before the account is made, so
   * the decision is current when it matters. Resolves true while this build
   * may still create an account; false when it may not, and the caller has
   * then shown the update screen.
   */
  checkForUpdate?: () => Promise<boolean>;
  /**
   * True from the press that starts an attempt until that attempt ends, as
   * long as the form is frozen, so the owning router refuses the edge swipe
   * and Android's Back as this screen refuses its own.
   */
  attemptPendingRef?: React.MutableRefObject<boolean>;
}

/**
 * Set-up: one scrollable page, top to bottom. The optional name and photo,
 * what creating the account sends and what it cannot undo, the consent
 * checkbox that arms the button, and the button itself. There is no second
 * confirmation: the checkbox, ticked on the page that states both facts, is
 * the consent of record.
 *
 * Reachability copy includes only identifier classes enabled in this binary:
 * opt-in finding means sharing an ID is not always the sole way to be found.
 */

/** The identifiers a person can later add and let others find them by,
 * named only when this binary offers them. */
const REACH_BY = [
  'an email',
  ...(PHONE_UI_ENABLED ? ['a phone number'] : []),
  ...(USERNAME_UI_ENABLED ? ['a username'] : []),
];
const REACH_LIST =
  REACH_BY.length === 1
    ? REACH_BY[0]
    : `${REACH_BY.slice(0, -1).join(', ')} or ${REACH_BY[REACH_BY.length - 1]}`;

export const REGISTER_COPY = {
  title: 'Set up your profile',
  lead: 'People you chat with can see your name and photo, including anyone who messages you first.',
  addPhoto: 'Add photo',
  changePhoto: 'Change photo',
  removePhoto: 'Remove photo',
  photosDenied:
    'Tacendum doesn’t have access to your photos. You can turn it on in the system settings.',
  photoUnreadable: 'Tacendum couldn’t read that photo. Choose another one.',
  openSettings: 'Open system settings',
  nameLabel: 'Your name',
  namePlaceholder: 'Optional',
  cardHeading: `Your account lives on this ${DEVICE_NOUN}`,
  cardBody: 'No phone number, no email, no password.',
  howItWorks: 'How it works',
  /** The four explanations behind "How it works". */
  explanations: [
    {
      heading: 'The key',
      body: `Your private key is made on this ${DEVICE_NOUN} and never leaves it. To connect, this ${DEVICE_NOUN} signs a one-time number from our server with it, so there is no password to steal, guess or reset.`,
    },
    {
      // What creating the account and registering for pushes send: the
      // public identity, signed, one-time and post-quantum keys and the
      // numeric registration ID, then the device's push tokens. The name and
      // photo go only inside the encrypted profile card. Every connection
      // also carries the address it comes from, and the server's entry
      // points receive it (the sign-in route limits requests per address).
      heading: 'What our server gets',
      body: `Your public keys and a random number for this ${DEVICE_NOUN}, which let people reach you, and this ${DEVICE_NOUN}’s push tokens, so messages and calls can wake it. No name and no contacts. Your name and photo travel encrypted to the people who can see them; our server can’t read them. Like any online service, it also sees the internet address you connect from.`,
    },
    {
      heading: 'Reaching you',
      body: `Your account needs no phone number and no email, so there is no directory to look you up in and no contact list to upload. You give someone your Tacendum ID as a QR code or as 26 written characters. Unless you later add ${REACH_LIST} in Settings › Account and let people find you by it, typed exactly, that is the only way anyone can reach you.`,
    },
    {
      heading: `If this ${DEVICE_NOUN} is lost`,
      body: `A lost ${DEVICE_NOUN} is final for the key and the chats on it. Any way to get a private key back would also work for whoever asked convincingly enough, so there is none. If you linked another device or can recover your account, your account carries on, but the chats on this ${DEVICE_NOUN} don’t come back.`,
    },
  ],
  // Require active agreement to the collection disclosure and the loss before
  // enabling account creation; the checkbox records that consent.
  agree: `I understand: if this ${DEVICE_NOUN} is lost or erased, Tacendum can’t restore my chats or keys. I’d start fresh.`,
  notificationsNext: `Your ${DEVICE_NOUN} may ask to allow notifications, so messages and calls reach you.`,
  privacyLink: 'Privacy policy',
  termsLink: 'Terms',
  create: 'Create account',
  creating: 'Creating your account…',
  // Backend detail never reaches this screen. There is exactly one thing a
  // person can do about any failure here, and it is "try again", so the copy
  // says that rather than naming which of keygen, challenge, signature, auth
  // or key upload gave out.
  failed:
    'Tacendum couldn’t finish setting up your account. Check your connection and try again.',
  rateLimited: 'Too many tries. Wait a minute, then try again.',
  /** The account exists; the name and photo chosen for it do not. */
  profileNotSaved: 'Your account is ready, but your name and photo weren’t saved.',
  tryAgain: 'Try again',
  notNow: 'Not now',
  // The one failure where "try again" would be a lie, said for both of its
  // states: the private key is missing, or a key is here and answers for a
  // different account than the one saved. Nothing brings a key back, so
  // the copy says what is true instead of pointing at the connection, and
  // it offers nothing this screen cannot do.
  identityLost:
    `This ${DEVICE_NOUN} can’t use the account saved on it: the private key here ` +
    'is missing or belongs to a different account. A private key can’t be ' +
    'restored, not from a backup and not by us.',
} as const;

const COPY = REGISTER_COPY;

/**
 * The photo control's parts, as shares of the photo disc (layout.avatar.hero)
 * so they keep their proportions with it: the camera glyph inside the disc,
 * the plus disc at its lower trailing edge, and the plus inside that disc.
 */
const PHOTO_GLYPH_SHARE = 0.35;
const PHOTO_BADGE_SHARE = 0.25;
const BADGE_GLYPH_SHARE = 0.7;
/** The consent tick, as a share of the checkbox's side. */
const TICK_SHARE = 0.75;
/** The checkbox's outline; its fill's corners follow the outline's inner edge. */
const CHECKBOX_EDGE = 1.5;

function failureMessage(err: unknown): string {
  // Terminal, not transient: retrying cannot ever work, and the generic copy
  // ("check your connection") would send someone in circles over a state that
  // is final by design. Matched on the error NAME rather than the class —
  // instanceof breaks whenever the module is mocked or duplicated by the
  // bundler, and a match that silently degrades to the "try again" copy is
  // exactly the failure this branch exists to prevent. The mismatch case is
  // folded in: it is the same fact worded from the other side.
  const errorName = (err as { name?: string } | null)?.name;
  if (errorName === 'IdentityLostError' || errorName === 'AccountMismatchError') {
    return COPY.identityLost;
  }
  // The per-IP auth bucket is the only abuse control left once identities are
  // free to mint, so being throttled is an ordinary
  // outcome worth naming — waiting actually fixes it, unlike everything else.
  if (err instanceof ApiRequestError && err.code === 'rate_limited') {
    return COPY.rateLimited;
  }
  return COPY.failed;
}

/**
 * Whether the system will put the notification question in front of the
 * person when they press Create account: a platform that has the question
 * (iOS on every device; Android 13 and later, where notifications became a
 * permission), and a process that has not asked it already. Android before 13
 * has no question to ask.
 */
export function notificationQuestionComing(): boolean {
  if (notificationQuestionAsked()) return false;
  if (Platform.OS === 'ios') return true;
  if (Platform.OS === 'android') {
    return typeof Platform.Version === 'number' && Platform.Version >= 33;
  }
  return false;
}

/**
 * Registration creates an account only after explicit consent. There is no
 * phone field, no code field and no PIN step, because there is no phone
 * number, no SMS and no registration lock — the keypair is the account.
 */
export function RegisterScreen({ onRegistered, onBack, checkForUpdate, attemptPendingRef }: Props) {
  const t = useTheme();
  // Size content from the pane width even though this route spans the full
  // window.
  const width = usePaneWidth();
  const gutter =
    width <= t.layout.narrowWidth ? t.layout.gutterNarrow : t.layout.gutterWide;
  const reduceMotion = useReduceMotion();
  const keyboardInset = useKeyboardInset();

  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Bumped per failure so an identical repeated message is re-announced. */
  const [errorSeq, setErrorSeq] = useState(0);
  const [name, setName] = useState('');
  const [nameFocused, setNameFocused] = useState(false);
  const [photoB64, setPhotoB64] = useState('');
  const [photoError, setPhotoError] = useState<{
    message: string;
    settings?: boolean;
  } | null>(null);
  const [explainOpen, setExplainOpen] = useState(false);
  /** The account was made and its name and photo were not saved: the screen
   * says so and offers the save again, or Chats without it. */
  const [profileUnsaved, setProfileUnsaved] = useState(false);
  const [retrying, setRetrying] = useState(false);
  /** The save to repeat and the hand-on to finish, while the screen offers
   * them. */
  const unsavedRef = useRef<{
    save: () => Promise<ProfileRow>;
    settle: (saved: ProfileRow) => void;
    account: ProfileRow;
    retrying: boolean;
  } | null>(null);
  /** Read on every render: a press asks the question, and a press that then
   * fails leaves this screen up with the question already answered, so the
   * line that says it comes next must go. */
  const askNext = notificationQuestionComing();
  /** Moved on when a forgotten question makes the line true again. */
  const [, setQuestionForgotten] = useState(0);

  /** The re-entrancy gate. React state alone cannot stop a second activation
   * in the same event batch — both presses read busy=false before any flush —
   * so the ref is the guard and the state only drives the UI. */
  const busyRef = useRef(false);
  /** Whether this screen is still in the tree: the create call can outlive
   * it (an edge swipe mid-flight), and its answer must not touch the state
   * of a screen that is gone. */
  const mounted = useRef(true);
  /** Which press owns the work in flight. Leaving the screen moves it on,
   * so a press waiting on the system's question can tell it was abandoned. */
  const attemptRef = useRef(0);
  /** The consent box as it is at this instant: a check that runs after an
   * await reads the box as it is then, not as it was when the press began. */
  const agreedRef = useRef(false);
  /** Set when the app really leaves the screen for the background while a
   * press is still on its way to creating the account. */
  const leftRef = useRef(false);
  /** Ends the wait for the system's answer early: called when the app goes
   * to the background or the screen goes away, so a press whose answer never
   * comes back does not hold the form for good. */
  const abandonRef = useRef<(() => void) | null>(null);
  /** Which photo pick may still land. A press on Create moves it on, so a
   * picker that answers after the press changes nothing. */
  const pickRef = useRef(0);

  /** Ticked = pine fill + onPine check, landing on one 140ms beat. */
  const tick = useRef(new Animated.Value(0)).current;
  const toggleAgree = () => {
    // The box is part of the form a press froze.
    if (busyRef.current) return;
    const next = !agreedRef.current;
    agreedRef.current = next;
    setAgreed(next);
    if (reduceMotion) {
      tick.setValue(next ? 1 : 0);
      return;
    }
    Animated.timing(tick, {
      toValue: next ? 1 : 0,
      duration: t.motion.micro,
      easing: t.motion.easing,
      useNativeDriver: true,
    }).start();
  };

  // Stop the animation on unmount so an in-flight tick cannot update a
  // torn-down tree.
  useEffect(() => () => tick.stopAnimation(), [tick]);

  /**
   * Open a policy page. Silent on failure, same reasoning as the Settings
   * About rows: these are reference links, the URLs are compile-time
   * constants, and the only realistic failure is a device with no https
   * handler — where an error banner on the sign-up screen would do nothing
   * but scare someone off a page they were reading voluntarily.
   */
  const openPolicy = async (url: string) => {
    try {
      await Linking.openURL(url);
    } catch {
      // Intentionally silent — see above.
    }
  };

  /** The photo, through the same picker and size the profile uses. The
   * system asks for photo access, where it asks at all, only here. */
  const choosePhoto = async () => {
    if (busyRef.current) return;
    const pick = ++pickRef.current;
    // Only the pick still owed may land: none once a press on Create has
    // frozen the form, and none for a screen that is gone.
    const owed = () => mounted.current && pickRef.current === pick && !busyRef.current;
    try {
      const picked = await pickImage('library', AVATAR_PHOTO);
      if (!owed()) return;
      setPhotoB64(picked.base64);
      setPhotoError(null);
    } catch (err) {
      if (!owed()) return;
      // Backing out of the picker is not a failure.
      if (err instanceof PickCancelled) return;
      if (err instanceof PickDenied) {
        setPhotoError({ message: COPY.photosDenied, settings: true });
        return;
      }
      setPhotoError({ message: COPY.photoUnreadable });
    }
  };

  useEffect(() => {
    // Android Back is consumed while creation is busy so the route remains
    // available for the result; otherwise it yields to the router (register
    // pops to Welcome). React Native asks the newest listener first and
    // stops at true; this screen registers after the router.
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => busyRef.current,
    );
    // A press that is still on its way to creating the account ends when the
    // app really goes to the background. The system's own question does not
    // count: on iOS it leaves the app inactive, and on Android it pauses the
    // app, which reads as background while that question is unanswered.
    //
    // And an app that comes back with the question still unanswered asks
    // it again on the next press: the first answer was lost on the way, and
    // nothing would ever bring it. Never because time passed; only on the
    // way back, and only after really leaving.
    let leftWhileAsking = false;
    const appState = AppState.addEventListener('change', next => {
      if (next === 'active') {
        if (leftWhileAsking && notificationQuestionUnanswered()) {
          forgetUnansweredNotificationQuestion();
          if (mounted.current) setQuestionForgotten(n => n + 1);
        }
        leftWhileAsking = false;
        return;
      }
      if (next !== 'background') return;
      if (Platform.OS === 'android' && notificationQuestionUnanswered()) return;
      if (notificationQuestionUnanswered()) leftWhileAsking = true;
      if (!busyRef.current) return;
      leftRef.current = true;
      abandonRef.current?.();
    });
    return () => {
      mounted.current = false;
      attemptRef.current += 1;
      abandonRef.current?.();
      subscription.remove();
      appState.remove();
    };
  }, []);

  // An account made keeps the form frozen until the screen goes, so the
  // attempt is pending until then; a later visit starts with none.
  useEffect(
    () => () => {
      if (attemptPendingRef) attemptPendingRef.current = false;
    },
    [attemptPendingRef],
  );

  /**
   * The create press, in this order:
   *  1. accepted only with the consent box ticked, and only once: from here
   *     until the attempt ends the form is frozen (the box, the name, the
   *     photo and both Backs do nothing) and a photo pick still on its way
   *     is dropped;
   *  2. the notification question, before anything exists that a message or
   *     a call could reach. A device whose launch already asked gets that
   *     answer back without a second question. A yes or a no both continue;
   *  3. this visit of the screen, the session, the consent box and the app
   *     being in front, checked again after every read and once more
   *     immediately before the identity is made (`stillWanted`), together
   *     with the update check: the question is the system's and can stay up
   *     for as long as the person leaves it. The app must be active at that
   *     instant; one that is not holds the attempt until it is, and then
   *     everything is checked again. A failed check creates nothing
   *     and thaws the form; a build below the floor gets the update screen;
   *  4. the account is created, with the consent stated to the call itself;
   *  5. the name and photo are saved as its profile;
   *  6. the registered callback, which takes the person in. The form stays
   *     frozen until the screen goes, so a second press cannot start a second
   *     registration while the first is still being taken in.
   */
  const create = async () => {
    // The disabled button already refuses; this guard is the same rule for
    // anything that reaches the handler another way.
    if (busyRef.current || !agreedRef.current) return;
    busyRef.current = true;
    if (attemptPendingRef) attemptPendingRef.current = true;
    const attempt = ++attemptRef.current;
    pickRef.current += 1;
    leftRef.current = false;
    const sameSession = session.captureIdentity();
    // The session as such, without the account it shows: the account the
    // press makes becomes the session's own, and the profile step that
    // follows belongs to that same session.
    const { epoch, mode } = session;
    const sessionHolds = () => session.epoch === epoch && session.mode === mode;
    /** Whether the person who pressed is still asking for the account. */
    const live = () =>
      mounted.current &&
      attemptRef.current === attempt &&
      sameSession() &&
      agreedRef.current &&
      !leftRef.current;
    const abandoned = new Promise<'left'>(resolve => {
      abandonRef.current = () => resolve('left');
    });
    /** Resolves when the app is next active, or when the attempt is
     * abandoned, whichever comes first. */
    const backInFront = () =>
      new Promise<void>(resolve => {
        const subscription = AppState.addEventListener('change', next => {
          if (next !== 'active') return;
          subscription.remove();
          resolve();
        });
        void abandoned.then(() => {
          subscription.remove();
          resolve();
        });
      });
    /**
     * The last check, immediately before the identity is made: the update
     * check, then the person still asking, then the app active at that same
     * instant. An app that is not active (a system sheet over it, or an
     * answer that came back while it was away) holds the attempt until it is
     * active again; then everything is checked once more, the update check
     * included. An attempt abandoned meanwhile (the screen left, or the app
     * really sent to the background) ends the wait, and nothing is made.
     */
    const stillWanted = async (): Promise<boolean> => {
      for (;;) {
        if (checkForUpdate && !(await checkForUpdate())) return false;
        if (!live()) return false;
        if (AppState.currentState === 'active') return true;
        await backInFront();
        if (!live()) return false;
      }
    };
    let made = false;
    setBusy(true);
    setError(null);
    try {
      await Promise.race([requestNotificationPermission(), abandoned]);
      if (!live()) return;
      // Keygen, challenge, signature, auth and the key upload all live behind
      // this one call; any of them failing means there is no usable account
      // yet, which is what the copy says. A duress session refuses inside
      // registration before any of it runs and surfaces here as an
      // ordinary failure, which is the whole idea.
      const { profile: created, created: isNew } = await registerAccount({
        consented: agreedRef.current,
        // Nothing awaits between a true answer and the key being made.
        stillWanted,
      });
      made = true;
      // The account exists, so calls get ready now; the optional name and
      // photo are saved beside that, never in front of it.
      let settle!: (saved: ProfileRow) => void;
      onRegistered(
        created,
        new Promise<ProfileRow>(resolve => {
          settle = resolve;
        }),
      );
      // Only for an identity this press generated. An account whose key this
      // device already held keeps its card, its version and its naming
      // answer as they are, or, when its profile was missing, opens with no
      // card and the naming reminder owed: nothing typed here is saved or
      // shared for it. And only into the session that made the account: a
      // relock or another opening since then owns whatever database is open
      // now.
      if (!isNew || !sessionHolds()) {
        settle(created);
        return;
      }
      const save = () => saveSetUpProfile(created, name, photoB64, sessionHolds);
      try {
        settle(await save());
      } catch {
        // The account exists, so this is never reported as a failure to
        // create it, and never as a saved profile. A name or a photo that
        // was chosen and not saved is said on this screen, with the save
        // offered again; nothing was stored, so the naming reminder stays
        // owed. A blank answer that could not be kept leaves that same
        // reminder owed, which is all there is to say about it.
        const chose = normalizeName(name) !== '' || photoB64 !== '';
        if (!chose || !mounted.current || attemptRef.current !== attempt) {
          settle(created);
          return;
        }
        unsavedRef.current = { save, settle, account: created, retrying: false };
        setProfileUnsaved(true);
        setErrorSeq(seq => seq + 1);
      }
    } catch (err) {
      // A failure landing after the screen is gone has no surface to land
      // on: the next visit starts clean.
      if (!mounted.current || attemptRef.current !== attempt) return;
      // An attempt the person stopped asking for made nothing; there is
      // nothing to report, and the form simply thaws.
      if ((err as { name?: string } | null)?.name === 'SetUpAbandonedError') return;
      setError(failureMessage(err));
      setErrorSeq(seq => seq + 1);
    } finally {
      if (abandonRef.current && attemptRef.current === attempt) abandonRef.current = null;
      // Thawed only when no account was made, and only by the attempt that
      // froze it: a made account keeps the form frozen until the screen goes.
      if (!made && attemptRef.current === attempt) {
        busyRef.current = false;
        if (attemptPendingRef) attemptPendingRef.current = false;
        if (mounted.current) setBusy(false);
      }
    }
  };

  /** Try again: the profile save alone, once at a time. */
  const retrySave = async () => {
    const unsaved = unsavedRef.current;
    if (!unsaved || unsaved.retrying) return;
    unsaved.retrying = true;
    setRetrying(true);
    try {
      const saved = await unsaved.save();
      unsavedRef.current = null;
      unsaved.settle(saved);
    } catch {
      if (mounted.current) setErrorSeq(seq => seq + 1);
    } finally {
      unsaved.retrying = false;
      if (mounted.current) setRetrying(false);
    }
  };

  /** Not now: Chats, with the account as registration stored it. */
  const skipSave = () => {
    const unsaved = unsavedRef.current;
    if (!unsaved || unsaved.retrying) return;
    unsavedRef.current = null;
    unsaved.settle(unsaved.account);
  };

  const photoSize = t.layout.avatar.hero;
  const badgeSize = Math.round(photoSize * PHOTO_BADGE_SHARE);

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: t.color.paperGround, paddingBottom: keyboardInset },
      ]}
    >
      {/* While a press is creating the account the form is frozen, Back
          included: the chevron goes until the attempt ends. */}
      <ScreenHeader
        onBack={busy ? undefined : () => { if (!busyRef.current) onBack(); }}
        backLabel="Back"
      />

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingHorizontal: gutter },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[styles.page, { maxWidth: t.layout.contentMax }]}>
          <Text
            accessibilityRole="header"
            // A display title grows with the system text size, to a limit,
            // and wraps between its words.
            maxFontSizeMultiplier={1.3}
            style={[t.type.display, styles.title, { color: t.color.inkStrong }]}
          >
            {COPY.title}
          </Text>
          <Text
            style={[t.type.body, styles.lead, { color: t.color.inkMuted }]}
          >
            {COPY.lead}
          </Text>

          <View style={styles.photo}>
            {/* One control, one label: the disc and the words under it are
                pressed together. The words take the text action's type and
                ink; a second pressable inside would be a second control
                doing the same thing. */}
            <Pressable
              onPress={() => void choosePhoto()}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={photoB64 ? COPY.changePhoto : COPY.addPhoto}
              accessibilityState={{ disabled: busy }}
              testID="register-add-photo"
              style={({ pressed }) => [
                styles.photoTarget,
                {
                  minHeight: t.layout.touchTarget,
                  minWidth: t.layout.touchTarget,
                  borderRadius: t.radius.button,
                  backgroundColor: pressed ? t.color.pineWash : 'transparent',
                },
              ]}
            >
              <View style={{ width: photoSize, height: photoSize }}>
                {photoB64 ? (
                  <Avatar peerId="" photoB64={photoB64} size={photoSize} />
                ) : (
                  <>
                    <View
                      testID="register-photo-disc"
                      style={[
                        styles.photoDisc,
                        {
                          width: photoSize,
                          height: photoSize,
                          borderRadius: t.radius.circle,
                          backgroundColor: t.color.accentTint,
                        },
                      ]}
                    >
                      <Icon
                        name="camera-outline"
                        size={Math.round(photoSize * PHOTO_GLYPH_SHARE)}
                        color={t.color.onAccentTint}
                      />
                    </View>
                    {/* The plus at the lower trailing edge, ringed in the
                        page's ground so it reads as its own disc. */}
                    <View
                      testID="register-photo-badge"
                      style={[
                        styles.photoBadge,
                        {
                          width: badgeSize,
                          height: badgeSize,
                          borderRadius: t.radius.circle,
                          borderWidth: t.space.s1,
                          borderColor: t.color.paperGround,
                          backgroundColor: t.color.pine,
                        },
                      ]}
                    >
                      <Icon
                        name="add"
                        size={Math.round(badgeSize * BADGE_GLYPH_SHARE)}
                        color={t.color.onPine}
                      />
                    </View>
                  </>
                )}
              </View>
              <Text
                maxFontSizeMultiplier={1.6}
                style={[t.type.buttonCompact, styles.photoLabel, { color: t.color.pine }]}
              >
                {photoB64 ? COPY.changePhoto : COPY.addPhoto}
              </Text>
            </Pressable>
            {photoB64 ? (
              <TextAction
                label={COPY.removePhoto}
                tone="danger"
                disabled={busy}
                onPress={() => {
                  if (busyRef.current) return;
                  setPhotoB64('');
                  setPhotoError(null);
                }}
                testID="register-remove-photo"
              />
            ) : null}
          </View>
          {photoError ? (
            <>
              <InlineError
                message={photoError.message}
                testID="register-photo-error"
              />
              {photoError.settings ? (
                <View style={styles.settingsLink}>
                  <TextAction
                    label={COPY.openSettings}
                    onPress={() => void Linking.openSettings()}
                    testID="register-open-photo-settings"
                  />
                </View>
              ) : null}
            </>
          ) : null}

          <Text
            style={[t.type.secondary, styles.fieldLabel, { color: t.color.inkMuted }]}
          >
            {COPY.nameLabel}
          </Text>
          <TextInput
            value={name}
            onChangeText={setName}
            onFocus={() => setNameFocused(true)}
            onBlur={() => setNameFocused(false)}
            placeholder={COPY.namePlaceholder}
            placeholderTextColor={recipes.placeholderColor(t)}
            keyboardAppearance={t.scheme}
            selectionColor={t.color.pine}
            cursorColor={t.color.pine}
            accessibilityLabel={COPY.nameLabel}
            autoCapitalize="words"
            autoCorrect={false}
            maxLength={NAME_MAX}
            returnKeyType="done"
            editable={!busy}
            testID="register-name"
            style={[recipes.field(t), nameFocused && recipes.fieldFocused(t)]}
          />

          <View testID="register-card" style={[recipes.card(t), styles.card]}>
            <View style={styles.cardRow}>
              <View
                testID="register-card-disc"
                style={[
                  styles.cardDisc,
                  {
                    width: t.layout.actionDisc,
                    height: t.layout.actionDisc,
                    borderRadius: t.radius.circle,
                    backgroundColor: t.color.accentTint,
                  },
                ]}
              >
                <Icon
                  name={DEVICE_SLOT_CLASS in { tablet: true }
                    ? 'tablet-portrait-outline'
                    : 'phone-portrait-outline'}
                  size={t.layout.icon.action}
                  color={t.color.onAccentTint}
                />
              </View>
              <View style={styles.cardText}>
                <Text
                  accessibilityRole="header"
                  style={[t.type.bodyStrong, { color: t.color.inkStrong }]}
                >
                  {COPY.cardHeading}
                </Text>
                <Text style={[t.type.secondary, styles.cardBody, { color: t.color.inkMuted }]}>
                  {COPY.cardBody}
                </Text>
                {/* The information line, under the words it opens: its
                    glyph stands at their left edge, the wash overhangs it. */}
                <Pressable
                  onPress={() => setExplainOpen(open => !open)}
                  accessibilityRole="button"
                  accessibilityLabel={COPY.howItWorks}
                  accessibilityState={{ expanded: explainOpen }}
                  testID="register-explain"
                  style={({ pressed }) => [
                    styles.explainToggle,
                    {
                      minHeight: t.layout.touchTarget,
                      borderRadius: t.radius.button,
                      backgroundColor: pressed ? t.color.pineWash : 'transparent',
                    },
                  ]}
                >
                  <Icon
                    name="information-circle-outline"
                    size={t.type.buttonCompact.lineHeight}
                    color={t.color.pine}
                    allowFontScaling
                  />
                  <Text
                    maxFontSizeMultiplier={1.6}
                    style={[t.type.buttonCompact, styles.explainLabel, { color: t.color.pine }]}
                  >
                    {COPY.howItWorks}
                  </Text>
                </Pressable>
                {explainOpen ? (
                  <View testID="register-explanations">
                    {COPY.explanations.map(item => (
                      <View key={item.heading} style={styles.explanation}>
                        <Text
                          accessibilityRole="header"
                          style={[t.type.bodyStrong, { color: t.color.inkStrong }]}
                        >
                          {item.heading}
                        </Text>
                        <Text
                          style={[t.type.secondary, styles.explanationBody, { color: t.color.inkMuted }]}
                        >
                          {item.body}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
            </View>
          </View>

          <Pressable
            onPress={toggleAgree}
            disabled={busy}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: agreed, disabled: busy }}
            accessibilityLabel={COPY.agree}
            testID="register-consent"
            // Keep a 44pt minimum target even when the consent text wraps.
            style={[styles.agreeRow, { minHeight: t.layout.touchTarget }]}
          >
            <View
              testID="register-consent-box"
              style={[
                styles.checkbox,
                {
                  width: t.layout.checkbox,
                  height: t.layout.checkbox,
                  borderRadius: t.radius.checkbox,
                  borderColor: agreed ? t.color.pine : t.color.lineField,
                  backgroundColor: t.color.paperSheet,
                },
              ]}
            >
              <Animated.View
                style={[
                  StyleSheet.absoluteFill,
                  {
                    borderRadius: t.radius.checkbox - CHECKBOX_EDGE,
                    backgroundColor: t.color.pine,
                    opacity: tick,
                  },
                ]}
              />
              <Animated.View style={{ opacity: tick }}>
                <Icon
                  name="checkmark"
                  size={Math.round(t.layout.checkbox * TICK_SHARE)}
                  color={t.color.onPine}
                />
              </Animated.View>
            </View>
            <Text style={[t.type.body, styles.agreeText, { color: t.color.inkStrong }]}>
              {COPY.agree}
            </Text>
          </Pressable>

          {askNext ? (
            <View style={styles.notice} testID="register-notifications-next">
              {/* One line of the note tall, beside its first line. */}
              <Icon
                name="notifications-outline"
                size={t.type.compactBody.lineHeight}
                color={t.color.inkMuted}
                allowFontScaling
              />
              <Text style={[t.type.compactBody, styles.noticeText, { color: t.color.inkMuted }]}>
                {COPY.notificationsNext}
              </Text>
            </View>
          ) : null}

          {/* Side by side while they fit; at the largest text sizes they
              stack, and each stays inside the screen. */}
          <View style={styles.policies} testID="register-policies">
            <View style={styles.policy}>
              <TextAction
                label={COPY.privacyLink}
                onPress={() => void openPolicy(PRIVACY_URL)}
                testID="register-privacy"
              />
            </View>
            <View style={styles.policy}>
              <TextAction
                label={COPY.termsLink}
                onPress={() => void openPolicy(TERMS_URL)}
                testID="register-terms"
              />
            </View>
          </View>

          {error ? (
            <InlineError
              message={error}
              testID="register-error"
              seq={errorSeq}
              marginTop={12}
            />
          ) : null}

          {profileUnsaved ? (
            <>
              <InlineError
                message={COPY.profileNotSaved}
                testID="register-profile-error"
                seq={errorSeq}
                marginTop={12}
              />
              <PrimaryButton
                label={COPY.tryAgain}
                busy={retrying}
                reduceMotion={reduceMotion}
                onPress={() => void retrySave()}
                testID="register-profile-retry"
                style={styles.action}
              />
              <View style={styles.notNow}>
                <TextAction
                  label={COPY.notNow}
                  disabled={retrying}
                  onPress={skipSave}
                  testID="register-profile-skip"
                />
              </View>
            </>
          ) : (
            // Until ticked the button sits recessed and disabled to the
            // screen reader, via PrimaryButton's own disabled state.
            <PrimaryButton
              label={COPY.create}
              busyLabel={COPY.creating}
              busy={busy}
              disabled={!agreed}
              reduceMotion={reduceMotion}
              onPress={() => void create()}
              testID="create-identity"
              style={styles.action}
            />
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flex: 1 },
  scrollContent: { flexGrow: 1, paddingTop: 16, paddingBottom: 32 },
  page: { width: '100%', alignSelf: 'center' },
  title: { textAlign: 'center' },
  lead: { marginTop: 8, textAlign: 'center' },
  photo: { marginTop: 24, alignItems: 'center' },
  photoTarget: {
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  photoDisc: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoBadge: {
    position: 'absolute',
    end: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoLabel: { marginTop: 8 },
  settingsLink: { alignItems: 'flex-start' },
  fieldLabel: { marginTop: 20, marginBottom: 6 },
  card: { marginTop: 20 },
  cardRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  cardDisc: { alignItems: 'center', justifyContent: 'center' },
  cardText: { flex: 1 },
  cardBody: { marginTop: 4 },
  explainToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    marginTop: 4,
    marginLeft: -8,
    paddingHorizontal: 8,
  },
  explainLabel: { marginLeft: 6 },
  explanation: { marginTop: 12 },
  explanationBody: { marginTop: 4 },
  agreeRow: {
    flexDirection: 'row',
    gap: 12,
    alignItems: 'flex-start',
    marginTop: 20,
  },
  // The box stands beside the sentence's first line.
  checkbox: {
    borderWidth: CHECKBOX_EDGE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  agreeText: { flex: 1 },
  notice: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'flex-start',
    marginTop: 16,
  },
  noticeText: { flex: 1 },
  policies: {
    marginTop: 16,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    columnGap: 16,
  },
  policy: { maxWidth: '100%' },
  action: { marginTop: 12 },
  notNow: { marginTop: 4, alignItems: 'center' },
});
