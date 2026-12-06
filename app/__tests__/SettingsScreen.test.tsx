/**
 * The Settings App Lock flows, hardened: the mismatch
 * error must actually render; enabling must generate the decoy BEFORE
 * enabling the lock (and surface a failure); duress mutations must persist
 * for the session so a probing coercer sees a consistent story.
 */
import React from 'react';
import { StyleSheet, Switch, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as decoy from '../src/decoy';
import * as lock from '../src/lock';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { session } from '../src/session';

const keychain = (
  jest.requireMock('tacendum-crypto') as { __keychain: Map<string, string> }
).__keychain;

async function render(
  section: 'privacy' | 'chats' | 'notifications' | 'appearance' = 'privacy',
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <SettingsScreen
        onBack={() => {}}
        onOpenLinkedDevices={() => {}}
        onOpenAccountEmail={() => {}}
      />,
    );
  });
  await press(tree, `settings-category-${section}`);
  return tree;
}

async function press(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    tree.root.findByProps({ testID }).props.onPress();
  });
}

async function typeCode(
  tree: ReactTestRenderer.ReactTestRenderer,
  code: string,
): Promise<void> {
  for (const digit of code) await press(tree, `pin-key-${digit}`);
  await press(tree, 'pin-submit');
}

beforeEach(() => {
  keychain.clear();
  session.setMode('real');
});

test('a confirm-code mismatch shows its error instead of silently restarting', async () => {
  const tree = await render();
  await press(tree, 'settings-lock-enable');
  await typeCode(tree, '111222');
  await typeCode(tree, '111333'); // mismatch

  const error = tree.root.findAllByProps({ testID: 'settings-pin-error' });
  expect(error.length).toBeGreaterThan(0);
});

test('enable generates the decoy before enabling the lock; a decoy failure enables nothing', async () => {
  const setup = jest
    .spyOn(decoy, 'setupDecoy')
    .mockRejectedValueOnce(new Error('sqlite full'));
  try {
    const tree = await render();
    await press(tree, 'settings-lock-enable');
    await typeCode(tree, '111222');
    await typeCode(tree, '111222');
    await press(tree, 'settings-lock-commit');

    expect(setup).toHaveBeenCalled();
    expect(keychain.has('lock.enabled')).toBe(false);
    expect(keychain.has('lock.passcode')).toBe(false);
    expect(
      tree.root.findAllByProps({ testID: 'settings-commit-error' }).length,
    ).toBeGreaterThan(0);
  } finally {
    setup.mockRestore();
  }
});

test('a duress "disable" stays disabled across a Settings remount in the same session', async () => {
  await lock.setup('123456');
  session.setMode('duress');

  const first = await render();
  await press(first, 'settings-lock-disable');
  await typeCode(first, '654321'); // the code the coercer knows
  // The real Keychain is untouched…
  expect(keychain.get('lock.enabled')).toBe('1');

  // …but a fresh Settings mount in the SAME session must keep the story.
  const second = await render();
  expect(
    second.root.findAllByProps({ testID: 'settings-lock-enable' }).length,
  ).toBeGreaterThan(0);
});

/* ──an optimistic control whose write fails snaps back ─────── */

describe('a failed setting write reverts the control and says so', () => {
  const selected = (
    tree: ReactTestRenderer.ReactTestRenderer,
    testID: string,
  ): boolean =>
    tree.root.findByProps({ testID }).props.accessibilityState
      .selected as boolean;
  const isOn = (
    tree: ReactTestRenderer.ReactTestRenderer,
    testID: string,
  ): boolean =>
    tree.root.findByProps({ testID }).props.accessibilityState
      .checked as boolean;

  test('read receipts: the switch goes back to On and an inline error sits under the row', async () => {
    const readReceipts =
      require('../src/readReceipts') as typeof import('../src/readReceipts');
    const write = jest
      .spyOn(readReceipts, 'setReadReceipts')
      .mockRejectedValueOnce(new Error('keychain unavailable'));
    try {
      const tree = await render('chats');
      expect(isOn(tree, 'settings-receipts-switch')).toBe(true);
      await press(tree, 'settings-receipts-switch');

      expect(write).toHaveBeenCalledWith(false);
      expect(isOn(tree, 'settings-receipts-switch')).toBe(true);
      expect(
        tree.root.findAllByProps({ testID: 'settings-receipts-error' }).length,
      ).toBeGreaterThan(0);
      expect(readReceipts.readReceiptsEnabled()).toBe(true);
    } finally {
      write.mockRestore();
    }
  });

  test('a later successful write clears the error', async () => {
    const readReceipts =
      require('../src/readReceipts') as typeof import('../src/readReceipts');
    const write = jest
      .spyOn(readReceipts, 'setReadReceipts')
      .mockRejectedValueOnce(new Error('keychain unavailable'));
    try {
      const tree = await render('chats');
      await press(tree, 'settings-receipts-switch');
      expect(
        tree.root.findAllByProps({ testID: 'settings-receipts-error' }).length,
      ).toBeGreaterThan(0);
      await press(tree, 'settings-receipts-switch');
      expect(isOn(tree, 'settings-receipts-switch')).toBe(false);
      expect(
        tree.root.findAllByProps({ testID: 'settings-receipts-error' }),
      ).toHaveLength(0);
    } finally {
      write.mockRestore();
    }
  });

  test('auto-lock: a failed write puts the previous choice back, in state and in the session override', async () => {
    await lock.setup('123456');
    const write = jest
      .spyOn(lock, 'setAutolock')
      .mockRejectedValueOnce(new Error('keychain unavailable'));
    try {
      const tree = await render();
      expect(selected(tree, 'settings-autolock-0')).toBe(true);
      await press(tree, 'settings-autolock-300');
      expect(selected(tree, 'settings-autolock-0')).toBe(true);
      expect(selected(tree, 'settings-autolock-300')).toBe(false);
      expect(session.lockUi.autolockSec ?? 0).toBe(0);
      expect(
        tree.root.findAllByProps({ testID: 'settings-autolock-error' }).length,
      ).toBeGreaterThan(0);
    } finally {
      write.mockRestore();
    }
  });
});

/* ──teaching paragraphs behind the ⓘ, under their rows ── */

describe('the teaching paragraphs sit behind a ⓘ under their own row', () => {
  const text = (tree: ReactTestRenderer.ReactTestRenderer): string =>
    JSON.stringify(tree.toJSON());
  /** The ⓘ's testID lands on the disclosure composite first, so the press
   * names the node that actually carries onPress. */
  const openInfo = async (
    tree: ReactTestRenderer.ReactTestRenderer,
    testID: string,
  ) => {
    const node = tree.root
      .findAllByProps({ testID })
      .find(n => n.props.onPress !== undefined)!;
    await ReactTestRenderer.act(async () => {
      node.props.onPress();
    });
  };

  test('receipts, typing, previews and the screenshot note ship closed and open in place', async () => {
    const tree = await render('chats');
    const closed = text(tree);
    expect(closed).not.toContain('Read is a fact about');
    expect(closed).not.toContain('Typing shows someone you are writing');

    await openInfo(tree, 'settings-receipts-info');
    expect(text(tree)).toContain('Read is a fact about');
    await openInfo(tree, 'settings-typing-info');
    expect(text(tree)).toContain('Typing shows someone you are writing');

    await press(tree, 'settings-back');
    await press(tree, 'settings-category-notifications');
    expect(text(tree)).not.toContain('decrypts the message to show it');
    await openInfo(tree, 'settings-preview-info');
    expect(text(tree)).toContain('decrypts the message to show it');

    await press(tree, 'settings-back');
    await press(tree, 'settings-category-privacy');
    expect(text(tree)).not.toContain('Screenshots can’t be blocked');
    await openInfo(tree, 'settings-shot-info');
    expect(text(tree)).toContain('Screenshots can’t be blocked');
  });

  test('the one lines that stay visible: the push token and the relay trade', async () => {
    const tree = await render('notifications');
    const push = tree.root.findByProps({ testID: 'settings-push-note' }).props
      .children as string;
    expect(push).toContain('deletes the token');
    await press(tree, 'settings-back');
    await press(tree, 'settings-category-chats');
    const relay = tree.root.findByProps({ testID: 'settings-relay-note' }).props
      .children as string;
    expect(relay).toContain('IP address');
  });
});

/* ──an on/off setting is a switch row ── */

describe('inside the sections, a setting is a row', () => {
  /** One entry per control on screen, in reading order. */
  const controls = (
    tree: ReactTestRenderer.ReactTestRenderer,
    pattern: RegExp,
  ): ReactTestRenderer.ReactTestInstance[] =>
    tree.root
      .findAll(
        n =>
          typeof n.props.testID === 'string' &&
          pattern.test(n.props.testID) &&
          typeof n.props.onPress === 'function',
      )
      .filter(
        (n, i, all) => all.findIndex(m => m.props.testID === n.props.testID) === i,
      );

  const SWITCHES = {
    privacy: ['settings-fieldmode-switch', 'settings-screensec-switch'],
    chats: [
      'settings-receipts-switch',
      'settings-typing-switch',
      'settings-relay-switch',
      'settings-silence-switch',
    ],
    notifications: ['settings-push-switch', 'settings-sound-switch'],
    appearance: [],
  } as const;
  const CHIPS = {
    privacy: ['settings-autolock-0', 'settings-autolock-60', 'settings-autolock-300'],
    chats: [],
    notifications: ['settings-preview-full', 'settings-preview-sender', 'settings-preview-none'],
    appearance: ['settings-appearance-light', 'settings-appearance-dark', 'settings-appearance-system'],
  } as const;

  /** What each switch row draws and says: its id, label, state and lines. */
  const describeSwitches = (tree: ReactTestRenderer.ReactTestRenderer) =>
    controls(tree, /-switch$/).map(row => ({
      id: row.props.testID as string,
      label: row.props.accessibilityLabel as string,
      checked: row.props.accessibilityState.checked as boolean,
      words: row
        .findAllByType(Text)
        .map(n => String(n.props.children)),
    }));

  test('each on/off setting is one switch row, and a choice among named values keeps chips', async () => {
    await lock.setup('123456');
    for (const section of ['privacy', 'chats', 'notifications', 'appearance'] as const) {
      const tree = await render(section);
      const rows = controls(tree, /-switch$/);
      expect([section, rows.map(r => r.props.testID)]).toEqual([
        section,
        SWITCHES[section],
      ]);
      for (const row of rows) {
        // Spoken as a switch, with its title as its label and its state.
        expect(row.props.accessibilityRole).toBe('switch');
        expect(typeof row.props.accessibilityState.checked).toBe('boolean');
        const words = row.findAllByType(Text).map(n => String(n.props.children));
        expect(words[0]).toBe(row.props.accessibilityLabel);
        // At most one short line under the title.
        expect(words.length).toBeLessThanOrEqual(2);
        // The platform's switch draws the same state.
        expect(row.findByType(Switch).props.value).toBe(
          row.props.accessibilityState.checked,
        );
        // The row itself is the 44-point target.
        const style = StyleSheet.flatten(row.props.style({ pressed: false }));
        expect(style.minHeight).toBeGreaterThanOrEqual(44);
      }
      // No On and Off chips anywhere; the choices among named values keep theirs.
      expect(controls(tree, /^settings-[a-z]+-(on|off)$/)).toHaveLength(0);
      expect(
        controls(tree, /^settings-(autolock|preview|appearance)-(?!info$)/).map(
          n => n.props.testID,
        ),
      ).toEqual(CHIPS[section]);
      await ReactTestRenderer.act(async () => tree.unmount());
    }
  });

  test('a chip is a finger high: at least 44 points, with at least 8 points between chips', async () => {
    await lock.setup('123456');
    for (const section of ['privacy', 'notifications', 'appearance'] as const) {
      const tree = await render(section);
      const chips = controls(tree, /^settings-(autolock|preview|appearance)-(?!info$)/);
      expect(chips).toHaveLength(3);
      for (const chip of chips) {
        const style = StyleSheet.flatten(chip.props.style) as { minHeight?: number };
        expect(style.minHeight).toBeGreaterThanOrEqual(44);
      }
      // The chips sit in one row that wraps; the space between them is the
      // row's gap, across and down.
      let row = chips[0]!.parent;
      while (row && StyleSheet.flatten(row.props.style)?.flexWrap !== 'wrap') {
        row = row.parent;
      }
      const rowStyle = StyleSheet.flatten(row!.props.style) as {
        gap?: number;
        rowGap?: number;
        columnGap?: number;
      };
      expect(rowStyle.columnGap ?? rowStyle.gap ?? 0).toBeGreaterThanOrEqual(8);
      expect(rowStyle.rowGap ?? rowStyle.gap ?? 0).toBeGreaterThanOrEqual(8);
      await ReactTestRenderer.act(async () => tree.unmount());
    }
  });

  test('a duress session draws the same switch rows, in the same order, with the same lines', async () => {
    await lock.setup('123456');
    const sections = ['privacy', 'chats', 'notifications'] as const;
    const realRows = [];
    for (const section of sections) {
      const tree = await render(section);
      realRows.push(describeSwitches(tree));
      await ReactTestRenderer.act(async () => tree.unmount());
    }
    session.setMode('duress');
    const decoyRows = [];
    for (const section of sections) {
      const tree = await render(section);
      decoyRows.push(describeSwitches(tree));
      await ReactTestRenderer.act(async () => tree.unmount());
    }
    expect(decoyRows).toEqual(realRows);
  });
});
