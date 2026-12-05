/**
 * The Rooms list's one-time notice that an earlier version left AI-agent
 * connections on this device.
 *
 *  - It shows while there is something worth acting on: a machine this
 *    device recorded, a contact noted when the old agent records were
 *    cleared, a saved prompt or a live sharing grant. A contact known only
 *    from AI-marked messages is too weak a guess to interrupt anyone with.
 *  - It shows once: Review opens Settings' "Old AI connections" and Not now
 *    dismisses it, and either answer persists across a remount.
 *  - Never in a duress session, and never without a route to review.
 *
 * The leftovers model runs for real over spied store reads; harness from
 * ChatListScreen.test.tsx.
 */

jest.mock('../src/ui/Avatar', () => ({
  Avatar: jest.fn(() => null),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Text } from 'react-native';
import * as api from '../src/api';
import * as db from '../src/db';
import { DEVICE_NOUN } from '../src/deviceNoun';
import { ChatListScreen } from '../src/screens/ChatListScreen';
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

const PROFILE: db.ProfileRow = {
  userId: '01FAKEPR0F1EXAMP1E00000000',
  registrationId: 7,
  displayName: 'Wren',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};
const MACHINE = '01MACH1NEZ3NDEKTSV4RRFFQ69';
const OTHER_MACHINE = '01S1BMACH1NEZ3NDEKTSV4RRFF';
/** The refusal notice when this device lists no machine it can disconnect. */
const UNSEEN_BODY = `This account still has a machine connected that this ${DEVICE_NOUN} has no record of. Retire it from the computer it runs on — the steps are in Tacendum’s source code: Settings › About › Source code. If you can’t, deleting this account has to wait for a change on Tacendum’s side.`;

/** This test's store for the dismissal, standing in for the profile key. */
let dismissedAt: number | null = null;

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  session.setMode('real');
  dismissedAt = null;
  jest.spyOn(db, 'loadLegacyNoticeDismissed').mockImplementation(async () => dismissedAt);
  jest.spyOn(db, 'saveLegacyNoticeDismissed').mockImplementation(async at => {
    dismissedAt = at;
  });
  jest.spyOn(db, 'listMachineRecords').mockResolvedValue([]);
  jest.spyOn(db, 'listRecognisedAgents').mockResolvedValue([]);
  jest.spyOn(db, 'listPossibleMachines').mockResolvedValue([]);
  jest.spyOn(db, 'listConsentedAgents').mockResolvedValue([]);
  jest.spyOn(db, 'listSavedPrompts').mockResolvedValue([]);
});

afterEach(async () => {
  jest.restoreAllMocks();
  session.setMode('real');
  await db.close();
});

async function renderList(
  /** null: the host wired no route to the Settings section. */
  onOpenLegacyAgents: jest.Mock | null = jest.fn(),
  deletionRefusedForMachines = false,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ChatListScreen
        profile={PROFILE}
        onOpenChat={jest.fn()}
        onOpenProfile={jest.fn()}
        onStartChat={jest.fn()}
        onStartRoom={jest.fn()}
        {...(onOpenLegacyAgents ? { onOpenLegacyAgents } : {})}
        deletionRefusedForMachines={deletionRefusedForMachines}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  await ReactTestRenderer.act(async () => {});
  return tree;
}
function has(tree: ReactTestRenderer.ReactTestRenderer, id: string): boolean {
  return tree.root.findAll(n => n.props.testID === id).length > 0;
}
async function press(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  await ReactTestRenderer.act(async () => {
    tree.root
      .find(n => n.props.testID === id && typeof n.props.onPress === 'function')
      .props.onPress();
  });
}
function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map(n => {
    const kids = n.props.children;
    return Array.isArray(kids) ? kids.join('') : String(kids ?? '');
  });
}
async function unmount(tree: ReactTestRenderer.ReactTestRenderer) {
  await ReactTestRenderer.act(() => tree.unmount());
}

const recordedMachine = () =>
  (db.listMachineRecords as jest.Mock).mockResolvedValue([
    { peerId: MACHINE, revoked: false },
  ]);

test('shown with something to act on, and it says so and offers Review and Not now', async () => {
  recordedMachine();
  const tree = await renderList();
  expect(has(tree, 'legacy-ai-notice')).toBe(true);
  expect(texts(tree)).toContain('Tacendum no longer works with AI agents');
  expect(texts(tree)).toContain('Disconnect what earlier versions set up.');
  expect(has(tree, 'legacy-ai-review')).toBe(true);
  expect(has(tree, 'legacy-ai-dismiss')).toBe(true);
  await unmount(tree);
});

test.each([
  ['a contact noted when the old agent records were cleared', 'shown', 'records'],
  ['a contact a saved prompt was written for', 'shown', 'prompts'],
  ['a contact known only from AI-marked messages', 'not shown', 'messages'],
] as const)('a possible machine from %s: %s', async (_label, outcome, source) => {
  (db.listPossibleMachines as jest.Mock).mockResolvedValue([
    { peerId: MACHINE, source },
  ]);
  const tree = await renderList();
  expect(has(tree, 'legacy-ai-notice')).toBe(outcome === 'shown');
  await unmount(tree);
});

test('nothing left: not shown', async () => {
  const tree = await renderList();
  expect(has(tree, 'legacy-ai-notice')).toBe(false);
  await unmount(tree);
});

test('Not now dismisses it, and it stays dismissed after a remount', async () => {
  recordedMachine();
  const first = await renderList();
  await press(first, 'legacy-ai-dismiss');
  expect(has(first, 'legacy-ai-notice')).toBe(false);
  expect(dismissedAt).not.toBeNull();
  await unmount(first);

  const second = await renderList();
  expect(has(second, 'legacy-ai-notice')).toBe(false);
  await unmount(second);
});

test('Review opens the Settings section, and the notice has then been shown once', async () => {
  recordedMachine();
  const open = jest.fn();
  const first = await renderList(open);
  await press(first, 'legacy-ai-review');
  expect(open).toHaveBeenCalledTimes(1);
  expect(has(first, 'legacy-ai-notice')).toBe(false);
  await unmount(first);

  const second = await renderList(open);
  expect(has(second, 'legacy-ai-notice')).toBe(false);
  await unmount(second);
});

test('in a duress session: not shown, and nothing is read', async () => {
  recordedMachine();
  session.setMode('duress');
  const tree = await renderList();
  expect(has(tree, 'legacy-ai-notice')).toBe(false);
  expect(db.listMachineRecords).not.toHaveBeenCalled();
  await unmount(tree);
});

test('without a route to review, not shown', async () => {
  recordedMachine();
  const tree = await renderList(null);
  expect(has(tree, 'legacy-ai-notice')).toBe(false);
  await unmount(tree);
});

describe('after the server refused to delete the account for its machines', () => {
  test('while a machine is left, the notice says so in place of the one-time one, with Review only', async () => {
    recordedMachine();
    dismissedAt = 1; // the one-time notice was answered long ago
    const open = jest.fn();
    const tree = await renderList(open, true);
    expect(has(tree, 'legacy-ai-notice')).toBe(true);
    expect(texts(tree)).toContain('Your account wasn’t deleted');
    expect(texts(tree)).toContain('Disconnect your machines first, then delete it again.');
    expect(texts(tree)).not.toContain('Tacendum no longer works with AI agents');
    expect(has(tree, 'legacy-ai-dismiss')).toBe(false);
    await press(tree, 'legacy-ai-review');
    expect(open).toHaveBeenCalledTimes(1);
    await unmount(tree);
  });

  test('a possible machine counts as one left', async () => {
    (db.listPossibleMachines as jest.Mock).mockResolvedValue([
      { peerId: MACHINE, source: 'messages' },
    ]);
    dismissedAt = 1;
    const tree = await renderList(jest.fn(), true);
    expect(texts(tree)).toContain('Your account wasn’t deleted');
    await unmount(tree);
  });

  test('with nothing on this device’s list to disconnect, it still shows, and says where that machine is retired', async () => {
    // A machine retired from here, and one a linked device recorded:
    // neither is anything this device can act on.
    (db.listMachineRecords as jest.Mock).mockResolvedValue([
      { peerId: MACHINE, revoked: true },
    ]);
    (db.listRecognisedAgents as jest.Mock).mockResolvedValue([
      { peerId: OTHER_MACHINE, source: 'sibling' },
    ]);
    dismissedAt = 1;
    const deleteRequest = jest
      .spyOn(api, 'apiDeleteAccount')
      .mockRejectedValue(new Error('not in this test'));
    const open = jest.fn();
    const tree = await renderList(open, true);
    expect(has(tree, 'legacy-ai-notice')).toBe(true);
    expect(texts(tree)).toContain('Your account wasn’t deleted');
    expect(texts(tree)).toContain(UNSEEN_BODY);
    expect(texts(tree)).not.toContain('Disconnect your machines first, then delete it again.');
    // Settings holds nothing to act on, so nothing leads there; and like the
    // other refusal, it is not dismissed: it stands while the refusal does.
    expect(has(tree, 'legacy-ai-review')).toBe(false);
    expect(has(tree, 'legacy-ai-dismiss')).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(deleteRequest).not.toHaveBeenCalled();
    await unmount(tree);
  });

  test('with nothing recorded at all, the same', async () => {
    dismissedAt = 1;
    const tree = await renderList(jest.fn(), true);
    expect(texts(tree)).toContain('Your account wasn’t deleted');
    expect(texts(tree)).toContain(UNSEEN_BODY);
    await unmount(tree);
  });

  test('records that cannot be read still show the refusal, with Review', async () => {
    (db.listMachineRecords as jest.Mock).mockRejectedValue(new Error('records unreadable'));
    dismissedAt = 1;
    const open = jest.fn();
    const tree = await renderList(open, true);
    expect(texts(tree)).toContain('Your account wasn’t deleted');
    expect(texts(tree)).toContain('Disconnect your machines first, then delete it again.');
    expect(texts(tree)).not.toContain(UNSEEN_BODY);
    await press(tree, 'legacy-ai-review');
    expect(open).toHaveBeenCalledTimes(1);
    await unmount(tree);
  });

  test('without a route to Settings, the refusal still shows, without Review', async () => {
    recordedMachine();
    dismissedAt = 1;
    const tree = await renderList(null, true);
    expect(texts(tree)).toContain('Your account wasn’t deleted');
    expect(has(tree, 'legacy-ai-review')).toBe(false);
    await unmount(tree);
  });

  test.each([
    ['a machine left to disconnect', true],
    ['nothing left on the list', false],
  ] as const)('in a duress session, it is not shown (%s), and nothing is read', async (_label, recorded) => {
    if (recorded) recordedMachine();
    session.setMode('duress');
    const tree = await renderList(jest.fn(), true);
    expect(has(tree, 'legacy-ai-notice')).toBe(false);
    expect(db.listMachineRecords).not.toHaveBeenCalled();
    await unmount(tree);
  });
});
