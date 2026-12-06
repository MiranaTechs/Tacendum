/**
 * The set-up screen: one scrollable page that states what creating the
 * account sends and what it cannot undo, takes an optional name and photo,
 * and creates the account only once the consent checkbox is ticked.
 *
 * The copy is asserted as exact sentences (which tests normally should not
 * do) because the consent sentence and the two facts around it are what a
 * person agrees to. A rewrite that rewords any of them is a change of what
 * is agreed, and this suite is where that shows.
 */

import React from 'react';
import ReactTestRenderer, { type ReactTestInstance } from 'react-test-renderer';
import { AppState, BackHandler, Linking, ScrollView, StyleSheet, Text, TextInput } from 'react-native';
import { ApiRequestError } from '../src/api';
import { requestNotificationPermission, resetCallingForTests } from '../src/call';
import * as native from 'tacendum-call';
import * as media from '../src/media';
import * as naming from '../src/naming';
import { NAME_MAX } from '../src/naming';
import { RegisterScreen } from '../src/screens/RegisterScreen';
import { session } from '../src/session';
import { ThemeProvider, themeTokens } from '../src/theme';
import { Avatar } from '../src/ui/Avatar';
import { Icon } from '../src/ui/Icon';
import { ScreenHeader } from '../src/ui/primitives';
import * as recipes from '../src/ui/recipes';
import { PRIVACY_URL, TERMS_URL } from '../src/version';

jest.mock('../src/registration', () => ({
  registerAccount: jest.fn(),
}));

const reg = jest.requireMock('../src/registration') as {
  registerAccount: jest.Mock;
};

const PROFILE = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: '',
  about: '',
  avatarB64: '',
  profileVersion: 0,
};
/** What registration answers for an account it has just created. */
const MADE = { profile: PROFILE, created: true };

let tree: ReactTestRenderer.ReactTestRenderer;
let onRegistered: jest.Mock;

async function render(mode: 'light' | 'dark' = 'light') {
  onRegistered = jest.fn();
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode}>
        <RegisterScreen onBack={jest.fn()} onRegistered={onRegistered} />
      </ThemeProvider>,
    );
  });
}

/** A testID legitimately lands on both a composite and the host view it
 * renders — so a lookup names the prop it is after and takes the outermost
 * node that carries it. */
const maybe = (id: string) => tree.root.findAllByProps({ testID: id });
const has = (id: string) => maybe(id).length > 0;
const propOf = (id: string, prop: string) => {
  const node = maybe(id).find(n => n.props[prop] !== undefined);
  if (!node) throw new Error(`no node with testID ${id} carries ${prop}`);
  return node.props[prop];
};
const stateOf = (id: string) =>
  propOf(id, 'accessibilityState') as {
    disabled?: boolean;
    checked?: boolean;
    busy?: boolean;
    expanded?: boolean;
  };

async function press(id: string) {
  await ReactTestRenderer.act(async () => {
    propOf(id, 'onPress')();
  });
}

/** Tick the consent checkbox so the Create button is live. */
async function arm() {
  await press('register-consent');
}

/** Every string drawn by a Text on the page, in order. The shared header
 * above the page (its Back control) is not this screen's copy. */
function texts(): string[] {
  return tree.root
    .findByType(ScrollView)
    .findAllByType(Text)
    .map(node => node.props.children)
    .filter((child): child is string => typeof child === 'string');
}

function visibleText(): string {
  return JSON.stringify(tree.toJSON());
}

let saveProfile: jest.SpyInstance;

const APP_STATE_BEFORE = AppState.currentState;

beforeEach(() => {
  resetCallingForTests();
  // The person is pressing, so the app is in front.
  AppState.currentState = 'active';
  // The profile save after creation, observed rather than run: its own
  // behaviour against the real database is naming.test.ts's.
  saveProfile = jest
    .spyOn(naming, 'saveSetUpProfile')
    .mockImplementation(async (profile, rawName) => ({
      ...profile,
      displayName: rawName.trim(),
    }));
});

/** The native notification request, held open until the test answers it. */
function holdTheQuestion(): (answer: string) => void {
  let answer!: (value: string) => void;
  (native.requestNotificationPermission as jest.Mock).mockReturnValueOnce(
    new Promise<string>(resolve => {
      answer = resolve;
    }),
  );
  return answer;
}

async function typeName(text: string) {
  await ReactTestRenderer.act(async () => {
    propOf('register-name', 'onChangeText')(text);
  });
}

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
  jest.clearAllMocks();
  jest.restoreAllMocks();
  resetCallingForTests();
  AppState.currentState = APP_STATE_BEFORE;
});

describe('what the screen says before anyone commits', () => {
  it('says the page top to bottom, in these words', async () => {
    await render();
    expect(texts()).toEqual([
      'Set up your profile',
      'People you chat with can see your name and photo, including anyone who messages you first.',
      'Add photo',
      'Your name',
      'Your account lives on this iPhone',
      'No phone number, no email, no password.',
      'How it works',
      'I understand: if this iPhone is lost or erased, Tacendum can’t restore my chats or keys. I’d start fresh.',
      'Your iPhone may ask to allow notifications, so messages and calls reach you.',
      'Privacy policy',
      'Terms',
      'Create account',
    ]);
  });

  it('marks the account card with the outline for this device', async () => {
    await render();
    const card = maybe('register-card')[0]!;
    const glyph = card.findAllByType(Icon).map(n => n.props.name);
    expect(glyph).toEqual(['phone-portrait-outline', 'information-circle-outline']);
  });

  it('How it works ships closed and opens to the four explanations', async () => {
    await render();
    expect(has('register-explanations')).toBe(false);
    expect(stateOf('register-explain').expanded).toBe(false);
    await press('register-explain');
    expect(stateOf('register-explain').expanded).toBe(true);
    const shown = texts();
    const explanations = [
      'The key',
      'Your private key is made on this iPhone and never leaves it. To connect, this iPhone signs a one-time number from our server with it, so there is no password to steal, guess or reset.',
      'What our server gets',
      'Your public keys and a random number for this iPhone, which let people reach you, and this iPhone’s push tokens, so messages and calls can wake it. No name and no contacts. Your name and photo travel encrypted to the people who can see them; our server can’t read them. Like any online service, it also sees the internet address you connect from.',
      'Reaching you',
      // The suite runs under the real build pins: usernames on, phone off.
      'Your account needs no phone number and no email, so there is no directory to look you up in and no contact list to upload. You give someone your Tacendum ID as a QR code or as 26 written characters. Unless you later add an email or a username in Settings › Account and let people find you by it, typed exactly, that is the only way anyone can reach you.',
      'If this iPhone is lost',
      'A lost iPhone is final for the key and the chats on it. Any way to get a private key back would also work for whoever asked convincingly enough, so there is none. If you linked another device or can recover your account, your account carries on, but the chats on this iPhone don’t come back.',
    ];
    const start = shown.indexOf('How it works');
    expect(shown.slice(start + 1, start + 1 + explanations.length)).toEqual(explanations);
    await press('register-explain');
    expect(has('register-explanations')).toBe(false);
  });

  it('promises no backups and says no identity, all-capitals or eyebrow line anywhere', async () => {
    await render();
    await press('register-explain');
    const all = texts();
    expect(all.join(' ')).not.toMatch(/backup/i);
    expect(all.join(' ')).not.toMatch(/identity/i);
    expect(all.filter(s => /[A-Z]{2,}/.test(s) && s === s.toUpperCase())).toEqual([]);
  });

  it('names the page and its sections as headers, and the consent as no header', async () => {
    await render();
    await press('register-explain');
    const headers = tree.root
      .findAllByType(Text)
      .filter(n => n.props.accessibilityRole === 'header')
      .map(n => n.props.children);
    expect(headers).toEqual([
      'Set up your profile',
      'Your account lives on this iPhone',
      'The key',
      'What our server gets',
      'Reaching you',
      'If this iPhone is lost',
    ]);
  });

  it('asks for no identifier: the one field is the optional name', async () => {
    await render();
    const inputs = tree.root.findAllByType(TextInput);
    expect(inputs).toHaveLength(1);
    const field = inputs[0]!;
    expect(field.props.testID).toBe('register-name');
    expect(field.props.accessibilityLabel).toBe('Your name');
    expect(field.props.placeholder).toBe('Optional');
    expect(field.props.maxLength).toBe(NAME_MAX);
    expect(field.props.keyboardType).toBeUndefined();
  });
});

describe('the checkbox arms the button', () => {
  it('starts unticked, as a real checkbox with the consent sentence, and the button disabled', async () => {
    await render();
    expect(propOf('register-consent', 'accessibilityRole')).toBe('checkbox');
    expect(propOf('register-consent', 'accessibilityLabel')).toBe(
      'I understand: if this iPhone is lost or erased, Tacendum can’t restore my chats or keys. I’d start fresh.',
    );
    expect(stateOf('register-consent').checked).toBe(false);
    expect(stateOf('create-identity').disabled).toBe(true);
  });

  it('an unticked press on Create creates nothing', async () => {
    await render();
    await press('create-identity');
    expect(reg.registerAccount).not.toHaveBeenCalled();
    expect(onRegistered).not.toHaveBeenCalled();
  });

  it('ticking arms the button; unticking disables it again', async () => {
    await render();
    await arm();
    expect(stateOf('register-consent').checked).toBe(true);
    expect(stateOf('create-identity').disabled).toBe(false);
    await press('register-consent');
    expect(stateOf('register-consent').checked).toBe(false);
    expect(stateOf('create-identity').disabled).toBe(true);
  });

  it('draws its tick as an icon, never as a text character', async () => {
    await render();
    const box = maybe('register-consent')[0]!;
    expect(box.findAll(n => n.props.name === 'checkmark').length).toBeGreaterThan(0);
    expect(visibleText()).not.toContain('✓');
  });

  it('keeps the 44pt touch target', async () => {
    await render();
    const resolved = maybe('register-consent')
      .map(n => n.props.style)
      .filter(s => s != null && typeof s !== 'function')
      .map(s => StyleSheet.flatten(s) as { minHeight?: number });
    expect(resolved.some(s => (s.minHeight ?? 0) >= 44)).toBe(true);
  });
});

describe('the create press, with no second confirmation', () => {
  it('a ticked press creates once and hands the profile on', async () => {
    reg.registerAccount.mockResolvedValueOnce(MADE);
    await render();
    await arm();
    await press('create-identity');
    expect(reg.registerAccount).toHaveBeenCalledTimes(1);
    expect(onRegistered).toHaveBeenCalledTimes(1);
    expect(onRegistered.mock.calls[0][0]).toMatchObject({ userId: PROFILE.userId });
    expect(has('register-sheet')).toBe(false);
  });

  it('says "Creating your account…" while the account is being made', async () => {
    reg.registerAccount.mockReturnValueOnce(new Promise(() => {}));
    await render();
    await arm();
    await press('create-identity');
    expect(stateOf('create-identity').busy).toBe(true);
    expect(propOf('create-identity', 'accessibilityLabel')).toBe('Creating your account…');
  });

  it('a doubled activation in one event batch creates exactly one account', async () => {
    reg.registerAccount.mockResolvedValue(MADE);
    await render();
    await arm();
    await ReactTestRenderer.act(async () => {
      const fire = propOf('create-identity', 'onPress');
      fire();
      fire();
    });
    expect(reg.registerAccount).toHaveBeenCalledTimes(1);
    expect(onRegistered).toHaveBeenCalledTimes(1);
  });
});

describe('the create press, in order', () => {
  const order = (...mocks: Array<jest.Mock | jest.SpyInstance>) =>
    mocks.map(m => m.mock.invocationCallOrder[0]);

  it('asks the notification question, creates with the consent statement, hands the account on, then saves the profile', async () => {
    reg.registerAccount.mockResolvedValueOnce(MADE);
    await render();
    await typeName('Ada');
    await arm();
    await press('create-identity');

    const asked = native.requestNotificationPermission as jest.Mock;
    expect(asked).toHaveBeenCalledTimes(1);
    expect(reg.registerAccount).toHaveBeenCalledWith({
      consented: true,
      stillWanted: expect.any(Function),
    });
    expect(saveProfile).toHaveBeenCalledWith(PROFILE, 'Ada', '', expect.any(Function));
    // The account is handed on as registration stored it, so calls get
    // ready without waiting for the name; the name arrives with `settled`.
    expect(onRegistered).toHaveBeenCalledWith(PROFILE, expect.any(Promise));
    await expect(onRegistered.mock.calls[0][1]).resolves.toEqual({
      ...PROFILE,
      displayName: 'Ada',
    });
    const [ask, create, registered, save] = order(
      asked,
      reg.registerAccount,
      onRegistered,
      saveProfile,
    );
    expect(ask).toBeLessThan(create!);
    expect(create).toBeLessThan(registered!);
    expect(registered).toBeLessThan(save!);
  });

  it('an account this device already held is handed back untouched: nothing typed here is saved over it', async () => {
    const held = { ...PROFILE, displayName: 'Sara', profileVersion: 5 };
    reg.registerAccount.mockResolvedValueOnce({ profile: held, created: false });
    await render();
    await typeName('Ada');
    await arm();
    await press('create-identity');
    expect(saveProfile).not.toHaveBeenCalled();
    expect(onRegistered).toHaveBeenCalledWith(held, expect.any(Promise));
    await expect(onRegistered.mock.calls[0][1]).resolves.toEqual(held);
  });

  it('a profile save that never ends does not hold the account back', async () => {
    saveProfile.mockReturnValueOnce(new Promise(() => {}));
    reg.registerAccount.mockResolvedValueOnce(MADE);
    await render();
    await typeName('Ada');
    await arm();
    await press('create-identity');
    expect(onRegistered).toHaveBeenCalledWith(PROFILE, expect.any(Promise));
  });

  it('an unticked press asks nothing and creates nothing', async () => {
    await render();
    await press('create-identity');
    expect(native.requestNotificationPermission).not.toHaveBeenCalled();
    expect(reg.registerAccount).not.toHaveBeenCalled();
  });

  it('a refused question still creates the account', async () => {
    (native.requestNotificationPermission as jest.Mock).mockResolvedValueOnce('denied');
    reg.registerAccount.mockResolvedValueOnce(MADE);
    await render();
    await arm();
    await press('create-identity');
    expect(reg.registerAccount).toHaveBeenCalledTimes(1);
    expect(onRegistered).toHaveBeenCalledTimes(1);
  });

  it('a question the system could not ask still creates the account', async () => {
    (native.requestNotificationPermission as jest.Mock).mockRejectedValueOnce(
      new Error('no host'),
    );
    reg.registerAccount.mockResolvedValueOnce(MADE);
    await render();
    await arm();
    await press('create-identity');
    expect(reg.registerAccount).toHaveBeenCalledTimes(1);
  });

  it('leaving the screen while the system question is open creates nothing', async () => {
    const answer = holdTheQuestion();
    await render();
    await arm();
    await press('create-identity');
    expect(stateOf('create-identity').busy).toBe(true);
    await ReactTestRenderer.act(async () => {
      tree.unmount();
    });
    await ReactTestRenderer.act(async () => {
      answer('granted');
    });
    expect(reg.registerAccount).not.toHaveBeenCalled();
    expect(saveProfile).not.toHaveBeenCalled();
    expect(onRegistered).not.toHaveBeenCalled();
  });

  it('the box cannot be unticked while the question is open, and the press goes on with the consent that stood', async () => {
    reg.registerAccount.mockResolvedValueOnce(MADE);
    const answer = holdTheQuestion();
    await render();
    await arm();
    await press('create-identity');
    await press('register-consent');
    expect(stateOf('register-consent')).toEqual({ checked: true, disabled: true });
    await ReactTestRenderer.act(async () => {
      answer('granted');
    });
    expect(reg.registerAccount).toHaveBeenCalledTimes(1);
    const [{ stillWanted }] = reg.registerAccount.mock.calls[0];
    expect(await stillWanted()).toBe(true);
  });

  it('a session that ends while the question is open creates nothing', async () => {
    const answer = holdTheQuestion();
    await render();
    await arm();
    await press('create-identity');
    session.advanceEpoch();
    await ReactTestRenderer.act(async () => {
      answer('granted');
    });
    expect(reg.registerAccount).not.toHaveBeenCalled();
    expect(onRegistered).not.toHaveBeenCalled();
  });

  it('a double press asks once and creates once', async () => {
    reg.registerAccount.mockResolvedValue(MADE);
    await render();
    await arm();
    await ReactTestRenderer.act(async () => {
      const fire = propOf('create-identity', 'onPress');
      fire();
      fire();
    });
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1);
    expect(reg.registerAccount).toHaveBeenCalledTimes(1);
    expect(onRegistered).toHaveBeenCalledTimes(1);
  });

  it('a retry after a network failure creates again without asking again', async () => {
    reg.registerAccount.mockRejectedValueOnce(new Error('offline'));
    reg.registerAccount.mockResolvedValueOnce(MADE);
    await render();
    await arm();
    await press('create-identity');
    expect(has('register-error')).toBe(true);
    expect(stateOf('register-consent').checked).toBe(true);
    await press('create-identity');
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1);
    expect(reg.registerAccount).toHaveBeenCalledTimes(2);
    expect(onRegistered).toHaveBeenCalledTimes(1);
  });

  it('saves the chosen photo with the name', async () => {
    jest.spyOn(media, 'pickImage').mockResolvedValue({ base64: 'QUJD', width: 1, height: 1 });
    reg.registerAccount.mockResolvedValueOnce(MADE);
    await render();
    await press('register-add-photo');
    await typeName('Ada');
    await arm();
    await press('create-identity');
    expect(saveProfile).toHaveBeenCalledWith(PROFILE, 'Ada', 'QUJD', expect.any(Function));
  });

  /** Whether a promise has settled yet, without waiting for it. */
  async function settledYet(promise: Promise<unknown>): Promise<boolean> {
    let done = false;
    void promise.then(() => {
      done = true;
    });
    await ReactTestRenderer.act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    return done;
  }

  it('a profile save that fails is said on this screen, and Chats waits for the person', async () => {
    saveProfile.mockRejectedValueOnce(new Error('disk'));
    reg.registerAccount.mockResolvedValueOnce(MADE);
    await render();
    await typeName('Ada');
    await arm();
    await press('create-identity');
    // Calls got ready all the same.
    expect(onRegistered).toHaveBeenCalledWith(PROFILE, expect.any(Promise));
    const settled = onRegistered.mock.calls[0][1] as Promise<unknown>;
    expect(await settledYet(settled)).toBe(false);
    expect(propOf('register-profile-error', 'message')).toBe(
      'Your account is ready, but your name and photo weren’t saved.',
    );
    expect(propOf('register-profile-retry', 'label')).toBe('Try again');
    expect(propOf('register-profile-skip', 'label')).toBe('Not now');
    // Never as a failure to create the account, and Create is gone.
    expect(has('register-error')).toBe(false);
    expect(has('create-identity')).toBe(false);
  });

  it('Not now opens Chats with the account as it was stored, the name unsaved', async () => {
    saveProfile.mockRejectedValueOnce(new Error('disk'));
    reg.registerAccount.mockResolvedValueOnce(MADE);
    await render();
    await typeName('Ada');
    await arm();
    await press('create-identity');
    await press('register-profile-skip');
    await expect(onRegistered.mock.calls[0][1]).resolves.toEqual(PROFILE);
    expect(saveProfile).toHaveBeenCalledTimes(1);
  });

  it('Try again repeats only the save, and Chats opens with the profile it saved', async () => {
    saveProfile.mockRejectedValueOnce(new Error('disk'));
    reg.registerAccount.mockResolvedValueOnce(MADE);
    await render();
    await typeName('Ada');
    await arm();
    await press('create-identity');
    await press('register-profile-retry');
    expect(reg.registerAccount).toHaveBeenCalledTimes(1);
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1);
    expect(saveProfile).toHaveBeenCalledTimes(2);
    expect(saveProfile.mock.calls[1].slice(0, 3)).toEqual([PROFILE, 'Ada', '']);
    await expect(onRegistered.mock.calls[0][1]).resolves.toEqual({
      ...PROFILE,
      displayName: 'Ada',
    });
  });

  it('a second failure keeps the offer up, and says it again', async () => {
    saveProfile.mockRejectedValueOnce(new Error('disk')).mockRejectedValueOnce(new Error('disk'));
    reg.registerAccount.mockResolvedValueOnce(MADE);
    await render();
    await typeName('Ada');
    await arm();
    await press('create-identity');
    const seqBefore = propOf('register-profile-error', 'seq') as number;
    await press('register-profile-retry');
    expect(has('register-profile-error')).toBe(true);
    expect(propOf('register-profile-error', 'seq')).toBeGreaterThan(seqBefore);
    expect(await settledYet(onRegistered.mock.calls[0][1])).toBe(false);
  });

  it('a blank answer that could not be kept is not reported: there was no name or photo to lose', async () => {
    saveProfile.mockRejectedValueOnce(new Error('disk'));
    reg.registerAccount.mockResolvedValueOnce(MADE);
    await render();
    await arm();
    await press('create-identity');
    await expect(onRegistered.mock.calls[0][1]).resolves.toEqual(PROFILE);
    expect(has('register-profile-error')).toBe(false);
  });

  it('a session that ends while the account is being made saves no profile', async () => {
    let made!: (outcome: typeof MADE) => void;
    reg.registerAccount.mockReturnValueOnce(
      new Promise(resolve => {
        made = resolve;
      }),
    );
    await render();
    await typeName('Ada');
    await arm();
    await press('create-identity');
    session.advanceEpoch();
    await ReactTestRenderer.act(async () => {
      made(MADE);
    });
    expect(saveProfile).not.toHaveBeenCalled();
  });
});

describe('an answer to the system question that never comes back', () => {
  let handlers: Array<(next: string) => void>;
  beforeEach(() => {
    handlers = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((
      _type: string,
      handler: (next: string) => void,
    ) => {
      handlers.push(handler);
      return { remove: jest.fn() };
    }) as unknown as typeof AppState.addEventListener);
  });
  async function appGoes(next: string) {
    await ReactTestRenderer.act(async () => {
      for (const handler of handlers) handler(next);
    });
  }

  it('after the app leaves and comes back, a new press asks again and goes on to create the account', async () => {
    // The first answer is lost: the request never settles.
    (native.requestNotificationPermission as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
    reg.registerAccount.mockResolvedValue(MADE);
    await render();
    await arm();
    await press('create-identity');
    expect(stateOf('create-identity').busy).toBe(true);
    await appGoes('background');
    expect(stateOf('create-identity').busy).toBe(false);
    await appGoes('active');
    // Said again, because the question may well come again.
    expect(has('register-notifications-next')).toBe(true);
    await press('create-identity');
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(2);
    expect(reg.registerAccount).toHaveBeenCalledTimes(1);
    expect(onRegistered).toHaveBeenCalledTimes(1);
  });

  it('an answer that turns up late, after the question was asked again, makes no second account', async () => {
    let lateAnswer!: (value: string) => void;
    (native.requestNotificationPermission as jest.Mock).mockReturnValueOnce(
      new Promise<string>(resolve => {
        lateAnswer = resolve;
      }),
    );
    reg.registerAccount.mockResolvedValue(MADE);
    await render();
    await arm();
    await press('create-identity');
    await appGoes('background');
    await appGoes('active');
    await press('create-identity');
    await ReactTestRenderer.act(async () => {
      lateAnswer('granted');
    });
    expect(reg.registerAccount).toHaveBeenCalledTimes(1);
    expect(onRegistered).toHaveBeenCalledTimes(1);
  });

  it('time passing alone never creates the account: only an answer, or a new press after coming back', async () => {
    jest.useFakeTimers();
    try {
      (native.requestNotificationPermission as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
      await render();
      await arm();
      await press('create-identity');
      await ReactTestRenderer.act(async () => {
        jest.advanceTimersByTime(60 * 60 * 1000);
      });
      expect(reg.registerAccount).not.toHaveBeenCalled();
      expect(stateOf('create-identity').busy).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('the question making the app inactive, and back, is not leaving: the press keeps waiting for its answer', async () => {
    (native.requestNotificationPermission as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
    await render();
    await arm();
    await press('create-identity');
    await appGoes('inactive');
    await appGoes('active');
    expect(stateOf('create-identity').busy).toBe(true);
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1);
  });
});

describe('failure, on the page where the attempt was made', () => {
  it('shows the failure sentence, never claims an account exists, and keeps the box ticked', async () => {
    reg.registerAccount.mockRejectedValueOnce(new Error('keygen died'));
    await render();
    await arm();
    await press('create-identity');
    const message = propOf('register-error', 'message') as string;
    expect(message).toBe(
      'Tacendum couldn’t finish setting up your account. Check your connection and try again.',
    );
    expect(message).not.toContain('keygen');
    expect(onRegistered).not.toHaveBeenCalled();
    expect(stateOf('register-consent').checked).toBe(true);
    expect(stateOf('create-identity').disabled).toBe(false);
  });

  it('names the one failure waiting actually fixes', async () => {
    reg.registerAccount.mockRejectedValueOnce(
      new ApiRequestError('rate limited', 429, 'rate_limited'),
    );
    await render();
    await arm();
    await press('create-identity');
    expect(propOf('register-error', 'message')).toBe(
      'Too many tries. Wait a minute, then try again.',
    );
  });

  it('tells the truth about a missing private key, offering nothing the screen cannot do', async () => {
    const gone = new Error('key gone');
    gone.name = 'IdentityLostError';
    reg.registerAccount.mockRejectedValueOnce(gone);
    await render();
    await arm();
    await press('create-identity');
    expect(propOf('register-error', 'message')).toBe(
      'This iPhone can’t use the account saved on it: the private key here ' +
        'is missing or belongs to a different account. A private key can’t be ' +
        'restored, not from a backup and not by us.',
    );
    // This screen has no way to read the chats, so it does not offer to.
    expect(propOf('register-error', 'message')).not.toMatch(/read/);
  });

  it('says the same about a key that answers for another account, without calling it gone', async () => {
    const mismatch = new Error('account_mismatch');
    mismatch.name = 'AccountMismatchError';
    reg.registerAccount.mockRejectedValueOnce(mismatch);
    await render();
    await arm();
    await press('create-identity');
    const message = propOf('register-error', 'message') as string;
    expect(message).toContain('belongs to a different account');
    expect(message).not.toMatch(/no longer has|is gone/);
  });

  it('a retry after a failure clears the old message', async () => {
    reg.registerAccount.mockRejectedValueOnce(new Error('offline'));
    await render();
    await arm();
    await press('create-identity');
    expect(has('register-error')).toBe(true);

    reg.registerAccount.mockResolvedValueOnce(MADE);
    await press('create-identity');
    expect(has('register-error')).toBe(false);
    expect(onRegistered).toHaveBeenCalledTimes(1);
  });
});

describe('the notification line', () => {
  it('says the question is next on an iPhone that has not been asked yet', async () => {
    await render();
    expect(has('register-notifications-next')).toBe(true);
    const icon = maybe('register-notifications-next')[0]!.findAll(
      n => n.props.name === 'notifications-outline',
    );
    expect(icon.length).toBeGreaterThan(0);
  });

  it('goes away once a press has asked, so a retry after a failure does not promise it again', async () => {
    reg.registerAccount.mockRejectedValueOnce(new Error('offline'));
    await render();
    expect(has('register-notifications-next')).toBe(true);
    await arm();
    await press('create-identity');
    expect(has('register-error')).toBe(true);
    expect(has('register-notifications-next')).toBe(false);
  });

  it('is not shown once this process has already asked', async () => {
    await requestNotificationPermission();
    await render();
    expect(has('register-notifications-next')).toBe(false);
    expect(visibleText()).not.toContain('ask to allow notifications');
  });
});

describe('the optional photo', () => {
  const PICKED = { base64: 'QUJD', width: 512, height: 512 };

  it('asks nothing of the system until Add photo is pressed', async () => {
    const pick = jest.spyOn(media, 'pickImage');
    await render();
    expect(pick).not.toHaveBeenCalled();
    expect(propOf('register-add-photo', 'accessibilityLabel')).toBe('Add photo');
    expect(propOf('register-add-photo', 'accessibilityRole')).toBe('button');
  });

  it('picks through the profile picker and size, shows the photo, and can take it away', async () => {
    const pick = jest.spyOn(media, 'pickImage').mockResolvedValue(PICKED);
    await render();
    await press('register-add-photo');
    expect(pick).toHaveBeenCalledWith('library', media.AVATAR_PHOTO);
    expect(propOf('register-add-photo', 'accessibilityLabel')).toBe('Change photo');
    expect(
      maybe('register-add-photo')[0]!.findAll(n => n.props.photoB64 === 'QUJD').length,
    ).toBeGreaterThan(0);

    await press('register-remove-photo');
    expect(propOf('register-add-photo', 'accessibilityLabel')).toBe('Add photo');
    expect(has('register-remove-photo')).toBe(false);
  });

  it('says nothing when the picker is backed out of', async () => {
    jest.spyOn(media, 'pickImage').mockRejectedValue(new media.PickCancelled());
    await render();
    await press('register-add-photo');
    expect(has('register-photo-error')).toBe(false);
  });

  it('names a refused photo library and offers the system settings', async () => {
    jest.spyOn(media, 'pickImage').mockRejectedValue(new media.PickDenied('library'));
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    await render();
    await press('register-add-photo');
    expect(propOf('register-photo-error', 'message')).toBe(
      'Tacendum doesn’t have access to your photos. You can turn it on in the system settings.',
    );
    // The app has its own Settings tab; this button opens the system's.
    expect(propOf('register-open-photo-settings', 'label')).toBe('Open system settings');
    await press('register-open-photo-settings');
    expect(open).toHaveBeenCalled();
  });

  it('asks for another photo when one cannot be read', async () => {
    jest.spyOn(media, 'pickImage').mockRejectedValue(new Error('decode'));
    await render();
    await press('register-add-photo');
    expect(propOf('register-photo-error', 'message')).toBe(
      'Tacendum couldn’t read that photo. Choose another one.',
    );
  });
});

describe('how the page is drawn', () => {
  const t = themeTokens('light');
  const styleOf = (node: ReactTestInstance) =>
    StyleSheet.flatten(node.props.style) as Record<string, unknown>;
  const textNode = (words: string) =>
    tree.root.findAllByType(Text).find(n => n.props.children === words)!;
  /** The host view a testID lands on (a composite passes it down to one). */
  const host = (id: string) =>
    tree.root.findAll(n => n.props.testID === id && typeof n.type === 'string')[0]!;
  const iconIn = (node: ReactTestInstance, name: string) =>
    node.findAllByType(Icon).find(n => n.props.name === name)!;

  it('keeps the bar to Back alone and stands the title in the page, centred, in the display role', async () => {
    await render();
    const bar = tree.root.findByType(ScreenHeader);
    expect(bar.props.title).toBeUndefined();
    expect(bar.props.right).toBeUndefined();
    const title = tree.root
      .findByType(ScrollView)
      .findAllByType(Text)
      .find(n => n.props.children === 'Set up your profile')!;
    expect(title.props.accessibilityRole).toBe('header');
    expect(styleOf(title)).toMatchObject({ ...t.type.display, textAlign: 'center' });
  });

  it('sets the lead in body type and the muted ink, centred', async () => {
    await render();
    expect(
      styleOf(
        textNode(
          'People you chat with can see your name and photo, including anyone who messages you first.',
        ),
      ),
    ).toMatchObject({ ...t.type.body, color: t.color.inkMuted, textAlign: 'center' });
  });

  it('draws the photo control as one disc in the pale accent with the camera, a pine plus at its edge, and the words in the text action’s type', async () => {
    await render();
    const disc = styleOf(host('register-photo-disc'));
    expect(disc).toMatchObject({
      width: t.layout.avatar.hero,
      height: t.layout.avatar.hero,
      borderRadius: t.radius.circle,
      backgroundColor: t.color.accentTint,
    });
    expect(iconIn(host('register-photo-disc'), 'camera-outline').props.color).toBe(
      t.color.onAccentTint,
    );
    const badge = styleOf(host('register-photo-badge'));
    expect(badge).toMatchObject({
      position: 'absolute',
      end: 0,
      bottom: 0,
      backgroundColor: t.color.pine,
      borderRadius: t.radius.circle,
    });
    expect(iconIn(host('register-photo-badge'), 'add').props.color).toBe(t.color.onPine);
    expect(styleOf(textNode('Add photo'))).toMatchObject({
      ...t.type.buttonCompact,
      color: t.color.pine,
    });
    // One control: one pressable carries the label, and the target is 44pt or more.
    const control = host('register-add-photo');
    expect(control.findAll(n => n.props.accessibilityRole === 'button')).toHaveLength(1);
    expect(control.props.accessibilityLabel).toBe('Add photo');
    const target = styleOf(control);
    expect(target.minHeight).toBeGreaterThanOrEqual(t.layout.touchTarget);
    expect(target.minWidth).toBeGreaterThanOrEqual(t.layout.touchTarget);
  });

  it('puts a chosen photo in the same disc, at the same size, without the plus', async () => {
    jest.spyOn(media, 'pickImage').mockResolvedValue({ base64: 'QUJD', width: 1, height: 1 });
    await render();
    await press('register-add-photo');
    const photo = host('register-add-photo').findAllByType(Avatar)[0]!;
    expect(photo.props).toMatchObject({ photoB64: 'QUJD', size: t.layout.avatar.hero });
    expect(has('register-photo-disc')).toBe(false);
    expect(has('register-photo-badge')).toBe(false);
    expect(textNode('Change photo')).toBeDefined();
  });

  it('labels the name above the shared field, which takes the pine outline while focused', async () => {
    await render();
    expect(styleOf(textNode('Your name'))).toMatchObject({
      ...t.type.secondary,
      color: t.color.inkMuted,
    });
    const field = tree.root.findByType(TextInput);
    expect(field.props.placeholderTextColor).toBe(recipes.placeholderColor(t));
    expect(styleOf(field)).toMatchObject(recipes.field(t));
    await ReactTestRenderer.act(async () => {
      field.props.onFocus();
    });
    expect(styleOf(tree.root.findByType(TextInput))).toMatchObject({
      ...recipes.field(t),
      ...recipes.fieldFocused(t),
    });
  });

  it.each(['light', 'dark'] as const)('in %s, the explanation card places a phone glyph on a pale accent disc beside the heading', async mode => {
    const tokens = themeTokens(mode);
    await render(mode);
    expect(styleOf(host('register-card'))).toMatchObject(recipes.card(tokens));
    expect(styleOf(host('register-card')).borderWidth).toBeUndefined();
    expect(styleOf(host('register-card-disc'))).toMatchObject({
      width: tokens.layout.actionDisc,
      height: tokens.layout.actionDisc,
      borderRadius: tokens.radius.circle,
      backgroundColor: tokens.color.accentTint,
    });
    expect(iconIn(host('register-card-disc'), 'phone-portrait-outline').props).toMatchObject({
      size: tokens.layout.icon.action,
      color: tokens.color.onAccentTint,
    });
    expect(styleOf(textNode('Your account lives on this iPhone'))).toMatchObject({
      ...tokens.type.bodyStrong,
      color: tokens.color.inkStrong,
    });
    expect(styleOf(textNode('No phone number, no email, no password.'))).toMatchObject({
      ...tokens.type.secondary,
      color: tokens.color.inkMuted,
    });
    await press('register-explain');
    expect(styleOf(textNode('The key'))).toMatchObject(tokens.type.bodyStrong);
    const keyBody = textNode(
      'Your private key is made on this iPhone and never leaves it. To connect, this iPhone signs a one-time number from our server with it, so there is no password to steal, guess or reset.',
    );
    expect(styleOf(keyBody)).toMatchObject({ ...tokens.type.secondary, color: tokens.color.inkMuted });
  });

  it('draws the consent box at the checkbox size and corner: the field edge when empty, pine with an onPine tick when ticked', async () => {
    await render();
    const empty = styleOf(host('register-consent-box'));
    expect(empty).toMatchObject({
      width: t.layout.checkbox,
      height: t.layout.checkbox,
      borderRadius: t.radius.checkbox,
      borderColor: t.color.lineField,
    });
    expect(styleOf(textNode(propOf('register-consent', 'accessibilityLabel')))).toMatchObject(
      t.type.body,
    );
    await arm();
    expect(styleOf(host('register-consent-box')).borderColor).toBe(t.color.pine);
    expect(iconIn(host('register-consent-box'), 'checkmark').props.color).toBe(t.color.onPine);
  });

  it('sets the notification line in the small type and the muted ink, its bell one line of it tall', async () => {
    await render();
    expect(
      styleOf(textNode('Your iPhone may ask to allow notifications, so messages and calls reach you.')),
    ).toMatchObject({ ...t.type.compactBody, color: t.color.inkMuted });
    expect(iconIn(host('register-notifications-next'), 'notifications-outline').props).toMatchObject({
      size: t.type.compactBody.lineHeight,
      color: t.color.inkMuted,
    });
  });
});

describe('the largest text sizes', () => {
  it('caps the title as a display title, so it grows to a limit and wraps between words', async () => {
    await render();
    const title = tree.root
      .findAllByType(Text)
      .find(n => n.props.children === 'Set up your profile')!;
    expect(title.props.maxFontSizeMultiplier).toBe(1.3);
    expect(title.props.numberOfLines).toBeUndefined();
  });

  it('lets Privacy policy and Terms stack, each kept inside the screen', async () => {
    await render();
    const row = maybe('register-policies').find(n => n.props.style !== undefined)!;
    const style = StyleSheet.flatten(row.props.style) as { flexWrap?: string };
    expect(style.flexWrap).toBe('wrap');
    for (const id of ['register-privacy', 'register-terms']) {
      const holder = maybe(id)[0]!.parent!;
      expect(StyleSheet.flatten(holder.props.style)).toMatchObject({ maxWidth: '100%' });
    }
  });

  it('caps the button labels it draws itself', async () => {
    await render();
    for (const label of ['Add photo', 'How it works']) {
      const node = tree.root.findAllByType(Text).find(n => n.props.children === label)!;
      expect([label, node.props.maxFontSizeMultiplier]).toEqual([label, 1.6]);
    }
  });
});

describe('policies and Back', () => {
  it('opens the privacy policy and terms externally', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    await render();
    await press('register-privacy');
    expect(open).toHaveBeenCalledWith(PRIVACY_URL);
    await press('register-terms');
    expect(open).toHaveBeenCalledWith(TERMS_URL);
  });

  it('hardware back yields when idle, is swallowed while busy, and leaves with the screen', async () => {
    const handlers: Array<() => boolean> = [];
    const remove = jest.fn();
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      handlers.push(handler as () => boolean);
      return { remove };
    });
    reg.registerAccount.mockReturnValueOnce(new Promise(() => {}));
    await render();
    const back = handlers[handlers.length - 1]!;
    expect(back()).toBe(false);

    await arm();
    await press('create-identity');
    expect(stateOf('create-identity').busy).toBe(true);
    expect(back()).toBe(true);

    await ReactTestRenderer.act(async () => {
      tree.unmount();
    });
    expect(remove).toHaveBeenCalled();
  });

  it('a failure landing after the screen is gone is dropped, and hands nobody on', async () => {
    let reject!: (err: Error) => void;
    reg.registerAccount.mockReturnValueOnce(
      new Promise<never>((_resolve, r) => {
        reject = r;
      }),
    );
    await render();
    await arm();
    await press('create-identity');
    await ReactTestRenderer.act(async () => {
      tree.unmount();
    });
    await ReactTestRenderer.act(async () => {
      reject(new Error('offline'));
    });
    expect(onRegistered).not.toHaveBeenCalled();
  });
});

/**
 * A 3:1 edge on every consent box. Two of the three checkboxes live on
 * screens this suite does not mount, so this pin reads the SOURCE.
 */
describe('every consent box has a field edge (source pin)', () => {
  // The app's tsconfig types only jest (App.scrim.test.ts's precedent).
  const { readFileSync } = require('fs') as {
    readFileSync: (path: string, encoding: string) => string;
  };
  const source = (rel: string) => readFileSync(`${__dirname}/../${rel}`, 'utf8');

  it('the three consent boxes rest on the field edge and turn forest when ticked', () => {
    const boxes: Array<[string, string]> = [
      ['src/screens/RegisterScreen.tsx', 'agreed'],
      ['src/screens/AccountPhoneScreen.tsx', 'smsConsent'],
      ['src/screens/AccountUsernameScreen.tsx', 'consent'],
    ];
    for (const [file, checked] of boxes) {
      expect(source(file)).toContain(
        `borderColor: ${checked} ? t.color.pine : t.color.lineField,`,
      );
    }
  });
});
