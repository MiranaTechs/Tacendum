/**
 * The Calls tab: every finished call, newest first, named and pictured from
 * the chats table at render time — and each row can redial or open the room.
 */

jest.mock('../src/db', () => ({
  listAllCalls: jest.fn(),
  listChats: jest.fn(),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import { CallsScreen } from '../src/screens/CallsScreen';

const listAllCalls = db.listAllCalls as jest.MockedFunction<typeof db.listAllCalls>;
const listChats = db.listChats as jest.MockedFunction<typeof db.listChats>;

const T0 = new Date('2026-07-25T12:00:00').getTime();

const CALL_A = {
  cid: '01CALLA0000000000000000001',
  peerId: 'peer-1',
  direction: 'in' as const,
  kind: 'audio' as const,
  state: 'ended' as const,
  reason: 'timeout',
  startedAt: T0 + 60_000,
  connectedAt: null,
  endedAt: T0 + 120_000,
  lastSeenAt: T0 + 120_000,
  missed: 1,
};
const CALL_B = {
  cid: '01CALLB0000000000000000002',
  peerId: 'peer-2',
  direction: 'out' as const,
  kind: 'video' as const,
  state: 'ended' as const,
  reason: 'hangup',
  startedAt: T0,
  connectedAt: T0 + 4_000,
  endedAt: T0 + 34_000,
  lastSeenAt: T0 + 34_000,
  missed: 0,
};

beforeEach(() => {
  jest.clearAllMocks();
  listAllCalls.mockResolvedValue([CALL_A, CALL_B]);
  listChats.mockResolvedValue([
    { peerId: 'peer-1', displayName: 'Ayana', localName: '', avatarB64: null },
    { peerId: 'peer-2', displayName: '', localName: 'Dawit', avatarB64: 'QUJD' },
  ] as never);
});

async function renderCalls(over: {
  onOpenChat?: jest.Mock;
  onCall?: jest.Mock;
} = {}): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <CallsScreen
        onOpenChat={over.onOpenChat ?? jest.fn()}
        onCall={over.onCall ?? jest.fn()}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function renderedText(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(require('react-native').Text)
    .map(n =>
      Array.isArray(n.props.children)
        ? n.props.children.join('')
        : String(n.props.children ?? ''),
    )
    .join('\n');
}

test('rows carry the NAME, the label, and the duration — never a raw id', async () => {
  const tree = await renderCalls();
  const text = renderedText(tree);

  expect(text).toContain('Ayana');
  expect(text).toContain('Dawit');
  expect(text).toContain('Missed audio call');
  expect(text).toContain('Outgoing video call');
  expect(text).toContain('0:30');
  expect(text).not.toContain('peer-1');
  expect(text).not.toContain('01CALLA');
});

test('each row says the direction and kind in words, with the duration after a comma and no arrow characters', async () => {
  const { StyleSheet, Text } = require('react-native') as typeof import('react-native');
  const theme = (require('../src/theme') as typeof import('../src/theme')).themeTokens();
  const tree = await renderCalls();
  const lines = tree.root
    .findAllByType(Text)
    .filter(n => n.props.numberOfLines === 1)
    .map(n =>
      Array.isArray(n.props.children)
        ? n.props.children.join('')
        : String(n.props.children ?? ''),
    );
  expect(lines).toContain('Missed audio call');
  expect(lines).toContain('Outgoing video call, 0:30');
  expect(renderedText(tree)).not.toMatch(/[↗↙⤫]/);

  // A missed call keeps the danger colour on its name; the words say it too.
  const name = (who: string) =>
    tree.root.findAll(n => n.type === Text && n.props.children === who)[0]!;
  expect(StyleSheet.flatten(name('Ayana').props.style).color).toBe(theme.color.danger);
  expect(StyleSheet.flatten(name('Dawit').props.style).color).not.toBe(theme.color.danger);
});

test('the row opens the room; the trailing button redials the same kind', async () => {
  const onOpenChat = jest.fn();
  const onCall = jest.fn();
  const tree = await renderCalls({ onOpenChat, onCall });

  const redial = tree.root
    .findAllByProps({ accessibilityRole: 'button' })
    .find(n => n.props.accessibilityLabel === 'Video call Dawit');
  expect(redial).toBeDefined();
  await ReactTestRenderer.act(async () => {
    redial!.props.onPress();
  });
  expect(onCall).toHaveBeenCalledWith('peer-2', 'video');

  const row = tree.root
    .findAllByProps({ accessibilityRole: 'button' })
    .find(n => String(n.props.accessibilityLabel ?? '').startsWith('Ayana,'));
  expect(row).toBeDefined();
  await ReactTestRenderer.act(async () => {
    row!.props.onPress();
  });
  expect(onOpenChat).toHaveBeenCalledWith('peer-1');
});

test('an empty log says so instead of rendering nothing, naming the device in its own word', async () => {
  const { DEVICE_NOUN } = require('../src/deviceNoun') as typeof import('../src/deviceNoun');
  listAllCalls.mockResolvedValue([]);
  const tree = await renderCalls();
  expect(renderedText(tree)).toContain('No calls yet');
  expect(renderedText(tree)).toContain(
    `Calls you make and receive stay on this ${DEVICE_NOUN} — nobody else holds this list, so nobody else can rewrite it.`,
  );
});

test("the disc gets the RAW stored name — a nameless caller's disc draws the person icon, not '…'", async () => {
  // personName's resolved label is for the Text line; fed to the Avatar it
  // made monogram() slice "…KX7A9QZ2" into "…K". The disc's nameless
  // fallback is the person icon (person.ts gives no letters), which needs a
  // null name.
  const { Avatar } = require('../src/ui/Avatar') as typeof import('../src/ui/Avatar');
  listChats.mockResolvedValue([
    { peerId: 'peer-1', displayName: 'Ayana', localName: '', avatarB64: null },
    // peer-2: no chat row at all — a caller this phone never named.
  ] as never);

  const tree = await renderCalls();
  const discs = tree.root.findAllByType(Avatar);
  const byPeer = new Map(discs.map(d => [d.props.peerId as string, d.props]));

  // Named: the raw stored name, not the resolved label (same string here,
  // but the nameless case below is what tells them apart).
  expect(byPeer.get('peer-1')?.displayName).toBe('Ayana');
  // Nameless: NULL, so the disc draws the person icon — never letters from
  // the resolved "…"-prefixed label.
  expect(byPeer.get('peer-2')?.displayName ?? null).toBeNull();
  const nameless = discs.find(d => d.props.peerId === 'peer-2')!;
  expect(nameless.findAllByProps({ testID: 'avatar-person-icon' }).length).toBeGreaterThan(0);
});

test('opening the tab clears the missed-call notices for every peer', async () => {
  // The rows on this screen are what the notices pointed at; showing them
  // answers them.
  const facade = require('../src/call') as { clearMissedCallNotices(peerId: string | null): Promise<void> };
  const spy = jest.spyOn(facade, 'clearMissedCallNotices').mockResolvedValue(undefined);
  try {
    await renderCalls();
    expect(spy).toHaveBeenCalledWith(null);
  } finally {
    spy.mockRestore();
  }
});

// ---------------------------------------------------------------------------
// The frame and the rows.
// ---------------------------------------------------------------------------

test('the Calls header is the same HomeHeader as Chats, and draws no profile door', async () => {
  const { HomeHeader } = require('../src/ui/primitives') as typeof import('../src/ui/primitives');
  const theme = (require('../src/theme') as typeof import('../src/theme')).themeTokens();
  const { StyleSheet, Text } = require('react-native') as typeof import('react-native');
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <CallsScreen onOpenChat={jest.fn()} onCall={jest.fn()} />,
    );
  });
  await ReactTestRenderer.act(async () => {});

  const header = tree.root.findByType(HomeHeader);
  expect(header.props.title).toBe('Calls');
  // No bespoke 28/700 title any more: the one root title role, largeTitle size.
  const title = header.findAll(
    n => n.props.accessibilityRole === 'header' && n.props.children === 'Calls',
  )[0]!;
  expect(StyleSheet.flatten(title.props.style).fontSize).toBe(theme.type.largeTitle.fontSize);
  for (const node of tree.root.findAllByType(Text)) {
    expect(StyleSheet.flatten(node.props.style)?.fontSize).not.toBe(28);
  }
  // The profile is reached from the card at the top of Settings: the
  // header draws no door to it.
  const { Avatar } = require('../src/ui/Avatar') as typeof import('../src/ui/Avatar');
  expect(tree.root.findAll(n => n.props.testID === 'home-profile-door')).toHaveLength(0);
  expect(header.findAllByType(Avatar)).toHaveLength(0);
});

test('rows take the shared icons, the row disc and a 44pt redial — no typographic stand-ins', async () => {
  const { Avatar } = require('../src/ui/Avatar') as typeof import('../src/ui/Avatar');
  const { Icon } = require('../src/ui/Icon') as typeof import('../src/ui/Icon');
  const theme = (require('../src/theme') as typeof import('../src/theme')).themeTokens();
  const { StyleSheet, Text } = require('react-native') as typeof import('react-native');
  const tree = await renderCalls();

  // The audio row redials with the handset, the video row with the camera.
  const redialIcon = (label: string) =>
    tree.root
      .find(n => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function')
      .findByType(Icon).props.name;
  expect(redialIcon('Audio call Ayana')).toBe('call-outline');
  expect(redialIcon('Video call Dawit')).toBe('videocam-outline');
  expect(renderedText(tree)).not.toMatch(/[⧉✆]/);

  // The disc is the list row size, not a one-off 44.
  for (const disc of tree.root.findAllByType(Avatar)) {
    expect(disc.props.size).toBe(theme.layout.avatar.row);
  }

  // The redial disc is a full touch target.
  const redial = tree.root.find(
    n => n.props.accessibilityLabel === 'Video call Dawit' && typeof n.props.onPress === 'function',
  );
  const host = redial.findAll(
    n => typeof n.type === 'string' && typeof n.props.style !== 'function',
  )[0]!;
  const style = StyleSheet.flatten(host.props.style) as { width?: number; height?: number };
  expect(style.width).toBe(theme.layout.touchTarget);
  expect(style.height).toBe(theme.layout.touchTarget);

  // Type comes off the scale: the name is rowTitle, the time is rowMeta.
  const name = tree.root.findAll(
    n => n.type === Text && n.props.children === 'Dawit',
  )[0]!;
  expect(StyleSheet.flatten(name.props.style).fontSize).toBe(theme.type.rowTitle.fontSize);
});

test('the call back is the glyph of the call’s kind in pine on a 44-point target with no disc; a press shows the wash', async () => {
  // The glyph alone says it acts, as in the messengers people know: no
  // fill and no edge stand behind it.
  const { Icon } = require('../src/ui/Icon') as typeof import('../src/ui/Icon');
  const theme = (require('../src/theme') as typeof import('../src/theme')).themeTokens();
  const { StyleSheet } = require('react-native') as typeof import('react-native');
  const tree = await renderCalls();
  for (const label of ['Video call Dawit', 'Audio call Ayana']) {
    const redial = tree.root.find(
      n => n.props.accessibilityLabel === label && typeof n.props.style === 'function',
    );
    const rest = StyleSheet.flatten(redial.props.style({ pressed: false }));
    expect(rest).toMatchObject({
      width: theme.layout.touchTarget,
      height: theme.layout.touchTarget,
    });
    expect(rest.backgroundColor).toBeUndefined();
    expect(rest.borderWidth).toBeUndefined();
    expect(
      StyleSheet.flatten(redial.props.style({ pressed: true })).backgroundColor,
    ).toBe(theme.color.pineWash);
    const glyphs = redial.findAllByType(Icon);
    expect(glyphs).toHaveLength(1);
    expect(glyphs[0]!.props.color).toBe(theme.color.pine);
    expect(glyphs[0]!.props.size).toBe(theme.layout.icon.header);
  }
});

test('the time sits on one line and never gives up width to the name', async () => {
  // The redial moving out of the row made the time a THIRD
  // flex child of `styles.row`, beside a name column that is `flex: 1`. A
  // flex child measured against the space left over wraps when there is not
  // much of it, which at large Dynamic Type is the ordinary case — so the
  // row grows a second line for a timestamp.
  const { StyleSheet, Text } = require('react-native') as typeof import('react-native');
  const theme = (require('../src/theme') as typeof import('../src/theme')).themeTokens();
  const tree = await renderCalls();

  const times = tree.root.findAll(
    n =>
      n.type === Text &&
      StyleSheet.flatten(n.props.style)?.fontSize === theme.type.rowMeta.fontSize &&
      typeof n.props.children === 'string',
  );
  expect(times).not.toHaveLength(0);
  for (const time of times) {
    expect(time.props.numberOfLines).toBe(1);
    expect(StyleSheet.flatten(time.props.style).flexShrink).toBe(0);
  }
});

describe('a call with an account recorded as an AI agent', () => {
  // Nothing new is sent to such an account, so a call to it is refused at
  // the send; its row offers no call back, as its call record in the
  // conversation already does not.
  beforeEach(() => {
    const { messaging } = jest.requireActual('../src/messaging') as typeof import('../src/messaging');
    jest
      .spyOn(messaging, 'recognisedAgentSource')
      .mockImplementation(peerId => (peerId === 'peer-2' ? 'machine' : undefined));
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const buttons = (tree: ReactTestRenderer.ReactTestRenderer) =>
    tree.root.findAllByProps({ accessibilityRole: 'button' });

  test('its row has no call-back button and no Call back action; it still opens the conversation', async () => {
    const onOpenChat = jest.fn();
    const onCall = jest.fn();
    const tree = await renderCalls({ onOpenChat, onCall });

    expect(
      buttons(tree).find(n => n.props.accessibilityLabel === 'Video call Dawit'),
    ).toBeUndefined();
    const row = buttons(tree).find(n =>
      String(n.props.accessibilityLabel ?? '').startsWith('Dawit,'),
    )!;
    expect(row).toBeDefined();
    expect(String(row.props.accessibilityLabel)).not.toContain('Call back');
    expect(row.props.accessibilityActions ?? []).toEqual([]);
    await ReactTestRenderer.act(async () => {
      row.props.onAccessibilityAction?.({ nativeEvent: { actionName: 'call-back' } });
    });
    expect(onCall).not.toHaveBeenCalled();
    await ReactTestRenderer.act(async () => {
      row.props.onPress();
    });
    expect(onOpenChat).toHaveBeenCalledWith('peer-2');
  });

  test('everyone else’s row keeps its call back', async () => {
    const onCall = jest.fn();
    const tree = await renderCalls({ onCall });
    const redial = buttons(tree).find(
      n => n.props.accessibilityLabel === 'Audio call Ayana',
    );
    expect(redial).toBeDefined();
    const row = buttons(tree).find(n =>
      String(n.props.accessibilityLabel ?? '').startsWith('Ayana,'),
    )!;
    expect(row.props.accessibilityActions).toEqual([{ name: 'call-back', label: 'Call back' }]);
    await ReactTestRenderer.act(async () => {
      redial!.props.onPress();
    });
    expect(onCall).toHaveBeenCalledWith('peer-1', 'audio');
  });
});

describe('the drawing of a row', () => {
  const { StyleSheet, Text } = require('react-native') as typeof import('react-native');
  const { Icon } = require('../src/ui/Icon') as typeof import('../src/ui/Icon');
  const { Avatar } = require('../src/ui/Avatar') as typeof import('../src/ui/Avatar');
  const { ThemeProvider, themeTokens } = require('../src/theme') as typeof import('../src/theme');

  async function renderIn(mode: 'light' | 'dark') {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(
        <ThemeProvider mode={mode}>
          <CallsScreen onOpenChat={jest.fn()} onCall={jest.fn()} />
        </ThemeProvider>,
      );
    });
    await ReactTestRenderer.act(async () => {});
    return tree;
  }
  type Style = Record<string, unknown>;
  const flat = (style: unknown): Style =>
    (StyleSheet.flatten(
      typeof style === 'function' ? (style as (s: { pressed: boolean }) => unknown)({ pressed: false }) : style,
    ) ?? {}) as Style;
  function expectRole(style: Style, role: Style) {
    for (const [key, value] of Object.entries(role)) {
      expect([key, style[key]]).toEqual([key, value]);
    }
  }
  const rowOf = (tree: ReactTestRenderer.ReactTestRenderer, who: string) =>
    tree.root.find(
      n =>
        typeof n.props.style === 'function' &&
        String(n.props.accessibilityLabel ?? '').startsWith(`${who},`),
    );

  test.each(['light', 'dark'] as const)(
    'in %s, a row is the chat row: its height, the row circle, the words at the lists’ text inset, the name in rowTitle, the time in rowMeta',
    async mode => {
      const t = themeTokens(mode);
      const tree = await renderIn(mode);
      for (const who of ['Ayana', 'Dawit']) {
        const row = rowOf(tree, who);
        const frame = flat(row.props.style);
        expect(frame.minHeight).toBe(t.layout.chatRowHeight);
        expect(frame.paddingLeft).toBe(t.layout.gutter);
        expect(row.findByType(Avatar).props.size).toBe(t.layout.avatar.row);
        // The words start at the lists' text inset, as in Chats.
        const body = row
          .findAll(n => typeof n.type === 'string')
          .map(n => flat(n.props.style))
          .find(s => s.flex === 1 && s.minWidth === 0)!;
        expect(t.layout.gutter + t.layout.avatar.row + (body.marginLeft as number)).toBe(
          t.layout.separatorInset,
        );
        const name = row.findAllByType(Text).find(n => n.props.children === who)!;
        expectRole(flat(name.props.style), t.type.rowTitle);
        expect(name.props.numberOfLines).toBe(1);
        const time = row
          .findAllByType(Text)
          .find(n => flat(n.props.style).fontSize === t.type.rowMeta.fontSize)!;
        expectRole(flat(time.props.style), t.type.rowMeta);
        expect(flat(time.props.style).color).toBe(t.color.inkMuted);
      }
      await ReactTestRenderer.act(() => tree.unmount());
    },
  );

  test.each(['light', 'dark'] as const)(
    'in %s, under the name the arrow and the words: a missed call in danger, an outgoing one muted and pointing away',
    async mode => {
      const t = themeTokens(mode);
      const tree = await renderIn(mode);

      // Ayana: an incoming call, missed.
      const missed = rowOf(tree, 'Ayana');
      expect(flat(missed.findAllByType(Text).find(n => n.props.children === 'Ayana')!.props.style).color).toBe(
        t.color.danger,
      );
      const inArrow = missed.findByType(Icon);
      expect(inArrow.props).toMatchObject({
        name: 'arrow-down',
        rotation: 45,
        size: t.layout.icon.chevron,
        color: t.color.danger,
      });
      const missedWords = missed
        .findAllByType(Text)
        .find(n => [n.props.children].flat().join('') === 'Missed audio call')!;
      expectRole(flat(missedWords.props.style), t.type.secondary);
      expect(flat(missedWords.props.style).color).toBe(t.color.inkMuted);
      expect(missedWords.props.numberOfLines).toBe(1);

      // Dawit: an outgoing call, answered.
      const placed = rowOf(tree, 'Dawit');
      expect(flat(placed.findAllByType(Text).find(n => n.props.children === 'Dawit')!.props.style).color).toBe(
        t.color.inkStrong,
      );
      expect(placed.findByType(Icon).props).toMatchObject({
        name: 'arrow-up',
        rotation: 45,
        color: t.color.inkMuted,
      });
      await ReactTestRenderer.act(() => tree.unmount());
    },
  );

  test.each(['light', 'dark'] as const)(
    'in %s, rows are parted by their height and their circles: nothing draws a line between them',
    async mode => {
      const { FlatList } = require('react-native') as typeof import('react-native');
      const t = themeTokens(mode);
      const tree = await renderIn(mode);
      expect(tree.root.findByType(FlatList).props.ItemSeparatorComponent).toBeUndefined();
      const lines = tree.root
        .findAll(n => typeof n.type === 'string')
        .map(n => flat(n.props.style))
        .filter(
          s =>
            s.height === t.hairline ||
            s.borderBottomWidth === t.hairline ||
            s.borderTopWidth === t.hairline,
        );
      expect(lines).toEqual([]);
      await ReactTestRenderer.act(() => tree.unmount());
    },
  );

  test.each(['light', 'dark'] as const)(
    'in %s, the row ends in its time in the muted ink, then the call-back glyph in pine at the header glyph size on a 44-point target',
    async mode => {
      const t = themeTokens(mode);
      const tree = await renderIn(mode);
      for (const [who, label, glyph] of [
        ['Ayana', 'Audio call Ayana', 'call-outline'],
        ['Dawit', 'Video call Dawit', 'videocam-outline'],
      ] as const) {
        const time = rowOf(tree, who)
          .findAllByType(Text)
          .find(n => flat(n.props.style).fontSize === t.type.rowMeta.fontSize)!;
        expect(flat(time.props.style).color).toBe(t.color.inkMuted);
        const redial = tree.root.find(
          n => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
        );
        expect(flat(redial.props.style)).toMatchObject({
          width: t.layout.touchTarget,
          height: t.layout.touchTarget,
        });
        expect(redial.findByType(Icon).props).toMatchObject({
          name: glyph,
          size: t.layout.icon.header,
          color: t.color.pine,
        });
      }
      await ReactTestRenderer.act(() => tree.unmount());
    },
  );

  test('the empty log says so in the row title type, its sentence in secondary under it', async () => {
    const t = themeTokens('light');
    listAllCalls.mockResolvedValue([]);
    const tree = await renderIn('light');
    const title = tree.root.findAllByType(Text).find(n => n.props.children === 'No calls yet')!;
    expectRole(flat(title.props.style), t.type.rowTitle);
    const sentence = tree.root
      .findAllByType(Text)
      .find(n => String(n.props.children).startsWith('Calls you make and receive'))!;
    expectRole(flat(sentence.props.style), t.type.secondary);
    expect(flat(sentence.props.style).color).toBe(t.color.inkMuted);
    await ReactTestRenderer.act(() => tree.unmount());
  });
});
