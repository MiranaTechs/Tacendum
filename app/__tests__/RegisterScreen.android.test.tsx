/**
 * The set-up screen under the REAL Android Platform: the consent-grade
 * sentences an Android user actually sees, asserted exactly, the
 * notification line shown only where Android has a notification question
 * (13 and later), and the sweep that the surface never says "iPhone" at any
 * depth of interaction.
 */

jest.mock('react-native/Libraries/Utilities/Platform', () => ({
  __esModule: true,
  default: {
    OS: 'android',
    select: (spec: Record<string, unknown>) =>
      'android' in spec
        ? spec.android
        : 'native' in spec
          ? spec.native
          : spec.default,
    Version: 35,
    isTesting: true,
  },
}));

// A PHONE's screen, explicitly: the copy resolves its device noun via
// deviceNoun.ts (sw600dp over the SCREEN's smaller dimension on Android),
// and the preset's default Dimensions mock (750×1334) would classify as a
// tablet. This suite pins the android-PHONE sentences; tablet renderings are
// pinned per-idiom in device-noun.test.ts.
jest.mock('react-native/Libraries/Utilities/Dimensions', () => ({
  __esModule: true,
  default: {
    get: () => ({ width: 393, height: 852, scale: 3, fontScale: 1 }),
    set: jest.fn(),
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  },
}));

import React from 'react';
import { AppState } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as native from 'tacendum-call';
import { resetCallingForTests } from '../src/call';
import { RegisterScreen } from '../src/screens/RegisterScreen';

jest.mock('../src/registration', () => ({
  registerAccount: jest.fn(),
}));

const platform = (
  jest.requireMock('react-native/Libraries/Utilities/Platform') as {
    default: { Version: number };
  }
).default;

let tree: ReactTestRenderer.ReactTestRenderer;

async function render() {
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <RegisterScreen onBack={jest.fn()} onRegistered={jest.fn()} />,
    );
  });
}

const maybe = (id: string) => tree.root.findAllByProps({ testID: id });
const propOf = (id: string, prop: string) => {
  const node = maybe(id).find(n => n.props[prop] !== undefined);
  if (!node) throw new Error(`no node with testID ${id} carries ${prop}`);
  return node.props[prop];
};

async function press(id: string) {
  await ReactTestRenderer.act(async () => {
    propOf(id, 'onPress')();
  });
}

/** Every string currently on screen, whatever nests it. */
function visibleText(): string {
  return JSON.stringify(tree.toJSON());
}

beforeEach(() => {
  resetCallingForTests();
  platform.Version = 35;
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
  jest.clearAllMocks();
  platform.Version = 35;
});

describe('the set-up screen speaks Android', () => {
  it('names the phone in the card, the consent and the notification line', async () => {
    await render();
    const text = visibleText();
    expect(text).toContain('Your account lives on this phone');
    expect(propOf('register-consent', 'accessibilityLabel')).toBe(
      'I understand: if this phone is lost or erased, Tacendum can’t restore my chats or keys. I’d start fresh.',
    );
    expect(text).toContain(
      'Your phone may ask to allow notifications, so messages and calls reach you.',
    );
  });

  it('How it works explains in the platform’s words', async () => {
    await render();
    await press('register-explain');
    const text = visibleText();
    expect(text).toContain('If this phone is lost');
    expect(text).toContain(
      'Your private key is made on this phone and never leaves it. To connect, this phone signs a one-time number from our server with it, so there is no password to steal, guess or reset.',
    );
    expect(text).toContain(
      'Your public keys and a random number for this phone, which let people reach you, and this phone’s push tokens, so messages and calls can wake it.',
    );
    expect(text).toContain(
      'Like any online service, it also sees the internet address you connect from.',
    );
    expect(text).toContain(
      'A lost phone is final for the key and the chats on it. Any way to get a private key back would also work for whoever asked convincingly enough, so there is none. If you linked another device or can recover your account, your account carries on, but the chats on this phone don’t come back.',
    );
  });

  it('says nothing about a notification question below Android 13, where there is none', async () => {
    platform.Version = 32;
    await render();
    expect(maybe('register-notifications-next')).toHaveLength(0);
    expect(visibleText()).not.toContain('ask to allow notifications');
  });

  it('at every depth reached above, the surface never says iPhone', async () => {
    await render();
    expect(visibleText()).not.toContain('iPhone');
    await press('register-explain');
    await press('register-consent');
    expect(visibleText()).not.toContain('iPhone');
  });
});

describe('the notification question pauses the app, and that is not leaving it', () => {
  it('a background while the question is up does not end the press: the answer still creates the account', async () => {
    const reg = jest.requireMock('../src/registration') as { registerAccount: jest.Mock };
    reg.registerAccount.mockReturnValueOnce(new Promise(() => {}));
    const handlers: Array<(next: string) => void> = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((
      _type: string,
      handler: (next: string) => void,
    ) => {
      handlers.push(handler);
      return { remove: jest.fn() };
    }) as unknown as typeof AppState.addEventListener);
    let answer!: (value: string) => void;
    (native.requestNotificationPermission as jest.Mock).mockReturnValueOnce(
      new Promise<string>(resolve => {
        answer = resolve;
      }),
    );
    await render();
    await press('register-consent');
    await press('create-identity');
    // Android's permission dialog pauses the activity, which React Native
    // reports as background, then resumes it once answered.
    const stateBefore = AppState.currentState;
    await ReactTestRenderer.act(async () => {
      AppState.currentState = 'background';
      for (const handler of handlers) handler('background');
    });
    await ReactTestRenderer.act(async () => {
      answer('granted');
      AppState.currentState = 'active';
      for (const handler of handlers) handler('active');
    });
    expect(reg.registerAccount).toHaveBeenCalledTimes(1);
    const [{ stillWanted }] = reg.registerAccount.mock.calls[0];
    expect(await stillWanted()).toBe(true);
    AppState.currentState = stateBefore;
    jest.restoreAllMocks();
  });
});

describe('a lost answer on Android', () => {
  it('the dialog pausing the app, with its answer lost, does not ask a second time', async () => {
    const handlers: Array<(next: string) => void> = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((
      _type: string,
      handler: (next: string) => void,
    ) => {
      handlers.push(handler);
      return { remove: jest.fn() };
    }) as unknown as typeof AppState.addEventListener);
    (native.requestNotificationPermission as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
    await render();
    await press('register-consent');
    await press('create-identity');
    await ReactTestRenderer.act(async () => {
      for (const handler of handlers) handler('background');
    });
    await ReactTestRenderer.act(async () => {
      for (const handler of handlers) handler('active');
    });
    await press('create-identity');
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1);
    jest.restoreAllMocks();
  });
});
