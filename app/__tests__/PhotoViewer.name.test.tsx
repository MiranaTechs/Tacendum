/**
 * The photo viewer's sender slot names the AUTHENTICATED AUTHOR — never the
 * room. The route's peerId is the THREAD id, which in a room is the room's
 * ULID; the first version of this screen resolved the name from it, so a
 * photo Cara sent into "Family" was captioned with my rename of the ROOM, or
 * with the room's id fragment — the exact violation ("no screen renders a
 * room's id, and no author label is derived from anything but authorId").
 */

jest.mock('../src/db', () => ({
  getAttachment: jest.fn(),
  getMessage: jest.fn(),
  getChat: jest.fn(),
}));
jest.mock('../src/messaging', () => ({
  messaging: { subscribe: jest.fn(() => () => undefined) },
}));

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { invalidatePhotoViewerReads } from '../src/photoParentDeletion';
import { messaging } from '../src/messaging';
import { PhotoViewerScreen } from '../src/screens/PhotoViewerScreen';
import { ThemeProvider, themeTokens } from '../src/theme';
import { Icon } from '../src/ui/Icon';

const getAttachment = db.getAttachment as jest.MockedFunction<typeof db.getAttachment>;
const getMessage = db.getMessage as jest.MockedFunction<typeof db.getMessage>;
const getChat = db.getChat as jest.MockedFunction<typeof db.getChat>;

const ROOM = '01ROOMROOMROOMROOMROOMROOM';
const AUTHOR = '01CARACARACARACARACARACARA';
const PEER = '01PEERPEERPEERPEERPEERPEER';
const MSG = '01MSGMSGMSGMSGMSGMSGMSGMSG';
const T0 = new Date('2026-07-25T12:00:00').getTime();

function messageRow(over: Partial<{ peerId: string; authorId: string | null }>): db.MessageRow {
  return {
    msgId: MSG,
    peerId: over.peerId ?? PEER,
    direction: 'in',
    body: '',
    ts: T0,
    status: 'read',
    authorId: over.authorId ?? null,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  getAttachment.mockResolvedValue({
    msgId: MSG,
    direction: 'in',
    state: 'ready',
    dataB64: 'QUJD',
    w: 4,
    h: 3,
  } as never);
  getChat.mockResolvedValue(null);
});

async function renderViewer(peerId: string, selfId?: string): Promise<string> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <PhotoViewerScreen
        msgId={MSG}
        direction="in"
        peerId={peerId}
        selfId={selfId}
        onClose={jest.fn()}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  const rendered = JSON.stringify(tree.toJSON());
  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
  return rendered;
}

it('a room photo is captioned with its AUTHOR, resolved from the author’s chat row', async () => {
  getMessage.mockResolvedValue(messageRow({ peerId: ROOM, authorId: AUTHOR }));
  getChat.mockResolvedValue({ peerId: AUTHOR, displayName: 'Cara', localName: null } as never);

  const rendered = await renderViewer(ROOM);

  expect(getChat).toHaveBeenCalledWith(AUTHOR);
  expect(getChat).not.toHaveBeenCalledWith(ROOM);
  expect(rendered).toContain('Cara');
});

it('an unnamed author degrades to THEIR id fragment — never the room’s', async () => {
  getMessage.mockResolvedValue(messageRow({ peerId: ROOM, authorId: AUTHOR }));

  const rendered = await renderViewer(ROOM);

  expect(rendered).toContain(AUTHOR.slice(-8));
  expect(rendered).not.toContain(ROOM.slice(-8));
});

it('a peer self-named "You" is refused the sender slot', async () => {
  // 'You' in this bar means MY photo (direction out); a profile card must
  // not be able to occupy it over an incoming one.
  getMessage.mockResolvedValue(messageRow({ peerId: ROOM, authorId: AUTHOR }));
  getChat.mockResolvedValue({ peerId: AUTHOR, displayName: 'You', localName: null } as never);

  const rendered = await renderViewer(ROOM);

  expect(rendered).toContain(AUTHOR.slice(-8));
  expect(rendered).not.toContain('"You"');
});

it('a history-shared copy of MY OWN photo says "You", not my id fragment', async () => {
  // History sharing relays my room message back as direction 'in' with
  // authorId = me; the thread's nameFor labels that row "You" and this bar
  // must agree — my own id has no chat row, so without the selfId check the
  // caption degrades to my ULID tail.
  const SELF = '01SELFSELFSELFSELFSELFSELF';
  getMessage.mockResolvedValue(messageRow({ peerId: ROOM, authorId: SELF }));

  const rendered = await renderViewer(ROOM, SELF);

  expect(rendered).toContain('You');
  expect(rendered).not.toContain(SELF.slice(-8));
});

it('no name is painted from the THREAD id while the message row is loading', async () => {
  // The route's peerId is the thread — in a room, the room's ULID. A frame
  // rendered before getMessage resolves must say "Photo", never the room's
  // fragment, and never a name fetched for the wrong id.
  getMessage.mockReturnValue(new Promise(() => undefined) as never);

  const rendered = await renderViewer(ROOM);

  expect(rendered).not.toContain(ROOM.slice(-8));
  expect(rendered).toContain('Photo');
});

it('a 1:1 photo still names the peer, my label outranking their card', async () => {
  getMessage.mockResolvedValue(messageRow({ peerId: PEER, authorId: null }));
  getChat.mockResolvedValue({ peerId: PEER, displayName: 'Helen R.', localName: 'Mum' } as never);

  const rendered = await renderViewer(PEER);

  expect(getChat).toHaveBeenCalledWith(PEER);
  expect(rendered).toContain('Mum');
  expect(rendered).not.toContain('Helen R.');
});

it('a mounted viewer cannot show a photo that finishes loading after retraction', async () => {
  const photo = { msgId: MSG, direction: 'in' as const, state: 'ready' as const,
    dataB64: 'QUJD', w: 4, h: 3 };
  getMessage.mockResolvedValue(messageRow({ peerId: ROOM, authorId: AUTHOR }));
  getAttachment.mockResolvedValue({ ...photo, state: 'pending', dataB64: null });
  let refresh!: () => void;
  jest.mocked(messaging.subscribe).mockImplementation(listener => {
    refresh = listener;
    return () => undefined;
  });
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <PhotoViewerScreen msgId={MSG} direction="in" peerId={ROOM} onClose={jest.fn()} />,
    );
  });

  getMessage.mockResolvedValue({ ...messageRow({ peerId: ROOM, authorId: AUTHOR }), deletedAt: Date.now() });
  getAttachment.mockResolvedValue(photo);
  await ReactTestRenderer.act(async () => refresh());

  expect(JSON.stringify(tree.toJSON())).not.toContain('data:image/jpeg;base64,QUJD');
  await ReactTestRenderer.act(() => tree.unmount());
});

it.each(['retraction', 'expiry', 'unreadable parent'] as const)(
  'does not publish a photo when the sender lookup finishes after %s',
  async change => {
    const row = messageRow({ peerId: ROOM, authorId: AUTHOR });
    getMessage.mockResolvedValue(row);
    let finish!: (chat: db.ChatRow) => void;
    getChat.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <PhotoViewerScreen msgId={MSG} direction="in" peerId={ROOM} onClose={jest.fn()} />,
      );
    });
    try {
      expect(getChat).toHaveBeenCalledWith(AUTHOR);
      expect(JSON.stringify(tree.toJSON())).not.toContain('data:image/jpeg;base64,QUJD');
      if (change === 'retraction') getMessage.mockResolvedValue({ ...row, deletedAt: Date.now() });
      if (change === 'expiry') getMessage.mockResolvedValue(null);
      if (change === 'unreadable parent') getMessage.mockRejectedValue(new Error('unreadable'));

      await ReactTestRenderer.act(async () => {
        finish({ peerId: AUTHOR, displayName: 'Cara' } as db.ChatRow);
      });

      expect(JSON.stringify(tree.toJSON())).not.toContain('data:image/jpeg;base64,QUJD');
      expect(JSON.stringify(tree.toJSON())).not.toContain('Cara');
    } finally {
      await ReactTestRenderer.act(() => tree.unmount());
    }
  },
);

it('hides the displayed photo at deletion and discards an outstanding viewer read', async () => {
  const row = messageRow({ peerId: ROOM, authorId: AUTHOR });
  getMessage.mockResolvedValue(row);
  let refresh!: () => void;
  jest.mocked(messaging.subscribe).mockImplementation(listener => {
    refresh = listener;
    return () => undefined;
  });
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <PhotoViewerScreen msgId={MSG} direction="in" peerId={ROOM} onClose={jest.fn()} />,
    );
  });
  const image = () => tree.root.findAllByProps({ accessibilityRole: 'image' });
  try {
    expect(image().length).toBeGreaterThan(0);
    let finish!: (row: db.MessageRow) => void;
    getMessage.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await ReactTestRenderer.act(async () => refresh());
    ReactTestRenderer.act(() => invalidatePhotoViewerReads(MSG, 'out'));
    expect(image().length).toBeGreaterThan(0);

    ReactTestRenderer.act(() => invalidatePhotoViewerReads(MSG, 'in'));
    expect(image()).toHaveLength(0);
    await ReactTestRenderer.act(async () => finish(row));
    expect(image()).toHaveLength(0);
  } finally {
    await ReactTestRenderer.act(() => tree.unmount());
  }
});

it('a mounted photo viewer hides its image at the deadline without waiting for refresh', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  try {
    getMessage.mockResolvedValue({ ...messageRow({ peerId: ROOM, authorId: AUTHOR }),
      expiresAt: Date.now() + 1000 });
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <PhotoViewerScreen msgId={MSG} direction="in" peerId={ROOM} onClose={jest.fn()} />,
      );
    });
    expect(tree!.root.findAllByProps({ accessibilityRole: 'image' }).length).toBeGreaterThan(0);

    ReactTestRenderer.act(() => jest.advanceTimersByTime(1000));

    expect(tree!.root.findAllByProps({ accessibilityRole: 'image' })).toEqual([]);
  } finally {
    ReactTestRenderer.act(() => tree?.unmount());
    jest.useRealTimers();
  }
});

it('keeps the status bar on the viewer’s black: light glyphs, and a black bar where Android paints one', async () => {
  // A photo is media, and media is black in both appearances. The app's own
  // bar is white now (with dark glyphs), so without its own fill the viewer
  // showed a white strip on Android above a black photo. FALSIFYING CASE:
  // the old bar named `barStyle` only and fails the colour assertion.
  const { StatusBar } = require('react-native') as typeof import('react-native');
  getMessage.mockResolvedValue(messageRow({ peerId: PEER, authorId: null }));
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <PhotoViewerScreen msgId={MSG} direction="in" peerId={PEER} onClose={jest.fn()} />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  const bars = tree.root.findAllByType(StatusBar);
  expect(bars).toHaveLength(1);
  expect(bars[0]!.props.barStyle).toBe('light-content');
  expect(bars[0]!.props.backgroundColor).toBe(themeTokens('light').color.mediaBlack);
  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
});

test.each(['light', 'dark'] as const)('photo chrome takes its text and geometry from the tables in %s', async mode => {
  const t = themeTokens(mode);
  getMessage.mockResolvedValue(messageRow({}));
  getChat.mockResolvedValue({ peerId: PEER, displayName: 'A long name for the person who sent this photo' } as never);
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode}>
        <PhotoViewerScreen msgId={MSG} direction="in" peerId={PEER} onClose={jest.fn()} />
      </ThemeProvider>,
    );
  });
  const context = tree.root.findByProps({ testID: 'photo-context' });
  const [name, subtitle] = context.findAllByType(Text);
  expect(StyleSheet.flatten(name!.props.style)).toMatchObject({ ...t.type.rowTitle, color: t.color.mediaInk });
  expect(StyleSheet.flatten(subtitle!.props.style)).toMatchObject({ ...t.type.secondary, color: t.color.mediaInkMuted });
  for (const line of [name!, subtitle!]) {
    expect(line.props).toMatchObject({
      numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.7, maxFontSizeMultiplier: 1.6,
    });
  }
  const close = tree.root.findAllByProps({ testID: 'photo-close' }).find(n => n.props.style)!;
  expect(StyleSheet.flatten(close.props.style)).toMatchObject({ width: t.layout.touchTarget, height: t.layout.touchTarget });
  expect(close.findByType(Icon).props).toMatchObject({ size: t.layout.icon.header, color: t.color.mediaInk });
  let chrome = context.parent;
  while (chrome && !StyleSheet.flatten(chrome.props.style)?.borderBottomWidth) chrome = chrome.parent;
  const bar = StyleSheet.flatten(chrome?.props.style);
  expect(bar).toMatchObject({ minHeight: t.layout.headerHeight, paddingLeft: t.layout.gutter, borderBottomWidth: t.hairline });
  expect(bar).not.toHaveProperty('height');
  const rotate = tree.root.findAllByProps({ testID: 'photo-rotate' }).find(n => n.props.style)!;
  expect(StyleSheet.flatten(rotate.props.style)).toMatchObject({ minHeight: t.layout.touchTarget, minWidth: t.layout.touchTarget });
  expect(rotate.findByType(Text).props.maxFontSizeMultiplier).toBe(1.6);
  await ReactTestRenderer.act(() => tree.unmount());
});
