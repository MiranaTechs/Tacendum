/**
 * The first run through the real App: Welcome, the doors into set-up, and
 * the notification question's place in a launch.
 *
 * The `../src/ws` mock is App.updategate.race's: the WS client is the one
 * seam that says whether a workspace really opened.
 */

jest.mock('../src/ws', () => {
  const calls = {
    start: jest.fn(),
    stop: jest.fn(),
    send: jest.fn((_frame: unknown) => true),
  };
  class WsClient {
    onFrame(_cb: (f: unknown) => void) {}
    onState(_cb: (s: string) => void) {}
    start(token: string) {
      calls.start(token);
    }
    stop() {
      calls.stop();
    }
    suspend() {
      calls.stop();
    }
    resume() {}
    send(frame: unknown) {
      return calls.send(frame) as boolean;
    }
    get isOpen() {
      return false;
    }
  }
  return { WsClient, __ws: { calls } };
});

import React from 'react';
import { AppState } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as native from 'tacendum-call';
import App from '../App';
import { recoveryIntent, setRecoveryIntent } from '../src/accounts';
import * as calling from '../src/call';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import * as naming from '../src/naming';
import * as registration from '../src/registration';
import * as registerModule from '../src/screens/RegisterScreen';
import { session } from '../src/session';
import { updateGate } from '../src/updateGate';

const USER_ID = '01KYDBSSDJSPC9J0E5N2AWMJ5Y';

interface FakeDb {
  name: string;
  execute: jest.Mock;
  close: jest.Mock;
}
const sqlite = (
  jest.requireMock('@op-engineering/op-sqlite') as {
    __sqlite: {
      opened: string[];
      instances: Map<string, FakeDb>;
      reset: () => void;
    };
  }
).__sqlite;
const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
  hasIdentity: jest.Mock;
  identityPublicKey: jest.Mock;
  generateAndStoreKeys: jest.Mock;
};
const ws = (
  jest.requireMock('../src/ws') as { __ws: { calls: { start: jest.Mock } } }
).__ws;

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
const realFetch = globalThis.fetch;

const SCHEMA_ANSWERS = (s: string) => {
  if (s.includes('PRAGMA table_info(attachments')) {
    return { rows: [{ name: 'direction' }] };
  }
  if (s.includes('PRAGMA table_info(reactions')) {
    return { rows: [{ name: 'targetDirection' }, { name: 'reactorId' }] };
  }
  if (s.includes('PRAGMA table_info(pending_revisions')) {
    return { rows: [{ name: 'writerId' }] };
  }
  return null;
};

/** A real workspace holding a finished, named account. */
function seedWorkspaceWithProfile(name: string): void {
  sqlite.instances.set(name, {
    name,
    execute: jest.fn(async (sql: string) => {
      const s = String(sql);
      if (s.includes('FROM profile')) {
        return {
          rows: [
            { key: 'userId', value: USER_ID },
            { key: 'registrationId', value: '7' },
            { key: 'displayName', value: 'Me' },
            { key: 'about', value: '' },
            { key: 'avatarB64', value: '' },
            { key: 'profileVersion', value: '3' },
          ],
        };
      }
      return SCHEMA_ANSWERS(s) ?? { rows: [] };
    }),
    close: jest.fn(),
  });
}

/** A workspace with NO profile: the launch lands on Welcome. */
function seedEmptyWorkspace(name: string): void {
  sqlite.instances.set(name, {
    name,
    execute: jest.fn(async (sql: string) => SCHEMA_ANSWERS(String(sql)) ?? { rows: [] }),
    close: jest.fn(),
  });
}

/**
 * A workspace with no account yet whose `profile` table keeps what is
 * written to it, so the account registration stores is the one the rest of
 * the app reads back.
 */
function seedWorkspaceThatKeepsTheProfile(name: string): Map<string, string> {
  const kv = new Map<string, string>();
  sqlite.instances.set(name, {
    name,
    execute: jest.fn(async (sql: string, params?: unknown[]) => {
      const s = String(sql);
      const p = (params ?? []) as string[];
      if (s.includes('INSERT OR REPLACE INTO profile')) {
        kv.set(p[0]!, p[1]!);
        return { rows: [] };
      }
      if (s.includes('SELECT key, value FROM profile')) {
        return { rows: [...kv].map(([key, value]) => ({ key, value })) };
      }
      if (s.includes('SELECT value FROM profile WHERE key = ?')) {
        const value = kv.get(p[0]!);
        return { rows: value === undefined ? [] : [{ value }] };
      }
      return SCHEMA_ANSWERS(s) ?? { rows: [] };
    }),
    close: jest.fn(),
  });
  return kv;
}

/** Every request the fake server answered, in order. */
let requests: Array<{ method: string; path: string; bearer: string | null }> = [];

/**
 * A server that lets this build in and creates any account it is asked to:
 * the policy, the sign-in challenge, the sign-in, the key upload and the
 * push registration, each recorded with the bearer it carried.
 */
function answerAsTheServer(
  /** What the policy route answers: the floor it states, a held answer, or
   * no answer at all (the request fails as it does offline). */
  policy: () => number | Promise<number> | 'offline' = () => 0,
): void {
  globalThis.fetch = (async (url: string, init?: { method?: string; headers?: Record<string, string> }) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '').split('?')[0]!;
    const auth = init?.headers?.authorization ?? null;
    requests.push({
      method: init?.method ?? 'GET',
      path,
      bearer: auth ? auth.replace(/^Bearer /, '') : null,
    });
    let floor = 0;
    if (path === '/v1/client-policy') {
      const answer = policy();
      if (answer === 'offline') throw new TypeError('Network request failed');
      floor = await answer;
    }
    const body: unknown =
      path === '/v1/client-policy'
        ? { ios: { minBuild: floor }, android: { minBuild: floor } }
        : path === '/v1/auth/challenge'
          ? { challenge: 'Y2hhbGxlbmdl' }
          : path === '/v1/auth'
            ? { userId: USER_ID, authToken: 'bearer-for-the-new-account' }
            : {};
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  }) as unknown as typeof fetch;
}

/** A policy answer this build can meet (`minBuild` 0) or cannot (999). */
function answerPolicy(minBuild: number): void {
  globalThis.fetch = (async (url: string) => {
    if (String(url).includes('/v1/client-policy')) {
      const body = { ios: { minBuild }, android: { minBuild } };
      return {
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      };
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  }) as unknown as typeof fetch;
}

async function renderApp(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  mounted.push(tree);
  return tree;
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

async function press(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    tree.root
      .findAllByProps({ testID })
      .find(n => typeof n.props.onPress === 'function')!
      .props.onPress();
    await flushMicrotasks();
  });
}

const route = () =>
  (globalThis as Record<string, unknown>).TacendumDevRoute as string;
const APP_STATE_BEFORE = AppState.currentState;

beforeEach(async () => {
  messaging.stop();
  resetCallingForTests();
  updateGate.resetForTests();
  await db.close();
  db.setWorkspace('real');
  session.setMode('real');
  crypto.__keychain.clear();
  sqlite.reset();
  jest.clearAllMocks();
  answerPolicy(0);
  // The person is pressing, so the app is in front.
  AppState.currentState = 'active';
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((() => ({ remove: jest.fn() })) as unknown as typeof AppState.addEventListener);
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    while (mounted.length) mounted.pop()!.unmount();
  });
  jest.restoreAllMocks();
  setRecoveryIntent(false);
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
  AppState.currentState = APP_STATE_BEFORE;
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

describe('Welcome', () => {
  it('a fresh install reaches Welcome without the system asking anything', async () => {
    crypto.hasIdentity.mockResolvedValue(false);
    seedEmptyWorkspace('tacendum.sqlite');
    await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    expect(route()).toBe('landing');
    // Call readiness is armed all the same.
    expect(native.registerForVoipPush).toHaveBeenCalled();
    expect(native.flushPendingEvents).toHaveBeenCalled();
    expect(native.requestNotificationPermission).not.toHaveBeenCalled();
  });

  it('a launch with an account still asks at start-up', async () => {
    crypto.hasIdentity.mockResolvedValue(true);
    crypto.identityPublicKey.mockResolvedValue('BQ0IDENTITYKEYBASE64');
    crypto.__keychain.set('authToken', 'token-for-this-test');
    seedWorkspaceWithProfile('tacendum.sqlite');
    await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    expect(route()).toBe('chats');
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1);
  });
});

describe('every path into set-up passes the update check', () => {
  /** A fresh install on Welcome, then the recovery door. */
  async function onRecovery(): Promise<ReactTestRenderer.ReactTestRenderer> {
    seedEmptyWorkspace('tacendum.sqlite');
    const tree = await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    expect(route()).toBe('landing');
    await press(tree, 'landing-recover');
    expect(route()).toBe('recover');
    return tree;
  }

  it('recovery with a blocking policy reaches the wall and never the set-up screen', async () => {
    const setUp = jest.spyOn(registerModule, 'RegisterScreen');
    const tree = await onRecovery();
    answerPolicy(999);
    await press(tree, 'recovery-create-identity');
    await ReactTestRenderer.act(flushMicrotasks);
    expect(route()).toBe('updateRequired');
    expect(setUp).not.toHaveBeenCalled();
    // The wall is no recovery: a later registration must not be sent back
    // to the recovery screen it never reached.
    expect(recoveryIntent()).toBe(false);
  });

  it('recovery with an allowing policy opens set-up for the recovery', async () => {
    const setUp = jest.spyOn(registerModule, 'RegisterScreen');
    const tree = await onRecovery();
    await press(tree, 'recovery-create-identity');
    await ReactTestRenderer.act(flushMicrotasks);
    expect(route()).toBe('register');
    expect(setUp).toHaveBeenCalled();
    expect(recoveryIntent()).toBe(true);
  });

  it('recovery’s set-up button says it is checking while the check runs, takes no second press, then opens set-up', async () => {
    const tree = await onRecovery();
    // Hold the policy answer so the check is still in flight.
    let answer!: () => void;
    const held = new Promise<void>(resolve => {
      answer = resolve;
    });
    let policyCalls = 0;
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes('/v1/client-policy')) {
        policyCalls += 1;
        await held;
        const body = { ios: { minBuild: 0 }, android: { minBuild: 0 } };
        return {
          ok: true,
          status: 200,
          json: async () => body,
          text: async () => JSON.stringify(body),
        };
      }
      return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
    }) as unknown as typeof fetch;

    // The pressable itself, as a screen reader meets it.
    const button = () =>
      tree.root
        .findAllByProps({ testID: 'recovery-create-identity' })
        .find(
          n =>
            n.props.accessibilityRole === 'button' &&
            typeof n.props.onPress === 'function',
        )!;
    expect(button().props.accessibilityState).toEqual({ disabled: false, busy: false });

    await press(tree, 'recovery-create-identity');
    expect(route()).toBe('recover');
    expect(button().props.accessibilityState).toEqual({ disabled: true, busy: true });
    expect(button().props.accessibilityLabel).toBe('Checking…');
    expect(button().props.disabled).toBe(true);
    expect(policyCalls).toBe(1);

    await ReactTestRenderer.act(async () => {
      answer();
      await flushMicrotasks();
    });
    await ReactTestRenderer.act(flushMicrotasks);
    expect(route()).toBe('register');
    expect(policyCalls).toBe(1);
  });

  it('recovery with no policy to be had opens set-up, as Get started does', async () => {
    const tree = await onRecovery();
    globalThis.fetch = (async () => {
      throw new TypeError('Network request failed');
    }) as unknown as typeof fetch;
    await press(tree, 'recovery-create-identity');
    await ReactTestRenderer.act(flushMicrotasks);
    expect(route()).toBe('register');
  });

  it('Get started with a blocking policy reaches the wall and never the set-up screen', async () => {
    const setUp = jest.spyOn(registerModule, 'RegisterScreen');
    seedEmptyWorkspace('tacendum.sqlite');
    const tree = await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    answerPolicy(999);
    await press(tree, 'landing-get-started');
    await ReactTestRenderer.act(flushMicrotasks);
    expect(route()).toBe('updateRequired');
    expect(setUp).not.toHaveBeenCalled();
    expect(recoveryIntent()).toBe(false);
  });
});

describe('the create press from each door', () => {
  const CREATED: db.ProfileRow = {
    userId: USER_ID,
    registrationId: 7,
    displayName: '',
    about: '',
    avatarB64: '',
    profileVersion: 0,
  };

  /** Tick the consent box and press Create account on the set-up screen. */
  async function createAccount(tree: ReactTestRenderer.ReactTestRenderer) {
    expect(route()).toBe('register');
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await ReactTestRenderer.act(flushMicrotasks);
  }

  it('Get started: the question comes with the press, then the account, then Chats', async () => {
    const create = jest
      .spyOn(registration, 'registerAccount')
      .mockResolvedValue({ profile: CREATED, created: true });
    seedEmptyWorkspace('tacendum.sqlite');
    const tree = await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    expect(native.requestNotificationPermission).not.toHaveBeenCalled();
    await press(tree, 'landing-get-started');
    await ReactTestRenderer.act(flushMicrotasks);
    await createAccount(tree);

    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      consented: true,
      stillWanted: expect.any(Function),
    });
    expect(
      (native.requestNotificationPermission as jest.Mock).mock.invocationCallOrder[0],
    ).toBeLessThan(create.mock.invocationCallOrder[0]!);
    expect(route()).toBe('chats');
  });

  it('a second press while the new account is being taken in starts nothing', async () => {
    const create = jest
      .spyOn(registration, 'registerAccount')
      .mockResolvedValue({ profile: CREATED, created: true });
    let started!: () => void;
    const start = jest.spyOn(messaging, 'start').mockReturnValue(
      new Promise<void>(resolve => {
        started = resolve;
      }),
    );
    seedEmptyWorkspace('tacendum.sqlite');
    const tree = await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    await press(tree, 'landing-get-started');
    await ReactTestRenderer.act(flushMicrotasks);
    await createAccount(tree);
    expect(start).toHaveBeenCalledTimes(1);
    expect(route()).toBe('register');

    // The screen is still up while messaging starts; it stays frozen.
    await press(tree, 'create-identity');
    await press(tree, 'register-consent');
    expect(create).toHaveBeenCalledTimes(1);
    const consent = tree.root
      .findAllByProps({ testID: 'register-consent' })
      .find(n => n.props.accessibilityState !== undefined)!;
    expect(consent.props.accessibilityState).toEqual({ checked: true, disabled: true });

    await ReactTestRenderer.act(async () => {
      started();
      await flushMicrotasks();
    });
    expect(route()).toBe('chats');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('recovery: creates the account and returns to the recovery screen, as before', async () => {
    const create = jest
      .spyOn(registration, 'registerAccount')
      .mockResolvedValue({ profile: CREATED, created: true });
    seedEmptyWorkspace('tacendum.sqlite');
    const tree = await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    await press(tree, 'landing-recover');
    await press(tree, 'recovery-create-identity');
    await ReactTestRenderer.act(flushMicrotasks);
    await createAccount(tree);

    expect(create).toHaveBeenCalledTimes(1);
    expect(native.requestNotificationPermission).toHaveBeenCalledTimes(1);
    expect(route()).toBe('recover');
  });
});

describe('a finished registration moves only the screen that asked', () => {
  const CREATED: db.ProfileRow = {
    userId: USER_ID,
    registrationId: 7,
    displayName: '',
    about: '',
    avatarB64: '',
    profileVersion: 0,
  };

  /** Welcome, Get started, tick, Create, with messaging's start held open. */
  async function createWithMessagingHeld(
    tree: () => Promise<ReactTestRenderer.ReactTestRenderer>,
  ): Promise<{ app: ReactTestRenderer.ReactTestRenderer; started: () => void }> {
    jest
      .spyOn(registration, 'registerAccount')
      .mockResolvedValue({ profile: CREATED, created: true });
    let started!: () => void;
    jest.spyOn(messaging, 'start').mockReturnValue(
      new Promise<void>(resolve => {
        started = resolve;
      }),
    );
    // No socket really opens here, so there is no metric queue to drain.
    jest.spyOn(calling, 'activateCallMetricDrainForWorkspace').mockResolvedValue(undefined);
    seedEmptyWorkspace('tacendum.sqlite');
    const app = await tree();
    await ReactTestRenderer.act(flushMicrotasks);
    await press(app, 'landing-get-started');
    await ReactTestRenderer.act(flushMicrotasks);
    await press(app, 'register-consent');
    await press(app, 'create-identity');
    await ReactTestRenderer.act(flushMicrotasks);
    expect(messaging.start).toHaveBeenCalledTimes(1);
    expect(route()).toBe('register');
    return { app, started };
  }

  const devNav = (r: { name: string }) =>
    ((globalThis as Record<string, unknown>).TacendumDevNav as (r: unknown) => void)(r);

  it('a completion that lands after the person left and came back to set-up leaves the new visit where it is', async () => {
    const { started } = await createWithMessagingHeld(renderApp);
    await ReactTestRenderer.act(async () => {
      devNav({ name: 'landing' });
      await flushMicrotasks();
    });
    await ReactTestRenderer.act(async () => {
      devNav({ name: 'register' });
      await flushMicrotasks();
    });
    await ReactTestRenderer.act(async () => {
      started();
      await flushMicrotasks();
    });
    expect(route()).toBe('register');
  });

  it('a completion that lands after a relock leaves the lock screen up', async () => {
    const handlers: Array<(next: string) => void> = [];
    (AppState.addEventListener as jest.Mock).mockImplementation(
      (_type: string, handler: (next: string) => void) => {
        handlers.push(handler);
        return { remove: jest.fn() };
      },
    );
    const { started } = await createWithMessagingHeld(renderApp);
    // App Lock turned on, with no grace: the next return relocks.
    crypto.__keychain.set('lock.enabled', '1');
    crypto.__keychain.set('lock.autolockSec', '0');
    await ReactTestRenderer.act(async () => {
      for (const handler of handlers) handler('background');
      await flushMicrotasks();
    });
    await ReactTestRenderer.act(async () => {
      for (const handler of handlers) handler('active');
      await flushMicrotasks();
    });
    await ReactTestRenderer.act(flushMicrotasks);
    expect(route()).toBe('locked');
    await ReactTestRenderer.act(async () => {
      started();
      await flushMicrotasks();
    });
    expect(route()).toBe('locked');
  });
});

describe('the update check is current when the account is created', () => {
  /** A fresh install on the set-up screen, the floor met on the way in. */
  async function onSetUp(policy: () => number | Promise<number> | 'offline') {
    seedWorkspaceThatKeepsTheProfile('tacendum.sqlite');
    requests = [];
    let current: () => number | Promise<number> | 'offline' = () => 0;
    answerAsTheServer(() => current());
    crypto.generateAndStoreKeys.mockResolvedValue({ identityKey: 'aWRlbnRpdHk=', registrationId: 7 });
    jest.spyOn(calling, 'activateCallMetricDrainForWorkspace').mockResolvedValue(undefined);
    const tree = await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    await press(tree, 'landing-get-started');
    await ReactTestRenderer.act(flushMicrotasks);
    expect(route()).toBe('register');
    current = policy;
    return tree;
  }

  async function create(tree: ReactTestRenderer.ReactTestRenderer) {
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await ReactTestRenderer.act(flushMicrotasks);
    await ReactTestRenderer.act(flushMicrotasks);
  }

  const signIns = () => requests.filter(r => r.path === '/v1/auth' || r.path === '/v1/auth/challenge');

  it('a floor raised while set-up was open creates nothing and shows the update screen', async () => {
    const tree = await onSetUp(() => 999);
    await create(tree);
    expect(route()).toBe('updateRequired');
    expect(crypto.generateAndStoreKeys).not.toHaveBeenCalled();
    expect(signIns()).toEqual([]);
  });

  it('asks again at the press, and no key is made until the answer is in', async () => {
    let answer!: (floor: number) => void;
    const held = new Promise<number>(resolve => {
      answer = resolve;
    });
    const tree = await onSetUp(() => held);
    await create(tree);
    expect(requests.filter(r => r.path === '/v1/client-policy')).toHaveLength(2);
    expect(crypto.generateAndStoreKeys).not.toHaveBeenCalled();
    await ReactTestRenderer.act(async () => {
      answer(0);
      await flushMicrotasks();
    });
    await ReactTestRenderer.act(flushMicrotasks);
    expect(crypto.generateAndStoreKeys).toHaveBeenCalledTimes(1);
    expect(route()).toBe('chats');
  });

  it('offline at the press, a stored answer that blocks still blocks', async () => {
    const tree = await onSetUp(() => 'offline');
    crypto.__keychain.set(
      'updateGate.policy',
      JSON.stringify({ ios: { minBuild: 999 }, android: { minBuild: 999 } }),
    );
    await create(tree);
    expect(route()).toBe('updateRequired');
    expect(crypto.generateAndStoreKeys).not.toHaveBeenCalled();
    expect(signIns()).toEqual([]);
  });

  it('offline at the press, the stored answer from the way in lets the account be made', async () => {
    const tree = await onSetUp(() => 'offline');
    await create(tree);
    expect(crypto.generateAndStoreKeys).toHaveBeenCalledTimes(1);
    expect(route()).toBe('chats');
  });
});

describe('an entry check answers only the visit that asked', () => {
  /** Hold the policy answer on the way in. */
  function holdThePolicy(): () => void {
    let answer!: () => void;
    const held = new Promise<void>(resolve => {
      answer = resolve;
    });
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes('/v1/client-policy')) await held;
      const body = { ios: { minBuild: 0 }, android: { minBuild: 0 } };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    }) as unknown as typeof fetch;
    return answer;
  }

  it('Welcome left and come back to while the check runs stays Welcome when the old answer lands', async () => {
    seedEmptyWorkspace('tacendum.sqlite');
    const tree = await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    const answer = holdThePolicy();
    await press(tree, 'landing-get-started');
    await press(tree, 'landing-recover');
    expect(route()).toBe('recover');
    await press(tree, 'recovery-back');
    expect(route()).toBe('landing');
    await ReactTestRenderer.act(async () => {
      answer();
      await flushMicrotasks();
    });
    expect(route()).toBe('landing');
  });

  it('recovery left and come back to while the check runs stays on recovery, with no set-up intent', async () => {
    seedEmptyWorkspace('tacendum.sqlite');
    const tree = await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    await press(tree, 'landing-recover');
    const answer = holdThePolicy();
    await press(tree, 'recovery-create-identity');
    await press(tree, 'recovery-back');
    expect(route()).toBe('landing');
    await press(tree, 'landing-recover');
    expect(route()).toBe('recover');
    await ReactTestRenderer.act(async () => {
      answer();
      await flushMicrotasks();
    });
    expect(route()).toBe('recover');
    expect(recoveryIntent()).toBe(false);
  });

  it('leaving recovery ends its intent, so the next ordinary set-up lands on Chats', async () => {
    jest.spyOn(registration, 'registerAccount').mockResolvedValue({
      profile: {
        userId: USER_ID,
        registrationId: 7,
        displayName: '',
        about: '',
        avatarB64: '',
        profileVersion: 0,
      },
      created: true,
    });
    seedEmptyWorkspace('tacendum.sqlite');
    const tree = await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    await press(tree, 'landing-recover');
    await press(tree, 'recovery-create-identity');
    await ReactTestRenderer.act(flushMicrotasks);
    expect(route()).toBe('register');
    expect(recoveryIntent()).toBe(true);
    // Back out of the recovery's set-up, and out of recovery itself.
    await ReactTestRenderer.act(async () => {
      tree.root
        .findAll(n => n.props.accessibilityLabel === 'Back' && typeof n.props.onPress === 'function')[0]!
        .props.onPress();
      await flushMicrotasks();
    });
    expect(route()).toBe('landing');
    await press(tree, 'landing-get-started');
    await ReactTestRenderer.act(flushMicrotasks);
    expect(recoveryIntent()).toBe(false);
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await ReactTestRenderer.act(flushMicrotasks);
    expect(route()).toBe('chats');
  });

  it('Back from recovery itself ends its intent', async () => {
    seedEmptyWorkspace('tacendum.sqlite');
    const tree = await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    setRecoveryIntent(true);
    await press(tree, 'landing-recover');
    await press(tree, 'recovery-back');
    expect(recoveryIntent()).toBe(false);
  });
});

describe('calls are ready as soon as the account exists', () => {
  it('uploads the push tokens with the new bearer and learns its own ID before the socket opens, while the name is still being saved', async () => {
    // The tokens are already on the device: the mock's registry answers
    // with both at once. The name and photo save never finishes.
    seedWorkspaceThatKeepsTheProfile('tacendum.sqlite');
    requests = [];
    answerAsTheServer();
    crypto.generateAndStoreKeys.mockResolvedValue({
      identityKey: 'aWRlbnRpdHk=',
      registrationId: 7,
    });
    const save = jest
      .spyOn(naming, 'saveSetUpProfile')
      .mockReturnValue(new Promise(() => {}));
    const events: string[] = [];
    const realRefresh = calling.refreshSelfAccountId;
    jest.spyOn(calling, 'refreshSelfAccountId').mockImplementation(async () => {
      const id = await realRefresh();
      events.push(`own ID ${id}`);
      return id;
    });
    ws.calls.start.mockImplementation(() => events.push('socket'));
    const adopt = jest.spyOn(calling, 'adoptPushRegistration');

    const tree = await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    await press(tree, 'landing-get-started');
    await ReactTestRenderer.act(flushMicrotasks);
    expect(route()).toBe('register');
    adopt.mockClear();
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await ReactTestRenderer.act(flushMicrotasks);
    await ReactTestRenderer.act(flushMicrotasks);

    expect(save).toHaveBeenCalledTimes(1);
    // The upload, authenticated with the bearer registration just stored.
    expect(requests.filter(r => r.path === '/v1/push-token')).toEqual([
      { method: 'PUT', path: '/v1/push-token', bearer: 'bearer-for-the-new-account' },
    ]);
    // Its own ID first, then the socket that takes messages.
    expect(events).toEqual([`own ID ${USER_ID}`, 'socket']);
    // One adoption, for this account.
    expect(adopt.mock.calls).toEqual([[{ real: true }]]);
    // Chats waits for the name and photo step; calls do not.
    expect(route()).toBe('register');
    ws.calls.start.mockReset();
  });
});

describe('a name and photo that were not saved are said before Chats opens', () => {
  it('the set-up screen says so; Not now opens Chats with nothing stored and the reminder still owed', async () => {
    const kv = seedWorkspaceThatKeepsTheProfile('tacendum.sqlite');
    requests = [];
    answerAsTheServer();
    crypto.generateAndStoreKeys.mockResolvedValue({ identityKey: 'aWRlbnRpdHk=', registrationId: 7 });
    jest.spyOn(calling, 'activateCallMetricDrainForWorkspace').mockResolvedValue(undefined);
    // The disk refuses the set-up profile's transaction.
    const file = sqlite.instances.get('tacendum.sqlite')!;
    const run = file.execute.getMockImplementation()!;
    file.execute.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (String(sql) === 'BEGIN IMMEDIATE') throw new Error('disk full');
      return run(sql, params);
    });
    const tree = await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    await press(tree, 'landing-get-started');
    await ReactTestRenderer.act(flushMicrotasks);
    await ReactTestRenderer.act(async () => {
      tree.root
        .findAllByProps({ testID: 'register-name' })
        .find(n => typeof n.props.onChangeText === 'function')!
        .props.onChangeText('Ada');
    });
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await ReactTestRenderer.act(flushMicrotasks);

    expect(route()).toBe('register');
    expect(tree.root.findAllByProps({ testID: 'register-profile-error' }).length).toBeGreaterThan(0);
    // The account is there, and ready for calls.
    expect(kv.get('userId')).toBe(USER_ID);
    expect(requests.some(r => r.path === '/v1/push-token')).toBe(true);

    await press(tree, 'register-profile-skip');
    await ReactTestRenderer.act(flushMicrotasks);
    expect(route()).toBe('chats');
    expect(kv.get('displayName')).toBe('');
    expect(kv.has('namingSettled')).toBe(false);
  });
});

describe('the naming step is not part of the path', () => {
  it('an account created with no name lands straight on the list, the empty name recorded as Not now', async () => {
    jest.spyOn(registration, 'registerAccount').mockResolvedValue({
      profile: {
        userId: USER_ID,
        registrationId: 7,
        displayName: '',
        about: '',
        avatarB64: '',
        profileVersion: 0,
      },
      created: true,
    });
    seedEmptyWorkspace('tacendum.sqlite');
    const tree = await renderApp();
    await ReactTestRenderer.act(flushMicrotasks);
    await press(tree, 'landing-get-started');
    await ReactTestRenderer.act(flushMicrotasks);
    await press(tree, 'register-consent');
    await press(tree, 'create-identity');
    await ReactTestRenderer.act(flushMicrotasks);

    expect(route()).toBe('chats');
    // No question in the list's slot, and the tab bar under it.
    expect(tree.root.findAllByProps({ testID: 'naming-input' })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: 'naming-skip' })).toHaveLength(0);
    const writes = sqlite.instances
      .get('tacendum.sqlite')!
      .execute.mock.calls.filter(c => String(c[0]).includes('INSERT OR REPLACE INTO profile'))
      .map(c => (c[1] as string[])[0]);
    expect(writes).toContain('namingSettled');
  });
});
