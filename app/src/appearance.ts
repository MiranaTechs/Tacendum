import {
  Appearance,
  AppState,
  NativeModules,
  Platform,
  Settings,
} from 'react-native';
import type { Look } from './theme';

/**
 * The appearance choice: light, dark (charcoal), or system (follow the
 * phone). With nothing stored the choice is system, as in the messengers
 * people already use; a stored choice is read back exactly as it was
 * stored, so a person who chose light or dark keeps it.
 *
 * Beside it, the colour theme: blue or green (`lookChoice`, below), built
 * the same way. With nothing stored, or a stored value that is not one of
 * the two, it is blue, so a person who never chose and a person who
 * upgrades from a build without the choice both see blue. It changes the
 * app's colour tables only: the mode, and what the system is told, stay the
 * appearance choice's alone.
 *
 * Both are preferences of the device, stored OUTSIDE the workspace database
 * for two reasons: they must be readable before unlock so the lock screen
 * renders in the chosen mode and colour theme, and they must be identical
 * in the real and duress workspaces, because a theme that changed with the
 * code entered would fingerprint the decoy. Choosing either sends nothing to
 * the server.
 *
 * iOS: NSUserDefaults via RN `Settings`. No Swift file reads either key: the
 * app-switcher cover (ScreenSecurityImpl.swift) takes the appearance of the
 * window it covers, which carries the choice once it is handed to the
 * system below. The launch frame (LaunchScreen.storyboard) and that cover
 * are the product's own and stay blue for everyone, whichever colour theme
 * is chosen; the keyboard, alerts and sheets follow the mode, not the
 * colour theme.
 *
 * ANDROID: RN `Settings` is iOS-only — its Android fallback
 * warn-and-returns-null, which silently reset the theme to light every
 * launch — so the choice persists through the SharedPreferences-backed
 * native accessor (`TacendumAppearance`, AppearancePrefsModule.kt). The
 * accessor answers twice. Its `getConstants()` value rides on the module
 * object before the bundle runs, so `read()` below is SYNCHRONOUS on
 * Android too and the first frame is already in the chosen palette — the
 * async read alone meant a person who chose dark watched a light frame on
 * every cold launch. The async `getAppearance()` stays as the fallback for
 * a build where the constant is absent or unreadable: the module boots on
 * the default and re-announces the stored choice to subscribers the moment
 * hydration lands (App re-renders through `subscribeAppearance`, ahead of
 * anything meaningful painting); a subscriber that arrives AFTER hydration
 * is replayed the current state on subscribe, so no ordering can lose the
 * stored choice; and a choice made in this session always beats a
 * hydration that arrives late. The colour theme takes the same accessor
 * under its own key, with the `initialLook` constant and `getLook()` /
 * `setLook()`, and the same rules. Natively, the navigation bar and the
 * attachment previewer read it from the same preferences file; the launch
 * window (both styles.xml) is drawn before anything is read and stays blue.
 */
export type AppearanceChoice = 'light' | 'dark' | 'system';

/** The colour theme a person chose: blue or green. */
export type LookChoice = Look;

/** One key, shared verbatim with AppearancePrefsModule.kt (Android). */
const KEY = 'tacendum.appearance';

/** The colour theme's key, shared verbatim with AppearancePrefsModule.kt
 * and PreviewActivity.kt (Android). */
const LOOK_KEY = 'tacendum.look';

/** The Android accessor's surface (Android only; null elsewhere or when the
 * native module is absent — jest, or a build without the package). */
type AndroidAppearanceStore = {
  getAppearance(): Promise<string>;
  setAppearance(value: string): Promise<void>;
  /** The `getConstants()` value: the stored choice, already on the module
   * object at require time, or '' when none was ever stored. OPTIONAL —
   * a build predating the constant simply does not carry it, and the
   * async read below still answers. */
  readonly initialAppearance?: string;
  /** The colour theme's read and write. Optional, as the constant is: an
   * accessor without them leaves the colour theme blue and in memory. */
  getLook?(): Promise<string>;
  setLook?(value: string): Promise<void>;
  /** The stored colour theme as a constant, or '' when none was stored. */
  readonly initialLook?: string;
};

const androidStore: AndroidAppearanceStore | null =
  Platform.OS === 'android'
    ? (((NativeModules as Record<string, unknown>).TacendumAppearance as
        | AndroidAppearanceStore
        | undefined) ?? null)
    : null;

const listeners = new Set<(next: AppearanceChoice) => void>();

function isChoice(value: unknown): value is AppearanceChoice {
  return value === 'dark' || value === 'system' || value === 'light';
}

/** The choice of a person who never chose, or whose stored value is not
 * one of the three: follow the phone. */
const DEFAULT_CHOICE: AppearanceChoice = 'system';

function read(): AppearanceChoice {
  if (Platform.OS === 'android') {
    // The accessor's getConstants() value, read once at module init. It is
    // a SharedPreferences getString taken on the JS thread, which is why
    // the native side keeps it to exactly one key and no parsing. Absent
    // or unrecognized ('' means never stored): the default stands and
    // hydrate() below answers, asynchronously, as it always did.
    const initial = androidStore?.initialAppearance;
    return isChoice(initial) ? initial : DEFAULT_CHOICE;
  }
  try {
    const stored = Settings.get(KEY) as unknown;
    if (isChoice(stored)) {
      return stored;
    }
  } catch {
    // Jest's react-native mock has no UserDefaults behind Settings.
  }
  return DEFAULT_CHOICE;
}

/**
 * What the system is told for a choice. Light and dark override the phone's
 * setting for every window of the app; system is no override at all, which
 * React Native spells 'unspecified' in the version this app pins. With an
 * override, what the system draws for the app takes the app's appearance
 * rather than the phone's: on iOS the keyboard, alerts and the share sheet;
 * on Android the alerts (its keyboard and share sheet belong to other apps
 * and follow the phone). Without one, `useColorScheme` keeps answering the
 * phone's setting.
 */
export function systemOverride(
  choice: AppearanceChoice,
): 'light' | 'dark' | 'unspecified' {
  return choice === 'system' ? 'unspecified' : choice;
}

/** The palette the app draws for a choice, given the phone's setting as
 * `useColorScheme` reports it (null when it cannot say: light). */
export function resolveAppearance(
  choice: AppearanceChoice,
  phone: string | null | undefined,
): 'light' | 'dark' {
  if (choice !== 'system') return choice;
  return phone === 'dark' ? 'dark' : 'light';
}

function applyToSystem(choice: AppearanceChoice): void {
  try {
    Appearance.setColorScheme(systemOverride(choice));
  } catch {
    // Best-effort: the app's own palette does not depend on it.
  }
}

let current: AppearanceChoice = read();
// Before the first frame: this module is evaluated with the bundle, ahead of
// the first render.
applyToSystem(current);
// On iOS the app can start with no window at all (a call that wakes it in
// the background), and a scene that connects later gets a new window that
// carries no override. Applying the choice again whenever the app becomes
// active reaches that window too; an unchanged value changes nothing.
AppState.addEventListener('change', state => {
  if (state === 'active') applyToSystem(current);
});
/** True once a caller chose in THIS session — hydration must not clobber a
 * choice the person just made. */
let chosenThisSession = false;

function hydrate(): void {
  if (!androidStore) return;
  void androidStore
    .getAppearance()
    .then(stored => {
      if (chosenThisSession) return;
      if (!isChoice(stored)) {
        return; // never stored (or unrecognized): the default stands
      }
      if (stored === current) return;
      current = stored;
      applyToSystem(stored);
      listeners.forEach(listener => listener(stored));
    })
    .catch(() => undefined); // best-effort: the default stands
}
hydrate();

export function appearanceChoice(): AppearanceChoice {
  return current;
}

export function setAppearanceChoice(next: AppearanceChoice): void {
  chosenThisSession = true;
  if (androidStore) {
    // Persist even a re-pick of the current value: hydration may still be
    // in flight, and the store must end up saying what the person said.
    void androidStore.setAppearance(next).catch(() => undefined);
  }
  if (next === current) return;
  current = next;
  if (!androidStore && Platform.OS !== 'android') {
    try {
      Settings.set({ [KEY]: next });
    } catch {
      // Persistence is best-effort; the in-memory value still drives this run.
    }
  }
  applyToSystem(next);
  listeners.forEach(listener => listener(next));
}

/**
 * Notifies on every change; returns the unsubscribe. The listener is ALSO
 * called synchronously with the CURRENT choice on subscribe — snapshot
 * replay. Android's hydration is async, and App's boot order is "snapshot
 * the choice, render, then subscribe from a passive effect": a hydration
 * that resolved in that gap updated module state with no listener, and the
 * app stayed light for the whole session despite a stored dark. Replay
 * closes the gap for every such ordering; subscribers use it to setState,
 * where an unchanged value is a no-op.
 */
export function subscribeAppearance(
  listener: (next: AppearanceChoice) => void,
): () => void {
  listeners.add(listener);
  listener(current);
  return () => {
    listeners.delete(listener);
  };
}

// The colour theme: read, stored and announced as the appearance choice is
// above, with nothing handed to the system.

const lookListeners = new Set<(next: LookChoice) => void>();

function isLook(value: unknown): value is LookChoice {
  return value === 'blue' || value === 'green';
}

/** The colour theme of a person who never chose, of a person who upgrades
 * from a build without the choice, and of a stored value that is not one of
 * the two. */
const DEFAULT_LOOK: LookChoice = 'blue';

function readLook(): LookChoice {
  if (Platform.OS === 'android') {
    // The accessor's getConstants() value, as for the appearance choice.
    const initial = androidStore?.initialLook;
    return isLook(initial) ? initial : DEFAULT_LOOK;
  }
  try {
    const stored = Settings.get(LOOK_KEY) as unknown;
    if (isLook(stored)) {
      return stored;
    }
  } catch {
    // Jest's react-native mock has no UserDefaults behind Settings.
  }
  return DEFAULT_LOOK;
}

let currentLook: LookChoice = readLook();
/** True once a caller chose in THIS session: a late read must not undo it. */
let lookChosenThisSession = false;

function hydrateLook(): void {
  if (typeof androidStore?.getLook !== 'function') return;
  void androidStore
    .getLook()
    .then(stored => {
      if (lookChosenThisSession) return;
      if (!isLook(stored)) {
        return; // never stored (or unrecognized): blue stands
      }
      if (stored === currentLook) return;
      currentLook = stored;
      lookListeners.forEach(listener => listener(stored));
    })
    .catch(() => undefined); // best-effort: blue stands
}
hydrateLook();

export function lookChoice(): LookChoice {
  return currentLook;
}

/**
 * Applies a colour theme at once and stores it on the device. Every pick is
 * stored, the one already on screen included, so a person who picked blue
 * keeps blue whatever a later build takes as its default. Persisting is
 * best-effort: the value in memory drives this run.
 */
export function setLookChoice(next: LookChoice): void {
  lookChosenThisSession = true;
  if (typeof androidStore?.setLook === 'function') {
    void androidStore.setLook(next).catch(() => undefined);
  } else if (Platform.OS !== 'android') {
    try {
      Settings.set({ [LOOK_KEY]: next });
    } catch {
      // Persistence is best-effort; the in-memory value still drives this run.
    }
  }
  if (next === currentLook) return;
  currentLook = next;
  lookListeners.forEach(listener => listener(next));
}

/**
 * Notifies on every change of the colour theme; returns the unsubscribe.
 * Like `subscribeAppearance`, the listener is also called at once with the
 * current value, so a read that landed before App subscribed is not lost.
 */
export function subscribeLook(
  listener: (next: LookChoice) => void,
): () => void {
  lookListeners.add(listener);
  listener(currentLook);
  return () => {
    lookListeners.delete(listener);
  };
}
