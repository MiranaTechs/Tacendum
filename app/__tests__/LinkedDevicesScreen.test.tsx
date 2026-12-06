/**
 * Linked devices:
 *
 *  - the roster row's accessibility label said "Device K3MQ,
 *    phone" for the user's OWN device (the visible row already says "This
 *    device") and used the raw class token instead of the one slot-word
 *    chokepoint (`LINKING_COPY.slotLabel`) every visible rendering goes
 *    through.
 *  - the recovery notices carry the device CLASS only
 *    (linking.ts) — never which identifier class proved the code — so their
 *    sentences must not claim the recovery used "your account's email". */
import { GroundProvider } from '../src/ui/ground';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as relay from '../src/api';
import { ACCOUNTS_COPY } from '../src/accountsCopy';
import { DEVICE_NOUN } from '../src/deviceNoun';
import * as db from '../src/db';
import * as linking from '../src/linking';
import { LINKING_COPY } from '../src/linkingCopy';
import { shortId } from '../src/person';
import * as reauth from '../src/reauth';
import { ThemeProvider, themeTokens, type Look } from '../src/theme';
import { OutlineButton, PrimaryButton, TextAction } from '../src/ui/primitives';
import { Icon } from '../src/ui/Icon';
import { groupedCell, groupedHeading, groupedRow, groupedRowBody } from '../src/ui/recipes';
import { LinkedDevicesScreen } from '../src/screens/LinkedDevicesScreen';

jest.mock('../src/registration', () => ({
  createOrRestoreAccount: jest.fn(),
}));

const SELF = '01HQSELF000000000000000000';
const OTHER = '01HQ0THER00000000000000000';
const NOW_MS = 1_756_000_000_000;
const profile: db.ProfileRow = {
  userId: SELF,
  registrationId: 7,
  displayName: '',
  about: '',
  avatarB64: '',
  profileVersion: 0,
};

async function render(mode: 'light' | 'dark' = 'light', look: Look = 'blue'): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode} look={look}>
        <LinkedDevicesScreen profile={profile} onBack={jest.fn()} onLinkNew={jest.fn()} />
      </ThemeProvider>,
    );
  });
  return tree;
}

/** The row's Pressable — the node that carries the label AND the press. */
function row(tree: ReactTestRenderer.ReactTestRenderer, userId: string) {
  return tree.root
    .findAllByProps({ testID: `linked-device-${userId}` })
    .find(n => n.props.onPress !== undefined)!;
}

/** Every string inside the node carrying `testID`. */
const textOf = (tree: ReactTestRenderer.ReactTestRenderer, testID: string): string =>
  tree.root
    .findAllByProps({ testID })[0]!
    .findAllByType(Text)
    .map(n =>
      Array.isArray(n.props.children)
        ? n.props.children.join('')
        : String(n.props.children ?? ''),
    )
    .join('\n');

beforeEach(() => {
  jest.spyOn(db, 'listLinkedDevices').mockResolvedValue([
    { userId: SELF, class: 'phone', state: 'linked', updatedAt: NOW_MS, certsJson: '' },
    { userId: OTHER, class: 'tablet', state: 'linked', updatedAt: NOW_MS, certsJson: '' },
  ]);
  jest.spyOn(db, 'loadRecoveryNotice').mockResolvedValue(null);
  jest.spyOn(linking, 'reconcilePendingLink').mockResolvedValue(undefined as never);
  jest.spyOn(linking, 'redrivePendingMutations').mockResolvedValue(undefined as never);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the roster row is announced the way it is shown', () => {
  it('the own device says "This device" and the slot word; another device its short id and slot', async () => {
    const tree = await render();
    expect(row(tree, SELF).props.accessibilityLabel).toBe(
      `This device, ${LINKING_COPY.slotLabel('phone')}`,
    );
    expect(row(tree, OTHER).props.accessibilityLabel).toBe(
      `Device ${shortId(OTHER)}, ${LINKING_COPY.slotLabel('tablet')}`,
    );
    tree.unmount();
  });
});

it.each([['light', 'blue'], ['dark', 'blue'], ['light', 'green']] as const)('in %s %s, draws all three device kinds in one grouped cell below the link action', async (mode, look) => {
  const desktop = '01HQDESKTOP00000000000000';
  jest.spyOn(db, 'listLinkedDevices').mockResolvedValue([
    { userId: SELF, class: 'phone', state: 'linked', updatedAt: NOW_MS, certsJson: '' },
    { userId: OTHER, class: 'tablet', state: 'linked', updatedAt: NOW_MS, certsJson: '' },
    { userId: desktop, class: 'desktop', state: 'linked', updatedAt: NOW_MS, certsJson: '' },
  ]);
  const tree = await render(mode, look);
  const t = themeTokens(mode, look);
  const views = tree.root.findAllByType(View);
  expect(StyleSheet.flatten(views[0].props.style)).toMatchObject({ backgroundColor: t.color.groupedGround });
  expect(tree.root.findByType(GroundProvider).props.ground).toBe('grouped');
  const cell = views.find(n => n.props.testID === 'linked-devices-roster')!;
  expect(StyleSheet.flatten(cell.props.style)).toMatchObject(groupedCell(t));
  const linkAction = tree.root.findAllByProps({ testID: 'open-link-device' })
    .find(n => typeof n.props.style === 'function')!;
  expect(StyleSheet.flatten(linkAction.props.style({ pressed: false })))
    .toMatchObject({ minHeight: t.layout.rowHeight });
  expect(linkAction.findByType(Icon).props).toMatchObject({
    name: 'link-outline', size: t.layout.icon.action, color: t.color.onAccentTint,
  });
  expect(linkAction.findAllByType(View).some(n =>
    StyleSheet.flatten(n.props.style)?.backgroundColor === t.color.accentTint &&
    StyleSheet.flatten(n.props.style)?.width === t.layout.actionDisc,
  )).toBe(true);
  expect(StyleSheet.flatten(linkAction.findByType(Text).props.style))
    .toMatchObject({ ...t.type.bodyStrong, color: t.color.pine });
  const order = JSON.stringify(tree.toJSON());
  expect(order.indexOf('open-link-device')).toBeLessThan(order.indexOf('linked-devices-roster'));
  for (const [id, kind, glyph] of [
    [SELF, 'phone', 'phone-portrait-outline'],
    [OTHER, 'tablet', 'tablet-portrait-outline'],
    [desktop, 'desktop', 'desktop-outline'],
  ] as const) {
    const entry = row(tree, id);
    expect(cell.findAllByProps({ testID: entry.props.testID })).toContain(entry);
    expect(StyleSheet.flatten(entry.props.style({ pressed: false }))).toMatchObject(groupedRow(t));
    expect(entry.findAllByType(Icon).map(n => n.props)).toEqual([
      expect.objectContaining({ name: glyph, size: t.layout.icon.row, color: t.color.pine }),
      expect.objectContaining({ name: 'chevron-forward', size: t.layout.icon.chevron, color: t.color.inkMuted }),
    ]);
    const [kindText, tail, own] = entry.findAllByType(Text);
    expect(kindText.props.children).toBe(LINKING_COPY.slotLabel(kind));
    expect(StyleSheet.flatten(kindText.props.style)).toMatchObject(t.type.body);
    expect(tail.props.children).toBe(shortId(id));
    expect(StyleSheet.flatten(tail.props.style)).toMatchObject(t.type.utilityData);
    expect(entry.findAllByType(View).some(n => {
      const style = StyleSheet.flatten(n.props.style);
      const body = groupedRowBody(t, id === SELF);
      return style?.borderTopWidth === body.borderTopWidth && style?.borderTopColor === body.borderTopColor;
    })).toBe(true);
    if (id === SELF) {
      expect(own.props.children).toBe('This device');
      expect(StyleSheet.flatten(own.props.style)).toMatchObject({ ...t.type.secondary, color: t.color.inkMuted });
    } else {
      expect(own).toBeUndefined();
    }
  }
  await ReactTestRenderer.act(async () => tree.unmount());
});

it('disabling a key names the other device and says it keeps its copies', async () => {
  const tree = await render();
  const action = (testID: string) => tree.root
    .findAllByProps({ testID }).find(node => typeof node.props.onPress === 'function');
  await ReactTestRenderer.act(async () => row(tree, SELF).props.onPress());
  expect(action('device-revoke')).toBeUndefined();
  await ReactTestRenderer.act(async () => action('linked-devices-back')!.props.onPress());
  await ReactTestRenderer.act(async () => row(tree, OTHER).props.onPress());
  const label = `Permanently disable the key for tablet ${shortId(OTHER)}`;
  expect(action('device-revoke')!.props.label ?? action('device-revoke')!.props.accessibilityLabel).toBe(label);
  const t = themeTokens();
  const revoke = action('device-revoke')!;
  expect(StyleSheet.flatten(revoke.findByType(Text).props.style)).toMatchObject({ ...t.type.body, color: t.color.danger });
  expect(revoke.findAllByType(Icon)).toHaveLength(0);
  const heading = tree.root.findAllByType(Text).find(n => n.props.children === LINKING_COPY.slotLabel('tablet'))!;
  expect(heading.props.accessibilityRole).toBe('header');
  expect(StyleSheet.flatten(heading.props.style)).toMatchObject(groupedHeading(t));
  await ReactTestRenderer.act(async () => action('device-revoke')!.props.onPress());
  expect(action('confirm-revoke')!.props.label ?? action('confirm-revoke')!.props.accessibilityLabel).toBe(label);
  expect(tree.root.findAllByType(Text).map(n => n.props.children).join(' ')).toContain(
    `${label}? It won’t receive new messages on this account. It keeps what it already has.`,
  );
  await ReactTestRenderer.act(async () => tree.unmount());
});

describe('the recovery notices never name an identifier class they do not know', () => {
  it('the deck sentences are class-neutral', () => {
    expect(ACCOUNTS_COPY.noticeRequested('tablet', 'Friday')).not.toMatch(/email/i);
    expect(ACCOUNTS_COPY.noticeRequested('tablet', 'Friday')).toContain('tablet');
    expect(ACCOUNTS_COPY.noticeRequested('tablet', 'Friday')).toContain('Friday');
    expect(ACCOUNTS_COPY.noticeCompleted('tablet')).not.toMatch(/email/i);
    expect(ACCOUNTS_COPY.noticeCompleted('tablet')).toContain('tablet');
  });

  it('a requested notice renders with the slot and the deadline, and no identifier class', async () => {
    jest.spyOn(db, 'loadRecoveryNotice').mockResolvedValue({
      kind: 'requested',
      groupId: '01HQGGGG0000000000000000G0',
      class: 'tablet',
      completesAt: Math.floor(NOW_MS / 1000) + 72 * 3600,
      receivedAt: NOW_MS,
    });
    const tree = await render();
    const banner = textOf(tree, 'recovery-banner');
    expect(banner).toContain(LINKING_COPY.slotLabel('tablet'));
    expect(banner).not.toMatch(/email/i);
    tree.unmount();
  });

  it('a completed notice renders the same way', async () => {
    jest.spyOn(db, 'loadRecoveryNotice').mockResolvedValue({
      kind: 'completed',
      groupId: '01HQGGGG0000000000000000G0',
      class: 'phone',
      completesAt: null,
      receivedAt: NOW_MS,
    });
    const tree = await render();
    const line = textOf(tree, 'recovery-completed');
    expect(line).toContain(LINKING_COPY.slotLabel('phone'));
    expect(line).not.toMatch(/email/i);
    tree.unmount();
  });
});

test.each(['light', 'dark'] as const)('in %s, unlinking or disabling a key asks with an outlined danger action', async mode => {
  const tree = await render(mode);
  const t = themeTokens(mode);
  const press = async (testID: string) => {
    const action = tree.root.findAllByProps({ testID }).find(n => typeof n.props.onPress === 'function')!;
    await ReactTestRenderer.act(async () => action.props.onPress());
  };
  await ReactTestRenderer.act(async () => row(tree, OTHER).props.onPress());
  for (const [op, message] of [
    ['unlink', LINKING_COPY.unlinkConfirm(shortId(OTHER))],
    ['revoke', LINKING_COPY.revokeConfirm(`tablet ${shortId(OTHER)}`)],
  ] as const) {
    await press('device-' + op);
    const [question, ...details] = (message).split('? ');
    const action = tree.root.findAllByType(OutlineButton).find(n => n.props.testID === 'confirm-' + op);
    expect(action?.props.tone).toBe('danger');
    const button = action!.findAll(n => typeof n.props.style === 'function')[0]!;
    expect(StyleSheet.flatten(button.props.style({ pressed: false }))).toMatchObject({
      minHeight: t.layout.buttonHeight, borderColor: t.color.danger,
    });
    expect(StyleSheet.flatten(action!.findByType(Text).props.style))
      .toMatchObject({ ...t.type.button, color: t.color.danger });
    expect(tree.root.findAllByType(PrimaryButton)).toHaveLength(0);
    const steps = tree.root.findAll(n =>
      n === action || (n.type === TextAction && n.props.testID === 'cancel-mutation') ||
      (n.type === Text && [ `${question}?`, details.join('? ') ].includes(n.props.children)),
    );
    expect(steps.map(n => n.props.testID ?? n.props.children)).toEqual([
      `${question}?`, details.join('? '), 'confirm-' + op, 'cancel-mutation',
    ]);
    expect(StyleSheet.flatten(steps[0]!.props.style)).toMatchObject(t.type.bodyStrong);
    expect(StyleSheet.flatten(steps[1]!.props.style)).toMatchObject(t.type.compactBody);
    await press('cancel-mutation');
  }
  await ReactTestRenderer.act(() => tree.unmount());
});

test.each(['light', 'dark'] as const)('in %s, the empty list describes this device’s record', async mode => {
  jest.spyOn(db, 'listLinkedDevices').mockResolvedValue([]);
  const tree = await render(mode);
  const t = themeTokens(mode);
  const empty = tree.root.findAllByType(Text).find(n => n.props.testID === 'roster-empty')!;
  expect(empty.props.children).toBe(`No linked devices are recorded on this ${DEVICE_NOUN}.`);
  expect(StyleSheet.flatten(empty.props.style)).toMatchObject({ ...t.type.body, color: t.color.inkMuted });
  await ReactTestRenderer.act(() => tree.unmount());
});

test('an accepted link does not make an empty local record a claim of being alone', async () => {
  jest.spyOn(linking, 'reconcilePendingLink').mockRestore();
  jest.spyOn(db, 'listLinkedDevices').mockResolvedValue([]);
  jest.spyOn(db, 'loadProfile').mockResolvedValue(profile);
  jest.spyOn(db, 'loadPendingLinkCeremony').mockResolvedValue({
    createdAt: NOW_MS,
    offerJson: JSON.stringify({
      groupId: '01HQGRPZ00000000000000000G',
      rosterEpoch: 1,
      offerNonce: '01HQNONCE000000000000000N',
      expiresAt: Math.floor(Date.now() / 1000) + 60,
      acceptorUserId: OTHER,
      acceptorClass: 'tablet',
      acceptorIdentityKey: 'other-key',
    }),
  });
  jest.spyOn(reauth, 'currentToken').mockResolvedValue('session-token');
  const acceptedBundle = {
    userId: OTHER,
    registrationId: 7,
    identityKey: 'other-key',
    signedPrekey: { keyId: 1, pub: 'AA==', sig: 'AA==' },
    kyberPrekey: { keyId: 1, pub: 'AA==', sig: 'AA==' },
    rosterVersion: 2,
    siblings: [{ userId: SELF, class: 'phone' as const }],
  };
  let failRead!: () => void;
  const bundle = jest.spyOn(relay, 'apiGetPrekeyBundle').mockImplementation(async () => {
    await new Promise<void>((_, reject) => { failRead = () => reject(new Error('offline')); });
    return acceptedBundle;
  });
  const tree = await render();
  expect(bundle).toHaveBeenCalledWith('session-token', OTHER);
  const whileHeld = textOf(tree, 'roster-empty');
  await ReactTestRenderer.act(async () => failRead());
  expect([whileHeld, textOf(tree, 'roster-empty')]).toEqual(
    Array(2).fill(`No linked devices are recorded on this ${DEVICE_NOUN}.`),
  );
});

test('a failed roster read offers a retry without showing an empty list', async () => {
  const list = jest.spyOn(db, 'listLinkedDevices')
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValueOnce([]);
  const tree = await render();
  expect(tree.root.findAllByProps({ testID: 'roster-empty' })).toHaveLength(0);
  expect(textOf(tree, 'roster-error')).toBe('Tacendum couldn’t load your linked devices.');
  const retry = tree.root.findAllByProps({ testID: 'roster-retry' })
    .find(n => n.props.accessibilityRole === 'button')!;
  expect(retry.props.accessibilityLabel).toBe('Try again');
  await ReactTestRenderer.act(async () => retry.props.onPress());
  expect(list).toHaveBeenCalledTimes(2);
  expect(tree.root.findAllByProps({ testID: 'roster-error' })).toHaveLength(0);
  expect(textOf(tree, 'roster-empty')).toBe(`No linked devices are recorded on this ${DEVICE_NOUN}.`);
});

test.each(['empty', 'failed'])('a late %s roster read cannot replace a newer roster', async older => {
  let settleOld!: () => void;
  const list = jest.spyOn(db, 'listLinkedDevices');
  list.mockImplementationOnce(() => new Promise((resolve, reject) => {
    settleOld = older === 'empty' ? () => resolve([]) : () => reject(new Error('unavailable'));
  }));
  let change!: () => void;
  jest.spyOn(linking, 'onRosterChanged').mockImplementation(listener => {
    change = listener;
    return () => undefined;
  });
  const tree = await render();
  expect(tree.root.findAllByProps({ testID: 'roster-empty' })).toHaveLength(0);
  expect(tree.root.findAllByProps({ testID: 'roster-error' })).toHaveLength(0);
  await ReactTestRenderer.act(async () => change());
  expect(row(tree, OTHER)).toBeDefined();
  await ReactTestRenderer.act(async () => settleOld());
  expect(row(tree, OTHER)).toBeDefined();
  expect(tree.root.findAllByProps({ testID: 'roster-empty' })).toHaveLength(0);
  expect(tree.root.findAllByProps({ testID: 'roster-error' })).toHaveLength(0);
});

test.each(['unlink', 'revoke'])('%s dispatches for the named device once and Keep cannot close the pending question', async op => {
  jest.spyOn(reauth, 'currentToken').mockResolvedValue('session');
  jest.spyOn(db, 'loadProfile').mockResolvedValue(profile);
  jest.spyOn(db, 'loadLinkGroup').mockResolvedValue({ groupId: '01HQGRPZ00000000000000000G', rosterEpoch: 1 });
  jest.spyOn(db, 'saveLinkGroup').mockResolvedValue(undefined);
  jest.spyOn(db, 'savePendingLinkMutation').mockResolvedValue(undefined);
  jest.spyOn(db, 'deletePendingLinkMutation').mockResolvedValue(undefined);
  jest.spyOn(db, 'listSiblingAgents').mockResolvedValue([]);
  const mark = jest.spyOn(db, 'markLinkedDeviceState').mockResolvedValue(undefined);
  jest.spyOn(relay, 'apiGetPrekeyBundle').mockImplementation(async (_token, userId) => ({
    userId, registrationId: 7, identityKey: 'device-key', rosterVersion: 1,
    signedPrekey: { keyId: 1, pub: 'AA==', sig: 'AA==' },
    kyberPrekey: { keyId: 1, pub: 'AA==', sig: 'AA==' },
  }));
  let finish!: () => void;
  const held = new Promise<void>(resolve => { finish = resolve; });
  const mutate = jest.spyOn(relay, 'apiDeviceRosterMutation').mockReturnValue(held);
  const tree = await render();
  const button = (id: string) => tree.root.findAllByProps({ testID: id })
    .find(n => n.props.accessibilityRole === 'button');
  await ReactTestRenderer.act(async () => row(tree, OTHER).props.onPress());
  await ReactTestRenderer.act(async () => button(`device-${op}`)!.props.onPress());
  const confirm = button(`confirm-${op}`)!.props.onPress;
  const keep = button('cancel-mutation')!.props.onPress;
  await ReactTestRenderer.act(async () => { confirm(); confirm(); });
  const disabled = button('cancel-mutation')?.props.accessibilityState.disabled;
  await ReactTestRenderer.act(async () => keep());
  const stillOpen = button(`confirm-${op}`) !== undefined;
  const working = tree.root.findAllByType(Text).some(n => n.props.children === 'Working…');
  expect(mark).not.toHaveBeenCalled();
  await ReactTestRenderer.act(async () => finish());
  expect({ calls: mutate.mock.calls.length, disabled, stillOpen, working }).toEqual({
    calls: 1, disabled: true, stillOpen: true, working: true,
  });
  expect(mutate).toHaveBeenCalledWith('session', op, expect.objectContaining({ targetUserId: OTHER }));
  expect(mark).toHaveBeenCalledTimes(1);
  expect(mark).toHaveBeenCalledWith(OTHER, op === 'unlink' ? 'unlinked' : 'revoked', expect.any(Number));
  expect(button(`confirm-${op}`)).toBeUndefined();
});
