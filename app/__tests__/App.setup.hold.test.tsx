/**
 * Set-up cannot be left while it is making an account.
 *
 * From the press on Create account until that attempt ends, the screen
 * freezes its form and takes its own chevron away. The edge swipe and
 * Android's Back do nothing either: the swipe does not start, a release that
 * reaches the router settles back, and Android's press is taken without
 * moving the route, so the account is never made behind Welcome. Once the
 * attempt ends without an account, and on any later visit, they leave for
 * Welcome as before.
 *
 * The real App and the real registration module, on a fresh install, against
 * a scripted server; the read of whether this device already has an identity
 * is held. Run as Android, so the app's own Back handler is live too.
 * Harnesses: App.firstrun.test.tsx and App.deletion.hold.test.tsx.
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
    get constants() {
      return {
        isTesting: true,
        isDisableAnimations: true,
        reactNativeVersion: { major: 0, minor: 86, patch: 0 },
      };
    },
    Version: 35,
    isTesting: true,
    isDisableAnimations: true,
    isTV: false,
    isVision: false,
  },
}));

jest.mock('../src/ws', () => {
  class WsClient {
    onFrame(_cb: (f: unknown) => void) {}
    onState(_cb: (s: string) => void) {}
    start(_token: string) {}
    stop() {}
    suspend() {}
    resume() {}
    send(_frame: unknown) {
      return true;
    }
    get isOpen() {
      return false;
    }
  }
  return { WsClient };
});

import React from 'react';
import { AppState, BackHandler } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';
import * as calling from '../src/call';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { session } from '../src/session';
import { updateGate } from '../src/updateGate';

interface FakeDb {
  name: string;
  execute: jest.Mock;
  close: jest.Mock;
}
const sqlite = (
  jest.requireMock('@op-engineering/op-sqlite') as {
    __sqlite: { instances: Map<string, FakeDb>; reset: () => void };
  }
).__sqlite;
const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
  hasIdentity: jest.Mock;
  identityPublicKey: jest.Mock;
  generateAndStoreKeys: jest.Mock;
};

const USER_ID = '01SYNTHET1CACC0VNT0000000A';

/** A workspace with no account yet whose `profile` table keeps what is
 * written to it, so the account registration stores is the one read back. */
function seedWorkspaceThatKeepsTheProfile(): void {
  const kv = new Map<string, string>();
  sqlite.instances.set('tacendum.sqlite', {
    name: 'tacendum.sqlite',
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
      if (s.includes('PRAGMA table_info(attachments')) {
        return { rows: [{ name: 'direction' }] };
      }
      if (s.includes('PRAGMA table_info(reactions')) {
        return { rows: [{ name: 'targetDirection' }, { name: 'reactorId' }] };
      }
      if (s.includes('PRAGMA table_info(pending_revisions')) {
        return { rows: [{ name: 'writerId' }] };
      }
      return { rows: [] };
    }),
    close: jest.fn(),
  });
}

/** Every request the scripted server answered, by path. */
let requests: string[] = [];
/** Whether the sign-in challenge fails, as it does offline. */
let challengeFails = false;

/** A server that lets this build in and creates any account it is asked to. */
function answerAsTheServer(): void {
  globalThis.fetch = (async (url: string) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '').split('?')[0]!;
    requests.push(path);
    if (path === '/v1/auth/challenge' && challengeFails) {
      throw new TypeError('Network request failed');
    }
    const body: unknown =
      path === '/v1/client-policy'
        ? { ios: { minBuild: 0 }, android: { minBuild: 0 } }
        : path === '/v1/auth/challenge'
          ? { challenge: 'Y2hhbGxlbmdl' }
          : path === '/v1/auth'
            ? { userId: USER_ID, authToken: 'bearer-for-the-new-account' }
            : {};
    return {
      ok: true,
      status: 200,
      headers: { get: (): string | null => null },
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  }) as unknown as typeof fetch;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
async function renderApp(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  await ReactTestRenderer.act(flush);
  mounted.push(tree);
  return tree;
}

function currentRoute(): string {
  return (globalThis as Record<string, unknown>).TacendumDevRoute as string;
}

async function press(tree: ReactTestRenderer.ReactTestRenderer, testID: string): Promise<void> {
  const node = tree.root.findAll(
    n => n.props.testID === testID && typeof n.props.onPress === 'function',
  )[0];
  if (!node) throw new Error(`nothing to press: ${testID}`);
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
    await flush();
  });
}

const backHandlers: Array<() => boolean> = [];
/** Android's Back, as React Native dispatches it: newest subscriber first,
 * until one consumes the press. */
async function androidBack(
  only: (handler: () => boolean) => boolean = () => true,
): Promise<boolean> {
  let consumed = false;
  await ReactTestRenderer.act(async () => {
    consumed = [...backHandlers].filter(only).reverse().some(handler => handler());
    await flush();
  });
  return consumed;
}

function routeTransition(
  tree: ReactTestRenderer.ReactTestRenderer,
): ReactTestRenderer.ReactTestInstance {
  return tree.root.find(
    node =>
      typeof node.type === 'function' &&
      (node.type as { name?: string }).name === 'RouteTransition',
  );
}

/** The edge swipe's release, as the route transition reports it. Answers
 * whether the swipe navigated. */
async function swipeRelease(tree: ReactTestRenderer.ReactTestRenderer): Promise<boolean> {
  let navigated = false;
  await ReactTestRenderer.act(async () => {
    navigated = routeTransition(tree).props.onGoBack();
    await flush();
  });
  return navigated;
}

let touchTime = 1000;
/**
 * A finger that lands at the left edge and moves right, handed to the route
 * transition the way the responder system hands a move: answers whether the
 * transition takes it as a back swipe.
 */
function swipeStarts(tree: ReactTestRenderer.ReactTestRenderer): boolean {
  const surface = routeTransition(tree).findAll(
    node =>
      typeof node.type === 'string' &&
      typeof node.props.onMoveShouldSetResponder === 'function',
  )[0]!;
  touchTime += 100;
  const touch = {
    touchActive: true,
    startPageX: 4,
    startPageY: 300,
    startTimeStamp: touchTime - 16,
    previousPageX: 4,
    previousPageY: 300,
    previousTimeStamp: touchTime - 16,
    currentPageX: 64,
    currentPageY: 302,
    currentTimeStamp: touchTime,
  };
  const touchHistory = {
    numberActiveTouches: 1,
    indexOfSingleActiveTouch: 0,
    mostRecentTimeStamp: touchTime,
    touchBank: [touch],
  };
  const event = { nativeEvent: { pageX: 64, pageY: 302, touches: [touch] }, touchHistory };
  surface.props.onStartShouldSetResponderCapture(event);
  surface.props.onMoveShouldSetResponderCapture(event);
  return surface.props.onMoveShouldSetResponder(event) as boolean;
}

/** Welcome, then Get started: the set-up screen of a fresh install. Answers
 * the Back handlers that were live before set-up opened, the router's. */
async function openSetUp(
  tree: ReactTestRenderer.ReactTestRenderer,
): Promise<ReadonlyArray<() => boolean>> {
  expect(currentRoute()).toBe('landing');
  const beforeSetUp = [...backHandlers];
  await press(tree, 'landing-get-started');
  expect(currentRoute()).toBe('register');
  return beforeSetUp;
}

/** Held steps a case left unanswered, answered after it: registrations run
 * one at a time, so one left held would hold the next case's too. */
let stillHeld: Array<() => void> = [];

/** Tick the consent box and press Create account, with the read of whether
 * this device already has an identity held. */
async function createWithIdentityReadHeld(
  tree: ReactTestRenderer.ReactTestRenderer,
): Promise<(present: boolean) => Promise<void>> {
  let answer!: (present: boolean) => void;
  crypto.hasIdentity.mockReturnValueOnce(
    new Promise<boolean>(resolve => (answer = resolve)),
  );
  stillHeld.push(() => answer(false));
  await press(tree, 'register-consent');
  await press(tree, 'create-identity');
  return async present => {
    await ReactTestRenderer.act(async () => {
      answer(present);
      await flush();
    });
    await ReactTestRenderer.act(flush);
  };
}

const realFetch = globalThis.fetch;

beforeEach(async () => {
  messaging.stop();
  resetCallingForTests();
  updateGate.resetForTests();
  await db.close();
  db.setWorkspace('real');
  session.setMode('real');
  crypto.__keychain.clear();
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.generateAndStoreKeys.mockClear().mockResolvedValue({
    identityKey: 'aWRlbnRpdHk=',
    registrationId: 7,
  });
  sqlite.reset();
  seedWorkspaceThatKeepsTheProfile();
  requests = [];
  challengeFails = false;
  answerAsTheServer();
  jest.spyOn(calling, 'activateCallMetricDrainForWorkspace').mockResolvedValue(undefined);
  backHandlers.length = 0;
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
    const fn = handler as () => boolean;
    backHandlers.push(fn);
    return {
      remove: () => {
        const index = backHandlers.indexOf(fn);
        if (index !== -1) backHandlers.splice(index, 1);
      },
    } as ReturnType<typeof BackHandler.addEventListener>;
  });
  AppState.currentState = 'active';
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((() => ({ remove: jest.fn() })) as unknown as typeof AppState.addEventListener);
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    while (mounted.length) mounted.pop()!.unmount();
  });
  for (const release of stillHeld) release();
  stillHeld = [];
  await flush();
  jest.restoreAllMocks();
  messaging.stop();
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

test('while set-up is making an account, the edge swipe and Android’s Back leave it where it is, and exactly one account is made', async () => {
  const tree = await renderApp();
  const router = await openSetUp(tree);
  const answer = await createWithIdentityReadHeld(tree);
  expect(crypto.hasIdentity).toHaveBeenCalled();

  // The swipe does not start, and a release that reaches the router settles
  // back.
  expect(swipeStarts(tree)).toBe(false);
  expect(await swipeRelease(tree)).toBe(false);
  expect(currentRoute()).toBe('register');
  // Android's Back is taken, by the screen and by the router alike.
  expect(await androidBack()).toBe(true);
  expect(currentRoute()).toBe('register');
  expect(await androidBack(handler => router.includes(handler))).toBe(true);
  expect(currentRoute()).toBe('register');

  await answer(false);
  expect(crypto.generateAndStoreKeys).toHaveBeenCalledTimes(1);
  expect(requests.filter(path => path === '/v1/auth')).toHaveLength(1);
  expect(currentRoute()).toBe('chats');

  // A later visit of set-up starts free: its swipe and Back leave as before.
  await ReactTestRenderer.act(async () => {
    (globalThis as unknown as { TacendumDevNav: (r: unknown) => void })
      .TacendumDevNav({ name: 'register' });
    await flush();
  });
  expect(currentRoute()).toBe('register');
  expect(swipeStarts(tree)).toBe(true);
  expect(await swipeRelease(tree)).toBe(true);
  expect(currentRoute()).toBe('landing');
});

test('once an attempt ends without an account, the edge swipe and Android’s Back leave set-up for Welcome as before', async () => {
  const tree = await renderApp();
  await openSetUp(tree);
  challengeFails = true;
  const answer = await createWithIdentityReadHeld(tree);
  await answer(false);
  expect(requests).toContain('/v1/auth/challenge');
  expect(requests).not.toContain('/v1/auth');
  expect(currentRoute()).toBe('register');
  expect(tree.root.findAll(n => n.props.testID === 'register-error').length).toBeGreaterThan(0);

  expect(swipeStarts(tree)).toBe(true);
  expect(await swipeRelease(tree)).toBe(true);
  expect(currentRoute()).toBe('landing');

  await openSetUp(tree);
  expect(await androidBack()).toBe(true);
  expect(currentRoute()).toBe('landing');
});
