/**
 * The back-navigation detector, run BY PATH: Android's system back must pop the hand-rolled router through
 * `goBack()` — the same `backDestination` the chevron and the edge swipe
 * use — returning true when it navigated and false at a root, where the
 * system may background the app. Before this wiring existed, system back
 * backgrounded the app from EVERY screen.
 *
 * Deliberately `.ts` (no JSX — `React.createElement`), because tooling
 * invokes this file by its exact name and path.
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
import { BackHandler, Dimensions } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import type { CallContext, CallState, CallStateName } from '@tacendum/shared';
import App, { callSurfaceOwnsGlass } from '../App';
import * as api from '../src/api';
import * as calling from '../src/call';
import { callController, resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import * as linking from '../src/linking';
import { messaging } from '../src/messaging';
import { session } from '../src/session';
import { CallOverlay } from '../src/screens/CallOverlay';
import { CallScreen } from '../src/screens/CallScreen';
import { GroupCallScreen } from '../src/screens/GroupCallScreen';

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
};

const USER_ID = '01KYDBSSDJSPC9J0E5N2AWMJ5Y';

/** A real workspace holding a finished account (App.reauth's fixture). */
function seedRealWorkspaceWithProfile(): void {
  const instance: FakeDb = {
    name: 'tacendum.sqlite',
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
  sqlite.instances.set('tacendum.sqlite', instance);
}

/** Keep the captured dispatch list in sync with RN's subscription lifecycle. */
function captureBackHandler(
  handlers: Array<() => boolean>,
  handler: () => boolean,
): { remove: jest.Mock } {
  if (!handlers.includes(handler)) handlers.push(handler);
  return {
    remove: jest.fn(() => {
      const index = handlers.indexOf(handler);
      if (index !== -1) handlers.splice(index, 1);
    }),
  };
}

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];

async function renderApp(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(React.createElement(App));
  });
  mounted.push(tree);
  return tree;
}

function currentRoute(): string {
  return (globalThis as Record<string, unknown>).TacendumDevRoute as string;
}

function renderedTabBar(
  tree: ReactTestRenderer.ReactTestRenderer,
): ReactTestRenderer.ReactTestInstance {
  return tree.root.find(
    node =>
      (node.props.active === 'chats' ||
        node.props.active === 'calls' ||
        node.props.active === 'settings') &&
      typeof node.props.onSelect === 'function',
  );
}

function renderedCalls(
  tree: ReactTestRenderer.ReactTestRenderer,
): ReactTestRenderer.ReactTestInstance {
  return tree.root.find(
    node =>
      typeof node.props.onOpenChat === 'function' &&
      typeof node.props.onCall === 'function',
  );
}

function renderedThread(
  tree: ReactTestRenderer.ReactTestRenderer,
): ReactTestRenderer.ReactTestInstance {
  return tree.root.find(
    node =>
      typeof node.props.onOpenPeerProfile === 'function' &&
      typeof node.props.onOpenGroupProfile === 'function',
  );
}

function renderedPeerProfile(
  tree: ReactTestRenderer.ReactTestRenderer,
): ReactTestRenderer.ReactTestInstance {
  return tree.root.find(
    node =>
      typeof node.props.peerId === 'string' &&
      node.props.me !== undefined &&
      typeof node.props.onBack === 'function',
  );
}

function renderedGroupProfile(
  tree: ReactTestRenderer.ReactTestRenderer,
): ReactTestRenderer.ReactTestInstance {
  return tree.root.find(
    node =>
      typeof node.props.groupId === 'string' &&
      typeof node.props.onOpenMember === 'function' &&
      typeof node.props.onBack === 'function',
  );
}

async function openCallsThread(
  tree: ReactTestRenderer.ReactTestRenderer,
  peerId: string = USER_ID,
): Promise<void> {
  if (currentRoute() !== 'calls') {
    await ReactTestRenderer.act(async () => {
      renderedTabBar(tree).props.onSelect('calls');
    });
  }
  await ReactTestRenderer.act(async () => {
    renderedCalls(tree).props.onOpenChat(peerId);
  });
  expect(currentRoute()).toBe('thread');
}

const realFetch = globalThis.fetch;
const fetchMock = jest.fn(async () => ({
  ok: true,
  status: 200,
  json: async () => ({}),
  text: async () => '',
}));

beforeEach(async () => {
  messaging.stop();
  resetCallingForTests();
  await db.close();
  db.setWorkspace('real');
  session.setMode('real');
  crypto.__keychain.clear();
  crypto.__keychain.set('authToken', 'token-for-this-test');
  crypto.hasIdentity.mockResolvedValue(true);
  crypto.identityPublicKey.mockResolvedValue('BQ0IDENTITYKEYBASE64');
  sqlite.reset();
  seedRealWorkspaceWithProfile();
  fetchMock.mockClear();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    while (mounted.length) mounted.pop()!.unmount();
  });
  crypto.hasIdentity.mockResolvedValue(false);
  crypto.identityPublicKey.mockResolvedValue(null);
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

test('hardware back pops the router when it can and yields at a root', async () => {
  // Capture the registered handler: on Android the app must wire
  // hardwareBackPress to the router — an unwired handler fails HERE, not on
  // a device (the failure was silent: the app just backgrounded).
  const handlers: Array<() => boolean> = [];
  const addListener = jest
    .spyOn(BackHandler, 'addEventListener')
    .mockImplementation((event, handler) => {
      expect(event).toBe('hardwareBackPress');
      return captureBackHandler(handlers, handler as () => boolean);
    });

  const tree = await renderApp();
  expect(addListener).toHaveBeenCalledWith(
    'hardwareBackPress',
    expect.any(Function),
  );
  // RN asks the newest subscriber first and stops when one consumes back.
  const handler = (): boolean => [...handlers].reverse().some(h => h());

  // A screen that has unsubscribed must never swallow a later back press.
  const removedHandler = jest.fn(() => true);
  const subscription = BackHandler.addEventListener(
    'hardwareBackPress',
    removedHandler,
  );
  expect(handler()).toBe(true);
  expect(removedHandler).toHaveBeenCalledTimes(1);
  subscription.remove();
  subscription.remove(); // Native removal is idempotent.
  removedHandler.mockClear();

  // Booted to the chat list — a ROOT (backDestination null): the handler
  // must answer false so the system backgrounds the app instead of the
  // press vanishing into a surface that cannot pop.
  expect(currentRoute()).toBe('chats');
  let atRoot!: boolean;
  await ReactTestRenderer.act(async () => {
    atRoot = handler();
  });
  expect(atRoot).toBe(false);
  expect(removedHandler).not.toHaveBeenCalled();
  expect(currentRoute()).toBe('chats');

  // Push one surface (the empty list's New chat), then the branch that must consume
  // the press: back NAVIGATES (newChat pops to chats) and answers true.
  await ReactTestRenderer.act(async () => {
    tree.root.findByProps({ testID: 'empty-new-chat' }).props.onPress();
  });
  expect(currentRoute()).toBe('newChat');

  let navigated!: boolean;
  await ReactTestRenderer.act(async () => {
    navigated = handler();
  });
  expect(navigated).toBe(true);
  expect(currentRoute()).toBe('chats');

  addListener.mockRestore();
});

test('every pushed surface answers hardware back the way its own visible control does', async () => {
  // The regression this caught: `backDestination` omitted register
  // and photoViewer (hardware back BACKGROUNDED the app from two pushed
  // surfaces) and hardcoded every thread to chats (a Calls-origin thread's
  // chevron goes to calls — back disagreed with the control on screen).
  // Routes are driven through the same dev hook the scripted Verify uses.
  const handlers: Array<() => boolean> = [];
  const addListener = jest
    .spyOn(BackHandler, 'addEventListener')
    .mockImplementation((_event, handler) => {
      return captureBackHandler(handlers, handler as () => boolean);
    });

  const tree = await renderApp();
  // RN asks the newest subscriber first and stops when one consumes back.
  const handler = (): boolean => [...handlers].reverse().some(h => h());
  const devNav = (globalThis as Record<string, unknown>).TacendumDevNav as (
    r: unknown,
  ) => void;
  const back = async (): Promise<boolean> => {
    let consumed!: boolean;
    await ReactTestRenderer.act(async () => {
      consumed = handler();
    });
    return consumed;
  };
  const go = async (route: unknown): Promise<void> => {
    await ReactTestRenderer.act(async () => {
      devNav(route);
    });
  };

  // register pops to landing, exactly where its chevron goes.
  await go({ name: 'register' });
  expect(currentRoute()).toBe('register');
  expect(await back()).toBe(true);
  expect(currentRoute()).toBe('landing');

  // A thread opened from Chats pops to chats…
  await go({ name: 'thread', peerId: USER_ID });
  expect(await back()).toBe(true);
  expect(currentRoute()).toBe('chats');

  // …and a thread opened from Calls respects its origin: back to CALLS.
  await go({ name: 'thread', peerId: USER_ID, from: 'calls' });
  expect(await back()).toBe(true);
  expect(currentRoute()).toBe('calls');

  // photoViewer closes to its thread (its onClose), never backgrounds.
  await go({
    name: 'photoViewer',
    peerId: USER_ID,
    msgId: '01KYDBSSDJSPC9J0E5N2AWMJ5Z',
    direction: 'in',
  });
  expect(currentRoute()).toBe('photoViewer');
  expect(await back()).toBe(true);
  expect(currentRoute()).toBe('thread');

  // The COMPOSED leg the re-gate demanded: Calls → thread → photo → back →
  // back must land on CALLS. The photo is opened through the thread
  // screen's own onOpenPhoto — the real wiring — because the defect was
  // the route BUILDER dropping `from`: a devNav-built photo route with
  // `from` already aboard could never catch it. The first pop must
  // recreate a thread that still knows its origin; only the second pop's
  // destination proves it did.
  await go({ name: 'calls' });
  await go({ name: 'thread', peerId: USER_ID, from: 'calls' });
  const threadScreen = tree.root.findAll(
    node => typeof node.props.onOpenPhoto === 'function',
  )[0];
  expect(threadScreen).toBeDefined();
  await ReactTestRenderer.act(async () => {
    (
      threadScreen.props.onOpenPhoto as (
        msgId: string,
        direction: 'in' | 'out',
      ) => void
    )('01KYDBSSDJSPC9J0E5N2AWMJ5Z', 'in');
  });
  expect(currentRoute()).toBe('photoViewer');
  expect(await back()).toBe(true);
  expect(currentRoute()).toBe('thread');
  expect(await back()).toBe(true);
  expect(currentRoute()).toBe('calls');

  // And landing stays a root: the press is handed to the system.
  await go({ name: 'landing' });
  expect(await back()).toBe(false);
  expect(currentRoute()).toBe('landing');

  addListener.mockRestore();
});

test('visible Back keeps a Calls-origin thread through peer and group profiles', async () => {
  const tree = await renderApp();

  await openCallsThread(tree);
  await ReactTestRenderer.act(async () => {
    renderedThread(tree).props.onOpenPeerProfile();
  });
  expect(currentRoute()).toBe('peerProfile');
  await ReactTestRenderer.act(async () => {
    renderedPeerProfile(tree).props.onBack();
  });
  expect(currentRoute()).toBe('thread');
  await ReactTestRenderer.act(async () => {
    renderedThread(tree).props.onBack();
  });
  expect(currentRoute()).toBe('calls');

  await openCallsThread(tree);
  await ReactTestRenderer.act(async () => {
    renderedThread(tree).props.onOpenGroupProfile();
  });
  expect(currentRoute()).toBe('groupProfile');
  await ReactTestRenderer.act(async () => {
    renderedGroupProfile(tree).props.onBack();
  });
  expect(currentRoute()).toBe('thread');
  await ReactTestRenderer.act(async () => {
    renderedThread(tree).props.onBack();
  });
  expect(currentRoute()).toBe('calls');
});

test('hardware Back keeps a Calls-origin thread through peer, group, and group-member profiles', async () => {
  const handlers: Array<() => boolean> = [];
  const addListener = jest
    .spyOn(BackHandler, 'addEventListener')
    .mockImplementation((_event, handler) => {
      return captureBackHandler(handlers, handler as () => boolean);
    });
  const tree = await renderApp();
  // The platform's own dispatch (RN BackHandler): NEWEST handler first,
  // stopping at the first `true`. The thread registers its own handler
  // after the router's (its sheets and drawers) and yields with nothing
  // open, so "the last handler" alone is no longer the router.
  const hardwareBack = async (): Promise<boolean> => {
    let consumed!: boolean;
    await ReactTestRenderer.act(async () => {
      consumed = [...handlers].reverse().some(handler => handler());
    });
    return consumed;
  };

  await openCallsThread(tree);
  await ReactTestRenderer.act(async () => {
    renderedThread(tree).props.onOpenPeerProfile();
  });
  expect(await hardwareBack()).toBe(true);
  expect(currentRoute()).toBe('thread');
  expect(await hardwareBack()).toBe(true);
  expect(currentRoute()).toBe('calls');

  await openCallsThread(tree);
  await ReactTestRenderer.act(async () => {
    renderedThread(tree).props.onOpenGroupProfile();
  });
  expect(await hardwareBack()).toBe(true);
  expect(currentRoute()).toBe('thread');
  expect(await hardwareBack()).toBe(true);
  expect(currentRoute()).toBe('calls');

  // A room MEMBER's profile pops back to the ROOM: three consumed presses
  // to Calls, not two. This block used to pin the defect — member profile
  // → 'thread' → 'calls', a 1:1 with someone you only share a room with —
  // and was rewritten deliberately.
  await openCallsThread(tree);
  await ReactTestRenderer.act(async () => {
    renderedThread(tree).props.onOpenGroupProfile();
  });
  await ReactTestRenderer.act(async () => {
    renderedGroupProfile(tree).props.onOpenMember('01KYDBSSDJSPC9J0E5N2AWMJ60');
  });
  expect(currentRoute()).toBe('peerProfile');
  expect(await hardwareBack()).toBe(true);
  expect(currentRoute()).toBe('groupProfile');
  expect(await hardwareBack()).toBe(true);
  expect(currentRoute()).toBe('thread');
  expect(await hardwareBack()).toBe(true);
  expect(currentRoute()).toBe('calls');

  addListener.mockRestore();
});

test('hardware back on a full-screen live call MINIMIZES it — the invisible route behind the call is not popped', async () => {
  // Before the minimized call, system back during a call
  // popped the route UNDER the full-screen call surface — a navigation the
  // person could not see. Now a connected call answers back by putting
  // itself in the window (consumed: true), and only the NEXT back reaches
  // the router. Pinned on a root (chats): the first press minimizes and is
  // consumed; the second yields to the system as a root always has.
  const handlers: Array<() => boolean> = [];
  const addListener = jest
    .spyOn(BackHandler, 'addEventListener')
    .mockImplementation((_event, handler) => {
      return captureBackHandler(handlers, handler as () => boolean);
    });
  const sendCallEnvelope = jest
    .spyOn(messaging, 'sendCallEnvelope')
    .mockResolvedValue(undefined);
  const turn = jest
    .spyOn(api, 'apiTurnCredentials')
    .mockRejectedValue(new Error('no relay in tests'));
  const callEvents = (
    jest.requireMock('tacendum-call') as unknown as {
      __call: { emit: (n: string, p: unknown) => void };
    }
  ).__call;
  const PEER = '01HQBBBB00000000000000000A';
  const CID = '01HQCA11000000000000000AAA';
  try {
    const tree = await renderApp();
    // RN asks the newest subscriber first and stops when one consumes back.
    const handler = (): boolean => [...handlers].reverse().some(h => h());
    expect(currentRoute()).toBe('chats');

    await ReactTestRenderer.act(async () => {
      await callController().placeCall(PEER, CID, false);
      callEvents.emit('iceState', { cid: CID, state: 'connected' });
      for (let i = 0; i < 60; i++) await Promise.resolve();
    });
    expect(callController().state.name).toBe('connected');
    expect(tree.root.findAllByType(CallScreen)).toHaveLength(1);

    let consumed!: boolean;
    await ReactTestRenderer.act(async () => {
      consumed = handler();
    });
    expect(consumed).toBe(true);
    expect(tree.root.findAllByType(CallScreen)).toHaveLength(0);
    expect(tree.root.findAllByType(CallOverlay)).toHaveLength(1);
    expect(callController().state.name).toBe('connected');
    // The route was not touched.
    expect(currentRoute()).toBe('chats');

    // Minimized, back means what it always meant: chats is a root.
    await ReactTestRenderer.act(async () => {
      consumed = handler();
    });
    expect(consumed).toBe(false);
    expect(currentRoute()).toBe('chats');
    expect(tree.root.findAllByType(CallOverlay)).toHaveLength(1);

    await ReactTestRenderer.act(async () => {
      await callController().hangup();
      for (let i = 0; i < 60; i++) await Promise.resolve();
    });
    expect(tree.root.findAllByType(CallOverlay)).toHaveLength(0);
  } finally {
    addListener.mockRestore();
    sendCallEnvelope.mockRestore();
    turn.mockRestore();
  }
});

test('unmount removes the hardware back subscription', async () => {
  // A leaked subscription outlives the router it pops: after a remount the
  // stale handler still answers, against a routeRef that no longer exists.
  const remove = jest.fn();
  const addListener = jest
    .spyOn(BackHandler, 'addEventListener')
    .mockImplementation(() => ({ remove }));

  const tree = await renderApp();
  expect(addListener).toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  await ReactTestRenderer.act(async () => {
    mounted.splice(mounted.indexOf(tree), 1);
    tree.unmount();
  });
  expect(remove).toHaveBeenCalled();

  addListener.mockRestore();
});

/**
 * BACK UNDER A CALL.
 *
 * The 1:1 minimize above consumed the press for exactly one reason, written
 * at its own call site: system back was popping the route UNDERNEATH a
 * full-screen call — a navigation nobody could see, because the call was
 * covering it. That fix covered `connected` and `reconnecting` on the 1:1
 * machine and nothing else. A small-group session, an outgoing call still
 * ringing, an incoming ring: all three put a full-screen surface on glass
 * with no window to minimize to, and all three fell straight through to
 * `backDestination`.
 *
 * The rule now: while a call surface owns the whole screen and there is
 * nowhere to minimize to, Back is CONSUMED and changes nothing. Hanging up
 * is how a call ends. Whether a group call should GAIN a minimize is a
 * separate and larger question, and is deliberately not this.
 */

/** Every state name, as a Record so the compiler refuses a partial table. */
const ALL_CALL_STATES: Record<CallStateName, true> = {
  idle: true,
  outgoing_connecting: true,
  outgoing_ringing: true,
  incoming_ringing: true,
  incoming_answering: true,
  connected: true,
  reconnecting: true,
  ending: true,
};
const CALL_STATE_NAMES = Object.keys(ALL_CALL_STATES) as CallStateName[];

/** The three states the small draggable window is allowed to show. */
const WINDOWED_STATES: ReadonlySet<CallStateName> = new Set<CallStateName>([
  'connected',
  'reconnecting',
  'ending',
]);

function callContext(): CallContext {
  return {
    cid: '01HQCA11000000000000000AAA',
    peerId: '01HQBBBB00000000000000000A',
    direction: 'out',
    video: false,
    peerAudio: true,
    peerVideo: false,
    startedAt: 0,
    reportId: null,
    answeredAt: null,
    connectedAt: null,
    remoteOfferSdp: '',
    pendingIce: [],
    remoteReady: false,
  };
}

function stateNamed(name: CallStateName): CallState {
  return name === 'idle'
    ? { name: 'idle', call: null }
    : { name, call: callContext() };
}

describe('callSurfaceOwnsGlass — which call surfaces hold the whole screen', () => {
  test('every live 1:1 state owns the glass until the window takes it', () => {
    for (const name of CALL_STATE_NAMES) {
      const live = name !== 'idle';
      // Not minimized: whichever surface renders, it is full-screen — the
      // CallScreen for every state but the ring, the IncomingCallScreen for
      // that one.
      expect([
        name,
        callSurfaceOwnsGlass({
          call: stateNamed(name),
          callMinimized: false,
          overlayAllowed: true,
          groupCallLive: false,
        }),
      ]).toEqual([name, live]);

      // Minimized, and the window is allowed here: only the three states the
      // window can show actually give the glass back.
      expect([
        name,
        callSurfaceOwnsGlass({
          call: stateNamed(name),
          callMinimized: true,
          overlayAllowed: true,
          groupCallLive: false,
        }),
      ]).toEqual([name, live && !WINDOWED_STATES.has(name)]);

      // Minimized but the window is REFUSED here (the lock route, a duress
      // session): the full screen is what renders, so the glass is held.
      expect([
        name,
        callSurfaceOwnsGlass({
          call: stateNamed(name),
          callMinimized: true,
          overlayAllowed: false,
          groupCallLive: false,
        }),
      ]).toEqual([name, live]);
    }
  });

  test('a small-group session always owns the glass — it has no window to go to', () => {
    expect(
      callSurfaceOwnsGlass({
        call: stateNamed('idle'),
        callMinimized: false,
        overlayAllowed: true,
        groupCallLive: true,
      }),
    ).toBe(true);
    // Even with the person's minimize choice still set from an earlier 1:1.
    expect(
      callSurfaceOwnsGlass({
        call: stateNamed('idle'),
        callMinimized: true,
        overlayAllowed: true,
        groupCallLive: true,
      }),
    ).toBe(true);
  });

  test('the falsifier: nothing on glass is not "something on glass"', () => {
    // CONTRIBUTING.md:76-80. If the predicate answered true with no call at
    // all, every assertion above would pass for the wrong reason and Back
    // would be dead on every screen in the app.
    expect(
      callSurfaceOwnsGlass({
        call: stateNamed('idle'),
        callMinimized: false,
        overlayAllowed: true,
        groupCallLive: false,
      }),
    ).toBe(false);
  });
});

async function settle(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

test('hardware back under a small-group session is CONSUMED — the route behind it is not popped', async () => {
  const handlers: Array<() => boolean> = [];
  const addListener = jest
    .spyOn(BackHandler, 'addEventListener')
    .mockImplementation((_event, handler) => {
      return captureBackHandler(handlers, handler as () => boolean);
    });
  const sendGroup = jest
    .spyOn(messaging, 'sendGroupCallEnvelope')
    .mockResolvedValue(undefined);
  const blockedLocally = jest
    .spyOn(messaging, 'isBlockedLocally')
    .mockReturnValue(false);
  const peerBlocked = jest
    .spyOn(messaging, 'isPeerBlocked')
    .mockReturnValue(false);
  const SELF = '01HQ5E1F00000000000000000A';
  const PEER = '01HQBBBB00000000000000000A';
  try {
    const tree = await renderApp();
    // RN asks the newest subscriber first and stops when one consumes back.
    const handler = (): boolean => [...handlers].reverse().some(h => h());

    // A PUSHED route, not a root: this is the whole point. At a root the
    // fall-through was invisible because there was nothing to pop; one
    // surface deep, the press silently took the person off the screen the
    // call was covering, and they only found out when the call ended.
    await ReactTestRenderer.act(async () => {
      tree.root.findByProps({ testID: 'empty-new-chat' }).props.onPress();
    });
    expect(currentRoute()).toBe('newChat');

    calling.setSelfAccountId(SELF);
    await ReactTestRenderer.act(async () => {
      await calling.startGroupCall([PEER], false);
      await calling.groupCall().whenIdle();
      await settle();
    });
    expect(calling.groupCallView()).not.toBeNull();
    expect(tree.root.findAllByType(GroupCallScreen)).toHaveLength(1);

    let consumed!: boolean;
    await ReactTestRenderer.act(async () => {
      consumed = handler();
    });
    expect(consumed).toBe(true);
    expect(currentRoute()).toBe('newChat');
    expect(tree.root.findAllByType(GroupCallScreen)).toHaveLength(1);

    // Ending the session gives the press back to the router.
    await ReactTestRenderer.act(async () => {
      await calling.groupCall().hangup();
      await calling.groupCall().whenIdle();
      await settle();
    });
    expect(calling.groupCallView()).toBeNull();
    await ReactTestRenderer.act(async () => {
      consumed = handler();
    });
    expect(consumed).toBe(true);
    expect(currentRoute()).toBe('chats');
  } finally {
    calling.setSelfAccountId(null);
    addListener.mockRestore();
    sendGroup.mockRestore();
    blockedLocally.mockRestore();
    peerBlocked.mockRestore();
  }
});

test('hardware back on a call that is still ringing out is CONSUMED — there is nothing to minimize to yet', async () => {
  const handlers: Array<() => boolean> = [];
  const addListener = jest
    .spyOn(BackHandler, 'addEventListener')
    .mockImplementation((_event, handler) => {
      return captureBackHandler(handlers, handler as () => boolean);
    });
  const sendCallEnvelope = jest
    .spyOn(messaging, 'sendCallEnvelope')
    .mockResolvedValue(undefined);
  const turn = jest
    .spyOn(api, 'apiTurnCredentials')
    .mockRejectedValue(new Error('no relay in tests'));
  const PEER = '01HQBBBB00000000000000000A';
  const CID = '01HQCA11000000000000000AAA';
  try {
    const tree = await renderApp();
    // RN asks the newest subscriber first and stops when one consumes back.
    const handler = (): boolean => [...handlers].reverse().some(h => h());

    await ReactTestRenderer.act(async () => {
      tree.root.findByProps({ testID: 'empty-new-chat' }).props.onPress();
    });
    expect(currentRoute()).toBe('newChat');

    await ReactTestRenderer.act(async () => {
      await callController().placeCall(PEER, CID, false);
      await settle();
    });
    // Not connected: the minimize control is not offered here, and before
    // this rule the press fell through and popped newChat behind the call.
    expect(callController().state.name).not.toBe('connected');
    expect(callController().state.name).not.toBe('idle');
    expect(tree.root.findAllByType(CallScreen)).toHaveLength(1);

    let consumed!: boolean;
    await ReactTestRenderer.act(async () => {
      consumed = handler();
    });
    expect(consumed).toBe(true);
    expect(currentRoute()).toBe('newChat');
    expect(tree.root.findAllByType(CallScreen)).toHaveLength(1);

    await ReactTestRenderer.act(async () => {
      await callController().hangup();
      await settle();
    });
  } finally {
    addListener.mockRestore();
    sendCallEnvelope.mockRestore();
    turn.mockRestore();
  }
});

/**
 * THE DOORS SET THE ORIGIN.
 *
 * `App.routes.test.tsx` proves the switch: handed `{ name: 'profile', from:
 * 'calls' }` it answers calls. It cannot prove that any door in the app
 * actually PUTS `from` on the route it pushes — and that is exactly where
 * the shipped defect lived, in a table already saying the right thing about
 * a field nothing set. These cases open each surface through the prop
 * `App.tsx` hands the real screen, then press the real hardware back.
 *
 * Two of these doors fail here if their origin is deleted: the Calls
 * profile disc and either link-offer hop. The chat list's own profile disc
 * pushes an origin that AGREES with the table's unmarked default, so
 * removing it cannot go red today; it is asserted anyway, because the day a
 * default changes it is the only thing that notices. The Settings tab has
 * no origin to keep at its root: it is a tab, and Back there yields.
 */

/** The chat list, found by the props only `App.tsx` gives it. */
function renderedChatList(
  tree: ReactTestRenderer.ReactTestRenderer,
): ReactTestRenderer.ReactTestInstance {
  return tree.root.find(
    node =>
      typeof node.props.onOpenAppLock === 'function' &&
      typeof node.props.onOpenProfile === 'function' &&
      typeof node.props.onStartChat === 'function',
  );
}

/**
 * Mounts the app with active hardware-back subscriptions captured, dispatched
 * newest-first through screens and then the router. `done()` restores the spy;
 * every case below calls it in a `finally`.
 */
async function renderWithHardwareBack(): Promise<{
  tree: ReactTestRenderer.ReactTestRenderer;
  back: () => Promise<boolean>;
  done: () => void;
}> {
  const handlers: Array<() => boolean> = [];
  const addListener = jest
    .spyOn(BackHandler, 'addEventListener')
    .mockImplementation((_event, handler) => {
      return captureBackHandler(handlers, handler as () => boolean);
    });
  const tree = await renderApp();
  // RN asks the newest subscriber first and stops when one consumes back.
  const router = (): boolean => [...handlers].reverse().some(h => h());
  expect(typeof router).toBe('function');
  return {
    tree,
    back: async (): Promise<boolean> => {
      let consumed!: boolean;
      await ReactTestRenderer.act(async () => {
        consumed = router();
      });
      return consumed;
    },
    done: () => addListener.mockRestore(),
  };
}

test('the chat list’s profile door comes back to CHATS, and the Calls tab has no profile door', async () => {
  const { tree, back, done } = await renderWithHardwareBack();
  try {
    // The chat list's door (the naming reminder's "Add a name"). Its origin
    // agrees with the unmarked default, so this leg states the intent rather
    // than catching the defect.
    expect(currentRoute()).toBe('chats');
    await ReactTestRenderer.act(async () => {
      renderedChatList(tree).props.onOpenProfile();
    });
    expect(currentRoute()).toBe('profile');
    expect(await back()).toBe(true);
    expect(currentRoute()).toBe('chats');

    // The Calls tab is given no way into the profile: the profile opens
    // from the card at the top of Settings.
    await ReactTestRenderer.act(async () => {
      renderedTabBar(tree).props.onSelect('calls');
    });
    expect(currentRoute()).toBe('calls');
    expect(renderedCalls(tree).props.onOpenProfile).toBeUndefined();
    expect(renderedCalls(tree).props.profile).toBeUndefined();
    expect(
      tree.root.findAll(n => n.props.testID === 'home-profile-door'),
    ).toHaveLength(0);
  } finally {
    done();
  }
});

test('the Settings tab: its root yields like Calls, and a section returns to that root', async () => {
  const { tree, back, done } = await renderWithHardwareBack();
  try {
    expect(currentRoute()).toBe('chats');
    await ReactTestRenderer.act(async () => {
      renderedTabBar(tree).props.onSelect('settings');
    });
    expect(currentRoute()).toBe('settings');
    expect(renderedTabBar(tree).props.active).toBe('settings');

    // The root is a home tab: the press goes to the system, exactly as it
    // does on the Calls tab, and nothing moves.
    expect(await back()).toBe(false);
    expect(currentRoute()).toBe('settings');

    // A section is a page inside Settings: Back closes it to the root,
    // where the rail comes back.
    await ReactTestRenderer.act(async () => {
      tree.root
        .findAll(
          node =>
            node.props.testID === 'settings-category-privacy' &&
            typeof node.props.onPress === 'function',
        )[0]!
        .props.onPress();
    });
    expect(tree.root.findAll(n => n.props.accessibilityRole === 'tablist')).toHaveLength(0);
    expect(await back()).toBe(true);
    expect(currentRoute()).toBe('settings');
    expect(renderedTabBar(tree).props.active).toBe('settings');
    expect(await back()).toBe(false);

    // And the same press on Calls, for comparison.
    await ReactTestRenderer.act(async () => {
      renderedTabBar(tree).props.onSelect('calls');
    });
    expect(await back()).toBe(false);
    expect(currentRoute()).toBe('calls');
  } finally {
    done();
  }
});

test('the profile card on the Settings tab opens the profile, and Back returns to the Settings root', async () => {
  const { tree, back, done } = await renderWithHardwareBack();
  try {
    await ReactTestRenderer.act(async () => {
      renderedTabBar(tree).props.onSelect('settings');
    });
    expect(currentRoute()).toBe('settings');
    const cards = tree.root.findAll(
      node =>
        node.props.testID === 'settings-profile-card' &&
        typeof node.props.onPress === 'function',
    );
    expect(cards.length).toBeGreaterThan(0);
    await ReactTestRenderer.act(async () => {
      cards[0]!.props.onPress();
    });
    expect(currentRoute()).toBe('profile');
    // The profile no longer carries a way into Settings: it is reached
    // from Settings, and Back is the way there.
    expect(
      tree.root.findAll(node => node.props.testID === 'profile-open-settings'),
    ).toHaveLength(0);

    expect(await back()).toBe(true);
    expect(currentRoute()).toBe('settings');
    expect(renderedTabBar(tree).props.active).toBe('settings');
    expect(await back()).toBe(false);
  } finally {
    done();
  }
});

test('the App Lock nudge opens Privacy on the Settings tab, and Back returns to the Settings root', async () => {
  const { tree, back, done } = await renderWithHardwareBack();
  try {
    // A first-run nudge on the chat list opens the Privacy section. Back
    // closes the section to the Settings root — the tab, with the rail
    // under it — and the root yields like every home tab.
    expect(currentRoute()).toBe('chats');
    await ReactTestRenderer.act(async () => {
      renderedChatList(tree).props.onOpenAppLock();
    });
    expect(currentRoute()).toBe('settings');
    expect(tree.root.findAll(n => n.props.accessibilityRole === 'tablist')).toHaveLength(0);
    expect(await back()).toBe(true);
    expect(currentRoute()).toBe('settings');
    expect(renderedTabBar(tree).props.active).toBe('settings');
    expect(await back()).toBe(false);
    expect(currentRoute()).toBe('settings');
  } finally {
    done();
  }
});

test('a link offer surfaced over the Calls tab comes back to CALLS — both hops', async () => {
  // The two hops are separate code paths: the notice-time one (a notice
  // landing while a home surface is on glass) and the probe one (a durable
  // row read at the next home arrival). Both must carry the home surface
  // they arrived over, or Back guesses chats.
  const listeners: Array<() => void> = [];
  const onOffer = jest
    .spyOn(linking, 'onPendingOffer')
    .mockImplementation(listener => {
      listeners.push(listener);
      return () => {
        listeners.splice(listeners.indexOf(listener), 1);
      };
    });
  const waiting = jest
    .spyOn(linking, 'pendingOfferWaiting')
    .mockResolvedValue(false);
  const offerLands = async (): Promise<void> => {
    await ReactTestRenderer.act(async () => {
      for (const listener of [...listeners]) listener();
      await settle();
    });
  };

  const { tree, back, done } = await renderWithHardwareBack();
  try {
    await ReactTestRenderer.act(async () => {
      renderedTabBar(tree).props.onSelect('calls');
    });
    expect(currentRoute()).toBe('calls');

    // HOP 1 — the notice lands with the Calls tab on glass.
    waiting.mockResolvedValue(true);
    await offerLands();
    expect(currentRoute()).toBe('linkConfirm');
    expect(await back()).toBe(true);
    expect(currentRoute()).toBe('calls');

    // HOP 2 — an offer that lands OFF a home surface is read when one next
    // comes on glass. Open a chat from the Calls list, let the notice land
    // there (the one-shot latch re-arms), then come back to the Calls tab:
    // the probe fires on arrival and the confirm surface must remember which
    // tab it opened over.
    await openCallsThread(tree);
    await offerLands();
    expect(currentRoute()).toBe('thread');

    expect(await back()).toBe(true);
    await ReactTestRenderer.act(async () => {
      await settle();
    });
    expect(currentRoute()).toBe('linkConfirm');
    expect(await back()).toBe(true);
    expect(currentRoute()).toBe('calls');
  } finally {
    done();
    onOffer.mockRestore();
    waiting.mockRestore();
  }
});

/** The route transition on glass, found by its private component name: its
 * `onGoBack` is what the edge swipe calls on release, and its `depth` is
 * which way the next surface slides in. */
function routeTransition(
  tree: ReactTestRenderer.ReactTestRenderer,
): ReactTestRenderer.ReactTestInstance {
  return tree.root.find(
    node =>
      typeof node.type === 'function' &&
      (node.type as { name?: string }).name === 'RouteTransition',
  );
}

test('New group, opened from New chat, goes back to New chat by its own Back, Android’s Back and the edge swipe', async () => {
  const { tree, back, done } = await renderWithHardwareBack();
  try {
    const devNav = (globalThis as Record<string, unknown>).TacendumDevNav as (
      r: unknown,
    ) => void;
    /** New chat, then its New group door, as the person goes. */
    const openNewGroup = async (): Promise<void> => {
      await ReactTestRenderer.act(async () => {
        devNav({ name: 'newChat' });
      });
      expect(currentRoute()).toBe('newChat');
      const newChat = tree.root.find(
        node =>
          typeof node.props.onStartRoom === 'function' &&
          typeof node.props.onOpenChat === 'function',
      );
      await ReactTestRenderer.act(async () => {
        newChat.props.onStartRoom();
      });
      expect(currentRoute()).toBe('newRoom');
    };

    // Its own Back control.
    await openNewGroup();
    // New group sits under New chat, so going back slides the way back does.
    expect(routeTransition(tree).props.depth).toBeGreaterThan(2);
    await ReactTestRenderer.act(async () => {
      tree.root
        .findAll(
          node => node.props.testID === 'room-back' && typeof node.props.onPress === 'function',
        )[0]!
        .props.onPress();
    });
    expect(currentRoute()).toBe('newChat');
    expect(routeTransition(tree).props.depth).toBe(2);

    // Android's Back.
    await openNewGroup();
    expect(await back()).toBe(true);
    expect(currentRoute()).toBe('newChat');

    // The edge swipe.
    await openNewGroup();
    let swiped!: boolean;
    await ReactTestRenderer.act(async () => {
      swiped = routeTransition(tree).props.onGoBack();
    });
    expect(swiped).toBe(true);
    expect(currentRoute()).toBe('newChat');
  } finally {
    done();
  }
});

test('the link confirmation closes to the tab it opened over by its own control, as Android’s Back does', async () => {
  const listeners: Array<() => void> = [];
  const onOffer = jest
    .spyOn(linking, 'onPendingOffer')
    .mockImplementation(listener => {
      listeners.push(listener);
      return () => {
        listeners.splice(listeners.indexOf(listener), 1);
      };
    });
  const waiting = jest
    .spyOn(linking, 'pendingOfferWaiting')
    .mockResolvedValue(false);
  const offerLands = async (): Promise<void> => {
    await ReactTestRenderer.act(async () => {
      for (const listener of [...listeners]) listener();
      await settle();
    });
  };
  const closeControl = async (): Promise<void> => {
    await ReactTestRenderer.act(async () => {
      tree.root
        .findAll(
          node =>
            node.props.testID === 'link-confirm-back' &&
            typeof node.props.onPress === 'function',
        )[0]!
        .props.onPress();
    });
  };

  const { tree, back, done } = await renderWithHardwareBack();
  try {
    // Over Calls: the control and Android's Back both return to Calls.
    await ReactTestRenderer.act(async () => {
      renderedTabBar(tree).props.onSelect('calls');
    });
    await offerLands();
    expect(currentRoute()).toBe('linkConfirm');
    await closeControl();
    expect(currentRoute()).toBe('calls');

    await offerLands();
    expect(currentRoute()).toBe('linkConfirm');
    expect(await back()).toBe(true);
    expect(currentRoute()).toBe('calls');

    // Over Chats: both return to Chats.
    await ReactTestRenderer.act(async () => {
      renderedTabBar(tree).props.onSelect('chats');
    });
    await offerLands();
    expect(currentRoute()).toBe('linkConfirm');
    await closeControl();
    expect(currentRoute()).toBe('chats');
  } finally {
    done();
    onOffer.mockRestore();
    waiting.mockRestore();
  }
});

/**
 * LINKED DEVICES, WITH A DEVICE'S DETAIL OPEN.
 *
 * The screen's own chevron closes a device's detail to the roster, so
 * Android's Back and the edge swipe do the same, and while an unlink or a
 * key disabling is running none of the three moves anything. From the roster
 * every Back leaves for Settings, as it did. On a wide window Linked devices
 * stands in the detail pane beside the Settings root and the same holds
 * there; the edge swipe is off on a wide window.
 */

const OTHER_DEVICE_ID = '01KYDBSSDJSPC9J0E5N2AWMJ60';

/** The roster this device holds, and an unlink whose answer the test holds. */
function rosterWithHeldUnlink(): { release: () => void; restore: () => void } {
  let release!: () => void;
  const held = new Promise<void>(resolve => (release = resolve));
  const spies = [
    jest.spyOn(linking, 'currentRoster').mockResolvedValue([
      { userId: USER_ID, class: 'phone', state: 'linked', updatedAt: 1, certsJson: '' },
      { userId: OTHER_DEVICE_ID, class: 'tablet', state: 'linked', updatedAt: 1, certsJson: '' },
    ]),
    jest.spyOn(linking, 'reconcilePendingLink').mockResolvedValue(undefined as never),
    jest.spyOn(linking, 'redrivePendingMutations').mockResolvedValue(undefined as never),
    jest.spyOn(linking, 'mutateRoster').mockImplementation(() => held),
  ];
  return {
    release: () => release(),
    restore: () => spies.forEach(spy => spy.mockRestore()),
  };
}

/** Presses the first control carrying `testID`, as a finger does. */
async function pressControl(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  const node = tree.root.findAll(
    n => n.props.testID === testID && typeof n.props.onPress === 'function',
  )[0];
  if (!node) throw new Error(`nothing to press: ${testID}`);
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
    await settle();
  });
}

/** Linked devices on a phone or a wide window: the doors to it, a device's
 * detail, and what is on glass. */
function linkedDevicesHarness(
  tree: ReactTestRenderer.ReactTestRenderer,
  roster: { release: () => void },
) {
  const shows = (testID: string): boolean =>
    tree.root.findAll(n => n.props.testID === testID).length > 0;
  return {
    /** The Settings tab, then its Linked devices row. */
    openRoster: async (): Promise<void> => {
      await ReactTestRenderer.act(async () => {
        renderedTabBar(tree).props.onSelect('settings');
        await settle();
      });
      await pressControl(tree, 'settings-linked-devices');
      expect(currentRoute()).toBe('linkedDevices');
    },
    openDetail: async (): Promise<void> => {
      await pressControl(tree, `linked-device-${OTHER_DEVICE_ID}`);
      expect(shows('device-detail-id')).toBe(true);
    },
    /** Linked devices with its roster on glass and no detail open. */
    onRoster: (): boolean =>
      currentRoute() === 'linkedDevices' &&
      !shows('device-detail-id') &&
      shows(`linked-device-${OTHER_DEVICE_ID}`),
    /** The detail's unlink, confirmed; its answer is held. */
    startUnlink: async (): Promise<void> => {
      await pressControl(tree, 'device-unlink');
      await pressControl(tree, 'confirm-unlink');
      expect(linking.mutateRoster).toHaveBeenCalledTimes(1);
    },
    /** The detail still on glass, on Linked devices. */
    detailStays: (): boolean =>
      currentRoute() === 'linkedDevices' && shows('device-detail-id'),
    chevronOffered: (): boolean =>
      tree.root.findAll(
        n => n.props.testID === 'linked-devices-back' && typeof n.props.onPress === 'function',
      ).length > 0,
    finishUnlink: async (): Promise<void> => {
      await ReactTestRenderer.act(async () => {
        roster.release();
        await settle();
      });
    },
  };
}

test('in Linked devices every Back closes a device’s detail to the roster, none moves anything while an unlink runs, and from the roster they leave for Settings', async () => {
  const roster = rosterWithHeldUnlink();
  const { tree, back, done } = await renderWithHardwareBack();
  try {
    const screen = linkedDevicesHarness(tree, roster);
    const swipe = async (): Promise<boolean> => {
      let navigated!: boolean;
      await ReactTestRenderer.act(async () => {
        navigated = routeTransition(tree).props.onGoBack();
        await settle();
      });
      return navigated;
    };
    await screen.openRoster();

    // The chevron, Android's Back and the edge swipe each close the detail to
    // the roster. The swipe settles back: the route is not popped.
    await screen.openDetail();
    await pressControl(tree, 'linked-devices-back');
    expect(screen.onRoster()).toBe(true);
    await screen.openDetail();
    expect(await back()).toBe(true);
    expect(screen.onRoster()).toBe(true);
    await screen.openDetail();
    expect(await swipe()).toBe(false);
    expect(screen.onRoster()).toBe(true);

    // While the unlink runs: no chevron, Android's Back is consumed and the
    // swipe settles back, and the detail stays where it is.
    await screen.openDetail();
    await screen.startUnlink();
    expect(screen.detailStays()).toBe(true);
    expect(screen.chevronOffered()).toBe(false);
    expect(await back()).toBe(true);
    expect(screen.detailStays()).toBe(true);
    expect(await swipe()).toBe(false);
    expect(screen.detailStays()).toBe(true);
    await screen.finishUnlink();
    expect(screen.onRoster()).toBe(true);

    // From the roster each of them leaves for Settings, as before.
    expect(await back()).toBe(true);
    expect(currentRoute()).toBe('settings');
    await screen.openRoster();
    expect(await swipe()).toBe(true);
    expect(currentRoute()).toBe('settings');
    await screen.openRoster();
    await pressControl(tree, 'linked-devices-back');
    expect(currentRoute()).toBe('settings');
  } finally {
    done();
    roster.restore();
  }
});

test('on a wide window, where Linked devices stands beside the Settings root, its chevron and Android’s Back close a device’s detail and do nothing while an unlink runs', async () => {
  const initial = {
    window: { ...Dimensions.get('window') },
    screen: { ...Dimensions.get('screen') },
  };
  Dimensions.set({ window: { width: 1024, height: 768, scale: 2, fontScale: 2 } });
  const roster = rosterWithHeldUnlink();
  const { tree, back, done } = await renderWithHardwareBack();
  try {
    const screen = linkedDevicesHarness(tree, roster);
    await screen.openRoster();
    expect(tree.root.findAll(n => n.props.testID === 'list-pane').length).toBeGreaterThan(0);

    await screen.openDetail();
    await pressControl(tree, 'linked-devices-back');
    expect(screen.onRoster()).toBe(true);
    await screen.openDetail();
    expect(await back()).toBe(true);
    expect(screen.onRoster()).toBe(true);

    await screen.openDetail();
    await screen.startUnlink();
    expect(screen.chevronOffered()).toBe(false);
    expect(await back()).toBe(true);
    expect(screen.detailStays()).toBe(true);
    await screen.finishUnlink();
    expect(screen.onRoster()).toBe(true);

    expect(await back()).toBe(true);
    expect(currentRoute()).toBe('settings');
    await screen.openRoster();
    await pressControl(tree, 'linked-devices-back');
    expect(currentRoute()).toBe('settings');
  } finally {
    done();
    roster.restore();
    await ReactTestRenderer.act(async () => {
      Dimensions.set(initial);
    });
  }
});

/**
 * THE LINK CONFIRMATION WHILE ITS ANSWER RUNS.
 *
 * "The codes match — link" and "They don’t match" each wait for an answer.
 * While one runs the confirmation offers no Back of its own, and Android's
 * Back and the edge swipe move nothing. When a decline answers, the
 * confirmation closes to the tab it opened over, as it always did; when an
 * accept answers, its result shows, as it always did; and after an accept
 * that failed, Back works again.
 */

/** A link request that lands over the tab on glass, whose accept and decline
 * answers the test holds. */
function linkRequestWithHeldAnswers() {
  const listeners: Array<() => void> = [];
  const spies: Array<{ mockRestore: () => void }> = [
    jest.spyOn(linking, 'onPendingOffer').mockImplementation(listener => {
      listeners.push(listener);
      return () => {
        listeners.splice(listeners.indexOf(listener), 1);
      };
    }),
    jest.spyOn(linking, 'pendingOfferWaiting').mockResolvedValue(false),
  ];
  let settleAccept!: (ok: boolean) => void;
  const accept = jest.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        settleAccept = ok => (ok ? resolve() : reject(new Error('refused')));
      }),
  );
  let settleDecline!: () => void;
  const decline = jest.fn(() => new Promise<void>(resolve => (settleDecline = resolve)));
  const ceremony = {
    offer: { offererUserId: OTHER_DEVICE_ID, acceptorClass: 'phone' },
    code: '123451234512345123451234512345',
    accept,
    decline,
  } as unknown as linking.AcceptorCeremony;
  spies.push(jest.spyOn(linking.AcceptorCeremony, 'open').mockResolvedValue(ceremony));
  return {
    accept,
    decline,
    lands: async (): Promise<void> => {
      await ReactTestRenderer.act(async () => {
        for (const listener of [...listeners]) listener();
        await settle();
      });
      expect(currentRoute()).toBe('linkConfirm');
    },
    answerAccept: async (ok: boolean): Promise<void> => {
      await ReactTestRenderer.act(async () => {
        settleAccept(ok);
        await settle();
      });
    },
    answerDecline: async (): Promise<void> => {
      await ReactTestRenderer.act(async () => {
        settleDecline();
        await settle();
      });
    },
    restore: () => spies.forEach(spy => spy.mockRestore()),
  };
}

/** What a running answer must leave alone: no chevron, Android's Back taken
 * and the swipe settled back, the confirmation still on glass. */
async function expectNoBackMoves(
  tree: ReactTestRenderer.ReactTestRenderer,
  back: () => Promise<boolean>,
): Promise<void> {
  expect(
    tree.root.findAll(
      n => n.props.testID === 'link-confirm-back' && typeof n.props.onPress === 'function',
    ),
  ).toHaveLength(0);
  expect(await back()).toBe(true);
  expect(currentRoute()).toBe('linkConfirm');
  let swiped!: boolean;
  await ReactTestRenderer.act(async () => {
    swiped = routeTransition(tree).props.onGoBack();
    await settle();
  });
  expect(swiped).toBe(false);
  expect(currentRoute()).toBe('linkConfirm');
}

test('while “They don’t match” runs no Back moves the link confirmation, and when it answers the confirmation closes to the tab it opened over', async () => {
  const request = linkRequestWithHeldAnswers();
  const { tree, back, done } = await renderWithHardwareBack();
  try {
    await ReactTestRenderer.act(async () => {
      renderedTabBar(tree).props.onSelect('calls');
    });
    await request.lands();
    await pressControl(tree, 'link-decline');
    expect(request.decline).toHaveBeenCalledTimes(1);
    // The action itself is off while its answer runs.
    const declineAction = tree.root.findAll(
      n => n.props.testID === 'link-decline' && typeof n.type === 'string',
    )[0]!;
    expect(declineAction.props.accessibilityState).toEqual({ disabled: true });
    await pressControl(tree, 'link-decline');
    expect(request.decline).toHaveBeenCalledTimes(1);

    await expectNoBackMoves(tree, back);

    await request.answerDecline();
    expect(currentRoute()).toBe('calls');
  } finally {
    done();
    request.restore();
  }
});

test('while “The codes match — link” runs no Back moves the link confirmation, and when it answers the result shows as before', async () => {
  const request = linkRequestWithHeldAnswers();
  const { tree, back, done } = await renderWithHardwareBack();
  try {
    await request.lands();
    await pressControl(tree, 'link-accept');
    expect(request.accept).toHaveBeenCalledTimes(1);

    await expectNoBackMoves(tree, back);

    await request.answerAccept(true);
    expect(tree.root.findAll(n => n.props.testID === 'link-confirm-done').length).toBeGreaterThan(0);
    expect(await back()).toBe(true);
    expect(currentRoute()).toBe('chats');
  } finally {
    done();
    request.restore();
  }
});

test('after an accept that failed, the link confirmation’s Back works again', async () => {
  const request = linkRequestWithHeldAnswers();
  const { tree, back, done } = await renderWithHardwareBack();
  try {
    await request.lands();
    await pressControl(tree, 'link-accept');
    await request.answerAccept(false);
    expect(
      tree.root.findAll(
        n => n.props.testID === 'link-confirm-back' && typeof n.props.onPress === 'function',
      ).length,
    ).toBeGreaterThan(0);
    let swiped!: boolean;
    await ReactTestRenderer.act(async () => {
      swiped = routeTransition(tree).props.onGoBack();
      await settle();
    });
    expect(swiped).toBe(true);
    expect(currentRoute()).toBe('chats');

    await request.lands();
    await pressControl(tree, 'link-accept');
    await request.answerAccept(false);
    expect(await back()).toBe(true);
    expect(currentRoute()).toBe('chats');
  } finally {
    done();
    request.restore();
  }
});
