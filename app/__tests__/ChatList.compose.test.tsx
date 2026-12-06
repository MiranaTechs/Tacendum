/**
 * The chat list carries conversations; reaching someone new lives behind the
 * one New chat control, on its own surface. On iPhone and iPad that control
 * is a button at the trailing edge of the header; on Android it is the round
 * button at the bottom. The list must not render the compose furniture.
 * New chat reviews the ID before offering to open the chat.
 */

import React from 'react';
import { Platform, StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { ChatListScreen } from '../src/screens/ChatListScreen';
import { StartChatScreen } from '../src/screens/StartChatScreen';
import { themeTokens } from '../src/theme';
import { Icon } from '../src/ui/Icon';
import { HomeHeader } from '../src/ui/primitives';
import { QrPanel } from '../src/ui/QrPanel';
import { shareIdMessage } from '../src/peerId';
import { spellId } from '../src/person';
import { groupIdLines } from '../src/reachClassifier';
import {
  compactVisibleSurface,
  deriveSurfaceFacts,
} from '../src/visibleSurface';

const theme = themeTokens();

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
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: '',
  about: '',
  avatarB64: '',
  profileVersion: 0,
};

const PEER_ID = '01BX5ZZKBKACTAV9WEVGEMMVRZ';

/** What the fake `chats` table answers the list with: empty unless a test
 * puts a chat in it. */
const listed: { rows: Record<string, unknown>[] } = { rows: [] };

function chatRow(peerId: string, name: string): Record<string, unknown> {
  return {
    peerId,
    displayName: name,
    lastMessageAt: 1,
    lastMessageText: 'see you',
    about: null,
    avatarB64: null,
    profileVersion: null,
    safetyCheckedAt: null,
    localName: null,
    createdAt: 1,
    lastOpenedAt: null,
    identityChangedAt: null,
    safetyMismatchAt: null,
    pinnedAt: null,
  };
}

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  listed.rows = [];
  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    if (String(sql).includes('FROM chats ORDER BY')) return { rows: listed.rows };
    return base(sql, params);
  });
});

afterEach(async () => {
  await db.close();
});

async function render(
  element: React.ReactElement,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(element);
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function byId(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(n => n.props.testID === id);
}

function shownText(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map(n => {
      const kids = n.props.children;
      return Array.isArray(kids) ? kids.join('') : String(kids ?? '');
    })
    .join('\n');
}

/** The control itself, as a screen reader meets it: the pressable that
 * carries the button role (a Pressable's host View carries no `onPress`). */
function pressable(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.find(
    n =>
      n.props.testID === id &&
      typeof n.props.onPress === 'function' &&
      n.props.accessibilityRole === 'button',
  );
}

describe('ChatListScreen', () => {
  test('carries no compose furniture — reaching someone lives behind New chat', async () => {
    listed.rows = [chatRow(PEER_ID, 'Sam')];
    const onStartChat = jest.fn();
    const tree = await render(
      <ChatListScreen
        profile={PROFILE}
        onOpenChat={jest.fn()}
        onOpenProfile={jest.fn()}
        onStartChat={onStartChat}
      />,
    );

    expect(byId(tree, 'new-peer-input').length).toBe(0);
    expect(byId(tree, 'start-chat').length).toBe(0);
    const compose = pressable(tree, 'new-chat-header');
    await ReactTestRenderer.act(async () => {
      compose.props.onPress();
    });
    expect(onStartChat).toHaveBeenCalled();

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('on iPhone and iPad, New chat is a labelled 44pt button at the header’s trailing edge', async () => {
    listed.rows = [chatRow(PEER_ID, 'Sam')];
    const tree = await render(
      <ChatListScreen
        profile={PROFILE}
        onOpenChat={jest.fn()}
        onOpenProfile={jest.fn()}
        onStartChat={jest.fn()}
      />,
    );

    const header = tree.root.findByType(HomeHeader);
    const compose = pressable(tree, 'new-chat-header');
    // Inside the header, as its trailing control.
    expect(header.props.right).toBeTruthy();
    expect(
      header.findAll(
        n =>
          n.props.testID === 'new-chat-header' &&
          typeof n.props.onPress === 'function',
      ),
    ).toHaveLength(1);
    expect(compose.props.accessibilityRole).toBe('button');
    expect(compose.props.accessibilityLabel).toBe('New chat');
    const box = StyleSheet.flatten(compose.props.style({ pressed: false })) as {
      width?: number;
      height?: number;
    };
    expect(box.width).toBe(theme.layout.touchTarget);
    expect(box.height).toBe(theme.layout.touchTarget);
    expect(compose.findByType(Icon).props.name).toBe('create-outline');
    // One compose control: the round button is Android's alone.
    expect(byId(tree, 'new-chat-fab')).toHaveLength(0);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('on Android, New chat stays the round button at the bottom, with the same icon and label', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    try {
      listed.rows = [chatRow(PEER_ID, 'Sam')];
      const onStartChat = jest.fn();
      const tree = await render(
        <ChatListScreen
          profile={PROFILE}
          onOpenChat={jest.fn()}
          onOpenProfile={jest.fn()}
          onStartChat={onStartChat}
        />,
      );

      const fab = pressable(tree, 'new-chat-fab');
      expect(fab.props.accessibilityRole).toBe('button');
      expect(fab.props.accessibilityLabel).toBe('New chat');
      expect(fab.findByType(Icon).props.name).toBe('create-outline');
      // No + character stands in for the icon any more.
      expect(fab.findAllByType(Text)).toHaveLength(0);
      expect(byId(tree, 'new-chat-header')).toHaveLength(0);
      expect(tree.root.findByType(HomeHeader).props.right ?? null).toBeNull();
      await ReactTestRenderer.act(async () => {
        fab.props.onPress();
      });
      expect(onStartChat).toHaveBeenCalledTimes(1);

      await ReactTestRenderer.act(() => {
        tree.unmount();
      });
    } finally {
      os.restore();
    }
  });

  test('an empty list says No chats yet in one sentence and offers New chat and Show my QR code, in place of the compose control', async () => {
    for (const os of ['ios', 'android'] as const) {
      const platform = jest.replaceProperty(Platform, 'OS', os);
      try {
        const onStartChat = jest.fn();
        const tree = await render(
          <ChatListScreen
            profile={PROFILE}
            onOpenChat={jest.fn()}
            onOpenProfile={jest.fn()}
            onStartChat={onStartChat}
          />,
        );

        const title = tree.root.find(
          n => n.props.accessibilityRole === 'header' && n.props.children === 'No chats yet',
        );
        expect(title).toBeTruthy();
        expect(shownText(tree)).toContain(
          'Scan someone’s QR code or share your ID to start a chat.',
        );
        // The labelled button of the empty state replaces both compose
        // controls: one way in, not two.
        expect(byId(tree, 'new-chat-header')).toHaveLength(0);
        expect(byId(tree, 'new-chat-fab')).toHaveLength(0);
        const start = pressable(tree, 'empty-new-chat');
        expect(start.props.accessibilityLabel).toBe('New chat');
        await ReactTestRenderer.act(async () => {
          start.props.onPress();
        });
        expect(onStartChat).toHaveBeenCalledTimes(1);
        const show = pressable(tree, 'empty-show-qr');
        expect(show.props.accessibilityRole).toBe('button');
        expect(show.props.accessibilityLabel).toBe('Show my QR code');
        expect(show.props.accessibilityState).toEqual({ expanded: false });
        // Nothing of the ID is drawn until it is asked for.
        expect(tree.root.findAllByType(QrPanel)).toHaveLength(0);

        await ReactTestRenderer.act(() => {
          tree.unmount();
        });
      } finally {
        platform.restore();
      }
    }
  });

  test('Show my QR code reveals the QR panel in place, with the ID in groups of four, Copy ID and Share ID — the ID pasteable end to end', async () => {
    const RN = require('react-native') as typeof import('react-native');
    const setString = jest
      .spyOn(RN.Clipboard, 'setString')
      .mockImplementation(() => {});
    const share = jest.spyOn(RN.Share, 'share').mockResolvedValue({
      action: 'sharedAction',
    } as never);
    const tree = await render(
      <ChatListScreen
        profile={PROFILE}
        onOpenChat={jest.fn()}
        onOpenProfile={jest.fn()}
        onStartChat={jest.fn()}
      />,
    );

    expect(byId(tree, 'empty-copy-id')).toHaveLength(0);
    await ReactTestRenderer.act(async () => {
      pressable(tree, 'empty-show-qr').props.onPress();
    });
    const toggle = pressable(tree, 'empty-show-qr');
    expect(toggle.props.accessibilityLabel).toBe('Hide my QR code');
    expect(toggle.props.accessibilityState).toEqual({ expanded: true });

    // The QR panel the profile uses, holding the bare ID.
    expect(tree.root.findByType(QrPanel).props.id).toBe(PROFILE.userId);
    // The ID written out in groups of four, and spelled for a voice.
    const written = tree.root.find(
      n => n.props.testID === 'empty-own-id' && n.type === Text,
    );
    expect(written.props.children).toBe(groupIdLines(PROFILE.userId));
    expect(written.props.accessibilityLabel).toBe(spellId(PROFILE.userId));

    const copy = byId(tree, 'empty-copy-id');
    expect(copy.length).toBeGreaterThan(0);
    await ReactTestRenderer.act(async () => {
      copy[0].props.onPress();
    });
    // The bare id, nothing around it — and no expiry: an id is an address,
    // not a secret (contrast pasteboard.ts, which exists for credentials).
    expect(setString).toHaveBeenCalledWith(PROFILE.userId);
    expect(byId(tree, 'empty-id-copied').length).toBeGreaterThan(0);
    // The same sentence New chat and the profile say after a copy.
    expect(byId(tree, 'empty-id-copied')[0].props.message).toBe(
      'Copied. Paste it into a message or read it aloud in groups of four characters.',
    );

    await ReactTestRenderer.act(async () => {
      byId(tree, 'empty-share-id')[0].props.onPress();
    });
    const content = share.mock.calls[0]![0] as { message?: string; url?: string };
    // Text only, never a link, and the same text every surface shares.
    expect(content.url).toBeUndefined();
    expect(content.message).toBe(
      `My Tacendum ID\n${PROFILE.userId}\nIn Tacendum, tap New chat and paste this ID to message me.`,
    );
    expect(content.message).toBe(shareIdMessage(PROFILE.userId));
    expect(content.message!.split('\n')).toContain(PROFILE.userId);

    // A second press puts it away again.
    await ReactTestRenderer.act(async () => {
      pressable(tree, 'empty-show-qr').props.onPress();
    });
    expect(tree.root.findAllByType(QrPanel)).toHaveLength(0);
    expect(byId(tree, 'empty-copy-id')).toHaveLength(0);

    setString.mockRestore();
    share.mockRestore();
    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('the chats route is covered during capture at least as well as the routes that already show the ID', () => {
    // The precondition for drawing the ID and its QR code on the empty list.
    const none = { call: { name: 'idle', call: null }, groupCall: null };
    const facts = (name: 'chats' | 'profile' | 'newChat') =>
      deriveSurfaceFacts(compactVisibleSurface({ name }, none));
    expect(facts('chats').captureCoverApplies).toBe(true);
    expect(facts('chats')).toEqual(facts('profile'));
    expect(facts('chats')).toEqual(facts('newChat'));
  });
});

describe('StartChatScreen', () => {
  test('owns the field, the id, and catches your own id before it is sent', async () => {
    const tree = await render(
      <StartChatScreen
        profile={PROFILE}
        onBack={jest.fn()}
        onOpenChat={jest.fn()}
        onOpenAccountEmail={jest.fn()}
      />,
    );

    expect(byId(tree, 'new-peer-input').length).toBeGreaterThan(0);
    // Your own id is on this surface too, behind My ID (kept: the screen
    // is for reaching THEM).
    expect(byId(tree, 'self-user-id').length).toBe(0);
    await ReactTestRenderer.act(async () => {
      byId(tree, 'show-self-id')[0].props.onPress();
    });
    expect(byId(tree, 'self-user-id').length).toBeGreaterThan(0);

    // The honesty sentence is still reachable on this surface — behind the
    // screen's ⓘ since build 33, because teaching copy lives behind an ⓘ
    // (a standing design rule). It still claims "no public directory"
    // (true, structurally) and names the classes this binary can find.
    const texts = () =>
      tree.root
        .findAllByType(require('react-native').Text)
        .map(n =>
          Array.isArray(n.props.children)
            ? n.props.children.join('')
            : String(n.props.children ?? ''),
        );
    expect(texts().some(s => s.includes('no public directory'))).toBe(false);
    await ReactTestRenderer.act(async () => {
      byId(tree, 'start-chat-info')
        .find(n => typeof n.props.onPress === 'function')!
        .props.onPress();
    });
    expect(texts().some(s => s.includes('no public directory'))).toBe(true);
    // The help names only the lookup classes available in this build.
    const { USERNAME_UI_ENABLED } = require('../src/usernameUi') as typeof import('../src/usernameUi');
    expect(
      texts().some(s =>
        s.includes(
          USERNAME_UI_ENABLED
            ? 'the exact username or email of someone who chose to be found'
            : 'the exact email of someone who chose to be found',
        ),
      ),
    ).toBe(true);

    // Your own ID is caught BEFORE the commit since build 33:
    // the self notice shows and there is no button; the go key explains.
    await ReactTestRenderer.act(async () => {
      byId(tree, 'new-peer-input')[0].props.onChangeText(PROFILE.userId);
    });
    expect(byId(tree, 'start-chat-self').length).toBeGreaterThan(0);
    expect(byId(tree, 'start-chat').length).toBe(0);
    await ReactTestRenderer.act(async () => {
      byId(tree, 'new-peer-input')[0].props.onSubmitEditing();
    });
    expect(byId(tree, 'start-chat-error').length).toBeGreaterThan(0);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('a fresh ID opens only after Message, without asking for a nickname', async () => {
    const onOpenChat = jest.fn();
    const tree = await render(
      <StartChatScreen
        profile={PROFILE}
        onBack={jest.fn()}
        onOpenChat={onOpenChat}
        onOpenAccountEmail={jest.fn()}
      />,
    );

    await ReactTestRenderer.act(async () => {
      byId(tree, 'new-peer-input')[0].props.onChangeText(PEER_ID);
    });
    expect(onOpenChat).not.toHaveBeenCalled();
    await ReactTestRenderer.act(async () => {
      byId(tree, 'start-chat')[0].props.onPress();
    });
    expect(byId(tree, 'peer-nickname-input')).toHaveLength(0);
    expect(onOpenChat).toHaveBeenCalledWith(PEER_ID);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });
});
