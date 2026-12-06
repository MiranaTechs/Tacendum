/**
 * The peer profile's read discipline and its polish.
 *
 *  - the screen subscribed to messaging RAW and re-read the
 *    database — the chat row twice, the safety number, the block record,
 *    the device set plus one native safety-number call per device — on
 *    EVERY notify, while a backlog drained. Now one 80 ms window per burst
 *    (the chat list's own, shared through useCoalescedSubscribe), and one
 *    getChat per refresh.
 *  - the one input-bearing screen without the keyboard inset.
 *  - the report reason is a selected chip, not a "• " prefix
 *    VoiceOver read as "bullet".
 *  - Block is a destructive row in the last cell: its label in danger.
 *  - a device pair's safety number is laid out as a safety
 *    number — the same 3-per-row grid the anchor pair gets — not a
 *    proportional-font run that wraps wherever the width falls.
 *  - Copy on the ID row; nickname Save is off while nothing
 *    changed and says "saved" when it did.
 *
 * Harness follows PeerProfile.blocking.test.tsx: the fake op-sqlite from
 * jest.setup.js answers by SQL fragment, so the screen exercises the real db
 * module rather than a stubbed one. */

import { GroundProvider } from '../src/ui/ground';
import React from 'react';
import ReactTestRenderer, { type ReactTestInstance } from 'react-test-renderer';
import { StyleSheet, Text } from 'react-native';
import { BLOCK_EXPLAINER, DISAPPEAR } from '../src/blocking';
import * as db from '../src/db';
import { DEVICE_NOUN } from '../src/deviceNoun';
import { messaging } from '../src/messaging';
import { REPORT_COPY } from '../src/reporting';
import {
  SAFETY_COPY,
  SAFETY_EXPLAINER,
  safetyGroups,
  spokenSafetyNumber,
} from '../src/safety';
import {
  PEER_DEVICES,
  PEER_INFO,
  PeerProfileScreen,
} from '../src/screens/PeerProfileScreen';
import { ThemeProvider, themeTokens, type Look } from '../src/theme';
import { Avatar } from '../src/ui/Avatar';
import { Icon } from '../src/ui/Icon';
import { InfoDisclosure } from '../src/ui/InfoDisclosure';
import {
  OutlineButton,
  PrimaryButton,
  ScreenHeader,
} from '../src/ui/primitives';
import {
  card,
  field as fieldRecipe,
  groupedCell,
  groupedHeading,
  placeholderColor,
} from '../src/ui/recipes';

// The live module object, so the Clipboard spy lands on the binding the
// screen calls (the keyboard-inset test's own discipline).
const RN: typeof import('react-native') = require('react-native');

/** What the keyboard is covering, as the screen's hook reports it. */
const mockKeyboard = { inset: 0 };
jest.mock('../src/keyboardInset', () => ({
  ...jest.requireActual<typeof import('../src/keyboardInset')>(
    '../src/keyboardInset',
  ),
  useKeyboardInset: () => mockKeyboard.inset,
}));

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

const theme = themeTokens();
const T0 = new Date('2026-09-01T09:00:00').getTime();
const PEER = '01SAMZ3NDEKTSV4RRFFQ69G5FA';
const TABLET = '01SAMZ3NDEKTSV4RRFFQ69G5FB';
/** Twelve five-digit groups, so the safety section has a real state to hold. */
const SAFETY = '4'.repeat(60);

const ME: db.ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: 'Nat',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

function chatRow(localName: string | null) {
  return {
    peerId: PEER,
    displayName: 'Sam',
    lastMessageAt: T0,
    lastMessageText: 'see you',
    about: null,
    avatarB64: null,
    profileVersion: null,
    safetyCheckedAt: null,
    localName,
    createdAt: T0,
    lastOpenedAt: null,
    identityChangedAt: null,
    safetyMismatchAt: null,
  };
}

function deviceRow(
  userId: string,
  state: 'linked' | 'pending',
): db.PeerDeviceDbRow {
  return {
    userId,
    anchorId: PEER,
    class: 'tablet',
    state,
    identityKeyPub: 'S0VZ',
    certsJson: '',
    updatedAt: T0,
  };
}

/** What the fake `chats` table answers with on the next read. */
const chat: { row: ReturnType<typeof chatRow> } = { row: chatRow(null) };
/** Every SQL the fake engine was handed, in order. */
const executed: string[] = [];

beforeEach(async () => {
  await db.close();
  sqlite.reset();
  db.setWorkspace('real');
  await db.initDb();
  chat.row = chatRow(null);
  executed.length = 0;
  mockKeyboard.inset = 0;

  const instance = sqlite.instances.get('tacendum.sqlite')!;
  const base = instance.execute.getMockImplementation()!;
  instance.execute.mockImplementation(async (sql: string, params?: unknown) => {
    const s = String(sql);
    executed.push(s);
    if (s.includes('FROM blocked_peers')) return { rows: [] };
    if (s.includes('FROM chats')) return { rows: [chat.row] };
    return base(s, params);
  });

  jest.spyOn(messaging, 'getSafetyNumber').mockResolvedValue(SAFETY);
  jest.spyOn(messaging, 'isPeerBlocked').mockReturnValue(false);
});

afterEach(async () => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  await db.close();
});

async function renderProfile(mode: 'light' | 'dark' = 'light', look: Look = 'blue'): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode} look={look}>
        <PeerProfileScreen peerId={PEER} me={ME} onBack={jest.fn()} />
      </ThemeProvider>,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function byId(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(n => n.props.testID === id);
}

function has(tree: ReactTestRenderer.ReactTestRenderer, id: string): boolean {
  return byId(tree, id).length > 0;
}

/** The control itself: a Pressable's host View carries no `onPress`. A kit
 * component carries its testID on itself AND on its Pressable, so the
 * outermost match is the one pressed. */
function control(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(
    n => n.props.testID === id && typeof n.props.onPress === 'function',
  )[0]!;
}

/** The Pressable itself — the node carrying the style function and the
 * accessibility state, under a kit component's own composite. */
function pressable(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(
    n => n.props.testID === id && typeof n.props.style === 'function',
  )[0]!;
}

/** The text field: the composite carrying onChangeText. */
function field(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(
    n => n.props.testID === id && typeof n.props.onChangeText === 'function',
  )[0]!;
}

/** The host node — the View or Text the styles actually land on. */
function host(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(
    n => n.props.testID === id && typeof n.type === 'string',
  )[0]!;
}

/** The flattened style of a host node, empty when it has none. */
function flat(node: ReactTestInstance): Record<string, unknown> {
  return (StyleSheet.flatten(node.props.style) ?? {}) as Record<string, unknown>;
}

/** A grouped list's cell, by the recipe's own fill and corner. */
function isCell(node: ReactTestInstance): boolean {
  const cell = groupedCell(theme);
  return (
    typeof node.type === 'string' &&
    flat(node).backgroundColor === cell.backgroundColor &&
    flat(node).borderRadius === cell.borderRadius
  );
}

/** The shared card, by the recipe's own fill, corner and padding. */
function isCard(node: ReactTestInstance, t = theme): boolean {
  const box = card(t, 'grouped');
  return (
    typeof node.type === 'string' &&
    flat(node).backgroundColor === box.backgroundColor &&
    flat(node).borderRadius === t.radius.card &&
    flat(node).padding === box.padding
  );
}

/** Every grouped cell on the screen, in reading order. */
function groupedCells(
  tree: ReactTestRenderer.ReactTestRenderer,
): ReactTestInstance[] {
  return tree.root.findAll(isCell);
}

/** The nearest host above `node` that `test` accepts, or null. */
function enclosing(
  node: ReactTestInstance,
  test: (n: ReactTestInstance) => boolean,
): ReactTestInstance | null {
  for (let at = node.parent; at; at = at.parent) if (test(at)) return at;
  return null;
}

/** The host Text whose words are exactly `words`. */
function textNode(
  tree: ReactTestRenderer.ReactTestRenderer,
  words: string,
): ReactTestInstance {
  return tree.root.find(n => n.type === Text && n.props.children === words);
}

async function press(
  tree: ReactTestRenderer.ReactTestRenderer,
  id: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    control(tree, id).props.onPress();
  });
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map(n => {
      const kids = n.props.children;
      return Array.isArray(kids) ? kids.join('') : String(kids ?? '');
    })
    .join('\n');
}

/** What every receipt, frame and socket transition does to subscribers. */
function notify(): void {
  (messaging as unknown as { notify: () => void }).notify();
}

/** How many times the screen has read its chat row. */
function chatReads(): number {
  return executed.filter(s => s.includes('FROM chats WHERE peerId')).length;
}

async function unmount(tree: ReactTestRenderer.ReactTestRenderer) {
  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
}

describe('peer profile — one coalesced re-read per notify burst', () => {
  test('a burst of notifies inside the 80 ms window costs one refresh, not one each', async () => {
    const tree = await renderProfile();
    const safetyReads = messaging.getSafetyNumber as jest.Mock;
    expect(safetyReads).toHaveBeenCalledTimes(1); // the mount's own refresh

    jest.useFakeTimers({ doNotFake: ['setImmediate', 'clearImmediate'] });
    await ReactTestRenderer.act(async () => {
      for (let i = 0; i < 5; i++) notify();
      jest.advanceTimersByTime(80);
    });
    expect(safetyReads).toHaveBeenCalledTimes(2);

    // The window is a window, not a resetting debounce: a continuous drain
    // still refreshes once per window instead of starving.
    await ReactTestRenderer.act(async () => {
      notify();
      jest.advanceTimersByTime(40);
      notify();
      jest.advanceTimersByTime(40);
    });
    expect(safetyReads).toHaveBeenCalledTimes(3);

    await unmount(tree);
  });

  test('the chat row is read once per refresh — the timer comes from the same row', async () => {
    const tree = await renderProfile();
    expect(chatReads()).toBe(1);
    // And the timer it carries still reaches the chips from that one read.
    expect(has(tree, 'peer-disappear-status')).toBe(true);
    await unmount(tree);
  });
});

describe('peer profile — the keyboard inset', () => {
  test('the root pads its bottom by what the keyboard covers, so the nickname field and Save rise above it', async () => {
    mockKeyboard.inset = 240;
    const tree = await renderProfile();
    const root = host(tree, 'peer-profile-root');
    expect(StyleSheet.flatten(root.props.style).paddingBottom).toBe(240);
    await unmount(tree);
  });
});

describe('peer profile — report reasons are selected chips', () => {
  test('the chosen reason is `selected` for VoiceOver and carries no bullet', async () => {
    const tree = await renderProfile();
    await press(tree, 'peer-report-start');

    for (const option of REPORT_COPY.reasons) {
      const chip = pressable(tree, `peer-report-reason-${option.value}`);
      expect(chip.props.accessibilityState.selected).toBe(false);
      expect(chip.props.accessibilityLabel).toBe(option.label);
    }

    await press(tree, 'peer-report-reason-spam');
    const spam = pressable(tree, 'peer-report-reason-spam');
    expect(spam.props.accessibilityState.selected).toBe(true);
    expect(spam.findByType(Text).props.children).toBe('Spam');
    // Selected is white with a forest outline, never a tinted fill.
    const style = StyleSheet.flatten(spam.props.style({ pressed: false }));
    expect(style.backgroundColor).toBe(theme.color.paperSheet);
    expect(style.borderColor).toBe(theme.color.pineLine);
    expect(
      pressable(tree, 'peer-report-reason-harassment').props.accessibilityState
        .selected,
    ).toBe(false);
    expect(texts(tree)).not.toContain('• ');

    await unmount(tree);
  });
});

describe('peer profile — Block is a destructive row in the last cell', () => {
  test('the label alone in danger in the body role, no chevron, at least a settings row high, alone in the screen’s last cell', async () => {
    const tree = await renderProfile();
    const block = pressable(tree, 'peer-block');
    const style = StyleSheet.flatten(block.props.style({ pressed: false }));
    expect(style.minHeight).toBeGreaterThanOrEqual(52);
    // A row, not a button: no outline of its own.
    expect(style.borderWidth).toBeUndefined();
    const label = StyleSheet.flatten(block.findByType(Text).props.style);
    expect(label.color).toBe(theme.color.danger);
    expect(label.fontSize).toBe(theme.type.body.fontSize);
    expect(block.findAllByType(Icon)).toHaveLength(0);

    const last = groupedCells(tree).at(-1)!;
    expect(last.findAll(n => n.props.testID === 'peer-block').length).toBeGreaterThan(0);
    // A cell of its own: the one control in it is the row.
    expect(
      last.findAll(
        n => typeof n.type === 'string' && n.props.accessibilityRole === 'button',
      ),
    ).toHaveLength(1);
    await unmount(tree);
  });
});

describe('peer profile — per-device safety numbers are safety numbers', () => {
  test.each(['light', 'dark'] as const)('in %s, a device pair’s number is the anchor pair’s grid: twelve cells, three to a row', async mode => {
    const t = themeTokens(mode);
    jest
      .spyOn(db, 'listPeerDevices')
      .mockResolvedValue([deviceRow(PEER, 'linked'), deviceRow(TABLET, 'linked')]);
    const tree = await renderProfile(mode);
    expect(has(tree, `peer-device-${TABLET}`)).toBe(true); // the fixture reached the section

    expect(flat(host(tree, `peer-device-${TABLET}`))).toMatchObject(card(t, 'grouped'));
    const grid = host(tree, `peer-device-number-${TABLET}`);
    expect(grid.props.accessibilityLabel).toBe(spokenSafetyNumber(SAFETY));
    const cells = grid.findAllByType(Text);
    expect(cells.map(c => c.props.children)).toEqual(safetyGroups(SAFETY));
    for (const cell of cells) {
      const style = StyleSheet.flatten(cell.props.style);
      expect(style.fontFamily).toBe(t.type.safetyNumber.fontFamily);
      expect(style.fontSize).toBe(t.type.safetyNumber.fontSize);
      expect(style.width).toBe('33.333%');
      expect(cell.props.adjustsFontSizeToFit).toBe(true);
    }
    // Never the proportional run that wrapped wherever the width fell.
    expect(texts(tree)).not.toContain(safetyGroups(SAFETY).join('  '));

    await unmount(tree);
  });
});

describe('peer profile — polish', () => {
  test('the ID row carries Copy: the bare id lands on the pasteboard and the row says so for a moment', async () => {
    const setString = jest.spyOn(RN.Clipboard, 'setString').mockImplementation(() => {});
    const tree = await renderProfile();
    expect(has(tree, 'peer-id-copied')).toBe(false);
    const shown = String(host(tree, 'peer-user-id').props.children);
    expect(shown).not.toBe(PEER);
    expect(shown.replace(/ /g, '')).toBe(PEER);

    jest.useFakeTimers({ doNotFake: ['setImmediate', 'clearImmediate'] });
    await press(tree, 'peer-copy-id');
    expect(setString).toHaveBeenCalledWith(PEER);
    expect(has(tree, 'peer-id-copied')).toBe(true);

    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(3000);
    });
    expect(has(tree, 'peer-id-copied')).toBe(false);

    await unmount(tree);
  });

  test('nickname Save is off while nothing changed, and says so on this device once it saved', async () => {
    chat.row = chatRow('Mum');
    const tree = await renderProfile();
    const save = () => pressable(tree, 'peer-nickname-save');
    expect(save().props.disabled).toBe(true);
    expect(save().props.accessibilityState.disabled).toBe(true);

    // Whitespace is not a change: the stored bytes are the sanitized bytes.
    await ReactTestRenderer.act(async () => {
      field(tree, 'peer-nickname-input').props.onChangeText('Mum ');
    });
    expect(save().props.disabled).toBe(true);

    await ReactTestRenderer.act(async () => {
      field(tree, 'peer-nickname-input').props.onChangeText('Mummy');
    });
    expect(save().props.disabled).toBe(false);
    expect(has(tree, 'peer-nickname-saved')).toBe(false);

    jest.useFakeTimers({ doNotFake: ['setImmediate', 'clearImmediate'] });
    await press(tree, 'peer-nickname-save');
    expect(has(tree, 'peer-nickname-saved')).toBe(true);
    expect(texts(tree)).toContain(`Saved on this ${DEVICE_NOUN}`);
    expect(
      executed.some(s => s.includes('UPDATE chats SET localName')),
    ).toBe(true);

    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(3000);
    });
    expect(has(tree, 'peer-nickname-saved')).toBe(false);

    await unmount(tree);
  });

  test('nickname Save is the accent text button: a 44-point button in the accent once the field differs, muted while it does not', async () => {
    chat.row = chatRow('Mum');
    const tree = await renderProfile();
    const save = () => pressable(tree, 'peer-nickname-save');
    const ink = () =>
      (StyleSheet.flatten(save().findByType(Text).props.style) as { color?: string })
        .color;
    const box = () =>
      StyleSheet.flatten(
        typeof save().props.style === 'function'
          ? save().props.style({ pressed: false })
          : save().props.style,
      ) as { minHeight?: number };

    expect(save().props.accessibilityRole).toBe('button');
    expect(save().props.accessibilityLabel).toBe('Save');
    expect(box().minHeight).toBeGreaterThanOrEqual(44);
    // Nothing to save: muted and off.
    expect(save().props.disabled).toBe(true);
    expect(ink()).toBe(theme.color.inkMuted);

    await ReactTestRenderer.act(async () => {
      field(tree, 'peer-nickname-input').props.onChangeText('Mummy');
    });
    // Something to save: the accent, and on.
    expect(save().props.disabled).toBe(false);
    expect(ink()).toBe(theme.color.pine);

    await ReactTestRenderer.act(async () => {
      field(tree, 'peer-nickname-input').props.onChangeText('Mum');
    });
    expect(save().props.disabled).toBe(true);
    expect(ink()).toBe(theme.color.inkMuted);

    await unmount(tree);
  });
});

describe('peer profile — drawn as the contact page people know', () => {
  test('the screen stands on the grouped ground under the shared pushed-screen header', async () => {
    const tree = await renderProfile();
    expect(flat(host(tree, 'peer-profile-root')).backgroundColor).toBe(
      theme.color.groupedGround,
    );
    const header = tree.root.findAllByType(ScreenHeader);
    expect(header).toHaveLength(1);
    expect(tree.root.findByType(GroundProvider).props.ground).toBe('grouped');
    expect(header[0]!.props.title).toBe('Profile');
    await unmount(tree);
  });

  test('who it is leads: the hero circle, the name in the display role, and the line under it in the secondary role and muted ink', async () => {
    const tree = await renderProfile();
    const circle = tree.root
      .findAllByType(Avatar)
      .find(a => a.props.peerId === PEER)!;
    expect(circle.props.size).toBe(theme.layout.avatar.hero);
    // The letters are sized from the circle itself, not from a text role.
    expect(circle.props.monogramSize).toBeUndefined();

    const name = textNode(tree, 'Sam');
    expect(flat(name).fontSize).toBe(theme.type.display.fontSize);
    expect(flat(name).fontWeight).toBe(theme.type.display.fontWeight);
    expect(flat(name).color).toBe(theme.color.inkStrong);
    // A display title grows to 1.3x; a one-word name shrinks to fit on one
    // line rather than breaking inside the word.
    expect(name.props.maxFontSizeMultiplier).toBe(1.3);
    expect(name.props.numberOfLines).toBe(1);
    expect(name.props.adjustsFontSizeToFit).toBe(true);
    expect(name.props.minimumFontScale).toBe(0.7);

    const line = textNode(tree, 'They haven’t shared a profile yet.');
    expect(flat(line).fontSize).toBe(theme.type.secondary.fontSize);
    expect(flat(line).color).toBe(theme.color.inkMuted);
    await unmount(tree);
  });

  test('a name of more than one word takes at most two lines and is not shrunk', async () => {
    chat.row = chatRow('Aunt Samira');
    const tree = await renderProfile();
    const name = textNode(tree, 'Aunt Samira');
    expect(name.props.numberOfLines).toBe(2);
    expect(name.props.adjustsFontSizeToFit).toBeUndefined();
    expect(name.props.maxFontSizeMultiplier).toBe(1.3);
    await unmount(tree);
  });

  test('each group’s heading is the shared heading recipe, offered as a heading', async () => {
    const tree = await renderProfile();
    const heading = groupedHeading(theme);
    for (const title of [
      'Safety number',
      'Calls',
      'Disappearing messages',
      'Vault',
      'Reporting',
      'Blocking',
    ]) {
      const node = textNode(tree, title);
      expect(node.props.accessibilityRole).toBe('header');
      expect(flat(node).fontSize).toBe(heading.fontSize);
      expect(flat(node).fontWeight).toBe(heading.fontWeight);
      expect(flat(node).color).toBe(heading.color);
      expect(flat(node).marginHorizontal).toBe(heading.marginHorizontal);
    }
    await unmount(tree);
  });

  test.each(['light', 'dark'] as const)('in %s, the nickname is the shared field with its label above it in the secondary role, outlined in the accent while focused', async mode => {
    const t = themeTokens(mode);
    const tree = await renderProfile(mode);
    const input = () => host(tree, 'peer-nickname-input');
    const rest = fieldRecipe(t, 'grouped');
    expect(flat(input()).backgroundColor).toBe(rest.backgroundColor);
    expect(flat(input()).borderRadius).toBe(t.radius.field);
    expect(flat(input()).borderColor).toBe(t.color.lineInput);
    expect(flat(input()).fontSize).toBe(t.type.input.fontSize);
    expect(input().props.placeholderTextColor).toBe(placeholderColor(t));

    const label = textNode(tree, 'Private nickname');
    expect(flat(label).fontSize).toBe(t.type.secondary.fontSize);
    expect(flat(label).color).toBe(t.color.inkMuted);

    await ReactTestRenderer.act(async () => {
      field(tree, 'peer-nickname-input').props.onFocus();
    });
    expect(flat(input()).borderColor).toBe(t.color.pine);
    expect(flat(input()).borderWidth).toBe(t.layout.focusOutline);
    await unmount(tree);
  });

  test('the ID stands in a grouped cell of its own', async () => {
    const tree = await renderProfile();
    const cell = enclosing(host(tree, 'peer-user-id'), isCell);
    expect(cell).not.toBeNull();
    expect(
      cell!.findAll(n => n.props.testID === 'peer-user-id' && typeof n.type === 'string'),
    ).toHaveLength(1);
    await unmount(tree);
  });

  test.each(['light', 'dark'] as const)('in %s, the safety number stands in its own role inside the shared card, and what it is waits under the card behind its information line', async mode => {
    const t = themeTokens(mode);
    const tree = await renderProfile(mode);
    const grid = host(tree, 'peer-safety-number');
    const box = enclosing(grid, node => isCard(node, t));
    expect(box).not.toBeNull();
    for (const cellText of grid.findAllByType(Text)) {
      expect(flat(cellText).fontFamily).toBe(t.type.safetyNumber.fontFamily);
    }
    // The state, in words, heads the card in the secondary role.
    const state = box!.findAllByType(Text)[0]!;
    expect(state.props.children).toBe('You haven’t checked this yet');
    expect(flat(state).fontSize).toBe(t.type.secondary.fontSize);
    expect(flat(state).color).toBe(t.color.warningInk);

    await press(tree, 'peer-safety-info');
    const why = textNode(tree, SAFETY_EXPLAINER[0]!);
    expect(enclosing(why, node => isCard(node, t))).toBeNull();
    expect(flat(why).fontSize).toBe(t.type.secondary.fontSize);
    expect(flat(why).color).toBe(t.color.inkMuted);
    await unmount(tree);
  });

  test('the call and timer choices stand in grouped cells with what they are now, their explanations under the cell', async () => {
    const tree = await renderProfile();
    for (const id of ['peer-relay-status', 'peer-disappear-status']) {
      const status = host(tree, id);
      expect(enclosing(status, isCell)).not.toBeNull();
      expect(flat(status).fontSize).toBe(theme.type.body.fontSize);
    }
    expect(enclosing(host(tree, 'peer-relay-always'), isCell)).not.toBeNull();
    expect(enclosing(host(tree, 'peer-disappear-0'), isCell)).not.toBeNull();
    for (const line of [
      'Relayed, the call goes through Tacendum instead: slower to connect, and quality can suffer. Our relay carries the sound and the video, so it sees when you call and how much you send. It can hear none of it — the media is encrypted and the relay holds no key.',
    ]) {
      const node = textNode(tree, line);
      expect(enclosing(node, isCell)).toBeNull();
      expect(flat(node).fontSize).toBe(theme.type.compactBody.fontSize);
      expect(flat(node).color).toBe(theme.color.inkMuted);
    }
    await unmount(tree);
  });

  test('Report this person is an action row: the pale disc and its glyph, the label strong in the accent, a list row high', async () => {
    const tree = await renderProfile();
    const row = pressable(tree, 'peer-report-start');
    expect(StyleSheet.flatten(row.props.style({ pressed: false })).minHeight).toBe(
      theme.layout.rowHeight,
    );
    const glyph = row.findByType(Icon);
    expect(glyph.props.name).toBe('flag-outline');
    expect(glyph.props.size).toBe(theme.layout.icon.action);
    expect(glyph.props.color).toBe(theme.color.onAccentTint);
    const disc = enclosing(
      row.findAll(n => n.type === Icon)[0]!,
      n => typeof n.type === 'string' && flat(n).backgroundColor === theme.color.accentTint,
    )!;
    expect(flat(disc).width).toBe(theme.layout.actionDisc);
    expect(flat(disc).height).toBe(theme.layout.actionDisc);
    expect(flat(disc).borderRadius).toBe(theme.radius.circle);
    const label = StyleSheet.flatten(row.findByType(Text).props.style);
    expect(label.fontSize).toBe(theme.type.bodyStrong.fontSize);
    expect(label.fontWeight).toBe(theme.type.bodyStrong.fontWeight);
    expect(label.color).toBe(theme.color.pine);
    expect(enclosing(host(tree, 'peer-report-start'), isCell)).not.toBeNull();
    await unmount(tree);
  });

  test('two filled buttons never stand on the screen together: sending a report and saving a vault item are outlined', async () => {
    const tree = await renderProfile();
    expect(tree.root.findAllByType(PrimaryButton)).toHaveLength(1);
    await press(tree, 'peer-report-start');
    expect(tree.root.findAllByType(PrimaryButton)).toHaveLength(1);
    expect(
      tree.root.findAllByType(OutlineButton).map(b => b.props.label),
    ).toContain(REPORT_COPY.submit);
    await press(tree, 'peer-safety-mark');
    expect(tree.root.findAllByType(PrimaryButton)).toHaveLength(1);
    // Writing a vault item: its Save is outlined too.
    await press(tree, 'peer-vault-add');
    expect(has(tree, 'peer-vault-save')).toBe(true);
    expect(tree.root.findAllByType(PrimaryButton)).toHaveLength(1);
    await unmount(tree);
  });
});

/** An information line: the row a screen reader hears, and the sentences it
 * shows under itself once opened, in the order it draws them. */
function infoRow(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return pressable(tree, id);
}
function infoLines(tree: ReactTestRenderer.ReactTestRenderer, id: string): string[] {
  const box = tree.root.findAll(
    n => n.type === InfoDisclosure && n.props.testID === id,
  )[0]!;
  // The first text is the row's own label; the rest are what it holds.
  return box
    .findAllByType(Text)
    .slice(1)
    .map(n => String(n.props.children));
}

/** The host texts drawn after `node` and everything inside it, in reading
 * order. */
function textsAfter(
  tree: ReactTestRenderer.ReactTestRenderer,
  node: ReactTestInstance,
): ReactTestInstance[] {
  const hosts = tree.root.findAll(n => typeof n.type === 'string');
  // A composite's place is its first host's; a host's place is its own.
  const own = node.findAll(n => typeof n.type === 'string');
  const inside = new Set(own);
  return hosts
    .slice(hosts.indexOf(own[0]!))
    .filter(n => !inside.has(n) && (n.type as string) === 'Text');
}

/** Whether `node` stands inside the element carrying `testID`. */
function within(node: ReactTestInstance, testID: string): boolean {
  return enclosing(node, n => n.props.testID === testID) !== null;
}

describe('peer profile — teaching copy waits behind information lines', () => {
  test.each(['light', 'dark'] as const)('in %s, what a safety number is waits behind its line, directly under the numbers’ card and above the button, while the card keeps its own sentence', async mode => {
    const t = themeTokens(mode);
    const tree = await renderProfile(mode);
    const numbers = enclosing(host(tree, 'peer-safety-number'), n => isCard(n, t))!;
    // The card's own sentence stays where it is.
    expect(
      enclosing(textNode(tree, SAFETY_COPY.unchecked.body('Sam')), n => isCard(n, t)),
    ).toBe(numbers);
    // What a safety number is, is not on the screen…
    const shown = texts(tree);
    for (const line of SAFETY_EXPLAINER) expect(shown).not.toContain(line);
    // …the line that holds it is, a closed button that says what it holds.
    const row = infoRow(tree, 'peer-safety-info');
    expect(row.props.accessibilityRole).toBe('button');
    expect(row.props.accessibilityLabel).toBe(PEER_INFO.safety);
    expect(row.props.accessibilityState).toEqual({ expanded: false });
    expect(row.findAllByType(Text)[0]!.props.children).toBe(PEER_INFO.safety);
    // Directly under the card, and the comparison's button after it.
    const [first, second] = textsAfter(tree, numbers);
    expect(within(first!, 'peer-safety-info')).toBe(true);
    expect(within(second!, 'peer-safety-mark')).toBe(true);

    // Opened, it holds every paragraph, word for word, in order, in the
    // muted ink and outside the card.
    await press(tree, 'peer-safety-info');
    expect(infoRow(tree, 'peer-safety-info').props.accessibilityState).toEqual({
      expanded: true,
    });
    expect(infoLines(tree, 'peer-safety-info')).toEqual(SAFETY_EXPLAINER);
    for (const line of SAFETY_EXPLAINER) {
      const node = textNode(tree, line);
      expect(enclosing(node, n => isCard(n, t))).toBeNull();
      expect(flat(node).color).toBe(t.color.inkMuted);
    }
    await unmount(tree);
  });

  /** A closed information line: a button a screen reader hears by its label,
   * said to be collapsed, with the label drawn beside its glyph. */
  function expectClosedLine(
    tree: ReactTestRenderer.ReactTestRenderer,
    id: string,
    label: string,
  ) {
    const row = infoRow(tree, id);
    expect(row.props.accessibilityRole).toBe('button');
    expect(row.props.accessibilityLabel).toBe(label);
    expect(row.props.accessibilityState).toEqual({ expanded: false });
    expect(row.findAllByType(Text)[0]!.props.children).toBe(label);
  }

  /** Opens an information line and says what it now holds. */
  async function open(
    tree: ReactTestRenderer.ReactTestRenderer,
    id: string,
  ): Promise<string[]> {
    await press(tree, id);
    expect(infoRow(tree, id).props.accessibilityState).toEqual({ expanded: true });
    return infoLines(tree, id);
  }

  test.each(['light', 'dark'] as const)('in %s, blocking says its first sentence under its row, and the rest of what blocking does, word for word and in order, waits behind its line', async mode => {
    const t = themeTokens(mode);
    const tree = await renderProfile(mode);
    // Under the block's row: one sentence, the first of the explanation, in
    // the muted small print; then the line.
    const [said, next] = textsAfter(tree, host(tree, 'peer-block'));
    const lead = String(said!.props.children);
    expect(lead.endsWith('.') && !lead.includes('. ')).toBe(true);
    expect(BLOCK_EXPLAINER[0]!.startsWith(`${lead} `)).toBe(true);
    expect(flat(said!).color).toBe(t.color.inkMuted);
    expect(flat(said!).fontSize).toBe(t.type.compactBody.fontSize);
    expect(within(next!, 'peer-block-info')).toBe(true);
    // The rest is nowhere on the screen until the line is opened.
    const moved = [
      BLOCK_EXPLAINER[0]!.slice(lead.length + 1),
      ...BLOCK_EXPLAINER.slice(1),
    ];
    const shown = texts(tree);
    for (const line of [...BLOCK_EXPLAINER, ...moved]) {
      expect(shown).not.toContain(line);
    }
    expectClosedLine(tree, 'peer-block-info', PEER_INFO.blocking);
    expect(await open(tree, 'peer-block-info')).toEqual(moved);
    await unmount(tree);
  });

  test.each(['light', 'dark'] as const)('in %s, the timer says under its cell that a change reaches both of you and removes messages from both devices, and only what it cannot stop waits behind its line', async mode => {
    const t = themeTokens(mode);
    const tree = await renderProfile(mode);
    // The cost of a choice stays in the open, directly under the choices:
    // that a change reaches both of you, then what it does to both
    // devices, the first sentence of the deck's limit, in one paragraph.
    const [said, next] = textsAfter(tree, host(tree, 'peer-disappear-row'));
    const paragraph = String(said!.props.children);
    expect(paragraph.startsWith(`${DISAPPEAR.shared} `)).toBe(true);
    const reach = paragraph.slice(DISAPPEAR.shared.length + 1);
    expect(reach.endsWith('.') && !reach.includes('. ')).toBe(true);
    expect(DISAPPEAR.limit.startsWith(`${reach} `)).toBe(true);
    expect(flat(said!).color).toBe(t.color.inkMuted);
    expect(within(next!, 'peer-disappear-info')).toBe(true);
    // Only the limit, word for word, waits behind the line.
    const limit = DISAPPEAR.limit.slice(reach.length + 1);
    const shown = texts(tree);
    for (const line of [DISAPPEAR.limit, limit]) expect(shown).not.toContain(line);
    expectClosedLine(tree, 'peer-disappear-info', PEER_INFO.disappearing);
    expect(await open(tree, 'peer-disappear-info')).toEqual([limit]);
    await unmount(tree);
  });

  test('a timer this device keeps to itself offers no line about both devices', async () => {
    jest.spyOn(messaging, 'recognisedAgentSource').mockReturnValue('machine');
    const tree = await renderProfile();
    expect(texts(tree)).toContain(DISAPPEAR.thisDeviceOnly);
    expect(has(tree, 'peer-disappear-info')).toBe(false);
    await unmount(tree);
  });

  test.each(['light', 'dark'] as const)('in %s, their devices say under the cards that the account spans more than one, and why each has its own number waits behind its line', async mode => {
    const t = themeTokens(mode);
    jest
      .spyOn(db, 'listPeerDevices')
      .mockResolvedValue([deviceRow(PEER, 'linked'), deviceRow(TABLET, 'linked')]);
    const tree = await renderProfile(mode);
    const said = textNode(tree, PEER_DEVICES.intro('Sam'));
    expect(flat(said).color).toBe(t.color.inkMuted);
    expect(within(textsAfter(tree, said)[0]!, 'peer-devices-info')).toBe(true);
    const shown = texts(tree);
    for (const line of [PEER_DEVICES.introMore, PEER_DEVICES.perPair]) {
      expect(shown).not.toContain(line);
    }
    expectClosedLine(tree, 'peer-devices-info', PEER_INFO.devices);
    expect(await open(tree, 'peer-devices-info')).toEqual([
      PEER_DEVICES.introMore,
      PEER_DEVICES.perPair,
    ]);
    await unmount(tree);
  });
});
