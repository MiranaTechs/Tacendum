import React from 'react';
import {
  AccessibilityInfo,
  Clipboard,
  Dimensions,
  ScrollView,
  Share,
  StyleSheet,
} from 'react-native';
import ReactTestRenderer, { type ReactTestInstance } from 'react-test-renderer';
import * as db from '../src/db';
import { shareIdMessage } from '../src/peerId';
import { spellId } from '../src/person';
import { StartChatScreen } from '../src/screens/StartChatScreen';
import { ThemeProvider, themeTokens } from '../src/theme';

jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));

const nativeQr = jest.requireMock('tacendum-qr') as {
  encodePng: jest.Mock;
  clearSharePng: jest.Mock;
  __qr: { reset: () => void };
};

const sqlite = (
  jest.requireMock('@op-engineering/op-sqlite') as {
    __sqlite: { reset: () => void };
  }
).__sqlite;

const theme = themeTokens();

const PROFILE: db.ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: '',
  about: '',
  avatarB64: '',
  profileVersion: 0,
};
const SELF = PROFILE.userId;

/** The preset's own window, restored after any test that resizes text. */
const PRESET_WINDOW = { width: 750, height: 1334, scale: 2, fontScale: 2 };

type Tree = ReactTestRenderer.ReactTestRenderer;

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  nativeQr.__qr.reset();
  nativeQr.encodePng.mockClear();
  nativeQr.clearSharePng.mockClear();
});

afterEach(async () => {
  jest.useRealTimers();
  Dimensions.set({ window: PRESET_WINDOW, screen: PRESET_WINDOW });
  jest.restoreAllMocks();
  await db.close();
});

async function render(mode: 'light' | 'dark' = 'light'): Promise<Tree> {
  let tree!: Tree;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode}>
        <StartChatScreen
          profile={PROFILE}
          onBack={jest.fn()}
          onOpenChat={jest.fn()}
          onOpenAccountEmail={jest.fn()}
        />
      </ThemeProvider>,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function hosts(tree: Tree, id: string): ReactTestInstance[] {
  return tree.root.findAll(n => n.props.testID === id && typeof n.type === 'string');
}

function has(tree: Tree, id: string): boolean {
  return hosts(tree, id).length > 0;
}

function control(tree: Tree, id: string): ReactTestInstance {
  const node = tree.root.findAll(
    n => n.props.testID === id && typeof n.props.onPress === 'function',
  )[0];
  if (!node) throw new Error(`no control with testID ${id}`);
  return node;
}

async function press(tree: Tree, id: string): Promise<void> {
  await ReactTestRenderer.act(async () => {
    control(tree, id).props.onPress();
  });
}

/** Let the next frame run (the scroll-to waits for one). */
async function nextFrame(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  });
}

/** Stand in a layout for the section, as the native layout pass would. */
async function layOut(tree: Tree, y: number): Promise<void> {
  const section = tree.root.findAll(
    n => n.props.testID === 'my-id-section' && typeof n.props.onLayout === 'function',
  )[0]!;
  await ReactTestRenderer.act(async () => {
    section.props.onLayout({ nativeEvent: { layout: { x: 0, y, width: 358, height: 72 } } });
  });
}

function scrollSpy(tree: Tree): jest.Mock {
  const scroll = tree.root.findByType(ScrollView);
  const spy = jest.fn();
  (scroll.instance as unknown as { scrollTo: unknown }).scrollTo = spy;
  return spy;
}

describe('collapsed on every visit', () => {
  test('the Show my QR code row keeps the ID and QR hidden until opened', async () => {
    const tree = await render();

    expect(has(tree, 'self-user-id')).toBe(false);
    expect(has(tree, 'self-qr-image')).toBe(false);
    expect(nativeQr.encodePng).not.toHaveBeenCalled();
    expect(has(tree, 'my-id-title')).toBe(false);
    expect(hosts(tree, 'show-self-id')[0]!.props.accessibilityHint).toBe('So someone can add you');
    expect(hosts(tree, 'show-self-id')[0]!.props.accessibilityState.expanded).toBe(false);
    expect(hosts(tree, 'show-self-id')[0]!.props.accessibilityLabel).toBe('Show my QR code');
  });
});

describe('one tap opens it all', () => {
  test.each(['light', 'dark'] as const)('in %s, the ID in groups with a break after the fourth, spelled for VoiceOver, and one encode of the QR', async mode => {
    const t = themeTokens(mode);
    const tree = await render(mode);
    await press(tree, 'show-self-id');

    const id = hosts(tree, 'self-user-id')[0]!;
    expect(id.props.children).toBe('01KY DBSS DJSP C9J0\nE5N2 AWMJ 5Y');
    expect(id.props.accessibilityLabel).toBe(spellId(SELF));
    expect(id.props.selectable).toBe(true);
    expect(id.props.maxFontSizeMultiplier).toBe(2);
    expect(has(tree, 'self-qr-image')).toBe(true);
    expect(nativeQr.encodePng).toHaveBeenCalledTimes(1);
    expect(nativeQr.encodePng.mock.calls[0]?.[0]).toBe(SELF);
    expect(hosts(tree, 'my-id-title')[0]!.props.accessibilityRole).toBe('header');
    expect(hosts(tree, 'my-id-title')[0]!.props.children).toBe('My ID');
    // The heading and the large, regular-weight ID have separate roles.
    expect(StyleSheet.flatten(hosts(tree, 'my-id-title')[0]!.props.style)).toMatchObject({
      ...t.type.sectionTitle,
      color: t.color.inkMuted,
    });
    expect(StyleSheet.flatten(id.props.style)).toMatchObject({
      ...t.type.idDisplay,
      color: t.color.inkStrong,
    });
    expect(hosts(tree, 'show-self-id')[0]!.props.accessibilityState.expanded).toBe(true);
    expect(hosts(tree, 'show-self-id')[0]!.props.accessibilityLabel).toBe('Hide my QR code');
    expect(hosts(tree, 'show-self-id')[0]!.props.accessibilityHint).toBeUndefined();
    expect(hosts(tree, 'show-self-id')[0]!.findAll(node => node.props.children === 'So someone can add you')).toHaveLength(0);
    // The buttons say what they carry.
    expect(control(tree, 'copy-self-id').props.label).toBe('Copy ID');
    expect(control(tree, 'share-self-id').props.label).toBe('Share ID');
  });

  test('Copy ID copies the bare ID and says so for three seconds', async () => {
    jest.useFakeTimers();
    const write = jest.spyOn(Clipboard, 'setString').mockImplementation(() => {});
    write.mockClear();
    const tree = await render();
    await press(tree, 'show-self-id');
    await press(tree, 'copy-self-id');

    expect(write).toHaveBeenCalledWith(SELF);
    expect(has(tree, 'self-id-copied')).toBe(true);
    expect(tree.root.findAll(node => typeof node.type === 'string' &&
      node.props.children === 'Copied. Paste it into a message or read it aloud in groups of four characters.'))
      .not.toHaveLength(0);
    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(2999);
    });
    expect(has(tree, 'self-id-copied')).toBe(true);
    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(has(tree, 'self-id-copied')).toBe(false);
  });

  test('Copy ID reports a clipboard failure without showing success', async () => {
    jest.spyOn(Clipboard, 'setString').mockImplementation(() => { throw new Error(); });
    const tree = await render();
    await press(tree, 'show-self-id');
    await press(tree, 'copy-self-id');
    expect(has(tree, 'self-id-copied')).toBe(false);
    expect(has(tree, 'self-id-copy-error')).toBe(true);
  });

  test('Share ID shares the ID as a message only, never a link', async () => {
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
    const tree = await render();
    await press(tree, 'show-self-id');
    await press(tree, 'share-self-id');

    const content = share.mock.calls[0]![0] as { message?: string; url?: string };
    expect(content).toEqual({ message: shareIdMessage(SELF) });
    expect(content.url).toBeUndefined();
  });

  test('closing takes the QR away and clears its share file', async () => {
    const tree = await render();
    await press(tree, 'show-self-id');
    expect(has(tree, 'self-qr-image')).toBe(true);
    await press(tree, 'show-self-id');

    expect(has(tree, 'self-qr-image')).toBe(false);
    expect(has(tree, 'self-user-id')).toBe(false);
    expect(nativeQr.clearSharePng).toHaveBeenCalled();
  });
});

describe('it fits large text and small targets', () => {
  test('Copy ID and Share ID stack once text is larger than 1.35x, and share a row below that', async () => {
    const big = { width: 390, height: 844, scale: 3, fontScale: 1.5 };
    Dimensions.set({ window: big, screen: big });
    const stacked = await render();
    await press(stacked, 'show-self-id');
    expect(StyleSheet.flatten(hosts(stacked, 'my-id-actions')[0]!.props.style).flexDirection).toBe(
      'column',
    );
    await ReactTestRenderer.act(async () => {
      stacked.unmount();
    });

    const normal = { width: 390, height: 844, scale: 3, fontScale: 1 };
    Dimensions.set({ window: normal, screen: normal });
    const row = await render();
    await press(row, 'show-self-id');
    expect(StyleSheet.flatten(hosts(row, 'my-id-actions')[0]!.props.style).flexDirection).toBe(
      'row',
    );
  });

  test('one accessible button covers the entire QR row', async () => {
    const tree = await render();
    const button = hosts(tree, 'show-self-id')[0]!;
    const row = hosts(tree, 'my-id-row')[0]!;
    expect(button.props.accessibilityRole).toBe('button');
    expect(StyleSheet.flatten(button.props.style).minHeight).toBeGreaterThanOrEqual(theme.layout.touchTarget);
    expect(row.props.accessibilityRole).toBeUndefined();
    expect(row.props.onPress).toBeUndefined();
  });
});

describe('every opening scrolls the section into view', () => {
  test('the QR row scrolls to the section top less 16, animated', async () => {
    const tree = await render();
    await layOut(tree, 640);
    const scroll = scrollSpy(tree);
    await press(tree, 'show-self-id');
    await nextFrame();

    expect(scroll).toHaveBeenCalledWith({ y: 624, animated: true });
  });

  test('Show my QR code in the self notice does the same, and not animated under Reduce Motion', async () => {
    // Replaced and put back by hand: the preset ships this as a mock with a
    // default answer, so a spy has no original to restore.
    const original = AccessibilityInfo.isReduceMotionEnabled;
    AccessibilityInfo.isReduceMotionEnabled = jest.fn(async () => true);
    try {
      const tree = await render();
      await layOut(tree, 700);
      const scroll = scrollSpy(tree);
      await ReactTestRenderer.act(async () => {
        hosts(tree, 'new-peer-input')[0]!.props.onChangeText(SELF);
      });
      await press(tree, 'start-chat-show-my-id');
      await nextFrame();

      expect(scroll).toHaveBeenCalledWith({ y: 684, animated: false });
      expect(has(tree, 'self-user-id')).toBe(true);
    } finally {
      AccessibilityInfo.isReduceMotionEnabled = original;
    }
  });
});
