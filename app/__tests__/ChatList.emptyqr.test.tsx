/**
 * The empty chat list shows your QR code and writes nothing to disk.
 *
 * Show my QR code on an empty list draws the code from memory for someone to
 * scan. It offers no picture to send, so no file holding the ID is written to
 * a shared cache for a share sheet, and none needs cleaning up when the panel
 * closes: in the real workspace and in the decoy alike.
 *
 * Harness: the recorded op-sqlite fake (an empty chats table in each
 * workspace's file) and the tacendum-qr mock from jest.setup.js.
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { ChatListScreen } from '../src/screens/ChatListScreen';
import { QrPanel } from '../src/ui/QrPanel';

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
const nativeQr = jest.requireMock('tacendum-qr') as {
  encodePng: jest.Mock;
  writeSharePng: jest.Mock;
  clearSharePng: jest.Mock;
  __qr: { calls: { cleared: number }; reset: () => void };
};

const PROFILE: db.ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: 'Nat',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

async function open(workspace: db.Workspace): Promise<void> {
  await db.close();
  sqlite.reset();
  db.setWorkspace(workspace);
  await db.initDb();
}

beforeEach(() => {
  nativeQr.__qr.reset();
  nativeQr.encodePng.mockClear();
  nativeQr.writeSharePng.mockClear();
  nativeQr.clearSharePng.mockClear();
});

afterEach(async () => {
  await db.close();
  db.setWorkspace('real');
});

function pressable(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.find(
    n => n.props.testID === id && typeof n.props.onPress === 'function',
  );
}

describe.each(['real', 'decoy'] as const)('the empty chat list in the %s workspace', workspace => {
  test('Show my QR code draws the code, offers no picture, and writes and clears no file', async () => {
    await open(workspace);
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(
        <ChatListScreen
          profile={PROFILE}
          onOpenChat={jest.fn()}
          onOpenProfile={jest.fn()}
          onStartChat={jest.fn()}
        />,
      );
    });
    await ReactTestRenderer.act(async () => {});

    await ReactTestRenderer.act(async () => {
      pressable(tree, 'empty-show-qr').props.onPress();
    });
    // The code is drawn, in memory, from the open workspace's own ID.
    expect(tree.root.findByType(QrPanel).props.id).toBe(PROFILE.userId);
    expect(nativeQr.encodePng).toHaveBeenCalledTimes(1);
    expect(tree.root.findAll(n => n.props.testID === 'share-self-qr').length).toBe(0);

    // Closing it again.
    await ReactTestRenderer.act(async () => {
      pressable(tree, 'empty-show-qr').props.onPress();
    });
    expect(tree.root.findAllByType(QrPanel)).toHaveLength(0);

    expect(nativeQr.writeSharePng).not.toHaveBeenCalled();
    expect(nativeQr.clearSharePng).not.toHaveBeenCalled();
    expect(nativeQr.__qr.calls.cleared).toBe(0);

    ReactTestRenderer.act(() => tree.unmount());
  });
});
