/**
 * The resend minute for the PHONE class, pin ON: after a text is requested,
 * "Send another code" waits out the server's per-number minute visibly —
 * a tap inside it sends nothing and answers the same, so the button says
 * how long the wait is instead of inviting it. Derived from the durable
 * row, so it survives a remount. */
import { GroundProvider } from '../src/ui/ground';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as accountsPhone from '../src/accountsPhone';
import { ACCOUNTS_PHONE_COPY } from '../src/accountsPhoneCopy';
import * as relay from '../src/api';
import * as db from '../src/db';
import * as reauth from '../src/reauth';
import { ThemeProvider, themeTokens } from '../src/theme';
import { InfoDisclosure } from '../src/ui/InfoDisclosure';
import { OutlineButton, PrimaryButton, TextAction } from '../src/ui/primitives';
import { field, fieldError, fieldFocused, groupedCell, groupedHeading } from '../src/ui/recipes';
import { AccountPhoneScreen, NUMBER_INTRO_INFO_LABEL } from '../src/screens/AccountPhoneScreen';

jest.mock('../src/registration', () => ({
  createOrRestoreAccount: jest.fn(),
}));
jest.mock('../src/phoneUi', () => ({ PHONE_UI_ENABLED: true }));

const NOW_MS = 1_756_000_000_000;

async function render(el: React.ReactElement): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(el);
  });
  return tree;
}

function node(tree: ReactTestRenderer.ReactTestRenderer, testID: string, prop: string) {
  return tree.root.findAllByProps({ testID }).find(n => n.props[prop] !== undefined);
}

async function press(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  await ReactTestRenderer.act(async () => {
    node(tree, testID, 'onPress')!.props.onPress();
  });
}

/** Wall clock and timers together — never one without the other. */
async function elapse(ms: number) {
  await ReactTestRenderer.act(async () => {
    // Modern fake timers move Date.now() WITH the timers they run, so this
    // one call is the lock-step: a setSystemTime beside it would move the
    // wall clock twice (0:34 where 0:47 was due).
    jest.advanceTimersByTime(ms);
  });
}

function pendingRow(requestedAt: number): db.PhoneIdentifierRow {
  return {
    phone: null,
    verifiedAt: null,
    discoverable: false,
    pendingPhone: '+15555550100',
    pendingRequestedAt: requestedAt,
    restoredAt: null,
  };
}

const request = (tree: ReactTestRenderer.ReactTestRenderer) =>
  node(tree, 'account-number-request', 'onPress')!;

beforeEach(() => {
  jest.useFakeTimers({ now: NOW_MS });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('after a text is requested the button counts the minute down, then re-arms', async () => {
  jest
    .spyOn(db, 'loadPhoneIdentifier')
    .mockResolvedValueOnce(null)
    .mockResolvedValue(pendingRow(NOW_MS));
  jest.spyOn(accountsPhone, 'requestPhoneAttachCode').mockResolvedValue('sent');
  const tree = await render(<AccountPhoneScreen onBack={jest.fn()} />);
  await ReactTestRenderer.act(async () => {
    node(tree, 'account-number-input', 'onChangeText')!.props.onChangeText('+15555550100');
  });
  await press(tree, 'account-number-sms-consent');
  await press(tree, 'account-number-request');
  expect(request(tree).props.disabled).toBe(true);
  expect(request(tree).props.label).toBe(ACCOUNTS_PHONE_COPY.numberRequestAgainIn('1:00'));
  await elapse(13_000);
  expect(request(tree).props.label).toBe(ACCOUNTS_PHONE_COPY.numberRequestAgainIn('0:47'));
  await elapse(47_000);
  expect(request(tree).props.disabled).toBe(false);
  expect(request(tree).props.label).toBe(ACCOUNTS_PHONE_COPY.numberRequestAgain);
  tree.unmount();
});

test('the countdown survives a remount, from the row', async () => {
  jest.spyOn(db, 'loadPhoneIdentifier').mockResolvedValue(pendingRow(NOW_MS - 13_000));
  const tree = await render(<AccountPhoneScreen onBack={jest.fn()} />);
  await press(tree, 'account-number-sms-consent');
  expect(request(tree).props.disabled).toBe(true);
  expect(request(tree).props.label).toBe(ACCOUNTS_PHONE_COPY.numberRequestAgainIn('0:47'));
  tree.unmount();
});

test.each(['light', 'dark'] as const)('in %s, the phone and code fields use the shared styles and Verify is the only filled action', async mode => {
  jest.spyOn(db, 'loadPhoneIdentifier').mockResolvedValue(pendingRow(Date.now() - 60_000));
  jest.spyOn(accountsPhone, 'confirmPhoneAttach').mockResolvedValue('failed');
  const tree = await render(
    <ThemeProvider mode={mode}><AccountPhoneScreen onBack={jest.fn()} /></ThemeProvider>,
  );
  expect(tree.root.findByType(GroundProvider).props.ground).toBe('page');
  const t = themeTokens(mode);
  const number = node(tree, 'account-number-input', 'onChangeText')!;
  const code = node(tree, 'account-number-code', 'onChangeText')!;
  expect(code.props.placeholder).toBeUndefined();
  expect(code.props).toMatchObject({
    accessibilityLabel: ACCOUNTS_PHONE_COPY.codePlaceholder,
    keyboardType: 'number-pad',
    autoComplete: 'one-time-code',
    textContentType: 'oneTimeCode',
  });
  expect(StyleSheet.flatten(number.props.style)).toMatchObject(field(t));
  expect(StyleSheet.flatten(code.props.style)).toMatchObject({ ...field(t), ...t.type.verificationCode });
  for (const label of [ACCOUNTS_PHONE_COPY.numberTitle, ACCOUNTS_PHONE_COPY.codePlaceholder]) {
    const text = tree.root.findAllByType(Text).find(n =>
      n.props.children === label && n.props.accessibilityRole !== 'header',
    )!;
    expect(StyleSheet.flatten(text.props.style)).toMatchObject({ ...t.type.secondary, color: t.color.inkMuted });
  }
  const consent = node(tree, 'account-number-sms-consent', 'onPress')!;
  const box = consent.findAllByType(View).find(n =>
    StyleSheet.flatten(n.props.style)?.width === t.layout.checkbox,
  )!;
  expect(StyleSheet.flatten(box.props.style)).toMatchObject({
    height: t.layout.checkbox, borderRadius: t.radius.checkbox, borderColor: t.color.lineField,
  });
  await press(tree, 'account-number-sms-consent');
  expect(StyleSheet.flatten(box.props.style)).toMatchObject({ backgroundColor: t.color.pine });
  await ReactTestRenderer.act(async () => {
    code.props.onFocus();
    code.props.onChangeText('123456');
  });
  expect(StyleSheet.flatten(code.props.style)).toMatchObject(fieldFocused(t));
  await press(tree, 'account-number-verify');
  expect(StyleSheet.flatten(code.props.style)).toMatchObject(fieldError(t));
  expect(StyleSheet.flatten(number.props.style)).toMatchObject({ borderColor: t.color.lineInput });
  expect(tree.root.findAllByType(PrimaryButton).map(n => n.props.testID)).toEqual(['account-number-verify']);
  expect(tree.root.findAllByType(TextAction).map(n => n.props.testID)).toContain('account-number-request');
  await ReactTestRenderer.act(async () => tree.unmount());
});

test('unlinking a number dispatches once and Keep cannot close the pending question', async () => {
  let phone: db.PhoneIdentifierRow | null = {
    ...pendingRow(NOW_MS), phone: '+15555550100', verifiedAt: NOW_MS,
    pendingPhone: null, pendingRequestedAt: null,
  };
  jest.spyOn(db, 'loadPhoneIdentifier').mockImplementation(async () => phone);
  jest.spyOn(db, 'clearPhoneIdentifier').mockImplementation(async () => { phone = null; });
  jest.spyOn(reauth, 'currentToken').mockResolvedValue('session');
  let finish!: () => void;
  const held = new Promise<void>(resolve => { finish = resolve; });
  const remove = jest.spyOn(relay, 'apiUnlinkPhone').mockReturnValue(held);
  const tree = await render(<AccountPhoneScreen onBack={jest.fn()} />);
  await press(tree, 'account-number-unlink');
  const confirm = node(tree, 'account-number-unlink-confirm', 'onPress')!.props.onPress;
  const keep = node(tree, 'account-number-unlink-cancel', 'onPress')!.props.onPress;
  await ReactTestRenderer.act(async () => { confirm(); confirm(); });
  const disabled = node(tree, 'account-number-unlink-cancel', 'accessibilityState')!.props.accessibilityState.disabled;
  await ReactTestRenderer.act(async () => keep());
  const stillOpen = node(tree, 'account-number-unlink-confirm', 'onPress') !== undefined;
  const prematureError = tree.root.findAllByProps({ testID: 'account-number-error' }).length > 0;
  expect(phone).not.toBeNull();
  await ReactTestRenderer.act(async () => finish());
  expect({ calls: remove.mock.calls.length, disabled, stillOpen, prematureError }).toEqual({
    calls: 1, disabled: true, stillOpen: true, prematureError: false,
  });
  expect(phone).toBeNull();
  expect(node(tree, 'account-number-unlink-confirm', 'onPress')).toBeUndefined();
});

test('the linked number and discovery settings are grouped and removal is a danger row', async () => {
  jest.spyOn(db, 'loadPhoneIdentifier').mockResolvedValue({
    ...pendingRow(Date.now()), phone: '+15555550100', pendingPhone: null, pendingRequestedAt: null,
  });
  const tree = await render(<AccountPhoneScreen onBack={jest.fn()} />);
  const t = themeTokens();
  const views = tree.root.findAllByType(View);
  expect(StyleSheet.flatten(views[0].props.style)).toMatchObject({ backgroundColor: t.color.groupedGround });
  expect(tree.root.findByType(GroundProvider).props.ground).toBe('grouped');
  const identity = views.find(n => n.props.testID === 'account-number-identity')!;
  expect(StyleSheet.flatten(identity.props.style)).toMatchObject({ ...groupedCell(t), marginHorizontal: t.space.s0 });
  expect(StyleSheet.flatten(identity.findByType(Text).props.style)).toMatchObject(t.type.body);
  const heading = tree.root.findAllByType(Text).find(n => n.props.children === ACCOUNTS_PHONE_COPY.discoverableTitle)!;
  expect(heading.props.accessibilityRole).toBe('header');
  expect(StyleSheet.flatten(heading.props.style)).toMatchObject({ ...groupedHeading(t), marginHorizontal: t.space.s0 });
  const remove = node(tree, 'account-number-unlink', 'onPress')!;
  expect(StyleSheet.flatten(remove.findByType(Text).props.style)).toMatchObject({ ...t.type.body, color: t.color.danger });
  await ReactTestRenderer.act(async () => tree.unmount());
});

test.each(['light', 'dark'] as const)('in %s, removing a linked number asks with an outlined danger action', async mode => {
  const phone = '+15555550100';
  jest.spyOn(db, 'loadPhoneIdentifier').mockResolvedValue({
    ...pendingRow(Date.now()), phone, pendingPhone: null, pendingRequestedAt: null,
  });
  const tree = await render(
    <ThemeProvider mode={mode}><AccountPhoneScreen onBack={jest.fn()} /></ThemeProvider>,
  );
  const t = themeTokens(mode);
  await press(tree, 'account-number-unlink');
  const [question, ...details] = (ACCOUNTS_PHONE_COPY.numberUnlinkConfirm(phone)).split('? ');
  const action = tree.root.findAllByType(OutlineButton).find(n => n.props.testID === 'account-number-unlink-confirm');
  expect(action?.props.tone).toBe('danger');
  const button = action!.findAll(n => typeof n.props.style === 'function')[0]!;
  expect(StyleSheet.flatten(button.props.style({ pressed: false }))).toMatchObject({
    minHeight: t.layout.buttonHeight, borderColor: t.color.danger,
  });
  expect(StyleSheet.flatten(action!.findByType(Text).props.style))
    .toMatchObject({ ...t.type.button, color: t.color.danger });
  expect(tree.root.findAllByType(PrimaryButton)).toHaveLength(0);
  const steps = tree.root.findAll(n =>
    n === action || (n.type === TextAction && n.props.testID === 'account-number-unlink-cancel') ||
    (n.type === Text && [ `${question}?`, details.join('? ') ].includes(n.props.children)),
  );
  expect(steps.map(n => n.props.testID ?? n.props.children)).toEqual([
    `${question}?`, details.join('? '), 'account-number-unlink-confirm', 'account-number-unlink-cancel',
  ]);
  expect(StyleSheet.flatten(steps[0]!.props.style)).toMatchObject(t.type.bodyStrong);
  expect(StyleSheet.flatten(steps[1]!.props.style)).toMatchObject(t.type.compactBody);
  await ReactTestRenderer.act(() => tree.unmount());
});

test.each(['light', 'dark'] as const)('in %s, the first sentence stands above the field and the rest of the paragraph, word for word and in order, waits behind its information line', async mode => {
  jest.spyOn(db, 'loadPhoneIdentifier').mockResolvedValue(null);
  const tree = await render(
    <ThemeProvider mode={mode}><AccountPhoneScreen onBack={jest.fn()} /></ThemeProvider>,
  );
  const t = themeTokens(mode);
  const intro = ACCOUNTS_PHONE_COPY.numberIntro;
  const flat = (n: { props: { style?: unknown } }) =>
    (StyleSheet.flatten(n.props.style as never) ?? {}) as Record<string, unknown>;
  const textOf = (words: string) =>
    tree.root.findAllByType(Text).find(n => n.props.children === words);
  // The reading column opens with one sentence, the paragraph's first.
  const column = tree.root.findAll(
    n => typeof n.type === 'string' && flat(n).maxWidth === t.layout.contentMax,
  )[0]!;
  const opening = column.findAllByType(Text)[0]!;
  const lead = String(opening.props.children);
  expect(lead.endsWith('.') && !lead.includes('. ')).toBe(true);
  expect(intro.startsWith(`${lead} `)).toBe(true);
  expect(StyleSheet.flatten(opening.props.style)).toMatchObject({ ...t.type.body, color: t.color.inkBody });
  const moved = intro.slice(lead.length + 1);
  expect(textOf(intro)).toBeUndefined();
  expect(textOf(moved)).toBeUndefined();
  // Directly under it, the information line; the field after it.
  const hosts = tree.root.findAll(n => typeof n.type === 'string');
  const after = hosts.slice(hosts.indexOf(opening.findAll(n => typeof n.type === 'string')[0]!) + 1);
  const next = after.find(n => (n.type as string) === 'Text')!;
  expect(next.props.children).toBe(NUMBER_INTRO_INFO_LABEL);
  const row = tree.root.findAll(
    n => n.props.testID === 'account-number-intro-info' && typeof n.props.style === 'function',
  )[0]!;
  expect(row.findAll(n => n === next)).toHaveLength(1);
  expect(row.props.accessibilityRole).toBe('button');
  expect(row.props.accessibilityLabel).toBe(NUMBER_INTRO_INFO_LABEL);
  expect(row.props.accessibilityState).toEqual({ expanded: false });
  const input = hosts.find(n => n.props.testID === 'account-number-input')!;
  expect(hosts.indexOf(next)).toBeLessThan(hosts.indexOf(input));

  await press(tree, 'account-number-intro-info');
  expect(row.props.accessibilityState).toEqual({ expanded: true });
  const lines = tree.root
    .findAll(n => n.type === InfoDisclosure && n.props.testID === 'account-number-intro-info')[0]!
    .findAllByType(Text)
    .slice(1)
    .map(n => String(n.props.children));
  expect(lines).toEqual([moved]);
  expect(StyleSheet.flatten(textOf(moved)!.props.style)).toMatchObject({ color: t.color.inkMuted });
  await ReactTestRenderer.act(async () => tree.unmount());
});
