/**
 * Nothing plays or presents after its visit has ended.
 *
 * Tapping a voice message or a document reads its bytes first and only then
 * hands them to the native player or the preview. If the person goes Back,
 * or the phone relocks, while that read is still out, the late answer must
 * not start audio over the chat list or present a preview over whatever is
 * on screen by then. Each case holds the read with a promise, ends the visit,
 * releases the read, and checks that nothing played or presented.
 *
 * Harness copied from ChatThread.voice.test.tsx.
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { ChatThreadScreen } from '../src/screens/ChatThreadScreen';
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

const audio = jest.requireMock('tacendum-audio') as { startPlayback: jest.Mock };
const attach = jest.requireMock('tacendum-attach') as { previewFile: jest.Mock };

const T0 = new Date('2026-07-25T12:00:00').getTime();

const VOICE_IN = {
  msgId: '01VOICEIN',
  peerId: 'peer-1',
  direction: 'in',
  body: JSON.stringify({ tcm: 'voice', att: 'blob-7', key: 'a2V5', dur: 9 }),
  ts: T0,
  status: 'received',
};

const FILE_IN = {
  msgId: '01FILEIN',
  peerId: 'peer-1',
  direction: 'in',
  body: JSON.stringify({
    tcm: 'file',
    att: 'blob-9',
    key: 'a2V5',
    name: 'lease-agreement.pdf',
    size: 4,
    mime: 'application/pdf',
  }),
  ts: T0 + 60_000,
  status: 'received',
};

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  jest.clearAllMocks();
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    if (String(sql).includes('FROM messages')) {
      return { rows: [VOICE_IN, FILE_IN] };
    }
    if (String(sql).includes('FROM attachments')) {
      const rows = [
        { msgId: VOICE_IN.msgId, direction: 'in', state: 'ready', dataB64: 'YXVkaW8=', b64len: 8 },
        { msgId: FILE_IN.msgId, direction: 'in', state: 'ready', dataB64: 'eA==', b64len: 4 },
      ];
      // One message's bytes when one is asked for; every row for a list read.
      const asked = Array.isArray(params) ? rows.filter(r => r.msgId === params[0]) : [];
      return { rows: asked.length > 0 ? asked : rows };
    }
    return base(sql, params);
  });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await db.close();
});

async function renderThread(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ChatThreadScreen
        peerId="peer-1"
        onBack={jest.fn()}
        onOpenPeerProfile={jest.fn()}
        onOpenPhoto={jest.fn()}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

/** Hold the tap's byte read for one message until `release`. */
function holdBytes(msgId: string): { arrived: Promise<void>; release: () => void } {
  const original = db.getAttachment;
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let arrive!: () => void;
  const arrived = new Promise<void>(resolve => {
    arrive = resolve;
  });
  jest.spyOn(db, 'getAttachment').mockImplementation(async (id, direction) => {
    const row = await original(id, direction);
    if (id === msgId) {
      arrive();
      await gate;
    }
    return row;
  });
  return { arrived, release };
}

function tapVoice(tree: ReactTestRenderer.ReactTestRenderer): void {
  const node = tree.root
    .findAllByProps({ testID: 'voice-01VOICEIN-in' })
    .find(n => n.props.onPress);
  node!.props.onPress();
}

function tapDocument(tree: ReactTestRenderer.ReactTestRenderer): void {
  const node = tree.root.findAll(
    n =>
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.includes('Document, lease-agreement.pdf') &&
      typeof n.props.onPress === 'function',
  )[0];
  node!.props.onPress();
}

async function settle(release: () => void): Promise<void> {
  await ReactTestRenderer.act(async () => {
    release();
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

test('a voice message whose bytes arrive after Back does not start playing', async () => {
  const held = holdBytes(VOICE_IN.msgId);
  const tree = await renderThread();
  await ReactTestRenderer.act(async () => tapVoice(tree));
  await held.arrived;
  await ReactTestRenderer.act(() => tree.unmount());

  await settle(held.release);

  expect(audio.startPlayback).not.toHaveBeenCalled();
});

test('a voice message whose bytes arrive after a relock does not start playing', async () => {
  const held = holdBytes(VOICE_IN.msgId);
  const tree = await renderThread();
  await ReactTestRenderer.act(async () => tapVoice(tree));
  await held.arrived;
  session.advanceEpoch();

  await settle(held.release);

  expect(audio.startPlayback).not.toHaveBeenCalled();
  await ReactTestRenderer.act(() => tree.unmount());
});

test('a document whose bytes arrive after Back opens no preview', async () => {
  const held = holdBytes(FILE_IN.msgId);
  const tree = await renderThread();
  await ReactTestRenderer.act(async () => tapDocument(tree));
  await held.arrived;
  await ReactTestRenderer.act(() => tree.unmount());

  await settle(held.release);

  expect(attach.previewFile).not.toHaveBeenCalled();
});

test('a document whose bytes arrive after a relock opens no preview', async () => {
  const held = holdBytes(FILE_IN.msgId);
  const tree = await renderThread();
  await ReactTestRenderer.act(async () => tapDocument(tree));
  await held.arrived;
  session.advanceEpoch();

  await settle(held.release);

  expect(attach.previewFile).not.toHaveBeenCalled();
  await ReactTestRenderer.act(() => tree.unmount());
});

test('while the visit lasts, the same taps play and preview', async () => {
  const tree = await renderThread();
  await ReactTestRenderer.act(async () => tapVoice(tree));
  await ReactTestRenderer.act(async () => tapDocument(tree));
  await ReactTestRenderer.act(async () => {});
  expect(audio.startPlayback).toHaveBeenCalledWith('YXVkaW8=');
  expect(attach.previewFile).toHaveBeenCalledWith('eA==', 'lease-agreement.pdf');
  await ReactTestRenderer.act(() => tree.unmount());
});
