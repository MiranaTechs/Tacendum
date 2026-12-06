/**
 * A CONVERSATION WITH A RECOGNISED AI AGENT IS READ-ONLY.
 *
 * When one of this user's devices holds a record that the contact is an AI
 * agent — a machine this device recorded, a machine a linked device
 * recorded, or an agent the user allowed to receive their messages — nothing
 * new is sent to it, so the thread offers nothing that would send: no
 * composer, no photo, document or voice entry, no call buttons, no call
 * back, no reactions, Reply, Edit or "For everyone", and no Try again on a
 * failed row. Copy and Delete for me stay. A footer chosen by the record
 * says why and offers what can be done: Disconnect for this device's own
 * machine, nothing for a linked device's (only that device can), and Stop
 * sharing for a grant — after which the composer returns.
 *
 * A contact the app only guesses may be a machine (an AI-marked message,
 * say) keeps every control: a guess never locks a person out.
 *
 * Harness follows ChatThread.retry.test.tsx.
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Text } from 'react-native';
import * as db from '../src/db';
import * as legacyAgents from '../src/legacyAgents';
import { messaging } from '../src/messaging';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';
import { LEGACY_AGENTS_COPY } from '../src/ui/LegacyAgentsSection';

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

const T0 = new Date('2026-07-25T12:00:00').getTime();
const PEER = '01AGENTZ3NDEKTSV4RRFFQ69G5';

const THEIRS = {
  msgId: '01THEIRS',
  peerId: PEER,
  direction: 'in',
  body: 'the build passed',
  ts: T0,
  status: 'received',
  editedAt: null,
  deletedAt: null,
};
const MINE_SENT = {
  msgId: '01MINESENT',
  peerId: PEER,
  direction: 'out',
  body: 'thanks',
  ts: T0 + 30_000,
  status: 'sent',
  editedAt: null,
  deletedAt: null,
};
const MINE_FAILED = {
  msgId: '01MINEFAIL',
  peerId: PEER,
  direction: 'out',
  body: 'one more thing',
  ts: T0 + 60_000,
  status: 'error',
  editedAt: null,
  deletedAt: null,
};
const CALL = {
  cid: '01CA11Z3NDEKTSV4RRFFQ69G5F',
  peerId: PEER,
  direction: 'in',
  kind: 'audio',
  state: 'ended',
  reason: 'hangup',
  startedAt: T0 + 10_000,
  connectedAt: T0 + 11_000,
  endedAt: T0 + 20_000,
  lastSeenAt: T0 + 20_000,
  missed: 0,
};

let source: db.RecognisedAgentSource | undefined;

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  source = undefined;

  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    const s = String(sql);
    if (s.includes('FROM attachments')) return { rows: [] };
    if (s.includes('FROM call_log')) return { rows: [CALL] };
    if (s.includes('FROM messages')) {
      return { rows: [THEIRS, MINE_SENT, MINE_FAILED] };
    }
    return base(s, params);
  });

  jest
    .spyOn(messaging, 'recognisedAgentSource')
    .mockImplementation(id => (id === PEER ? source : undefined));
  jest.spyOn(messaging, 'isPeerBlocked').mockReturnValue(false);
  jest.spyOn(messaging, 'getSafetyNumber').mockResolvedValue(null);
  jest.spyOn(messaging, 'subscribe').mockImplementation(() => () => undefined);
  jest.spyOn(db, 'listMachineRecords').mockResolvedValue([]);
});

afterEach(async () => {
  await db.close();
  jest.restoreAllMocks();
});

async function renderThread(): Promise<{
  tree: ReactTestRenderer.ReactTestRenderer;
  onStartCall: jest.Mock;
}> {
  const onStartCall = jest.fn();
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ChatThreadScreen
        peerId={PEER}
        onBack={jest.fn()}
        onOpenPeerProfile={jest.fn()}
        onOpenPhoto={jest.fn()}
        onStartCall={onStartCall}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return { tree, onStartCall };
}

function byId(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(n => n.props.testID === id);
}
function has(tree: ReactTestRenderer.ReactTestRenderer, id: string): boolean {
  return byId(tree, id).length > 0;
}
function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map(n => {
    const kids = n.props.children;
    return Array.isArray(kids) ? kids.join('') : String(kids ?? '');
  });
}
async function press(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  await ReactTestRenderer.act(async () => {
    byId(tree, id)[0]!.props.onPress();
  });
}
/** Open a bubble's rail the way a long press does. */
async function longPress(tree: ReactTestRenderer.ReactTestRenderer, msgId: string) {
  await ReactTestRenderer.act(async () => {
    tree.root
      .findAll(
        n =>
          n.props.testID === `msg-${msgId}` &&
          typeof n.props.onLongPress === 'function',
      )[0]!
      .props.onLongPress();
  });
}
/** Every testID in the tree that starts with `prefix`. */
function idsStarting(tree: ReactTestRenderer.ReactTestRenderer, prefix: string): string[] {
  return tree.root
    .findAll(n => typeof n.props.testID === 'string' && n.props.testID.startsWith(prefix))
    .map(n => n.props.testID as string);
}

/** Every control that would send something, by testID. */
const SENDING_CONTROLS = [
  'composer-input',
  'composer-attach',
  'composer-mic',
  'composer-emoji',
  'start-call',
  'start-call-audio',
  `retry-${MINE_FAILED.msgId}`,
];

/** What the rails of an inbound and an outbound row offer. */
async function railOffers(tree: ReactTestRenderer.ReactTestRenderer) {
  await longPress(tree, THEIRS.msgId);
  const inbound = {
    react: idsStarting(tree, 'react-').length,
    reply: has(tree, `reply-${THEIRS.msgId}`),
    copy: has(tree, `copy-${THEIRS.msgId}`),
    remove: has(tree, `delete-${THEIRS.msgId}`),
  };
  await longPress(tree, MINE_SENT.msgId);
  const outbound = {
    edit: has(tree, `edit-${MINE_SENT.msgId}`),
    copy: has(tree, `copy-${MINE_SENT.msgId}`),
  };
  await press(tree, `delete-${MINE_SENT.msgId}`);
  const confirm = {
    forMe: has(tree, `delete-mine-${MINE_SENT.msgId}`),
    forEveryone: has(tree, `delete-everyone-${MINE_SENT.msgId}`),
  };
  return { inbound, outbound, confirm };
}

describe.each([
  ['a machine this device recorded', 'machine', LEGACY_AGENTS_COPY.footer.machine],
  ["a machine this account's linked device recorded", 'sibling', LEGACY_AGENTS_COPY.footer.sibling],
  ['an agent the user shares with', 'grant', LEGACY_AGENTS_COPY.footer.grant],
] as const)('a contact recognised as an AI agent from %s', (_label, recordSource, line) => {
  test('nothing that sends is offered: no composer, attachments, calls, call back, send actions or Try again', async () => {
    source = recordSource;
    const { tree, onStartCall } = await renderThread();
    expect(texts(tree)).toContain('Messages in this chat are end-to-end encrypted.');
    expect(texts(tree)).not.toContain('Messages and calls in this chat are end-to-end encrypted.');

    for (const id of SENDING_CONTROLS) expect([id, has(tree, id)]).toEqual([id, false]);
    expect(byId(tree, `msg-${THEIRS.msgId}`)[0].props.accessibilityActions)
      .not.toContainEqual(expect.objectContaining({ name: 'reply' }));
    // The photo, camera and document entries live behind the composer's
    // "+", which is gone; none of them is anywhere else, and neither is Send.
    for (const id of [
      'composer-send',
      'attach-library',
      'attach-camera',
      'attach-document',
      'attach-location',
    ]) {
      expect([id, has(tree, id)]).toEqual([id, false]);
    }
    expect(has(tree, 'agent-footer')).toBe(true);
    expect(texts(tree)).toContain(line);

    // The call record stays readable and calls nobody back.
    const callRow = tree.root.findAll(
      n => typeof n.props.accessibilityLabel === 'string' && /call/i.test(n.props.accessibilityLabel) && n.props.accessible === true,
    );
    expect(callRow.length).toBeGreaterThan(0);
    for (const node of callRow) expect(node.props.onPress).toBeUndefined();
    expect(onStartCall).not.toHaveBeenCalled();

    // The rail opens for what acts on this device only.
    const offers = await railOffers(tree);
    expect(offers.inbound).toEqual({ react: 0, reply: false, copy: true, remove: true });
    expect(offers.outbound).toEqual({ edit: false, copy: true });
    expect(offers.confirm).toEqual({ forMe: true, forEveryone: false });

    await ReactTestRenderer.act(() => tree.unmount());
  });
});

test("this device's own machine: Disconnect asks first, goes through the Settings call, and the footer then says it is done", async () => {
  source = 'machine';
  const disconnect = jest
    .spyOn(legacyAgents, 'disconnectMachine')
    .mockResolvedValue({ ok: true });
  const { tree } = await renderThread();

  await press(tree, 'agent-footer-disconnect');
  expect(texts(tree)).toContain(LEGACY_AGENTS_COPY.disconnectQuestion);
  expect(disconnect).not.toHaveBeenCalled();
  await press(tree, 'agent-footer-confirm');

  expect(disconnect).toHaveBeenCalledWith(PEER);
  expect(texts(tree)).toContain(LEGACY_AGENTS_COPY.footer.disconnected);
  expect(has(tree, 'agent-footer-disconnect')).toBe(false);
  // Still read-only: a retired machine is still a machine.
  expect(has(tree, 'composer-input')).toBe(false);

  await ReactTestRenderer.act(() => tree.unmount());
});

test("this device's own machine: a refused Disconnect says why and stays read-only", async () => {
  source = 'machine';
  jest
    .spyOn(legacyAgents, 'disconnectMachine')
    .mockResolvedValue({ ok: false, message: 'Not a machine you paired — nothing changed.' });
  const { tree } = await renderThread();

  await press(tree, 'agent-footer-disconnect');
  await press(tree, 'agent-footer-confirm');

  expect(texts(tree)).toContain('Not a machine you paired — nothing changed.');
  expect(texts(tree)).not.toContain(LEGACY_AGENTS_COPY.footer.disconnected);
  expect(has(tree, 'agent-footer-disconnect')).toBe(true);

  await ReactTestRenderer.act(() => tree.unmount());
});

test('a machine this device already retired says so, with nothing to press', async () => {
  source = 'machine';
  (db.listMachineRecords as jest.Mock).mockResolvedValue([{ peerId: PEER, revoked: true }]);
  const { tree } = await renderThread();

  expect(texts(tree)).toContain(LEGACY_AGENTS_COPY.footer.disconnected);
  expect(has(tree, 'agent-footer-disconnect')).toBe(false);

  await ReactTestRenderer.act(() => tree.unmount());
});

test("a linked device's machine: the footer says where to disconnect it and offers no button", async () => {
  source = 'sibling';
  const disconnect = jest.spyOn(legacyAgents, 'disconnectMachine');
  const { tree } = await renderThread();

  expect(texts(tree)).toContain(LEGACY_AGENTS_COPY.footer.sibling);
  expect(idsStarting(tree, 'agent-footer-').filter(id => id !== 'agent-footer-line')).toEqual([]);
  expect(disconnect).not.toHaveBeenCalled();

  await ReactTestRenderer.act(() => tree.unmount());
});

test('a granted agent: Stop sharing goes through, and the composer comes back', async () => {
  source = 'grant';
  const stop = jest.spyOn(legacyAgents, 'stopSharing').mockImplementation(async () => {
    // What a withdrawn grant does to the record.
    source = undefined;
    return { ok: true };
  });
  const { tree } = await renderThread();
  expect(has(tree, 'composer-input')).toBe(false);

  await press(tree, 'agent-footer-stop-sharing');

  expect(stop).toHaveBeenCalledWith(PEER);
  expect(has(tree, 'agent-footer')).toBe(false);
  expect(has(tree, 'composer-input')).toBe(true);
  expect(has(tree, 'start-call-audio')).toBe(true);

  await ReactTestRenderer.act(() => tree.unmount());
});

test('a granted agent: a Stop sharing that did not complete says so and keeps the conversation read-only', async () => {
  source = 'grant';
  jest
    .spyOn(legacyAgents, 'stopSharing')
    .mockResolvedValue({ ok: false, message: legacyAgents.STOP_SHARING_COPY.notRecorded });
  const { tree } = await renderThread();

  await press(tree, 'agent-footer-stop-sharing');

  expect(texts(tree)).toContain(legacyAgents.STOP_SHARING_COPY.notRecorded);
  expect(has(tree, 'agent-footer')).toBe(true);
  expect(has(tree, 'composer-input')).toBe(false);

  await ReactTestRenderer.act(() => tree.unmount());
});

test('a contact only guessed to be a machine keeps everything: composer, attachments, calls, send actions and Try again', async () => {
  // No record: the AI-marked row alone is a guess.
  source = undefined;
  const { tree, onStartCall } = await renderThread();

  expect(has(tree, 'agent-footer')).toBe(false);
  for (const id of SENDING_CONTROLS) expect([id, has(tree, id)]).toEqual([id, true]);
  await press(tree, 'composer-attach');
  for (const id of ['attach-library', 'attach-camera', 'attach-document']) {
    expect([id, has(tree, id)]).toEqual([id, true]);
  }
  // The call record calls back.
  const callBack = tree.root.findAll(
    n =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.endsWith('Call back.') &&
      typeof n.props.onPress === 'function',
  );
  expect(callBack.length).toBeGreaterThan(0);
  await ReactTestRenderer.act(async () => {
    callBack[0]!.props.onPress();
  });
  expect(onStartCall).toHaveBeenCalledWith('audio');
  const offers = await railOffers(tree);
  expect(offers.inbound.react).toBeGreaterThan(0);
  expect(offers.inbound.reply).toBe(true);
  expect(offers.outbound.edit).toBe(true);
  expect(offers.confirm).toEqual({ forMe: true, forEveryone: true });

  await ReactTestRenderer.act(() => tree.unmount());
});
