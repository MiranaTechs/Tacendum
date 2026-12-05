/**
 * THE ANDROID BANNER NEVER ANNOUNCES A CONTROL SIGNAL.
 *
 * Android has no notification-service extension. A message reaches the app
 * over its own socket, and the app announces it through
 * `background.announceIncoming`, which hands the in-process native handler
 * (`TacendumMessagingModule.notifyMessage`) a preview line the app has already
 * computed. The Kotlin side never sees a message body, so whether a control
 * signal in the reserved `x.` namespace can reach an Android banner is decided
 * here, in JavaScript: the receive paths must drop it before a row is stored,
 * and only a stored row is ever announced.
 *
 * Every shared vector runs through the real receive paths with the platform
 * set to Android, the app in the background and the native module recorded:
 * one to one, inside a room message, inside a device leg, as relayed room
 * history and as a linked device's transcript. A reserved carrier reaches the
 * native module on no lane, however it is spaced, truncated or wrapped, and
 * leaves no row. An ordinary text that merely resembles one is announced on
 * the lanes that announce, with exactly the preview line the chat list shows.
 * The iOS notification-service extension reads the same vector file in its own
 * host check, so both platforms are held to one set of bodies.
 */

jest.mock('../src/ws', () => {
  const handlers: {
    frame?: (f: unknown) => void;
    state?: (s: string) => void;
  } = {};
  const state = { open: true };
  const calls = {
    start: jest.fn(),
    stop: jest.fn(),
    suspend: jest.fn(),
    send: jest.fn((_frame: unknown) => true),
  };
  class WsClient {
    onFrame(cb: (f: unknown) => void) {
      handlers.frame = cb;
    }
    onState(cb: (s: string) => void) {
      handlers.state = cb;
    }
    start(token: string) {
      calls.start(token);
    }
    stop() {
      calls.stop();
    }
    suspend() {
      calls.suspend();
    }
    send(frame: unknown) {
      return calls.send(frame) as boolean;
    }
    get isOpen() {
      return state.open;
    }
  }
  return {
    WsClient,
    setWsWakeScheduler: jest.fn(),
    __ws: { handlers, calls, state },
  };
});

jest.mock('../src/api', () => ({
  apiUploadKeys: jest.fn().mockRejectedValue(new Error('network in test')),
  apiGetPrekeyBundle: jest.fn().mockRejectedValue(new Error('network in test')),
  apiDeleteAccount: jest.fn().mockRejectedValue(new Error('network in test')),
  apiCreateAttachment: jest
    .fn()
    .mockRejectedValue(new Error('network in test')),
  apiGetAttachmentUrl: jest
    .fn()
    .mockRejectedValue(new Error('network in test')),
  uploadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
  downloadBlob: jest.fn().mockRejectedValue(new Error('network in test')),
  apiWsTicket: jest.fn().mockRejectedValue(new Error('network in test')),
}));

jest.mock('../src/decoy', () => ({
  syncDecoyProfile: jest.fn(async () => undefined),
}));

import { AppState, Platform } from 'react-native';
import * as db from '../src/db';
import {
  MENTION_MARK,
  UNSUPPORTED_TEXT,
  encodeEnvelope,
  previewFor,
} from '../src/envelope';
import { messaging } from '../src/messaging';
import { session } from '../src/session';

interface Vector {
  name: string;
  body: string;
  reserved: boolean;
  kind: string | null;
}
const { vectors } = require('./fixtures/reserved-carrier-vectors.json') as {
  vectors: Vector[];
};
const RESERVED = vectors.filter(v => v.reserved);
/** Text that only resembles a control: it does not open with the exact
 * sentinel, so no build reads it as structure. */
const RESEMBLING = vectors.filter(
  v => !v.reserved && v.body.trim() !== '' && !v.body.startsWith('{"tcm":'),
);

type Row = Record<string, unknown>;
interface Engine {
  prepare(sql: string): { all(...args: unknown[]): Row[] };
  close(): void;
}
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (p: string) => Engine;
};
interface FakeDb {
  name: string;
  execute: jest.Mock;
  close: jest.Mock;
}
const sqlite = jest.requireMock('@op-engineering/op-sqlite') as {
  open: (o: { name: string }) => FakeDb;
  __sqlite: { instances: Map<string, FakeDb>; reset: () => void };
};
const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
  decryptEnvelope: jest.Mock;
  hasSession: jest.Mock;
};
const ws = (
  jest.requireMock('../src/ws') as {
    __ws: {
      handlers: { frame?: (f: unknown) => void };
      calls: { send: jest.Mock };
    };
  }
).__ws;

let engine: Engine;
/** The mocked op-sqlite connection, rebound to Node's real SQLite, so the real
 * db.ts SQL runs under the real messaging.ts. */
function bindRealEngine(): void {
  engine = new DatabaseSync(':memory:');
  const instance = sqlite.open({ name: 'tacendum.sqlite' });
  instance.execute.mockImplementation(
    async (sql: unknown, params?: unknown[]) => {
      const args = (params ?? []).map(p => (p === undefined ? null : p));
      const rows = engine.prepare(String(sql)).all(...args);
      const changes = engine.prepare('SELECT changes() AS c').all()[0]!
        .c as number;
      return { rows, rowsAffected: changes };
    },
  );
}
const messageCount = (): number =>
  engine.prepare('SELECT COUNT(*) AS n FROM messages').all()[0]!.n as number;

/** `Platform.OS` and `AppState.currentState` are plain properties, so the test
 * stands on the Android side of the divergence with the app away. */
function setPlatform(os: 'android' | 'ios'): void {
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
}
function setAppState(state: 'active' | 'background'): void {
  Object.defineProperty(AppState, 'currentState', {
    value: state,
    configurable: true,
  });
}
const REAL_OS = Platform.OS as 'android' | 'ios';
const REAL_STATE = AppState.currentState as 'active';

/** What the Kotlin handler is handed: the only way a banner is posted. */
const notifyMessage = jest.fn(
  async (_payload: Record<string, unknown>) => 'full',
);
const removeMessageWake = jest.fn(async (_senderId: string, _wireMessageId: string) => {});
const replaceMessageWake = jest.fn(async (_payload: Record<string, unknown>) => 'sender');
function setNative(mod: unknown | null): void {
  const rn = require('react-native') as {
    NativeModules: Record<string, unknown>;
  };
  if (mod === null) delete rn.NativeModules.TacendumMessaging;
  else rn.NativeModules.TacendumMessaging = mod;
}

// Synthetic, ULID-shaped ids built from padded words.
const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const ME = pad('01ME');
const ANA = pad('01ANA'); // owner of the room
const BEN = pad('01BEN'); // a person in the room, with a second device
const BEN_DEVICE = pad('01BENPAD');
const MY_DEVICE = pad('01MYPAD'); // this account's own linked device
const ROOM = pad('01R00M');

let wireN = 0;
let idN = 0;
const freshId = (): string => pad(`01M${String(++idN).padStart(5, '0')}`);

async function flush(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

/** Decrypts to `text` and runs the full durable inbound path. */
async function deliver(text: string, from: string, wireId?: string): Promise<void> {
  crypto.decryptEnvelope.mockResolvedValue(text);
  ws.handlers.frame?.({
    type: 'msg',
    from,
    msgId: wireId ?? `01WIRE${String(++wireN).padStart(20, '0')}`,
    msgType: 'ciphertext',
    payload: 'AAAA',
    ts: 9_000 + wireN,
  });
  await flush();
}

const roomNew = JSON.stringify({
  tcm: 'grp.new',
  g: ROOM,
  nm: 'Project room',
  ms: [ANA, ME, BEN],
  n: 1,
});

type Lane = readonly [lane: string, send: (b: string) => Promise<void>];

/** The lanes on which an ordinary message is announced. */
const ANNOUNCING: readonly Lane[] = [
  ['one to one', b => deliver(b, BEN)],
  [
    'inside a room message',
    b =>
      deliver(
        JSON.stringify({
          tcm: 'grp.msg',
          g: ROOM,
          m: freshId(),
          rd: 'AAAAAAAAAAA',
          sq: 1,
          b,
        }),
        BEN,
      ),
  ],
  [
    'inside a device leg',
    b => deliver(JSON.stringify({ tcm: 'dev.msg', m: freshId(), b }), BEN_DEVICE),
  ],
];

/** The lanes that store a message without announcing it: relayed history is
 * an old conversation, and a sibling's transcript is this account's own. */
const QUIET: readonly Lane[] = [
  [
    'as relayed room history',
    b =>
      deliver(
        JSON.stringify({
          tcm: 'grp.hist',
          g: ROOM,
          n: 2,
          to: ME,
          c: 1,
          e: { m: freshId(), a: BEN, t: 8_000, b },
        }),
        ANA,
      ),
  ],
  [
    "in a linked device's transcript",
    b =>
      deliver(
        JSON.stringify({
          tcm: 'x.acct.sync',
          k: 'transcript',
          d: { peerId: BEN, msgId: freshId(), body: b, ts: 8_500 },
        }),
        MY_DEVICE,
      ),
  ],
];

beforeEach(async () => {
  setPlatform('android');
  setAppState('active');
  setNative({
    start: jest.fn().mockResolvedValue(undefined),
    stop: jest.fn().mockResolvedValue(undefined),
    captureNavIntent: jest.fn().mockResolvedValue(false),
    deviceIdle: jest.fn().mockResolvedValue(false),
    serviceRunning: jest.fn().mockResolvedValue(true),
    notifyMessage, removeMessageWake, replaceMessageWake,
  });
  messaging.stop();
  await db.close();
  crypto.__keychain.clear();
  sqlite.__sqlite.reset();
  crypto.decryptEnvelope.mockReset();
  crypto.hasSession.mockReset();
  crypto.hasSession.mockResolvedValue(true);
  ws.calls.send.mockClear();
  session.setMode('real');
  db.setWorkspace('real');
  bindRealEngine();
  crypto.__keychain.set('authToken', 'token-1');
  await db.initDb();
  await messaging.start(ME);
  await flush();
  await deliver(roomNew, ANA);
  await db.upsertPeerDevice({
    userId: BEN_DEVICE,
    anchorId: BEN,
    class: 'tablet',
    state: 'linked',
    identityKeyPub: '',
    certsJson: '',
    updatedAt: 1,
  });
  await db.upsertLinkedDevice({
    userId: MY_DEVICE,
    class: 'tablet',
    state: 'linked',
    updatedAt: 1,
    certsJson: '',
  });
  // Away from here on: announceIncoming announces nothing while the app is
  // in front of the person, exactly as a foreground app raises no banner.
  setAppState('background');
  notifyMessage.mockClear();
  removeMessageWake.mockClear();
  replaceMessageWake.mockClear();
});

afterEach(async () => {
  setAppState('active');
  messaging.stop();
  await db.close();
  engine.close();
  setNative(null);
  setPlatform(REAL_OS);
  setAppState(REAL_STATE);
});

it('the shared vectors hold reserved carriers and text that only resembles one', () => {
  // Precondition: without both, the cases below would pass by having nothing
  // to check.
  expect(RESERVED.length).toBeGreaterThanOrEqual(10);
  expect(RESEMBLING.length).toBeGreaterThanOrEqual(3);
  expect(RESEMBLING.some(v => v.body.startsWith('{"TCM":'))).toBe(true);
});

describe.each([...ANNOUNCING, ...QUIET])('%s', (_lane, send) => {
  it.each(RESERVED.map(v => [v.name, v] as const))(
    'a reserved carrier reaches no banner and leaves no row: %s',
    async (_name, v) => {
      const rows = messageCount();
      await send(v.body);
      expect(notifyMessage).not.toHaveBeenCalled();
      expect(messageCount()).toBe(rows);
    },
  );
});

describe.each(ANNOUNCING)('%s', (_lane, send) => {
  it.each(RESEMBLING.map(v => [v.name, v] as const))(
    'text that only resembles a control is stored and announced with its words: %s',
    async (_name, v) => {
      const rows = messageCount();
      await send(v.body);
      expect(messageCount()).toBe(rows + 1);
      expect(notifyMessage).toHaveBeenCalledTimes(1);
      expect(notifyMessage.mock.calls[0]![0]).toMatchObject({
        preview: previewFor(v.body),
        structured: false,
      });
      expect(previewFor(v.body)).toBe(v.body);
    },
  );
});

describe.each(QUIET)('%s', (_lane, send) => {
  it.each(RESEMBLING.map(v => [v.name, v] as const))(
    'text that only resembles a control is stored, and announced nowhere: %s',
    async (_name, v) => {
      const rows = messageCount();
      await send(v.body);
      expect(messageCount()).toBe(rows + 1);
      expect(notifyMessage).not.toHaveBeenCalled();
    },
  );
});

/**
 * A ROOM BANNER SAYS A FIXED LINE OR NOTHING OF THE MESSAGE.
 *
 * In a room the native handler puts the app's preview line on the banner
 * only when the app marks it `structured`; otherwise the banner says the
 * generic body. The rule on both platforms is that a room banner may say a
 * fixed line ("Location", "Members changed", the update notice) and never
 * anyone's words, so the mark must mean exactly that `previewFor` answered
 * with one of its fixed lines. A body that opens like structure but cannot be
 * read is previewed as its own bytes, and a reply, a mention or an agent's
 * message is previewed as its words: none of them is marked.
 */
const { readFileSync } = require('fs') as {
  readFileSync: (path: string, encoding: string) => string;
};
const { join } = require('path') as { join: (...parts: string[]) => string };
declare const __dirname: string;

/** The room arm of MessageNotifier.kt at the full level, which the next test
 * pins to the Kotlin source: the preview when marked, else the generic body. */
const GENERIC_BODY = 'New message';
const roomBannerBody = (payload: Record<string, unknown>): string =>
  payload.structured === true && payload.preview !== ''
    ? String(payload.preview)
    : GENERIC_BODY;

describe('a room banner on Android', () => {
  const room = ANNOUNCING[1]![1];
  const payload = (): Record<string, unknown> => {
    expect(notifyMessage).toHaveBeenCalledTimes(1);
    return notifyMessage.mock.calls[0]![0];
  };

  it('is drawn by a native room arm that shows the preview only when it is marked', () => {
    const kotlin = readFileSync(
      join(
        __dirname,
        '../android/app/src/main/java/com/miranatechnologies/tacendum/messaging/MessageNotifier.kt',
      ),
      'utf8',
    );
    expect(kotlin).toContain('if (structured && preview.isNotEmpty()) body = preview');
    expect(kotlin).toContain(`private const val GENERIC_BODY = "${GENERIC_BODY}"`);
  });

  it.each([
    ['a body cut off just after the start of its kind', '{"tcm":"x'],
    [
      'a body with a no-break space after the colon',
      '{"tcm": "x.approval","text":"run the tests"}',
    ],
    [
      'a reply',
      encodeEnvelope({ tcm: 'reply', ref: 'm1', ofs: false, text: 'meet at the station' }),
    ],
    [
      'a mention with words',
      encodeEnvelope({
        tcm: 'mention',
        text: `${MENTION_MARK} meet at the station`,
        who: [ME],
      }),
    ],
    [
      "an agent's words",
      encodeEnvelope({ tcm: 'msg', text: 'meet at the station', ai: true }),
    ],
  ])('carries none of the words of %s', async (_name, body) => {
    await room(body);
    const sent = payload();
    expect(sent.structured).toBe(false);
    expect(roomBannerBody(sent)).toBe(GENERIC_BODY);
  });

  it.each([
    ['a location', encodeEnvelope({ tcm: 'loc', lat: 9.03, lng: 38.74 }), 'Location'],
    ['a kind this build cannot read', '{"tcm":"xylophone"}', UNSUPPORTED_TEXT],
  ])('still says the fixed line for %s', async (_name, body, line) => {
    await room(body);
    const sent = payload();
    expect(sent).toMatchObject({ preview: line, structured: true });
    expect(roomBannerBody(sent)).toBe(line);
  });

  it('still hands over ordinary words unmarked, so the room arm shows the generic body', async () => {
    await room('see you at nine');
    const sent = payload();
    expect(sent).toMatchObject({ preview: 'see you at nine', structured: false });
    expect(roomBannerBody(sent)).toBe(GENERIC_BODY);
  });
});


test('a terminal control removes only its own wake, even with a legacy hash collision', async () => {
  const dropped = pad('01AQ');
  const real = pad('01B2');
  const hash = (id: string) => [...id].reduce((n, c) => Math.imul(1, Math.imul(31, n) + c.charCodeAt(0)), 0);
  expect(hash(dropped)).toBe(hash(real));
  await deliver('Lunch at noon', BEN, real);
  await deliver('{"tcm":"x.unknown"}', BEN, dropped);
  expect(removeMessageWake.mock.calls).toEqual([[BEN, dropped]]);
  expect(notifyMessage.mock.calls.map(([p]) => p.msgId)).toEqual([real]);
});

test('a failed durable decision and a parked Room message keep their wakes', async () => {
  const mark = jest.spyOn(db, 'markSeen').mockRejectedValue(new Error('store unavailable'));
  try {
    await deliver('{"tcm":"x.unknown"}', BEN, pad('FAILED'));
    expect(ws.calls.send).not.toHaveBeenCalledWith({ type: 'ack', msgId: pad('FAILED') });
  } finally {
    mark.mockRestore();
  }
  const wire = pad('PARKED');
  await deliver(JSON.stringify({
    tcm: 'grp.msg', g: pad('01NEWR00M'), m: freshId(),
    rd: 'AAAAAAAAAAA', sq: 1, b: 'Hello from the Room',
  }), BEN, wire);
  expect(ws.calls.send).toHaveBeenCalledWith({ type: 'ack', msgId: wire });
  expect(engine.prepare('SELECT wireId FROM pending_room_traffic WHERE wireId = ?').all(wire))
    .toHaveLength(1);
  expect(removeMessageWake).not.toHaveBeenCalled();
  expect(notifyMessage).not.toHaveBeenCalled();
});

test('real content received in the foreground can update its wake without a new banner', async () => {
  setAppState('active');
  const wire = pad('01FOREGROUND');
  await deliver('Lunch at noon', BEN, wire);
  expect(replaceMessageWake).toHaveBeenCalledWith(expect.objectContaining({
    from: BEN, msgId: wire, conversationId: BEN, messageId: wire,
  }));
  expect(removeMessageWake).not.toHaveBeenCalled();
  expect(notifyMessage).not.toHaveBeenCalled();
});


test('iOS can tie a generic Room push to the stored message after the drain', async () => {
  setPlatform('ios');
  const linkMessageNotice = jest.fn();
  setNative({ linkMessageNotice });
  const wire = pad('01W1RE');
  const messageId = freshId();
  await deliver(JSON.stringify({
    tcm: 'grp.msg', g: ROOM, m: messageId, rd: 'AAAAAAAAAAA',
    sq: 1, b: 'Lunch at noon',
  }), BEN, wire);
  expect(linkMessageNotice.mock.calls).toEqual([[BEN, wire, ROOM, `${BEN}.${messageId}`]]);
});
