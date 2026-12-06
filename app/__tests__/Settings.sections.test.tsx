/**
 * The Settings sections, drawn: each is a pushed screen on the grouped
 * ground whose rows stand in cells, in both modes.
 *
 *  - A group's heading is the grouped heading of the shared recipes.
 *  - A sentence that explains a group stands under its cell in the small
 *    print type and the muted ink, in line with the cell's words; so does an
 *    information line.
 *  - A destructive action (Delete account, Turn off App Lock) is a
 *    destructive row in a cell of its own, the last cell of its screen: the
 *    label in danger, no glyph, no chevron.
 *  - A step (a code, the explanation of the reversed code, Licenses, the
 *    loss page) is a page on the page ground; a page's title is said once.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as legacyAgents from '../src/legacyAgents';
import * as lock from '../src/lock';
import { LOSS_COPY } from '../src/lossCopy';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { session } from '../src/session';
import { ThemeProvider, themeTokens, type Theme, type TypeRole } from '../src/theme';
import { Icon } from '../src/ui/Icon';
import { ScreenHeader } from '../src/ui/primitives';
import {
  groupedCell,
  groupedHeading,
  groupedRow,
} from '../src/ui/recipes';

const keychain = (
  jest.requireMock('tacendum-crypto') as { __keychain: Map<string, string> }
).__keychain;

type Style = Record<string, unknown>;

function flat(style: unknown): Style {
  const resolved =
    typeof style === 'function'
      ? (style as (s: { pressed: boolean }) => unknown)({ pressed: false })
      : style;
  return (StyleSheet.flatten(resolved as never) ?? {}) as Style;
}

function words(node: ReactTestRenderer.ReactTestInstance): string {
  return React.Children.toArray(node.props.children).join('');
}

/** A text style carries exactly the role's size, weight, line and spacing. */
function expectRole(style: Style, t: Theme, role: TypeRole): void {
  const want = t.type[role] as Style;
  for (const key of ['fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'fontFamily']) {
    expect([role, key, style[key]]).toEqual([role, key, want[key]]);
  }
}

let tree: ReactTestRenderer.ReactTestRenderer;

async function render(mode: 'light' | 'dark'): Promise<void> {
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode}>
        <SettingsScreen
          onBack={() => {}}
          onOpenLinkedDevices={() => {}}
          onOpenAccountEmail={() => {}}
          onOpenAccountUsername={() => {}}
          onSignedOut={() => {}}
          onLockNow={() => {}}
        />
      </ThemeProvider>,
    );
  });
  await ReactTestRenderer.act(async () => {});
}

async function press(testID: string): Promise<void> {
  await ReactTestRenderer.act(async () => {
    (
      tree.root
        .findAll(n => n.props.testID === testID && typeof n.props.onPress === 'function')[0]!
        .props.onPress as () => void
    )();
  });
}

async function typeCode(code: string): Promise<void> {
  for (const digit of code) await press(`pin-key-${digit}`);
  await press('pin-submit');
}

/** The ground of the whole screen. */
function ground(): unknown {
  const screen = tree.root.find(
    n => n.props.testID === 'settings-screen' && n.type === View,
  );
  return flat(screen.props.style).backgroundColor;
}

function isCell(node: ReactTestRenderer.ReactTestInstance, t: Theme): boolean {
  if (node.type !== View) return false;
  const style = flat(node.props.style);
  return (
    style.backgroundColor === t.color.paperLayer &&
    style.borderRadius === t.radius.card &&
    style.marginHorizontal === groupedCell(t).marginHorizontal
  );
}

/** The cells on screen, in order, each as the ids of the controls it holds. */
function cells(t: Theme): string[][] {
  return tree.root
    .findAll(n => isCell(n, t))
    .map(cell =>
      cell
        .findAll(
          n =>
            typeof n.props.testID === 'string' &&
            typeof n.props.onPress === 'function' &&
            (n.props.accessibilityRole === 'button' ||
              n.props.accessibilityRole === 'switch'),
        )
        .map(n => n.props.testID as string)
        .filter((id, i, all) => all.indexOf(id) === i),
    );
}

/** Every pressable row and switch row of the section, one id each. */
function rows(): string[] {
  return tree.root
    .findAll(
      n =>
        typeof n.props.testID === 'string' &&
        typeof n.props.onPress === 'function' &&
        /^(settings-(account|lock|loss|receipts|typing|relay|silence|push|sound|screensec|fieldmode|preview|appearance|autolock|privacy|terms|source|licenses|category-agents)|profile-sign-out$)/.test(
          n.props.testID,
        ) &&
        !/-(info|note)$/.test(n.props.testID),
    )
    .map(n => n.props.testID as string)
    .filter((id, i, all) => all.indexOf(id) === i);
}

/** Where a cell's words start, from the screen's edge. */
function textInset(t: Theme): number {
  return (
    (groupedCell(t).marginHorizontal as number) +
    (groupedRow(t).paddingLeft as number)
  );
}

/** The nearest View above `node` that sets a horizontal margin. */
function marginAbove(node: ReactTestRenderer.ReactTestInstance): unknown {
  let at: ReactTestRenderer.ReactTestInstance | null = node.parent;
  while (at) {
    const style = flat(at.props.style);
    if (style.marginHorizontal !== undefined) return style.marginHorizontal;
    at = at.parent;
  }
  return undefined;
}

beforeEach(() => {
  keychain.clear();
  session.setMode('real');
  jest.spyOn(legacyAgents, 'hasLeftovers').mockResolvedValue(true);
  jest.spyOn(legacyAgents, 'loadLeftovers').mockResolvedValue({
    machines: [],
    sharing: [],
    prompts: [],
  });
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
  jest.restoreAllMocks();
});

describe.each(['light', 'dark'] as const)('in %s', mode => {
  const t = themeTokens(mode);

  test('each section is a pushed screen on the grouped ground, every row of it in a cell', async () => {
    await lock.setup('123456');
    await render(mode);
    for (const [id, title] of [
      ['settings-category-account', 'Account'],
      ['settings-category-privacy', 'Privacy and security'],
      ['settings-category-chats', 'Chats and calls'],
      ['settings-category-notifications', 'Notifications'],
      ['settings-category-appearance', 'Appearance'],
      ['settings-category-about', 'About'],
    ] as const) {
      await press(id);
      expect([id, ground()]).toEqual([id, t.color.groupedGround]);
      expect(tree.root.findAllByType(ScreenHeader).map(n => n.props.title)).toEqual([
        title,
      ]);
      const inCells = cells(t).flat();
      const drawn = rows();
      expect([id, drawn.length > 0]).toEqual([id, true]);
      for (const row of drawn) expect([id, inCells]).toEqual([id, expect.arrayContaining([row])]);
      await press('settings-back');
    }
  });

  test('a group’s heading is the grouped heading of the recipes', async () => {
    await lock.setup('123456');
    await render(mode);
    for (const id of ['settings-category-privacy', 'settings-category-chats']) {
      await press(id);
      const headings = tree.root.findAll(
        n => n.type === Text && n.props.accessibilityRole === 'header' && n.props.accessible === true,
      );
      expect(headings.length).toBeGreaterThan(1);
      for (const heading of headings) {
        expect(flat(heading.props.style)).toMatchObject(groupedHeading(t) as Style);
      }
      await press('settings-back');
    }
  });

  test('Account: the sentence that explains the cell stands under it in small print, then Delete account alone in the last cell', async () => {
    await render(mode);
    await press('settings-category-account');
    expect(cells(t)).toEqual([
      ['settings-account-email', 'settings-account-username'],
      ['profile-sign-out'],
    ]);

    const note = tree.root.find(
      n => n.props.testID === 'settings-account-verification-note' && n.type === Text,
    );
    const style = flat(note.props.style);
    expectRole(style, t, 'compactBody');
    expect(style.color).toBe(t.color.inkMuted);
    expect(style.marginHorizontal).toBe(textInset(t));
    // Under the first cell and above the second, in reading order.
    const order = tree.root
      .findAll(
        n =>
          n.props.testID === 'settings-account-username' ||
          n.props.testID === 'settings-account-verification-note' ||
          n.props.testID === 'profile-sign-out',
      )
      .map(n => n.props.testID as string)
      .filter((id, i, all) => all.indexOf(id) === i);
    expect(order).toEqual([
      'settings-account-username',
      'settings-account-verification-note',
      'profile-sign-out',
    ]);

    const row = tree.root.findAll(
      n => n.props.testID === 'profile-sign-out' && typeof n.props.onPress === 'function',
    )[0]!;
    expect(row.findAllByType(Icon)).toHaveLength(0);
    const label = flat(row.findByType(Text).props.style);
    expectRole(label, t, 'body');
    expect(label.color).toBe(t.color.danger);
    expect(flat(row.props.style).minHeight).toBe(groupedRow(t).minHeight);

    const info = tree.root.find(
      n => n.props.testID === 'settings-account-lifecycle-info' && typeof n.props.onPress === 'function',
    );
    expect(marginAbove(info)).toBe(textInset(t));
  });

  test('Privacy and security with App Lock on: Turn off App Lock is alone in the last cell, a destructive row; Lock now acts in place, its cost its second line', async () => {
    await lock.setup('123456');
    await render(mode);
    await press('settings-category-privacy');
    const all = cells(t);
    expect(all.at(-1)).toEqual(['settings-lock-disable']);
    expect(all.slice(0, -1).flat()).not.toContain('settings-lock-disable');
    expect(all.at(-2)).toEqual(['settings-category-agents']);

    const disable = tree.root.findAll(
      n => n.props.testID === 'settings-lock-disable' && typeof n.props.onPress === 'function',
    )[0]!;
    expect(disable.findAllByType(Icon)).toHaveLength(0);
    const label = flat(disable.findByType(Text).props.style);
    expectRole(label, t, 'body');
    expect(label.color).toBe(t.color.danger);

    const lockNow = tree.root.findAll(
      n => n.props.testID === 'settings-lock-now' && typeof n.props.onPress === 'function',
    )[0]!;
    expect(lockNow.findAllByType(Icon)).toHaveLength(0);
    const change = tree.root.findAll(
      n => n.props.testID === 'settings-lock-change' && typeof n.props.onPress === 'function',
    )[0]!;
    expect(change.findAllByType(Icon).map(i => i.props.name)).toEqual(['chevron-forward']);

    const note = flat(
      tree.root.find(n => n.props.testID === 'settings-lock-now-note' && n.type === Text)
        .props.style,
    );
    expectRole(note, t, 'secondary');
    expect(note.color).toBe(t.color.inkMuted);
    expect(note.paddingHorizontal).toBe(groupedRow(t).paddingLeft);

    // Its confirmation is the one it has always had: the current code.
    await press('settings-lock-disable');
    expect(tree.root.findAll(n => n.props.testID === 'settings-pin-prompt')).not.toHaveLength(0);
  });

  test('Privacy and security’s information lines stand in line with the cells’ words', async () => {
    await render(mode);
    await press('settings-category-privacy');
    for (const id of ['settings-lock-code-info', 'settings-shot-info', 'settings-links-info']) {
      const control = tree.root.findAll(
        n => n.props.testID === id && typeof n.props.onPress === 'function',
      )[0]!;
      expect([id, marginAbove(control)]).toEqual([id, textInset(t)]);
    }
  });

  test('a step is a page on the page ground; the explanation’s title is a display title, and Licenses and the loss page say their title once', async () => {
    await render(mode);
    await press('settings-category-privacy');
    await press('settings-lock-enable');
    expect(ground()).toBe(t.color.paperGround);
    await typeCode('111222');
    await typeCode('111222');
    const title = tree.root.findAll(
      n => n.type === Text && words(n) === 'One code, two doors',
    );
    expect(title).toHaveLength(1);
    expectRole(flat(title[0]!.props.style), t, 'display');
    expect(title[0]!.props.maxFontSizeMultiplier).toBe(1.3);
    await press('settings-pin-cancel');
    expect(ground()).toBe(t.color.groupedGround);

    await press('settings-loss');
    expect(ground()).toBe(t.color.paperGround);
    expect(
      tree.root.findAll(n => n.type === Text && words(n) === LOSS_COPY.title),
    ).toHaveLength(1);
    await press('settings-step-done');
    await press('settings-back');

    await press('settings-category-about');
    await press('settings-licenses');
    expect(ground()).toBe(t.color.paperGround);
    expect(tree.root.findAll(n => n.type === Text && words(n) === 'Licenses')).toHaveLength(1);
  });

  test('About: the version is small print in the muted ink under its cell', async () => {
    await render(mode);
    await press('settings-category-about');
    const version = flat(
      tree.root.find(n => n.props.testID === 'settings-version' && n.type === Text).props
        .style,
    );
    expectRole(version, t, 'compactBody');
    expect(version.color).toBe(t.color.inkMuted);
  });
});

describe.each(['light', 'dark'] as const)('the destructive rows of the sections, in %s', mode => {
  const t = themeTokens(mode);

  /** A row's fill while it is pressed. */
  function pressedFill(testID: string): unknown {
    const row = tree.root.findAll(
      n =>
        n.props.testID === testID &&
        typeof n.props.onPress === 'function' &&
        typeof n.props.style === 'function',
    )[0]!;
    return StyleSheet.flatten(row.props.style({ pressed: true })).backgroundColor;
  }

  test('Turn off App Lock and Delete account take dangerWash when pressed, where a row that is not destructive takes paperInset', async () => {
    await lock.setup('123456');
    await render(mode);
    await press('settings-category-privacy');
    expect(pressedFill('settings-lock-disable')).toBe(t.color.dangerWash);
    expect(pressedFill('settings-lock-change')).toBe(t.color.paperInset);
    await press('settings-back');
    await press('settings-category-account');
    expect(pressedFill('profile-sign-out')).toBe(t.color.dangerWash);
  });

  test('the panel that asks before deleting the account draws no coloured rule at its side, and keeps its words and controls in their order', async () => {
    await render(mode);
    await press('settings-category-account');
    await press('profile-sign-out');
    const explanation = tree.root.find(
      n => n.type === Text && words(n).startsWith('Deleting your account erases'),
    );
    let panel = explanation.parent!;
    while (panel.type !== View) panel = panel.parent!;
    const style = flat(panel.props.style);
    expect(style.borderLeftWidth ?? 0).toBe(0);
    expect(style.borderLeftColor).toBeUndefined();
    expect(style.backgroundColor).toBe(t.color.paperLayer);
    // The explanation, then Keep my account, then Delete my account.
    const order = panel
      .findAll(
        n =>
          n === explanation ||
          (typeof n.props.onPress === 'function' &&
            ['profile-keep-signed-in', 'profile-sign-out-confirm'].includes(n.props.testID)),
      )
      .map(n => (n === explanation ? 'explanation' : (n.props.testID as string)))
      .filter((id, i, all) => all.indexOf(id) === i);
    expect(order).toEqual(['explanation', 'profile-keep-signed-in', 'profile-sign-out-confirm']);
  });
});
