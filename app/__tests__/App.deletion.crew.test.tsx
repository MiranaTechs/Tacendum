/**
 * A deletion the server refuses because the account still has machines,
 * met while the app opens.
 *
 * An earlier version could leave a deletion intent behind that the server
 * will never honour: `DELETE /v1/account` answers `409 crew_not_empty` for
 * as long as the account has machines, and every open retried it and put
 * the person behind "Account deletion needs to finish". Now:
 *  - that refusal clears the intent and opens the account as usual, with a
 *    notice on the Rooms list that leads to the machines;
 *  - while a deletion is still unconfirmed, the cover offers "Keep my
 *    account". The request may have reached the server unanswered, so the
 *    account is kept, and opened, only once the server answers for it; an
 *    account it says is gone, or no answer, keeps the cover;
 *  - once the server confirmed a deletion, the cover offers no way back,
 *    because there is no account to go back to;
 *  - nothing on this device is wiped unless the server confirmed.
 *
 * The real API layer runs against a scripted `fetch`; every answer it
 * scripts is the server's own (handlers/account.ts `crewNotEmptyResult`).
 * Harness: App.callsprofile.test.tsx.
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
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';
import { resetCallingForTests } from '../src/call';
import * as db from '../src/db';
import * as lock from '../src/lock';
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
  resetProtocolState: jest.Mock;
  getSecret: jest.Mock;
  setSecret: jest.Mock;
  deleteSecret: jest.Mock;
};
// The secure-storage defaults, restored before every test so a fault one
// test injects never reaches the next.
const storage = {
  get: crypto.getSecret.getMockImplementation()!,
  set: crypto.setSecret.getMockImplementation()!,
  erase: crypto.deleteSecret.getMockImplementation()!,
};

const USER_ID = '01SYNTHET1CACC0VNT0000000A';
const MACHINE = '01SYNTHET1CMACH1NE0000000A';
const MARKER = 'accountDeletion';

/** A real workspace holding a finished account, and one machine this
 * device recorded and has not retired. */
function seedRealWorkspace(): FakeDb {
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
      if (s.includes('FROM machine_peers m')) {
        return { rows: [{ peerId: MACHINE, revoked: 0 }] };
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
  return instance;
}

/** `DELETE /v1/account`'s refusal for an account that still has machines:
 * status 409 and this body (handlers/account.ts `crewNotEmptyResult`). */
const CREW_NOT_EMPTY = {
  error: {
    code: 'crew_not_empty',
    detail:
      'this account owns a crew with 1 adopted member; ' +
      'revoke each adopted agent by its ULID (DELETE /v1/integrations/{userId}) before deleting the account',
  },
};

/** The sign-in that names its account (handlers/auth-account.ts): the
 * challenge, then `POST /v1/auth` with `expectedUserId`. It answers 200 with
 * this body for an account that exists, and 409 `account_gone` for one that
 * does not; it never creates one. */
const CHALLENGE = {
  challenge: 'Q0hBTExFTkdF',
  expiresAt: 1_900_000_000,
  source: 'https://example.com/source',
};
const SIGNED_IN = {
  userId: USER_ID,
  authToken: 'fresh-token',
  source: 'https://example.com/source',
};
const ACCOUNT_GONE = {
  error: { code: 'account_gone', detail: 'this device account no longer exists' },
};

/** `GET /v1/me` (handlers/auth.ts, through the ordinary bearer check): the
 * account the session belongs to. */
const ME = { userId: USER_ID };
const UNAUTHORIZED = {
  error: { code: 'unauthorized', detail: 'missing or invalid bearer token' },
};
/** handlers/http.ts `rateLimitedResult`: 429 with a Retry-After header. */
const RATE_LIMITED = {
  error: { code: 'rate_limited', detail: 'too many requests; slow down' },
};

type Answer = { status: number; body?: unknown; retryAfter?: string } | 'offline';
let deleteAnswer: Answer;
let authAnswer: Answer;
let meAnswer: Answer;
/** When set, `POST /v1/auth` answers only once this settles. */
let authHeld: Promise<void> | null = null;
const respond = (answer: Answer) => {
  if (answer === 'offline') throw new TypeError('Network request failed');
  const { status, body, retryAfter } = answer;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string): string | null =>
        name.toLowerCase() === 'retry-after' ? retryAfter ?? null : null,
    },
    json: async () => body,
  };
};
const fetchMock = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
  if (String(url).endsWith('/v1/account') && init?.method === 'DELETE') {
    return respond(deleteAnswer);
  }
  if (String(url).endsWith('/v1/auth/challenge')) {
    return respond(authAnswer === 'offline' ? 'offline' : { status: 200, body: CHALLENGE });
  }
  if (String(url).endsWith('/v1/auth')) {
    if (authHeld) await authHeld;
    return respond(authAnswer);
  }
  if (String(url).endsWith('/v1/me')) {
    return respond(meAnswer);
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
/** The bodies of every `POST /v1/auth`, as sent. */
const signIns = (): Array<Record<string, unknown>> =>
  fetchMock.mock.calls
    .filter(([url]) => String(url).endsWith('/v1/auth'))
    .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
/** Every request that asks for a sign-in challenge. */
const challenges = (): number =>
  fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/v1/auth/challenge')).length;
/** Every write of the deletion marker, as stored. */
const markerWrites = (): unknown[] =>
  crypto.setSecret.mock.calls
    .filter(([key]) => key === MARKER)
    .map(([, value]) => JSON.parse(String(value)));
const storeRequest = (userId: string | null = USER_ID) =>
  crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'requested', userId }));
/** The next `count` reads of the deletion marker fail. */
function markerReadsFail(count: number): void {
  let left = count;
  crypto.getSecret.mockImplementation(async (key: string) => {
    if (key === MARKER && left > 0) {
      left -= 1;
      throw new Error('secure storage did not answer');
    }
    return storage.get(key);
  });
}
/** Secure storage refuses to erase the marker; hand back the repair. */
function markerCannotBeErased(): () => void {
  crypto.deleteSecret.mockImplementation(async (key: string) => {
    if (key === MARKER) throw new Error('secure storage refused');
    return storage.erase(key);
  });
  return () => crypto.deleteSecret.mockImplementation(storage.erase);
}
/** Secure storage refuses to write the marker; hand back the repair. */
function markerCannotBeWritten(): () => void {
  crypto.setSecret.mockImplementation(async (key: string, value: string) => {
    if (key === MARKER) throw new Error('secure storage refused');
    return storage.set(key, value);
  });
  return () => crypto.setSecret.mockImplementation(storage.set);
}

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
async function renderApp(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  await ReactTestRenderer.act(async () => {});
  mounted.push(tree);
  return tree;
}

function currentRoute(): string {
  return (globalThis as Record<string, unknown>).TacendumDevRoute as string;
}
const has = (tree: ReactTestRenderer.ReactTestRenderer, testID: string): boolean =>
  tree.root.findAllByProps({ testID }).length > 0;
const text = (tree: ReactTestRenderer.ReactTestRenderer): string =>
  tree.root
    .findAllByType(require('react-native').Text)
    .map(n =>
      Array.isArray(n.props.children)
        ? (n.props.children as unknown[]).join('')
        : String(n.props.children ?? ''),
    )
    .join('\n');

async function press(tree: ReactTestRenderer.ReactTestRenderer, testID: string): Promise<void> {
  const node = tree.root.findAll(
    n => n.props.testID === testID && typeof n.props.onPress === 'function',
  )[0]!;
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
  });
  await ReactTestRenderer.act(async () => {});
}

const realFetch = globalThis.fetch;
let workspace: FakeDb;

/** The in-process state a fresh launch starts without. */
async function freshProcessState(): Promise<void> {
  resetAccountReauth();
  resumeReauth();
  messaging.stop();
  resetCallingForTests();
  await db.close();
  db.setWorkspace('real');
  session.setMode('real');
}

beforeEach(async () => {
  await freshProcessState();
  crypto.getSecret.mockImplementation(storage.get);
  crypto.setSecret.mockImplementation(storage.set);
  crypto.deleteSecret.mockImplementation(storage.erase);
  crypto.__keychain.clear();
  crypto.__keychain.set('authToken', 'token-for-this-test');
  crypto.hasIdentity.mockResolvedValue(true);
  crypto.identityPublicKey.mockResolvedValue('BQ0IDENTITYKEYBASE64');
  crypto.resetProtocolState.mockClear();
  crypto.setSecret.mockClear();
  sqlite.reset();
  workspace = seedRealWorkspace();
  deleteAnswer = { status: 409, body: CREW_NOT_EMPTY };
  authAnswer = { status: 200, body: SIGNED_IN };
  meAnswer = { status: 200, body: ME };
  authHeld = null;
  fetchMock.mockClear();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

/** Kill the app and launch it again: secure storage and the workspace file
 * survive, nothing held in memory does. */
async function restartApp(): Promise<ReactTestRenderer.ReactTestRenderer> {
  await ReactTestRenderer.act(async () => {
    while (mounted.length) mounted.pop()!.unmount();
  });
  await freshProcessState();
  return renderApp();
}

/**
 * Be the OS for the app's AppState listener, so a test can send it to the
 * background and back, which relocks when App Lock is on. The method is
 * wrapped, not spied on: it is already a mock, and restoring a spy on a mock
 * would strip the subscription it hands back from every later test.
 */
function driveAppState(): { relock: () => Promise<void>; restore: () => void } {
  const appState = require('react-native').AppState as {
    addEventListener: (event: string, listener: (next: string) => void) => unknown;
  };
  const original = appState.addEventListener;
  const listeners: Array<(next: string) => void> = [];
  appState.addEventListener = (event, listener) => {
    listeners.push(listener);
    return original.call(appState, event, listener) ?? { remove: () => undefined };
  };
  return {
    relock: async () => {
      for (const next of ['background', 'active']) {
        await ReactTestRenderer.act(async () => {
          for (const listener of [...listeners]) listener(next);
          for (let i = 0; i < 40; i++) await Promise.resolve();
        });
      }
    },
    restore: () => {
      appState.addEventListener = original;
    },
  };
}

/** The real code on the lock screen, through the same verdict path. */
async function unlockWithCode(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    await (globalThis as unknown as { TacendumDevUnlock: (code: string) => Promise<string> })
      .TacendumDevUnlock('123456');
  });
  await ReactTestRenderer.act(async () => {});
}

/** From the chat list: the Settings tab, then Account. */
async function openAccount(tree: ReactTestRenderer.ReactTestRenderer): Promise<void> {
  await press(tree, 'tab-settings');
  expect(currentRoute()).toBe('settings');
  await press(tree, 'settings-category-account');
  expect(currentRoute()).toBe('settings');
}

/** Settings › Account › Delete account and its confirm (App Lock off, so no
 * code is asked). */
async function deleteFromSettings(tree: ReactTestRenderer.ReactTestRenderer): Promise<void> {
  await openAccount(tree);
  await press(tree, 'profile-sign-out');
  await press(tree, 'profile-sign-out-confirm');
}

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

const wiped = (): boolean =>
  crypto.resetProtocolState.mock.calls.length > 0 ||
  workspace.execute.mock.calls.some(([sql]) => /DELETE FROM profile\b/.test(String(sql)));

test('a stored deletion the server refuses for machines opens the account, with a notice that leads to them', async () => {
  crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'requested', userId: USER_ID }));
  const tree = await renderApp();
  expect(deleteRequests()).toBe(1);
  expect(crypto.__keychain.has(MARKER)).toBe(false);
  expect(has(tree, 'account-deletion-pending')).toBe(false);
  expect(currentRoute()).toBe('chats');
  expect(wiped()).toBe(false);
  expect(crypto.__keychain.get('authToken')).toBe('token-for-this-test');

  expect(has(tree, 'legacy-ai-notice')).toBe(true);
  expect(text(tree)).toContain('Your account wasn’t deleted');
  expect(text(tree)).toContain('Disconnect your machines first, then delete it again.');
  await press(tree, 'legacy-ai-review');
  expect(currentRoute()).toBe('settings');
});

describe('"Keep my account" on the cover of an unconfirmed deletion', () => {
  async function coverOfAnUnansweredDelete(): Promise<ReactTestRenderer.ReactTestRenderer> {
    crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'requested', userId: USER_ID }));
    deleteAnswer = 'offline';
    const tree = await renderApp();
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(has(tree, 'account-deletion-cancel')).toBe(true);
    expect(text(tree)).toContain('Keep my account');
    return tree;
  }

  test('the server still has the account: it is kept and opens, and the check never creates one', async () => {
    const tree = await coverOfAnUnansweredDelete();
    await press(tree, 'account-deletion-cancel');
    expect(signIns()).toEqual([expect.objectContaining({ expectedUserId: USER_ID })]);
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(has(tree, 'account-deletion-pending')).toBe(false);
    expect(currentRoute()).toBe('chats');
    expect(deleteRequests()).toBe(1);
    expect(wiped()).toBe(false);
  });

  test('the server says the account is gone: nothing is kept, and the cover offers what it offers for a gone account', async () => {
    const tree = await coverOfAnUnansweredDelete();
    authAnswer = { status: 409, body: ACCOUNT_GONE };
    await press(tree, 'account-deletion-cancel');
    expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'requested' });
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(has(tree, 'account-deletion-cancel')).toBe(false);
    expect(has(tree, 'account-deletion-abandon')).toBe(true);
    expect(currentRoute()).not.toBe('chats');
    expect(wiped()).toBe(false);
  });

  test('no answer: nothing is kept or changed, and the cover says the check could not be made', async () => {
    const tree = await coverOfAnUnansweredDelete();
    const raw = crypto.__keychain.get(MARKER);
    authAnswer = 'offline';
    await press(tree, 'account-deletion-cancel');
    expect(crypto.__keychain.get(MARKER)).toBe(raw);
    expect(crypto.__keychain.get('authToken')).toBe('token-for-this-test');
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(text(tree)).toContain(
      'Couldn’t check that your account still exists. Try again when you’re online.',
    );
    // It can be tried again, and this time the server answers.
    authAnswer = { status: 200, body: SIGNED_IN };
    await press(tree, 'account-deletion-cancel');
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(currentRoute()).toBe('chats');
  });

  test('an intent that names no account offers no "Keep my account"', async () => {
    crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'requested', userId: null }));
    deleteAnswer = 'offline';
    const tree = await renderApp();
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(has(tree, 'account-deletion-cancel')).toBe(false);
  });
});

test('a deletion the server confirmed keeps its cover, with no way back', async () => {
  crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'confirmed', userId: USER_ID }));
  // The local clean-up fails, so the deletion stays unfinished.
  crypto.resetProtocolState.mockRejectedValueOnce(new Error('store refused wipe'));
  const tree = await renderApp();
  expect(has(tree, 'account-deletion-pending')).toBe(true);
  expect(has(tree, 'account-deletion-cancel')).toBe(false);
  expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'confirmed' });
  expect(deleteRequests()).toBe(0);
});

test('"Try again" on the cover, refused for machines, opens the account too', async () => {
  crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'requested', userId: USER_ID }));
  deleteAnswer = 'offline';
  const tree = await renderApp();
  expect(has(tree, 'account-deletion-pending')).toBe(true);

  deleteAnswer = { status: 409, body: CREW_NOT_EMPTY };
  await press(tree, 'account-deletion-retry');
  expect(deleteRequests()).toBe(2);
  expect(crypto.__keychain.has(MARKER)).toBe(false);
  expect(has(tree, 'account-deletion-pending')).toBe(false);
  expect(currentRoute()).toBe('chats');
  expect(text(tree)).toContain('Your account wasn’t deleted');
  expect(wiped()).toBe(false);
});

test('a stored deletion whose machines are gone by the next unlock is finished there, and the device starts fresh', async () => {
  // The other branch of the first test: the same stored intent, and this
  // time the server deletes (204).
  crypto.__keychain.set(MARKER, JSON.stringify({ phase: 'requested', userId: USER_ID }));
  deleteAnswer = { status: 204 };
  const tree = await renderApp();
  expect(deleteRequests()).toBe(1);
  expect(crypto.__keychain.has(MARKER)).toBe(false);
  expect(crypto.__keychain.has('authToken')).toBe(false);
  expect(crypto.resetProtocolState).toHaveBeenCalled();
  expect(has(tree, 'account-deletion-pending')).toBe(false);
  expect(currentRoute()).toBe('landing');
});

/* The cover's words for the states below. */
const UNREAD_TITLE = 'Couldn’t check for a pending deletion';
const UNREAD_LINE =
  'Tacendum couldn’t read this device’s secure storage, so it can’t tell whether an account deletion is waiting. Nothing was sent or erased. Try again.';
const REFUSAL_UNSAVED_TITLE = 'Your account wasn’t deleted';
const REFUSAL_UNSAVED_LINE =
  'The server refused because this account still has machines. This device couldn’t save that answer, so your chats stay closed until it can. Try again.';
const STRANDED_LINE =
  'This device doesn’t know which account it was deleting, so it can’t connect to finish. Trying again won’t help. You can erase this device instead; the account may still exist on the server.';
const KEEP_NOTE =
  'Keeping your account stops this device from retrying the deletion. It can’t undo a deletion the server already accepted.';
const KEEP_UNCHECKED =
  'Couldn’t check that your account still exists. Try again when you’re online.';

describe('an unlock and the cover carry on only with a deletion this device stored', () => {
  test('an unlock that cannot read the deletion marker holds the cover; a read that then finds none opens Rooms, and nothing is written, sent or wiped', async () => {
    // No deletion is stored and a live bearer is. A server that would delete
    // is what makes a wrongly started deletion irreversible.
    deleteAnswer = { status: 204 };
    markerReadsFail(1);
    const tree = await renderApp();
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(text(tree)).toContain(UNREAD_TITLE);
    expect(text(tree)).toContain(UNREAD_LINE);
    expect(has(tree, 'account-deletion-cancel')).toBe(false);
    expect(currentRoute()).not.toBe('chats');

    await press(tree, 'account-deletion-retry');
    expect(has(tree, 'account-deletion-pending')).toBe(false);
    expect(currentRoute()).toBe('chats');
    expect(markerWrites()).toEqual([]);
    expect(deleteRequests()).toBe(0);
    expect(signIns()).toEqual([]);
    expect(wiped()).toBe(false);
    expect(crypto.__keychain.get('authToken')).toBe('token-for-this-test');
  });

  test('a stale Try again, with a read that fails and then one that finds nothing, writes, sends and wipes nothing', async () => {
    storeRequest();
    deleteAnswer = 'offline';
    const tree = await renderApp();
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(deleteRequests()).toBe(1);
    // By the time Try again is pressed the stored request is gone, the next
    // read of it fails, and the server would now delete.
    crypto.__keychain.delete(MARKER);
    markerReadsFail(1);
    deleteAnswer = { status: 204 };
    await press(tree, 'account-deletion-retry');
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(text(tree)).toContain(UNREAD_LINE);
    await press(tree, 'account-deletion-retry');
    expect(has(tree, 'account-deletion-pending')).toBe(false);
    expect(currentRoute()).toBe('chats');
    expect(deleteRequests()).toBe(1);
    expect(markerWrites()).toEqual([]);
    expect(wiped()).toBe(false);
  });

  test('a stored request that met no answer, then a relock, then a refusal for machines opens Rooms after exactly one more request', async () => {
    const os = driveAppState();
    try {
      await lock.setup('123456');
      storeRequest();
      deleteAnswer = 'offline';
      const tree = await renderApp();
      expect(currentRoute()).toBe('locked');
      await unlockWithCode();
      expect(deleteRequests()).toBe(1);
      expect(has(tree, 'account-deletion-pending')).toBe(true);

      // Backgrounded and brought back: the lock is owed again.
      await os.relock();
      expect(currentRoute()).toBe('locked');

      deleteAnswer = { status: 409, body: CREW_NOT_EMPTY };
      await unlockWithCode();
      expect(deleteRequests()).toBe(2);
      expect(has(tree, 'account-deletion-pending')).toBe(false);
      expect(currentRoute()).toBe('chats');
      expect(crypto.__keychain.has(MARKER)).toBe(false);
      expect(text(tree)).toContain('Your account wasn’t deleted');
      expect(wiped()).toBe(false);
    } finally {
      os.restore();
    }
  });
});

describe('a refusal for machines leaves no armed request behind', () => {
  test('a refusal recorded instead of erased opens Rooms, and after a restart nothing is sent again', async () => {
    storeRequest();
    const repair = markerCannotBeErased();
    const tree = await renderApp();
    expect(deleteRequests()).toBe(1);
    expect(currentRoute()).toBe('chats');
    expect(has(tree, 'account-deletion-pending')).toBe(false);
    expect(has(tree, 'legacy-ai-notice')).toBe(true);
    expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toEqual({ phase: 'refused', userId: USER_ID });

    repair();
    deleteAnswer = { status: 204 };
    await restartApp();
    expect(deleteRequests()).toBe(1);
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(currentRoute()).toBe('chats');
    expect(wiped()).toBe(false);
  });

  test('a refusal this device cannot record keeps the protected cover with no machine action, and Try again only disarms locally', async () => {
    storeRequest();
    const repairErase = markerCannotBeErased();
    markerCannotBeWritten();
    const tree = await renderApp();
    expect(deleteRequests()).toBe(1);
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(text(tree)).toContain(REFUSAL_UNSAVED_TITLE);
    expect(text(tree)).toContain(REFUSAL_UNSAVED_LINE);
    expect(text(tree)).not.toContain('Account deletion needs to finish');
    expect(has(tree, 'legacy-ai-notice')).toBe(false);
    expect(has(tree, 'account-deletion-cancel')).toBe(false);
    expect(currentRoute()).not.toBe('chats');

    // Still refused by secure storage: still held, and nothing is sent.
    deleteAnswer = { status: 204 };
    await press(tree, 'account-deletion-retry');
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(deleteRequests()).toBe(1);

    repairErase();
    await press(tree, 'account-deletion-retry');
    expect(deleteRequests()).toBe(1);
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(has(tree, 'account-deletion-pending')).toBe(false);
    expect(currentRoute()).toBe('chats');
    expect(has(tree, 'legacy-ai-notice')).toBe(true);
    expect(wiped()).toBe(false);
  });
});

describe('Delete account from Settings › Account, against the real App', () => {
  test('start, then Keep my account: nothing is sent, nothing is erased, and the account stays open', async () => {
    deleteAnswer = { status: 204 };
    const tree = await renderApp();
    expect(currentRoute()).toBe('chats');
    await openAccount(tree);
    await press(tree, 'profile-sign-out');
    expect(has(tree, 'profile-sign-out-confirm')).toBe(true);
    expect(text(tree)).toContain('Deleting your account erases');
    await press(tree, 'profile-keep-signed-in');
    expect(has(tree, 'profile-sign-out-confirm')).toBe(false);
    expect(deleteRequests()).toBe(0);
    expect(wiped()).toBe(false);
    expect(currentRoute()).toBe('settings');
    expect(crypto.__keychain.has(MARKER)).toBe(false);
  });

  test('complete: the server confirms, this device is cleared, and the app returns to Welcome', async () => {
    deleteAnswer = { status: 204 };
    const tree = await renderApp();
    await deleteFromSettings(tree);
    expect(deleteRequests()).toBe(1);
    expect(currentRoute()).toBe('landing');
    expect(wiped()).toBe(true);
    expect(has(tree, 'account-deletion-pending')).toBe(false);
    expect(crypto.__keychain.has(MARKER)).toBe(false);
  });

  test('a completion that arrives after something else moved the route still ends on Welcome', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    deleteAnswer = { status: 204 };
    const realFetchImpl = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
      if (String(url).endsWith('/v1/account') && init?.method === 'DELETE') await held;
      return realFetchImpl(url, init);
    });
    try {
      const tree = await renderApp();
      await openAccount(tree);
      await press(tree, 'profile-sign-out');
      await press(tree, 'profile-sign-out-confirm');
      // Settings' own Back refuses while the request is out…
      await press(tree, 'settings-back');
      expect(currentRoute()).toBe('settings');
      expect(has(tree, 'profile-sign-out-confirm')).toBe(true);
      // …and when something other than a press moves the route meanwhile,
      // the account is still being deleted: its completion belongs to the
      // opening that asked, not to the route, and ends on Welcome.
      await ReactTestRenderer.act(async () => {
        (globalThis as unknown as { TacendumDevNav: (r: { name: string }) => void })
          .TacendumDevNav({ name: 'chats' });
      });
      expect(currentRoute()).toBe('chats');
      await ReactTestRenderer.act(async () => {
        release();
        for (let i = 0; i < 40; i++) await Promise.resolve();
      });
      await ReactTestRenderer.act(async () => {});
      expect(currentRoute()).toBe('landing');
      expect(wiped()).toBe(true);
      expect(has(tree, 'account-deletion-running')).toBe(false);
    } finally {
      fetchMock.mockImplementation(realFetchImpl);
    }
  });
});

describe('a delete from Settings that leaves its request stored hands over to the protected cover', () => {
  test('no answer: the cover offers Try again and Keep; Keep proven live stops every retry, across a restart', async () => {
    deleteAnswer = 'offline';
    const tree = await renderApp();
    expect(currentRoute()).toBe('chats');
    await deleteFromSettings(tree);
    expect(deleteRequests()).toBe(1);
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(has(tree, 'account-deletion-retry')).toBe(true);
    expect(has(tree, 'account-deletion-cancel')).toBe(true);
    expect(text(tree)).toContain(KEEP_NOTE);
    expect(has(tree, 'machine-deletion-panel')).toBe(false);

    // Keep while still offline keeps nothing.
    authAnswer = 'offline';
    await press(tree, 'account-deletion-cancel');
    expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'requested' });
    expect(text(tree)).toContain(KEEP_UNCHECKED);

    // Back online.
    authAnswer = { status: 200, body: SIGNED_IN };
    await press(tree, 'account-deletion-cancel');
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(has(tree, 'account-deletion-pending')).toBe(false);
    expect(currentRoute()).toBe('chats');

    deleteAnswer = { status: 204 };
    await restartApp();
    expect(deleteRequests()).toBe(1);
    expect(currentRoute()).toBe('chats');
    expect(wiped()).toBe(false);
  });

  test('a rate limit: the cover says how long to wait; Keep proven live stops every retry, across a restart', async () => {
    deleteAnswer = { status: 429, body: RATE_LIMITED, retryAfter: '40' };
    const tree = await renderApp();
    await deleteFromSettings(tree);
    expect(deleteRequests()).toBe(1);
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(text(tree)).toContain('Wait 40 s before trying again.');
    expect(text(tree)).not.toContain('a few changes a minute');

    await press(tree, 'account-deletion-cancel');
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(currentRoute()).toBe('chats');

    deleteAnswer = { status: 204 };
    await restartApp();
    expect(deleteRequests()).toBe(1);
    expect(currentRoute()).toBe('chats');
    expect(wiped()).toBe(false);
  });

  test('a refusal from Settings that this device cannot record takes the same protected cover, with no machine panel', async () => {
    markerCannotBeErased();
    const tree = await renderApp();
    // The delete's own write of the request works; only after the refusal
    // does secure storage refuse both the erase and the record.
    await openAccount(tree);
    await press(tree, 'profile-sign-out');
    markerCannotBeWritten();
    // The first write (the request itself) must go through, so let exactly
    // that one pass.
    let requestWritten = false;
    crypto.setSecret.mockImplementation(async (key: string, value: string) => {
      if (key === MARKER && requestWritten) throw new Error('secure storage refused');
      if (key === MARKER) requestWritten = true;
      return storage.set(key, value);
    });
    await press(tree, 'profile-sign-out-confirm');
    expect(deleteRequests()).toBe(1);
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(text(tree)).toContain(REFUSAL_UNSAVED_LINE);
    expect(has(tree, 'machine-deletion-panel')).toBe(false);
    expect(has(tree, 'legacy-ai-notice')).toBe(false);
  });
});

describe('"Keep my account" on the cover needs GET /v1/me to answer for the account', () => {
  async function coverOfAnUnansweredDelete(): Promise<ReactTestRenderer.ReactTestRenderer> {
    storeRequest();
    deleteAnswer = 'offline';
    const tree = await renderApp();
    expect(has(tree, 'account-deletion-cancel')).toBe(true);
    return tree;
  }

  test.each([
    ['refuses the new bearer', { status: 401, body: UNAUTHORIZED }],
    ['answers for another account', { status: 200, body: { userId: '01SYNTHET1C0THERACC0VNT00A' } }],
  ] as const)('a sign-in for the same ID, then GET /v1/me that %s, keeps nothing', async (_label, answer) => {
    const tree = await coverOfAnUnansweredDelete();
    meAnswer = answer;
    await press(tree, 'account-deletion-cancel');
    expect(signIns()).toEqual([expect.objectContaining({ expectedUserId: USER_ID })]);
    expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'requested' });
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(text(tree)).toContain(KEEP_UNCHECKED);
    expect(currentRoute()).not.toBe('chats');

    meAnswer = { status: 200, body: ME };
    await press(tree, 'account-deletion-cancel');
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(currentRoute()).toBe('chats');
  });

  test('the cover says what Keep does: it stops this device retrying, and cannot recall a deletion already accepted', async () => {
    const tree = await coverOfAnUnansweredDelete();
    expect(text(tree)).toContain(KEEP_NOTE);
  });

  test('a Try again and then a relock while Keep’s sign-in is answering: nothing sent for them, no bearer written, no check sent, nothing forgotten or opened', async () => {
    const os = driveAppState();
    try {
      await lock.setup('123456');
      storeRequest();
      deleteAnswer = 'offline';
      const tree = await renderApp();
      await unlockWithCode();
      expect(has(tree, 'account-deletion-cancel')).toBe(true);
      expect(deleteRequests()).toBe(1);

      let answer!: () => void;
      authHeld = new Promise<void>(resolve => {
        answer = resolve;
      });
      await press(tree, 'account-deletion-cancel');
      expect(signIns()).toEqual([expect.objectContaining({ expectedUserId: USER_ID })]);
      // Try again while Keep is checking sends nothing.
      deleteAnswer = { status: 204 };
      await press(tree, 'account-deletion-retry');
      expect(deleteRequests()).toBe(1);

      await os.relock();
      expect(currentRoute()).toBe('locked');
      answer();
      await ReactTestRenderer.act(async () => {
        for (let i = 0; i < 40; i++) await Promise.resolve();
      });

      expect(crypto.__keychain.get('authToken')).toBe('token-for-this-test');
      expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/v1/me'))).toHaveLength(0);
      expect(JSON.parse(crypto.__keychain.get(MARKER)!)).toMatchObject({ phase: 'requested' });
      expect(currentRoute()).toBe('locked');
      expect(deleteRequests()).toBe(1);
      expect(wiped()).toBe(false);
    } finally {
      os.restore();
    }
  });
});

describe('a stored deletion that names no account', () => {
  test('with no bearer, the cover offers erasing this device after two confirmations, and sends nothing', async () => {
    storeRequest(null);
    crypto.__keychain.delete('authToken');
    const tree = await renderApp();
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(text(tree)).toContain(STRANDED_LINE);
    expect(has(tree, 'account-deletion-cancel')).toBe(false);

    await press(tree, 'account-deletion-abandon');
    expect(text(tree)).toContain('Starting fresh does not confirm server deletion. The old account may still exist.');
    expect(wiped()).toBe(false);
    await press(tree, 'account-start-fresh-confirm');
    expect(wiped()).toBe(true);
    expect(crypto.__keychain.has(MARKER)).toBe(false);
    expect(has(tree, 'account-deletion-pending')).toBe(false);
    expect(currentRoute()).toBe('landing');
    expect(challenges()).toBe(0);
    expect(signIns()).toEqual([]);
    expect(deleteRequests()).toBe(0);
  });

  test('while a stored bearer may still work, the cover does not offer erasing this device', async () => {
    storeRequest(null);
    deleteAnswer = 'offline';
    const tree = await renderApp();
    expect(has(tree, 'account-deletion-pending')).toBe(true);
    expect(text(tree)).not.toContain(STRANDED_LINE);
    expect(has(tree, 'account-deletion-abandon')).toBe(false);
  });
});
