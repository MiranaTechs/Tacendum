/**
 * A reviewed ID names a known chat or group before the Message press.
 * The label stays keyed to the ID it describes. The press reads again so
 * it never replaces a group conversation with a person row.
 */
jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));

jest.mock('../src/db', () => {
  const actual = jest.requireActual('../src/db');
  return {
    ...actual,
    getChat: jest.fn(async () => null),
    getGroup: jest.fn(async () => null),
  };
});

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { groupId } from '../src/reachClassifier';
import { StartChatScreen } from '../src/screens/StartChatScreen';
import { session } from '../src/session';

const dbMock = db as unknown as {
  getChat: jest.Mock;
  getGroup: jest.Mock;
};

const sqlite = (
  jest.requireMock('@op-engineering/op-sqlite') as {
    __sqlite: {
      reset: () => void;
      instances: Map<string, { execute: jest.Mock }>;
    };
  }
).__sqlite;

const PROFILE: db.ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: '',
  about: '',
  avatarB64: '',
  profileVersion: 0,
};

const PEER_ID = '01BX5ZZKBKACTAV9WEVGEMMVRZ';
/** PEER_ID with a different, still valid, last character: somebody else. */
const OTHER_ID = '01BX5ZZKBKACTAV9WEVGEMMVRY';
const ROOM_ID = '01JQZ8N4H3KDEKTSV4RRFFQ69G';

/** Every `INSERT INTO chats` the screen issued — the only honest evidence of
 * a write, because the fake answers every SELECT with no rows. Statement and
 * parameters both, because on this path what the write CANNOT do (restate an
 * origin, rename a row) is the property under test. */
function chatWrites(): { sql: string; params: unknown[] }[] {
  const writes: { sql: string; params: unknown[] }[] = [];
  for (const inst of sqlite.instances.values()) {
    for (const call of inst.execute.mock.calls) {
      const sql = String(call[0]);
      if (sql.includes('INSERT INTO chats')) {
        writes.push({ sql, params: (call[1] ?? []) as unknown[] });
      }
    }
  }
  return writes;
}

function chatInserts(): number {
  return chatWrites().length;
}

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  dbMock.getChat.mockReset().mockResolvedValue(null);
  dbMock.getGroup.mockReset().mockResolvedValue(null);
});

afterEach(async () => {
  await db.close();
  session.setMode('real');
});

async function render(
  onOpenChat: jest.Mock,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <StartChatScreen
        profile={PROFILE}
        onBack={jest.fn()}
        onOpenChat={onOpenChat}
        onOpenAccountEmail={jest.fn()}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function byId(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(
    n => n.props.testID === id && typeof n.type === 'string',
  );
}

/** The control itself. Harness change for build 33: PrimaryButton puts
 * testID and onPress on the composite AND its Pressable, so the first match
 * is taken rather than a `find`. */
function control(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(
    n => n.props.testID === id && typeof n.props.onPress === 'function',
  )[0]!;
}

/** Every string child under a node, in order. */
function textIn(node: ReactTestRenderer.ReactTestInstance): string {
  return node
    .findAll(n => typeof n.type === 'string')
    .flatMap(n => React.Children.toArray(n.props.children))
    .filter((c): c is string => typeof c === 'string')
    .join(' ');
}

/** Type a whole value in one change. */
async function type(tree: ReactTestRenderer.ReactTestRenderer, text: string): Promise<void> {
  await ReactTestRenderer.act(async () => {
    byId(tree, 'new-peer-input')[0]!.props.onChangeText(text);
  });
}

/** The action button's visible label and its spoken one, or null. */
function action(tree: ReactTestRenderer.ReactTestRenderer): { label: string; spoken: string } | null {
  const host = byId(tree, 'start-chat')[0];
  return host ? { label: textIn(host), spoken: host.props.accessibilityLabel } : null;
}

/** A promise this test settles by hand: a slow local read. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Type an id and press the button — the whole commit path. */
async function start(
  tree: ReactTestRenderer.ReactTestRenderer,
  id: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    byId(tree, 'new-peer-input')[0]!.props.onChangeText(id);
  });
  await ReactTestRenderer.act(async () => {
    control(tree, 'start-chat').props.onPress();
  });
  await ReactTestRenderer.act(async () => {});
}

async function unmount(tree: ReactTestRenderer.ReactTestRenderer) {
  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
}

function asking(tree: ReactTestRenderer.ReactTestRenderer): boolean {
  return byId(tree, 'peer-nickname-input').length > 0;
}

test('a friend you have already named opens straight into the chat', async () => {
  dbMock.getChat.mockResolvedValue({
    peerId: PEER_ID,
    localName: 'Mum',
    displayName: null,
  });
  const onOpenChat = jest.fn();
  const tree = await render(onOpenChat);

  await start(tree, PEER_ID);

  expect(onOpenChat).toHaveBeenCalledWith(PEER_ID);
  expect(asking(tree)).toBe(false);
  await unmount(tree);
});

test('scanning a named friend still fills in a provenance mark the row never had', async () => {
  // The row an INBOUND message opened carries introducedBy NULL, and so does
  // one that predates the column. `db.upsertChat` documents the fill-in as
  // deliberate — it "fills in only where nothing was recorded" — and this is
  // now the one path that can perform it for those rows, because the peer
  // profile has started SAYING how a chat began.
  dbMock.getChat.mockResolvedValue({
    peerId: PEER_ID,
    localName: 'Mum',
    displayName: null,
    introducedBy: null,
  });
  const tree = await render(jest.fn());

  await start(tree, PEER_ID);

  const writes = chatWrites();
  expect(writes.length).toBe(1);
  // The typed path's own mark, handed to the upsert.
  expect(writes[0]!.params[3]).toBe('manual');
  // And what the write must NOT do. No display name is offered, so the row's
  // own name cannot be touched; and the statement COALESCEs the column the
  // other way round, so a chat that already recorded an origin keeps it —
  // a re-scan can fill a hole, never restate a beginning.
  expect(writes[0]!.params[1]).toBeNull();
  expect(writes[0]!.sql).toContain(
    'introducedBy = COALESCE(chats.introducedBy, excluded.introducedBy)',
  );
  await unmount(tree);
});

test.each(['Sam', null])('an existing chat with no nickname opens without asking (shared name: %s)', async displayName => {
  dbMock.getChat.mockResolvedValue({ peerId: PEER_ID, localName: null, displayName });
  const onOpenChat = jest.fn();
  const tree = await render(onOpenChat);

  await start(tree, PEER_ID);

  expect(onOpenChat).toHaveBeenCalledWith(PEER_ID);
  expect(asking(tree)).toBe(false);
  expect(chatWrites()[0]?.params[1]).toBeNull();
  await unmount(tree);
});

test('a room ULID opens the room and never writes a person-shaped row over it', async () => {
  dbMock.getGroup.mockResolvedValue({
    groupId: ROOM_ID,
    ownerId: PROFILE.userId,
    name: 'Kitchen',
  });
  const onOpenChat = jest.fn();
  const tree = await render(onOpenChat);

  await start(tree, ROOM_ID);

  expect(onOpenChat).toHaveBeenCalledWith(ROOM_ID);
  expect(asking(tree)).toBe(false);
  // THE POINT: a room's row is its ULID, and a person-shaped row landing on
  // top of one is what strands queued fan-out legs.
  expect(chatInserts()).toBe(0);
  // A room is a room before it is a chat: the room read decides alone.
  expect(dbMock.getGroup).toHaveBeenCalledWith(ROOM_ID);
  await unmount(tree);
});

test('repeated Message presses during the local open write once and open once', async () => {
  const onOpenChat = jest.fn();
  const tree = await render(onOpenChat);
  await type(tree, PEER_ID);

  const read = deferred<null>();
  dbMock.getGroup.mockReturnValue(read.promise);
  const message = control(tree, 'start-chat');
  await ReactTestRenderer.act(async () => {
    message.props.onPress();
    message.props.onPress();
    expect(onOpenChat).not.toHaveBeenCalled();
    read.resolve(null);
  });

  expect(chatInserts()).toBe(1);
  expect(onOpenChat).toHaveBeenCalledTimes(1);
  expect(onOpenChat).toHaveBeenCalledWith(PEER_ID);
  expect(asking(tree)).toBe(false);
  await unmount(tree);
});

test('leaving during a local group read does not write or open a chat afterward', async () => {
  const onOpenChat = jest.fn();
  const tree = await render(onOpenChat);
  await type(tree, PEER_ID);

  const read = deferred<null>();
  dbMock.getGroup.mockReturnValueOnce(read.promise);
  await ReactTestRenderer.act(async () => {
    control(tree, 'start-chat').props.onPress();
  });
  await unmount(tree);
  await ReactTestRenderer.act(async () => {
    read.resolve(null);
  });

  expect(chatInserts()).toBe(0);
  expect(onOpenChat).not.toHaveBeenCalled();
});

test('a failed group read leaves an error instead of opening or upserting the reviewed ID', async () => {
  const onOpenChat = jest.fn();
  const tree = await render(onOpenChat);
  await type(tree, PEER_ID);

  dbMock.getGroup.mockRejectedValueOnce(new Error());
  await ReactTestRenderer.act(async () => {
    control(tree, 'start-chat').props.onPress();
  });

  expect(chatInserts()).toBe(0);
  expect(onOpenChat).not.toHaveBeenCalled();
  expect(textIn(byId(tree, 'start-chat-error')[0]!)).toBe('Couldn’t open this chat. Try again.');
  await unmount(tree);
});

test('a named friend’s full ID reads "Message", spoken with their name, before any press, with no write', async () => {
  dbMock.getChat.mockResolvedValue({ peerId: PEER_ID, localName: 'Mum', displayName: null });
  const tree = await render(jest.fn());
  await type(tree, PEER_ID);

  expect(action(tree)).toEqual({ label: 'Message', spoken: 'Message Mum' });
  expect(textIn(byId(tree, 'reach-status')[0]!)).toBe('You already have a chat with Mum');
  expect(chatInserts()).toBe(0);
  await unmount(tree);
});

test('a group’s ID reads "Message", and the hint names the group; a nameless group says One of your groups', async () => {
  dbMock.getGroup.mockResolvedValue({ groupId: ROOM_ID, ownerId: PROFILE.userId, name: 'Kitchen' });
  const tree = await render(jest.fn());
  await type(tree, ROOM_ID);

  // Keep the visible label first so the action can be invoked by voice.
  expect(action(tree)).toEqual({ label: 'Message', spoken: 'Message the group Kitchen' });
  expect(textIn(byId(tree, 'reach-status')[0]!)).toBe('Your group “Kitchen”');
  await unmount(tree);

  dbMock.getGroup.mockResolvedValue({ groupId: ROOM_ID, ownerId: PROFILE.userId, name: null });
  const nameless = await render(jest.fn());
  await type(nameless, ROOM_ID);
  expect(action(nameless)).toEqual({ label: 'Message', spoken: 'Message' });
  expect(textIn(byId(nameless, 'reach-status')[0]!)).toBe('One of your groups');
  expect(chatInserts()).toBe(0);
  await unmount(nameless);
});

test('stale label: replacing the last character of a named ID drops the name in that same render; a 27th character shows no button', async () => {
  const slow = deferred<null>();
  dbMock.getChat.mockImplementation(async (id: string) =>
    id === PEER_ID ? { peerId: PEER_ID, localName: 'Mum', displayName: null } : slow.promise,
  );
  const tree = await render(jest.fn());
  await type(tree, PEER_ID);
  expect(action(tree)).toEqual({ label: 'Message', spoken: 'Message Mum' });

  // A different complete ID whose own read has not answered yet.
  await type(tree, OTHER_ID);
  expect(action(tree)).toEqual({ label: 'Message', spoken: 'Message' });
  expect(textIn(tree.root)).not.toContain('Mum');

  await type(tree, `${OTHER_ID}X`);
  expect(action(tree)).toBeNull();
  expect(textIn(tree.root)).not.toContain('Mum');
  expect(textIn(tree.root)).not.toContain('Message');

  await ReactTestRenderer.act(async () => {
    slow.resolve(null);
  });
  await unmount(tree);
});

// Added for build 33: the local read is sequence-guarded, so a slow answer
// for an earlier visit to the same ID can never paint over the latest one.
test('an edit after a slow read never paints a stale label (sequence guard)', async () => {
  const first = deferred<unknown>();
  dbMock.getChat
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(null);
  const tree = await render(jest.fn());
  await type(tree, PEER_ID);
  await type(tree, OTHER_ID);
  await type(tree, PEER_ID);
  expect(action(tree)).toEqual({ label: 'Message', spoken: 'Message' });

  // The FIRST read for PEER_ID answers last, with a name it no longer has.
  await ReactTestRenderer.act(async () => {
    first.resolve({ peerId: PEER_ID, localName: 'Mum', displayName: null });
  });
  expect(action(tree)).toEqual({ label: 'Message', spoken: 'Message' });
  expect(textIn(tree.root)).not.toContain('Mum');
  await unmount(tree);
});


const OLD_PEERS = Array.from('0123456789ABCDEFGHJKMNPQRSTVWXYZ', first =>
  first + PEER_ID.slice(1),
);
const REAL_PEER = 'Y' + OTHER_ID.slice(1);
const MEMBER = 'Z' + OTHER_ID.slice(1);

function seedPeople(workspace: 'real' | 'decoy', ids: string[], member?: string) {
  const file = sqlite.instances.get(
    workspace === 'real' ? 'tacendum.sqlite' : 'tacendum-decoy.sqlite',
  )!;
  const chats = ids.map((peerId, i) => ({ peerId, localName: `Person ${i}` }));
  const base = file.execute.getMockImplementation()!;
  file.execute.mockImplementation((sql: string, params?: string[]) => {
    if (sql.includes('FROM chats ORDER BY')) return { rows: chats };
    if (sql.includes('FROM chats WHERE peerId = ?')) {
      return { rows: chats.filter(row => row.peerId === params?.[0]) };
    }
    if (member && sql.includes('FROM groups') && !params) {
      return { rows: [{ groupId: ROOM_ID, ownerId: PROFILE.userId, name: 'Kitchen' }] };
    }
    if (member && sql.includes('FROM group_members WHERE groupId = ?')) {
      return { rows: [{ memberId: member, writerId: PROFILE.userId, seq: 1, state: 'in' }] };
    }
    return base(sql, params);
  });
  dbMock.getChat.mockImplementation(jest.requireActual('../src/db').getChat);
}

async function openDecoy() {
  await db.close();
  session.advanceEpoch();
  session.setMode('duress');
  db.setWorkspace('decoy');
  await db.initDb();
}

test.each(['typed plain', 'typed in groups', 'pasted'])(
  'an issued peer and each stored decoy peer open their existing chat when %s',
  async entrance => {
    const onOpenChat = jest.fn();
    async function roundTrip(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
      await type(tree, '');
      const written = entrance === 'typed plain' ? id : groupId(id);
      if (entrance === 'pasted') {
        await type(tree, written);
        expect(textIn(tree.root)).toContain('Found one ID');
      } else {
        for (let length = 1; length <= written.length; length += 1) {
          await type(tree, written.slice(0, length));
        }
      }
      expect(action(tree)?.label).toBe('Message');
      expect(textIn(byId(tree, 'reach-status')[0]!)).toContain('You already have a chat with Person ');
      expect(onOpenChat).not.toHaveBeenCalled();
      await ReactTestRenderer.act(async () => control(tree, 'start-chat').props.onPress());
      expect(onOpenChat.mock.calls).toEqual([[id]]);
      onOpenChat.mockClear();
    }

    seedPeople('real', [PEER_ID]);
    const real = await render(onOpenChat);
    await roundTrip(real, PEER_ID);
    await unmount(real);

    await openDecoy();
    seedPeople('decoy', OLD_PEERS);
    const decoy = await render(onOpenChat);
    try {
      for (const id of OLD_PEERS) await roundTrip(decoy, id);
    } finally {
      await unmount(decoy);
    }
  },
  30_000,
);

test('only the open workspace supplies chat peers and group members', async () => {
  seedPeople('real', [REAL_PEER]);
  const onOpenChat = jest.fn();
  const tree = await render(onOpenChat);
  try {
    await type(tree, REAL_PEER);
    expect(action(tree)?.label).toBe('Message');

    await openDecoy();
    seedPeople('decoy', [OLD_PEERS[31]!], MEMBER);
    await type(tree, '');
    await type(tree, REAL_PEER);
    expect(action(tree)).toBeNull();

    await type(tree, groupId(MEMBER));
    expect(action(tree)?.label).toBe('Message');
    await ReactTestRenderer.act(async () => control(tree, 'start-chat').props.onPress());
    expect(onOpenChat.mock.calls).toEqual([[MEMBER]]);

    for (const unrelated of ['X' + OTHER_ID.slice(1), 'oliverjameswilliamsdavidxy']) {
      await type(tree, '');
      await type(tree, unrelated);
      expect(action(tree)).toBeNull();
    }
  } finally {
    await unmount(tree);
  }
});
