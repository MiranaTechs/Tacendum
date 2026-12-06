/**
 * A confirmed account deletion finishes, whatever is on screen.
 *
 * From the moment the delete request goes out until it ends, no way off
 * Settings › Account does anything: not the header Back, the edge swipe,
 * Android's Back, the rows beside Delete account, nor the tabs. One cover over
 * the whole window says the deletion is running. A deletion that succeeds
 * ends on Welcome; one that ends without deleting gives the screen back; one
 * that a relock overtakes never paints over the lock screen.
 *
 * The real App and the real registration module, against a scripted `fetch`
 * whose answer to the delete request the test holds, on a phone-sized window
 * and a wide one. Run as Android, so the app's own Back handler is live too.
 * Harness: App.deletion.crew.test.tsx.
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
import { AppState, BackHandler, Dimensions } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import { messaging } from '../src/messaging';
import { resetAccountReauth, resumeReauth } from '../src/reauth';
import { session } from '../src/session';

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
  resetProtocolState: jest.Mock;
};

const USER_ID = '01SYNTHET1CACC0VNT0000000A';

/** A workspace holding a finished account: the real one by default, or the
 * decoy's file. */
function seedWorkspace(name = 'tacendum.sqlite'): FakeDb {
  const instance: FakeDb = {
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
  };
  sqlite.instances.set(name, instance);
  return instance;
}

/** `DELETE /v1/account`'s refusal for an account that still has machines
 * (handlers/account.ts `crewNotEmptyResult`). */
const CREW_NOT_EMPTY = {
  error: { code: 'crew_not_empty', detail: 'this account still has machines' },
};

type Answer = { status: number; body?: unknown };
let deleteAnswer: Answer;
/** Released by the test: the delete request's answer waits for it. */
let releaseDelete!: () => void;
let deleteHeld: Promise<void>;
const fetchMock = jest.fn(async (url: string, init?: { method?: string }) => {
  if (String(url).endsWith('/v1/account') && init?.method === 'DELETE') {
    await deleteHeld;
    const { status, body } = deleteAnswer;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (): string | null => null },
      json: async () => body,
    };
  }
  return {
    ok: true,
    status: 200,
    headers: { get: (): string | null => null },
    json: async () => ({}),
    text: async () => '',
  };
});
const deleteRequests = (): number =>
  fetchMock.mock.calls.filter(
    ([url, init]) => String(url).endsWith('/v1/account') && init?.method === 'DELETE',
  ).length;

const backHandlers: Array<() => boolean> = [];
/** Android's Back, as React Native dispatches it: newest subscriber first,
 * until one consumes the press. */
async function androidBack(): Promise<boolean> {
  let consumed = false;
  await ReactTestRenderer.act(async () => {
    consumed = [...backHandlers].reverse().some(handler => handler());
  });
  return consumed;
}

let appStateListeners: Array<(next: string) => void> = [];

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
/** Types a code on the lock screen's pad (or the delete's) and submits it. */
async function enterCode(tree: ReactTestRenderer.ReactTestRenderer, code: string): Promise<void> {
  for (const digit of code) await press(tree, `pin-key-${digit}`);
  await press(tree, 'pin-submit');
}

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
const has = (tree: ReactTestRenderer.ReactTestRenderer, testID: string): boolean =>
  tree.root.findAllByProps({ testID }).length > 0;

/** Presses the first control with this testID, as a finger (or a screen
 * reader) does. */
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

/** The edge swipe's release, as the route transition reports it. Answers
 * whether the swipe navigated. */
async function edgeSwipe(tree: ReactTestRenderer.ReactTestRenderer): Promise<boolean> {
  const transitions = tree.root.findAll(
    node =>
      typeof node.type === 'function' &&
      (node.type as { name?: string }).name === 'RouteTransition',
  );
  let navigated = false;
  await ReactTestRenderer.act(async () => {
    for (const transition of transitions) {
      if (transition.props.onGoBack()) navigated = true;
    }
  });
  return navigated;
}

function setWindow(width: number, height: number) {
  Dimensions.set({ window: { width, height, scale: 2, fontScale: 2 } });
}
const initialDimensions = {
  window: { ...Dimensions.get('window') },
  screen: { ...Dimensions.get('screen') },
};

/** Settings › Account › Delete account, confirmed (App Lock off). The delete
 * request goes out and waits for `releaseDelete`. */
async function startDeletion(tree: ReactTestRenderer.ReactTestRenderer): Promise<void> {
  await press(tree, 'tab-settings');
  await press(tree, 'settings-category-account');
  await press(tree, 'profile-sign-out');
  await press(tree, 'profile-sign-out-confirm');
  expect(deleteRequests()).toBe(1);
}

/** The Account section, still on glass with its open delete question. */
function accountStillShown(tree: ReactTestRenderer.ReactTestRenderer): boolean {
  return currentRoute() === 'settings' && has(tree, 'profile-sign-out-confirm');
}

async function answerDelete(answer: Answer): Promise<void> {
  deleteAnswer = answer;
  await ReactTestRenderer.act(async () => {
    releaseDelete();
    await flush();
  });
  await ReactTestRenderer.act(flush);
}

const realFetch = globalThis.fetch;
let workspace: FakeDb;

beforeEach(async () => {
  resetAccountReauth();
  resumeReauth();
  messaging.stop();
  resetCallingForTests();
  await db.close();
  db.setWorkspace('real');
  session.setMode('real');
  crypto.__keychain.clear();
  crypto.__keychain.set('authToken', 'token-for-this-test');
  crypto.hasIdentity.mockResolvedValue(true);
  crypto.identityPublicKey.mockResolvedValue('BQ0IDENTITYKEYBASE64');
  crypto.resetProtocolState.mockClear();
  sqlite.reset();
  workspace = seedWorkspace();
  deleteAnswer = { status: 204 };
  deleteHeld = new Promise<void>(resolve => (releaseDelete = resolve));
  fetchMock.mockClear();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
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
  appStateListeners = [];
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation(((_type: string, fn: (next: string) => void) => {
      appStateListeners.push(fn);
      return { remove: jest.fn() };
    }) as unknown as typeof AppState.addEventListener);
});

afterEach(async () => {
  releaseDelete();
  await ReactTestRenderer.act(async () => {
    while (mounted.length) mounted.pop()!.unmount();
  });
  jest.restoreAllMocks();
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
  Dimensions.set(initialDimensions);
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

const wiped = (): boolean =>
  crypto.resetProtocolState.mock.calls.length > 0 ||
  workspace.execute.mock.calls.some(([sql]) => /DELETE FROM profile\b/.test(String(sql)));

test('on a phone, Back of every kind and the rows beside Delete account do nothing while the deletion runs, and it ends on Welcome', async () => {
  setWindow(390, 844);
  const tree = await renderApp();
  expect(currentRoute()).toBe('chats');
  await startDeletion(tree);

  // The screen says the deletion is running, over everything else.
  expect(has(tree, 'account-deletion-running')).toBe(true);
  expect(JSON.stringify(tree.toJSON())).toContain('Deleting your account…');

  // The header Back.
  await press(tree, 'settings-back');
  expect(accountStillShown(tree)).toBe(true);
  // The edge swipe settles back without navigating.
  expect(await edgeSwipe(tree)).toBe(false);
  expect(accountStillShown(tree)).toBe(true);
  // Android's Back is consumed, so the app is not sent to the background.
  expect(await androidBack()).toBe(true);
  expect(accountStillShown(tree)).toBe(true);
  // The rows beside Delete account.
  await press(tree, 'settings-account-email');
  expect(accountStillShown(tree)).toBe(true);
  expect(has(tree, 'account-deletion-running')).toBe(true);

  await answerDelete({ status: 204 });
  expect(currentRoute()).toBe('landing');
  expect(wiped()).toBe(true);
  expect(has(tree, 'account-deletion-running')).toBe(false);
});

test('on a wide window, the tabs, the rows beside Delete account and the Settings root in the other pane do nothing while the deletion runs, and it ends on Welcome', async () => {
  setWindow(1024, 768);
  const tree = await renderApp();
  expect(has(tree, 'list-pane')).toBe(true);
  await startDeletion(tree);
  expect(has(tree, 'account-deletion-running')).toBe(true);

  for (const tab of ['tab-chats', 'tab-calls', 'tab-settings']) {
    await press(tree, tab);
    expect(accountStillShown(tree)).toBe(true);
  }
  await press(tree, 'settings-account-email');
  expect(accountStillShown(tree)).toBe(true);
  await press(tree, 'settings-back');
  expect(accountStillShown(tree)).toBe(true);
  expect(await androidBack()).toBe(true);
  expect(accountStillShown(tree)).toBe(true);
  // The Settings root in the list pane beside the deletion: its sections,
  // its profile card and its Linked devices row.
  for (const row of [
    'settings-category-privacy',
    'settings-profile-card',
    'settings-linked-devices',
  ]) {
    await press(tree, row);
    expect([row, accountStillShown(tree)]).toEqual([row, true]);
  }

  await answerDelete({ status: 204 });
  expect(currentRoute()).toBe('landing');
  expect(has(tree, 'list-pane')).toBe(false);
  expect(has(tree, 'account-deletion-running')).toBe(false);
});

test('a deletion that ends without deleting gives the screen back', async () => {
  setWindow(390, 844);
  const tree = await renderApp();
  await startDeletion(tree);
  expect(has(tree, 'account-deletion-running')).toBe(true);

  // Refused because the account still has machines: nothing was deleted.
  await answerDelete({ status: 409, body: CREW_NOT_EMPTY });
  expect(has(tree, 'account-deletion-running')).toBe(false);
  expect(has(tree, 'machine-deletion-panel')).toBe(true);
  expect(wiped()).toBe(false);

  // Every way off the screen works again.
  await press(tree, 'settings-account-email');
  expect(currentRoute()).toBe('accountEmail');
});

test('a relock while the deletion runs shows the lock screen without the cover, and the late success leaves it there', async () => {
  crypto.__keychain.set('lock.enabled', '1');
  crypto.__keychain.set('lock.passcode', '123456');
  crypto.__keychain.set('lock.autolockSec', '0');
  setWindow(390, 844);
  const tree = await renderApp();
  expect(currentRoute()).toBe('locked');
  await ReactTestRenderer.act(async () => {
    await (globalThis as unknown as { TacendumDevUnlock: (code: string) => Promise<string> })
      .TacendumDevUnlock('123456');
    await flush();
  });
  expect(currentRoute()).toBe('chats');

  await press(tree, 'tab-settings');
  await press(tree, 'settings-category-account');
  await press(tree, 'profile-sign-out');
  for (const digit of '123456') await press(tree, `pin-key-${digit}`);
  await press(tree, 'pin-submit');
  expect(deleteRequests()).toBe(1);
  expect(has(tree, 'account-deletion-running')).toBe(true);

  // Away and back: the autolock is owed, and the lock screen takes over.
  for (const next of ['background', 'active']) {
    await ReactTestRenderer.act(async () => {
      AppState.currentState = next as typeof AppState.currentState;
      for (const listener of [...appStateListeners]) listener(next);
      await flush();
    });
  }
  expect(currentRoute()).toBe('locked');
  expect(has(tree, 'account-deletion-running')).toBe(false);

  await answerDelete({ status: 204 });
  expect(currentRoute()).toBe('locked');
  expect(has(tree, 'account-deletion-running')).toBe(false);
  expect(has(tree, 'account-deletion-pending')).toBe(false);
});

test('in the decoy, a confirmed delete shows the same cover and holds the screen the same way, and sends nothing', async () => {
  crypto.__keychain.set('lock.enabled', '1');
  crypto.__keychain.set('lock.passcode', '123456');
  crypto.__keychain.set('lock.autolockSec', '3600');
  seedWorkspace('tacendum-decoy.sqlite');
  setWindow(390, 844);
  const tree = await renderApp();
  expect(currentRoute()).toBe('locked');
  // The reversed code opens the decoy.
  await enterCode(tree, '654321');
  await ReactTestRenderer.act(flush);
  expect(session.mode).toBe('duress');
  expect(currentRoute()).toBe('chats');

  // The decoy's delete erases the decoy file only; hold that erase.
  let finishErase!: () => void;
  const erase = jest
    .spyOn(db, 'clearLocalState')
    .mockImplementation(() => new Promise<void>(resolve => (finishErase = resolve)));
  await press(tree, 'tab-settings');
  await press(tree, 'settings-category-account');
  await press(tree, 'profile-sign-out');
  await enterCode(tree, '654321');
  expect(erase).toHaveBeenCalledTimes(1);
  expect(has(tree, 'account-deletion-running')).toBe(true);
  expect(JSON.stringify(tree.toJSON())).toContain('Deleting your account…');

  await press(tree, 'settings-account-email');
  expect(accountStillShown(tree)).toBe(true);
  expect(await androidBack()).toBe(true);
  expect(accountStillShown(tree)).toBe(true);

  await ReactTestRenderer.act(async () => {
    finishErase();
    await flush();
  });
  expect(currentRoute()).toBe('landing');
  expect(has(tree, 'account-deletion-running')).toBe(false);
  expect(deleteRequests()).toBe(0);
});
