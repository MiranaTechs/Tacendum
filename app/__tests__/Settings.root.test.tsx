/**
 * The Settings root, top to bottom: the profile card; Account, Privacy and
 * security, Chats and calls, Notifications, Appearance; then Linked devices,
 * Invite a friend, Help and About. Old AI connections is not here: it is the
 * last row of Privacy and security.
 *
 *  - The root is a grouped list on the grouped ground under the home
 *    header, in three cells: the card; the five sections; the rest.
 *  - Every row under the card is a settings row on one line: an outline
 *    icon from the app's icon family on its tile (a pair of tokens per row,
 *    so each colour theme draws the same tiles in its own colours), the
 *    title in the body type, and a chevron; no line of summary under it. Appearance also shows its
 *    current choice, in the secondary type. A hairline separates two rows
 *    of a cell, from the title's left edge.
 *  - The card: the circle at the list rows' size, the name in the row-title
 *    type, and a chevron.
 *  - Linked devices opens the same roster it opened from Account.
 *  - Invite a friend opens the system share sheet with the person's own ID,
 *    in the words `shareIdMessage` gives every place that shares the ID,
 *    and no url.
 *  - Help opens the support page the way the policy rows open theirs.
 *  - A duress session shows the same rows in the same order.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { setAppearanceChoice } from '../src/appearance';
import * as db from '../src/db';
import * as legacyAgents from '../src/legacyAgents';
import { shareIdMessage } from '../src/peerId';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { session } from '../src/session';
import { ThemeProvider, themeTokens, type Look, type Theme, type TypeRole } from '../src/theme';
import { Avatar } from '../src/ui/Avatar';
import { GroundProvider } from '../src/ui/ground';
import { Icon } from '../src/ui/Icon';
import { HomeHeader } from '../src/ui/primitives';
import { groupedCell, groupedRow } from '../src/ui/recipes';
import { PRIVACY_URL, SUPPORT_URL, TERMS_URL } from '../src/version';

const RN: typeof import('react-native') = require('react-native');

const PROFILE: db.ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: 'Ana',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

const ROOT_ORDER = [
  'settings-profile-card',
  'settings-category-account',
  'settings-category-privacy',
  'settings-category-chats',
  'settings-category-notifications',
  'settings-category-appearance',
  'settings-linked-devices',
  'settings-invite',
  'settings-help',
  'settings-category-about',
];

/** The tile behind each row's glyph, and the glyph's ink: a pair of
 * tokens by row. */
const ROOT_TILES: Record<string, [keyof Theme['color'], keyof Theme['color']]> = {
  'settings-category-account': ['circle2Fill', 'circle2Ink'],
  'settings-category-privacy': ['circle1Fill', 'circle1Ink'],
  'settings-category-chats': ['circle6Fill', 'circle6Ink'],
  'settings-category-notifications': ['circle4Fill', 'circle4Ink'],
  'settings-category-appearance': ['settingsTileNeutral', 'onSettingsTileNeutral'],
  'settings-linked-devices': ['circle5Fill', 'circle5Ink'],
  'settings-invite': ['circle3Fill', 'circle3Ink'],
  'settings-help': ['circle2Fill', 'circle2Ink'],
  'settings-category-about': ['settingsTileNeutral', 'onSettingsTileNeutral'],
};

/** The leading icon of each row under the card. The test renderer runs as
 * iOS, where sharing is `share-outline` (Android draws `share-social-outline`). */
const ROOT_ICONS: Record<string, string> = {
  'settings-category-account': 'key-outline',
  'settings-category-privacy': 'lock-closed-outline',
  'settings-category-chats': 'chatbubble-outline',
  'settings-category-notifications': 'notifications-outline',
  'settings-category-appearance': 'contrast-outline',
  'settings-linked-devices': 'phone-portrait-outline',
  'settings-invite': 'share-outline',
  'settings-help': 'help-circle-outline',
  'settings-category-about': 'information-circle-outline',
};

async function render(
  props: Partial<React.ComponentProps<typeof SettingsScreen>> = {},
  mode: 'light' | 'dark' = 'light',
  look: Look = 'blue',
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode} look={look}>
        <SettingsScreen
          onOpenLinkedDevices={() => {}}
          onOpenAccountEmail={() => {}}
          profile={PROFILE}
          onOpenProfile={() => {}}
          {...props}
        />
      </ThemeProvider>,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

/** The pressable rows of the root, in reading order, one id each. */
function rootRows(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  return tree.root
    .findAll(
      n =>
        typeof n.props.testID === 'string' &&
        typeof n.props.onPress === 'function' &&
        n.props.accessibilityRole === 'button' &&
        /^settings-(profile-card|category-|linked-devices|invite|help)/.test(
          n.props.testID,
        ),
    )
    .map(n => n.props.testID as string)
    .filter((id, i, all) => all.indexOf(id) === i);
}

function control(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  const node = tree.root
    .findAllByProps({ testID })
    .find(
      n =>
        typeof n.props.onPress === 'function' &&
        n.props.accessibilityRole === 'button',
    );
  if (!node) throw new Error(`No pressable ${testID}`);
  return node;
}

/** The words a row draws, in order. */
function rowTexts(tree: ReactTestRenderer.ReactTestRenderer, testID: string): string[] {
  return control(tree, testID)
    .findAllByType(Text)
    .map(n =>
      Array.isArray(n.props.children)
        ? n.props.children.join('')
        : String(n.props.children ?? ''),
    );
}

/** The names of the icons a row draws, in order. */
function rowIcons(tree: ReactTestRenderer.ReactTestRenderer, testID: string): string[] {
  return control(tree, testID)
    .findAllByType(Icon)
    .map(n => n.props.name as string);
}

async function press(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  await ReactTestRenderer.act(async () => {
    control(tree, testID).props.onPress();
  });
}

let share: jest.SpyInstance;
let openURL: jest.SpyInstance;

beforeEach(() => {
  session.setMode('real');
  jest.spyOn(db, 'loadUsernameIdentifier').mockResolvedValue(null);
  jest.spyOn(legacyAgents, 'hasLeftovers').mockResolvedValue(false);
  share = jest
    .spyOn(RN.Share, 'share')
    .mockResolvedValue({ action: 'sharedAction' } as never);
  openURL = jest.spyOn(RN.Linking, 'openURL').mockResolvedValue(true);
});

afterEach(() => {
  session.setMode('real');
  setAppearanceChoice('light');
  jest.restoreAllMocks();
});

test('the root lists, in order, the card, the five sections, Linked devices, Invite a friend, Help and About', async () => {
  const tree = await render();
  expect(rootRows(tree)).toEqual(ROOT_ORDER);
  const labels = ROOT_ORDER.slice(1).map(
    id => control(tree, id).props.accessibilityLabel as string,
  );
  expect(labels).toEqual([
    'Account',
    'Privacy and security',
    'Chats and calls',
    'Notifications',
    'Appearance',
    'Linked devices',
    'Invite a friend',
    'Help',
    'About',
  ]);
});

test('each row under the card is one line: its icon, the title and one chevron, at least the grouped row high', async () => {
  const tree = await render();
  for (const id of ROOT_ORDER.slice(1)) {
    const row = control(tree, id);
    expect([id, rowIcons(tree, id)]).toEqual([
      id,
      [ROOT_ICONS[id], 'chevron-forward'],
    ]);
    // No summary line under the title: the row draws its title alone, and
    // Appearance its title and its current choice.
    const label = row.props.accessibilityLabel as string;
    expect(rowTexts(tree, id)).toEqual(
      id === 'settings-category-appearance' ? [label, 'Light'] : [label],
    );
    const style = StyleSheet.flatten(
      typeof row.props.style === 'function'
        ? row.props.style({ pressed: false })
        : row.props.style,
    );
    expect(style.minHeight).toBeGreaterThanOrEqual(52);
  }
});

type Style = Record<string, unknown>;

function flat(style: unknown): Style {
  const resolved =
    typeof style === 'function'
      ? (style as (s: { pressed: boolean }) => unknown)({ pressed: false })
      : style;
  return (StyleSheet.flatten(resolved as never) ?? {}) as Style;
}

/** A text style carries exactly the role's size, weight, line and spacing. */
function expectRole(style: Style, t: Theme, role: TypeRole): void {
  const want = t.type[role] as Style;
  for (const key of ['fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'fontFamily']) {
    expect([role, key, style[key]]).toEqual([role, key, want[key]]);
  }
}

/** The cells of the root, in order, each as the rows it holds. */
function cells(tree: ReactTestRenderer.ReactTestRenderer, t: Theme): string[][] {
  return tree.root
    .findAll(n => {
      if (n.type !== View) return false;
      const style = flat(n.props.style);
      return (
        style.backgroundColor === t.color.paperLayer &&
        style.borderRadius === t.radius.card
      );
    })
    .map(cell =>
      cell
        .findAll(
          n =>
            typeof n.props.testID === 'string' &&
            typeof n.props.onPress === 'function' &&
            n.props.accessibilityRole === 'button',
        )
        .map(n => n.props.testID as string)
        .filter((id, i, all) => all.indexOf(id) === i),
    );
}

/** The top hairline drawn between `row` and the label inside it, if any. */
function hairlineBeforeLabel(
  row: ReactTestRenderer.ReactTestInstance,
): Style | null {
  let at: ReactTestRenderer.ReactTestInstance | null = row.findAllByType(Text)[0]!;
  while (at && at !== row) {
    if (at.type === View) {
      const style = flat(at.props.style);
      if (typeof style.borderTopWidth === 'number' && style.borderTopWidth > 0) {
        // The line runs on the box of the words, so no glyph is inside it.
        expect(at.findAllByType(Icon).map(i => i.props.name)).not.toContain(
          ROOT_ICONS[row.props.testID as string],
        );
        return style;
      }
    }
    at = at.parent;
  }
  return null;
}

describe.each([
  ['blue', 'light'],
  ['blue', 'dark'],
  ['green', 'light'],
] as const)('drawn in the %s theme in %s', (look, mode) => {
  const t = themeTokens(mode, look);

  test('the root is a grouped list under the home header, in three cells: the card, the five sections, then the rest', async () => {
    const tree = await render({}, mode, look);
    const screen = tree.root.find(
      n => n.props.testID === 'settings-screen' && n.type === View,
    );
    expect(flat(screen.props.style).backgroundColor).toBe(t.color.groupedGround);
    expect(tree.root.findAllByType(HomeHeader).map(n => n.props.title)).toEqual([
      'Settings',
    ]);
    expect(cells(tree, t)).toEqual([
      ROOT_ORDER.slice(0, 1),
      ROOT_ORDER.slice(1, 6),
      ROOT_ORDER.slice(6),
    ]);
    for (const cell of tree.root.findAll(
      n => n.type === View && flat(n.props.style).borderRadius === t.radius.card,
    )) {
      expect(flat(cell.props.style)).toMatchObject(groupedCell(t) as Style);
    }
  });

  test('each row: its glyph at the tile size in the tile’s ink on its tile, the title in body, the chevron at the table’s size in the muted ink, and a hairline from the title between rows', async () => {
    const tree = await render({}, mode, look);
    const rowCells = [ROOT_ORDER.slice(1, 6), ROOT_ORDER.slice(6)];
    expect(cells(tree, t).slice(1)).toEqual(rowCells);
    for (const cell of rowCells) {
      cell.forEach((id, index) => {
        const row = control(tree, id);
        expect(flat(row.props.style).minHeight).toBe(groupedRow(t).minHeight);
        const [fill, ink] = ROOT_TILES[id]!;
        const tile = row.find(n => n.props.testID === `${id}-tile` && n.type === View);
        expect([id, flat(tile.props.style)]).toEqual([
          id,
          expect.objectContaining({
            width: t.layout.settingsTile,
            height: t.layout.settingsTile,
            borderRadius: t.radius.settingsTile,
            backgroundColor: t.color[fill],
          }),
        ]);
        const [glyph, chevron] = row.findAllByType(Icon);
        // The glyph stands on the tile.
        expect(tile.findAllByType(Icon)).toEqual([glyph]);
        expect([id, glyph!.props.size, glyph!.props.color]).toEqual([
          id,
          t.layout.icon.tile,
          t.color[ink],
        ]);
        expect([chevron!.props.size, chevron!.props.color]).toEqual([
          t.layout.icon.chevron,
          t.color.inkMuted,
        ]);
        const title = flat(row.findAllByType(Text)[0]!.props.style);
        expectRole(title, t, 'body');
        expect(title.color).toBe(t.color.inkStrong);
        const line = hairlineBeforeLabel(row);
        if (index === 0) {
          expect([id, line]).toEqual([id, null]);
        } else {
          expect([id, line?.borderTopColor]).toEqual([id, t.color.lineSoft]);
        }
      });
    }
  });

  test('Appearance shows its value in the secondary type and the muted ink', async () => {
    const tree = await render({}, mode, look);
    const value = control(tree, 'settings-category-appearance').findAllByType(Text)[1]!;
    expect(value.props.children).toBe('Light');
    const style = flat(value.props.style);
    expectRole(style, t, 'secondary');
    expect(style.color).toBe(t.color.inkMuted);
  });

  test('the card: the circle at the list rows’ size, the name in the row-title type and a chevron, and nothing else', async () => {
    const tree = await render({}, mode, look);
    const card = control(tree, 'settings-profile-card');
    expect(card.findByType(Avatar).props.size).toBe(t.layout.avatar.row);
    const name = flat(
      card.findAllByType(Text).find(n => n.props.children === PROFILE.displayName)!
        .props.style,
    );
    expectRole(name, t, 'rowTitle');
    expect(name.color).toBe(t.color.inkStrong);
    expect(
      card.findAllByType(Icon).map(i => [i.props.name, i.props.size, i.props.color]),
    ).toEqual([['chevron-forward', t.layout.icon.chevron, t.color.inkMuted]]);
    expect(flat(card.props.style).minHeight).toBeGreaterThanOrEqual(
      t.layout.avatar.row,
    );
  });
});

test('the root and its sections stand on the grouped ground and say so to what they hold; a step stands on the page’s', async () => {
  const groundOf = (tree: ReactTestRenderer.ReactTestRenderer) =>
    tree.root.findAllByType(GroundProvider).map(n => n.props.ground);
  const groundedBar = (tree: ReactTestRenderer.ReactTestRenderer) =>
    tree.root
      .findAllByType(RN.StatusBar)
      .map(n => n.props.backgroundColor as string | undefined);
  const t = themeTokens('light');

  const root = await render();
  expect(groundOf(root)).toEqual(['grouped']);
  // The home header reads it: the status bar takes the grouped ground.
  expect(groundedBar(root)).toEqual([t.color.groupedGround]);

  const section = await render({ initialSection: 'about' });
  expect(groundOf(section)).toEqual(['grouped']);
  expect(groundedBar(section)).toEqual([t.color.groupedGround]);

  // A step is a page of its own on the page's ground: its header paints
  // nothing above it.
  await press(section, 'settings-licenses');
  expect(groundOf(section)).toEqual(['page']);
  expect(groundedBar(section)).toEqual([]);
});

test('Appearance shows the current choice at its right, and the new one after it changes', async () => {
  setAppearanceChoice('dark');
  const tree = await render();
  expect(rowTexts(tree, 'settings-category-appearance')).toEqual(['Appearance', 'Dark']);
  expect(
    control(tree, 'settings-category-appearance').props.accessibilityValue,
  ).toEqual({ text: 'Dark' });

  await press(tree, 'settings-category-appearance');
  await press(tree, 'settings-appearance-system');
  await press(tree, 'settings-back');
  expect(rowTexts(tree, 'settings-category-appearance')).toEqual([
    'Appearance',
    'Match iPhone',
  ]);
  expect(
    control(tree, 'settings-category-appearance').props.accessibilityValue,
  ).toEqual({ text: 'Match iPhone' });
});

test('Old AI connections is not on the root, in either workspace: it is a row of Privacy and security', async () => {
  (legacyAgents.hasLeftovers as jest.Mock).mockResolvedValue(true);
  const real = await render();
  expect(rootRows(real)).toEqual(ROOT_ORDER);
  await ReactTestRenderer.act(async () => real.unmount());

  session.setMode('duress');
  const decoy = await render();
  expect(rootRows(decoy)).toEqual(ROOT_ORDER);
});

test('Linked devices opens the roster, and only that', async () => {
  const onOpenLinkedDevices = jest.fn();
  const onOpenAccountEmail = jest.fn();
  const tree = await render({ onOpenLinkedDevices, onOpenAccountEmail });
  await press(tree, 'settings-linked-devices');
  expect(onOpenLinkedDevices).toHaveBeenCalledTimes(1);
  expect(onOpenAccountEmail).not.toHaveBeenCalled();
});

test('Invite a friend shares the person’s own ID in the shared words, with no url', async () => {
  const tree = await render();
  await press(tree, 'settings-invite');
  expect(share).toHaveBeenCalledTimes(1);
  const content = share.mock.calls[0]![0] as { message?: string; url?: string };
  expect(content.url).toBeUndefined();
  expect(content.message).toBe(shareIdMessage(PROFILE.userId));
  expect(openURL).not.toHaveBeenCalled();
});

test('a dismissed share sheet is not a failure: nothing is said and the row still works', async () => {
  share.mockRejectedValueOnce(new Error('dismissed'));
  const tree = await render();
  await press(tree, 'settings-invite');
  await press(tree, 'settings-invite');
  expect(share).toHaveBeenCalledTimes(2);
});

test('Help opens the support page, and only that', async () => {
  const tree = await render();
  await press(tree, 'settings-help');
  expect(openURL).toHaveBeenCalledTimes(1);
  expect(openURL).toHaveBeenCalledWith(SUPPORT_URL);
  expect(SUPPORT_URL).toBe('https://tacendum.com/support/');
  expect(share).not.toHaveBeenCalled();
});

test('Help, Privacy policy and Terms hand the same addresses to the system in both workspaces, and the app makes no request of its own', async () => {
  // Every way the app itself could reach the network, recorded.
  const g = globalThis as unknown as { fetch: unknown; WebSocket: unknown };
  const realFetch = g.fetch;
  const realSocket = g.WebSocket;
  const fetches = jest.fn(async () => {
    throw new Error('no network in this test');
  });
  const sockets = jest.fn();
  g.fetch = fetches;
  g.WebSocket = sockets;
  try {
    const opened: Record<'real' | 'duress', string[]> = { real: [], duress: [] };
    for (const mode of ['real', 'duress'] as const) {
      session.setMode(mode);
      openURL.mockClear();
      const tree = await render();
      await press(tree, 'settings-help');
      await press(tree, 'settings-category-about');
      await press(tree, 'settings-privacy');
      await press(tree, 'settings-terms');
      opened[mode] = openURL.mock.calls.map(call => call[0] as string);
      await ReactTestRenderer.act(async () => tree.unmount());
    }
    expect(opened.real).toEqual([SUPPORT_URL, PRIVACY_URL, TERMS_URL]);
    expect(opened.duress).toEqual(opened.real);
    // The address carries nothing of the person: no ID.
    for (const url of opened.real) expect(url).not.toContain(PROFILE.userId);
    expect(fetches).not.toHaveBeenCalled();
    expect(sockets).not.toHaveBeenCalled();
    expect(share).not.toHaveBeenCalled();
  } finally {
    g.fetch = realFetch;
    g.WebSocket = realSocket;
  }
});

test('without a profile there is no ID to share, so there is no Invite row', async () => {
  const tree = await render({ profile: null });
  expect(tree.root.findAllByProps({ testID: 'settings-invite' })).toHaveLength(0);
  expect(rootRows(tree)).toContain('settings-help');
});

test('a duress session shows the same root, row for row', async () => {
  const real = await render();
  const realRows = rootRows(real);
  const realLabels = realRows.map(id => control(real, id).props.accessibilityLabel);

  const realDrawn = realRows.map(id => [rowIcons(real, id), rowTexts(real, id)]);
  await ReactTestRenderer.act(async () => real.unmount());

  session.setMode('duress');
  const decoy = await render();
  expect(rootRows(decoy)).toEqual(realRows);
  expect(
    rootRows(decoy).map(id => control(decoy, id).props.accessibilityLabel),
  ).toEqual(realLabels);
  expect(realRows.map(id => [rowIcons(decoy, id), rowTexts(decoy, id)])).toEqual(
    realDrawn,
  );
  // Invite shares from the decoy's own profile, which carries the same ID.
  await press(decoy, 'settings-invite');
  expect(share.mock.calls[0]![0]).toEqual({ message: shareIdMessage(PROFILE.userId) });
});
