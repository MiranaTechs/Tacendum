import React from 'react';
import { BackHandler, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as decoy from '../src/decoy';
import * as legacyAgents from '../src/legacyAgents';
import * as lock from '../src/lock';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { session } from '../src/session';

const keychain = (
  jest.requireMock('tacendum-crypto') as { __keychain: Map<string, string> }
).__keychain;

const CATEGORY_IDS = [
  'settings-category-account',
  'settings-category-privacy',
  'settings-category-chats',
  'settings-category-notifications',
  'settings-category-appearance',
  'settings-category-about',
] as const;

let backHandlers: Array<() => boolean>;

beforeEach(() => {
  keychain.clear();
  session.setMode('real');
  backHandlers = [];
  jest
    .spyOn(BackHandler, 'addEventListener')
    .mockImplementation((_event, handler) => {
      backHandlers.push(handler as () => boolean);
      return { remove: jest.fn() };
    });
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function render(
  props: Partial<React.ComponentProps<typeof SettingsScreen>> = {},
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <SettingsScreen
        onBack={() => {}}
        onOpenLinkedDevices={() => {}}
        onOpenAccountEmail={() => {}}
        {...props}
      />,
    );
  });
  return tree;
}

function control(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): ReactTestRenderer.ReactTestInstance {
  const node = tree.root
    .findAllByProps({ testID })
    .find(item => typeof item.props.onPress === 'function');
  if (!node) throw new Error(`No pressable ${testID}`);
  return node;
}

function button(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): ReactTestRenderer.ReactTestInstance {
  const node = tree.root
    .findAllByProps({ testID })
    .find(item => item.props.accessibilityRole === 'button');
  if (!node) throw new Error(`No accessible button ${testID}`);
  return node;
}

async function press(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    control(tree, testID).props.onPress();
  });
}

function has(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): boolean {
  return tree.root.findAllByProps({ testID }).length > 0;
}

function copy(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map(node =>
      Array.isArray(node.props.children)
        ? node.props.children.join('')
        : String(node.props.children ?? ''),
    )
    .join('\n');
}

async function hardwareBack(): Promise<boolean> {
  let consumed = false;
  await ReactTestRenderer.act(async () => {
    consumed = [...backHandlers].reverse().some(handler => handler());
  });
  return consumed;
}

test('the Settings home holds the six category rows, without mounted detail controls', async () => {
  const tree = await render();

  expect(
    CATEGORY_IDS.map(testID => button(tree, testID).props.accessibilityRole),
  ).toEqual(Array(6).fill('button'));
  expect(has(tree, 'settings-category-writing')).toBe(false);
  expect(copy(tree)).not.toContain('Writing assistant');
  expect(copy(tree)).toContain('Privacy and security');
  expect(copy(tree)).toContain('Chats and calls');
  expect(
    button(tree, 'settings-category-account').props.accessibilityHint,
  ).toMatch(/email|username/i);
  expect(has(tree, 'settings-lock-enable')).toBe(false);
  expect(has(tree, 'settings-account-email')).toBe(false);
  expect(has(tree, 'settings-preview-full')).toBe(false);
});

/** The pressable rows and controls on screen, in reading order, one id each. */
function controls(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  return tree.root
    .findAll(
      n =>
        typeof n.props.testID === 'string' &&
        typeof n.props.onPress === 'function' &&
        n.props.accessibilityRole === 'button',
    )
    .map(n => n.props.testID as string)
    // A testID reaches the composite and its host nodes; one per row.
    .filter((id, i, all) => all.indexOf(id) === i);
}

test('"Old AI connections" is the last row of Privacy and security while something is left, with its line, and Back returns there', async () => {
  const left = jest.spyOn(legacyAgents, 'hasLeftovers').mockResolvedValue(false);
  const without = await render();
  await ReactTestRenderer.act(async () => {});
  await press(without, 'settings-category-privacy');
  expect(has(without, 'settings-category-agents')).toBe(false);
  expect(copy(without)).not.toContain('Old AI connections');
  await ReactTestRenderer.act(async () => without.unmount());

  left.mockResolvedValue(true);
  jest.spyOn(legacyAgents, 'loadLeftovers').mockResolvedValue({
    machines: [],
    sharing: [],
    prompts: [],
  });
  const tree = await render();
  await ReactTestRenderer.act(async () => {});
  // Not on the root…
  expect(controls(tree).filter(id => id.startsWith('settings-category-'))).toEqual([
    ...CATEGORY_IDS,
  ]);

  // …but last in Privacy and security, with its own line under it.
  await press(tree, 'settings-category-privacy');
  expect(controls(tree).at(-1)).toBe('settings-category-agents');
  expect(button(tree, 'settings-category-agents').props.accessibilityHint).toBe(
    'Machines, sharing and saved prompts from earlier versions',
  );
  expect(copy(tree)).toContain(
    'Machines, sharing and saved prompts from earlier versions',
  );

  await press(tree, 'settings-category-agents');
  expect(has(tree, 'legacy-agents')).toBe(true);
  expect(copy(tree)).toContain('Tacendum no longer works with AI agents. Disconnect what earlier versions set up.');
  expect(button(tree, 'settings-back').props.accessibilityLabel).toBe(
    'Back to Privacy and security',
  );

  // The header's Back and the system's both return to Privacy and security,
  // and from there to the root.
  await press(tree, 'settings-back');
  expect(has(tree, 'legacy-agents')).toBe(false);
  expect(has(tree, 'settings-category-agents')).toBe(true);
  expect(has(tree, 'settings-lock-enable')).toBe(true);
  await press(tree, 'settings-category-agents');
  expect(await hardwareBack()).toBe(true);
  expect(has(tree, 'settings-lock-enable')).toBe(true);
  expect(await hardwareBack()).toBe(true);
  expect(has(tree, 'settings-category-privacy')).toBe(true);
});

test('"Old AI connections" reads the same in a duress session, in the same place', async () => {
  jest.spyOn(legacyAgents, 'hasLeftovers').mockResolvedValue(true);
  const real = await render();
  await ReactTestRenderer.act(async () => {});
  await press(real, 'settings-category-privacy');
  const realRow = button(real, 'settings-category-agents').props;
  const realOrder = controls(real);
  await ReactTestRenderer.act(async () => real.unmount());

  session.setMode('duress');
  const coerced = await render();
  await ReactTestRenderer.act(async () => {});
  await press(coerced, 'settings-category-privacy');
  const decoyRow = button(coerced, 'settings-category-agents').props;
  expect(controls(coerced)).toEqual(realOrder);
  expect([decoyRow.accessibilityLabel, decoyRow.accessibilityHint]).toEqual([
    realRow.accessibilityLabel,
    realRow.accessibilityHint,
  ]);
});

test('a category mounts only its controls and header back returns through home', async () => {
  const onBack = jest.fn();
  const onSectionChange = jest.fn();
  const tree = await render({ onBack, onSectionChange });

  await press(tree, 'settings-category-privacy');
  expect(has(tree, 'settings-lock-enable')).toBe(true);
  expect(has(tree, 'settings-screensec-switch')).toBe(true);
  expect(has(tree, 'settings-account-email')).toBe(false);
  expect(onSectionChange).toHaveBeenLastCalledWith('privacy');

  await press(tree, 'settings-back');
  expect(has(tree, 'settings-category-privacy')).toBe(true);
  expect(has(tree, 'settings-lock-enable')).toBe(false);
  expect(onSectionChange).toHaveBeenLastCalledWith(null);
  expect(onBack).not.toHaveBeenCalled();

  await press(tree, 'settings-back');
  expect(onBack).toHaveBeenCalledTimes(1);
});

test('as the home tab (no onBack) the root shows the tab title and no Back; a section still returns to it', async () => {
  const onSectionChange = jest.fn();
  const tree = await render({ onBack: undefined, onSectionChange });

  expect(has(tree, 'settings-back')).toBe(false);
  expect(has(tree, 'settings-home-header')).toBe(true);
  // Android's Back at the root is not Settings' to answer: it yields, and
  // the router hands it to the system as it does on every home tab.
  expect(await hardwareBack()).toBe(false);

  await press(tree, 'settings-category-privacy');
  expect(has(tree, 'settings-home-header')).toBe(false);
  expect(button(tree, 'settings-back').props.accessibilityLabel).toBe(
    'Back to Settings',
  );
  await press(tree, 'settings-back');
  expect(has(tree, 'settings-category-privacy')).toBe(true);
  expect(has(tree, 'settings-back')).toBe(false);
  expect(onSectionChange).toHaveBeenLastCalledWith(null);

  await press(tree, 'settings-category-about');
  expect(await hardwareBack()).toBe(true);
  expect(has(tree, 'settings-category-about')).toBe(true);
  expect(has(tree, 'settings-back')).toBe(false);
});

test('App Lock returns to Privacy, and Privacy returns home', async () => {
  const tree = await render();

  await press(tree, 'settings-category-privacy');
  await press(tree, 'settings-lock-enable');
  expect(has(tree, 'settings-pin-cancel')).toBe(true);
  await press(tree, 'settings-back');
  expect(has(tree, 'settings-lock-enable')).toBe(true);
  expect(has(tree, 'settings-category-privacy')).toBe(false);
  await press(tree, 'settings-back');
  expect(has(tree, 'settings-lock-enable')).toBe(false);
  expect(has(tree, 'settings-category-privacy')).toBe(true);
});

test('Android back mirrors header back and a busy App Lock commit cannot be escaped', async () => {
  let release!: () => void;
  jest
    .spyOn(decoy, 'setupDecoy')
    .mockImplementation(
      () => new Promise<void>(resolve => (release = resolve)),
    );
  const backHandlerRef: React.MutableRefObject<(() => boolean) | null> = {
    current: null,
  };
  const tree = await render({ backHandlerRef });

  expect(backHandlerRef.current).toBe(backHandlers[0]);

  await press(tree, 'settings-category-privacy');
  await press(tree, 'settings-lock-enable');
  for (const digit of '111222') await press(tree, `pin-key-${digit}`);
  await press(tree, 'pin-submit');
  for (const digit of '111222') await press(tree, `pin-key-${digit}`);
  await press(tree, 'pin-submit');
  await press(tree, 'settings-lock-commit');

  expect(await hardwareBack()).toBe(true);
  expect(backHandlerRef.current?.()).toBe(true);
  await press(tree, 'settings-back');
  expect(has(tree, 'settings-lock-commit')).toBe(true);

  await ReactTestRenderer.act(async () => release());
  expect(has(tree, 'settings-lock-commit')).toBe(false);
  expect(has(tree, 'settings-lock-change')).toBe(true);
  expect(await hardwareBack()).toBe(true);
  expect(has(tree, 'settings-category-privacy')).toBe(true);

  await ReactTestRenderer.act(async () => tree.unmount());
  expect(backHandlerRef.current).toBe(null);
});

test('a failed App Lock status read keeps independent privacy controls available and can retry', async () => {
  const status = jest
    .spyOn(lock, 'status')
    .mockRejectedValueOnce(new Error('Keychain unavailable'))
    .mockResolvedValueOnce({ enabled: false, autolockSec: 0 });
  const tree = await render();

  await press(tree, 'settings-category-privacy');
  expect(has(tree, 'settings-lock-status-error')).toBe(true);
  expect(has(tree, 'settings-lock-status-retry')).toBe(true);
  expect(has(tree, 'settings-fieldmode-switch')).toBe(false);
  expect(has(tree, 'settings-lock-enable')).toBe(false);
  expect(has(tree, 'settings-screensec-switch')).toBe(true);
  expect(has(tree, 'settings-shot-info')).toBe(true);
  expect(has(tree, 'settings-links-info')).toBe(true);
  expect(has(tree, 'settings-loss')).toBe(true);

  await press(tree, 'settings-lock-status-retry');
  expect(status).toHaveBeenCalledTimes(2);
  expect(has(tree, 'settings-lock-status-error')).toBe(false);
  expect(has(tree, 'settings-lock-enable')).toBe(true);
  expect(has(tree, 'settings-fieldmode-switch')).toBe(true);
});

test('an initial Account section explains verification and deletion outcomes', async () => {
  const tree = await render({ initialSection: 'account' });
  const words = copy(tree);

  // The lead is a FACT, true in every state (V1, 2026-10-08): it names what
  // needs a verified email and what needs none, and never reads as a setup
  // step still owed — not even on a sibling device that holds no row.
  expect(words).toMatch(
    /Usernames and username search need a verified email.*Chats and calls by Tacendum ID or QR code need none/,
  );
  expect(words).not.toContain('Verify an email address to');
  expect(words).toContain('Tacendum ID or QR code');
  expect(words).toContain('Deleting your account and starting again');
  expect(words).not.toContain('Other people keep their copies');

  await press(tree, 'settings-account-lifecycle-info');
  const opened = copy(tree);
  expect(opened).toContain('even on the same device');
  expect(opened).toContain('Other people keep their copies of your messages');
  expect(opened).toContain('Other linked devices keep their own accounts');
  expect(opened).toContain(
    'Restarting, updating or offloading Tacendum keeps your ID',
  );
});
