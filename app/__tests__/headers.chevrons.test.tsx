/**
 * The pushed-screen header's Back control (the arrow-back glyph) and the row
 * chevrons of Settings are drawn with the shared icon family, never with a
 * text character, and each keeps its spoken label and its 44-point target.
 */
jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as db from '../src/db';
import * as legacyAgents from '../src/legacyAgents';
import { ProfileScreen } from '../src/screens/ProfileScreen';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { session } from '../src/session';
import { Icon } from '../src/ui/Icon';
import { ScreenHeader } from '../src/ui/primitives';

const PROFILE: db.ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: 'Ana',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

/** The text characters that used to stand in for these drawings. */
const STAND_INS = /[‹›]/;

function standIns(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  return tree.root
    .findAllByType(Text)
    .map(n => String(n.props.children))
    .filter(s => STAND_INS.test(s));
}

async function mount(el: React.ReactElement) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(el);
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

beforeEach(() => {
  session.setMode('real');
  jest.spyOn(db, 'loadUsernameIdentifier').mockResolvedValue(null);
  jest.spyOn(legacyAgents, 'hasLeftovers').mockResolvedValue(false);
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('the header’s Back is the arrow-back icon in a labelled 44-point button', async () => {
  const onBack = jest.fn();
  const tree = await mount(
    <ScreenHeader title="Page" onBack={onBack} backLabel="Back to Settings" testIDBack="back" />,
  );
  const back = tree.root.find(
    n => n.props.testID === 'back' && typeof n.props.onPress === 'function',
  );
  expect(back.props.accessibilityRole).toBe('button');
  expect(back.props.accessibilityLabel).toBe('Back to Settings');
  const icons = back.findAllByType(Icon);
  expect(icons).toHaveLength(1);
  expect(icons[0]!.props.name).toBe('arrow-back');
  const style = StyleSheet.flatten(
    typeof back.props.style === 'function'
      ? back.props.style({ pressed: false })
      : back.props.style,
  );
  expect(style.width).toBeGreaterThanOrEqual(44);
  expect(style.height).toBeGreaterThanOrEqual(44);
  expect(standIns(tree)).toEqual([]);

  await ReactTestRenderer.act(async () => {
    back.props.onPress();
  });
  expect(onBack).toHaveBeenCalledTimes(1);
});

test('every row on the Settings root, the profile card included, ends in the chevron-forward icon', async () => {
  const tree = await mount(
    <SettingsScreen
      onOpenLinkedDevices={() => {}}
      onOpenAccountEmail={() => {}}
      profile={PROFILE}
      onOpenProfile={() => {}}
    />,
  );
  const rows = tree.root
    .findAll(
      n =>
        typeof n.props.testID === 'string' &&
        typeof n.props.onPress === 'function' &&
        n.props.accessibilityRole === 'button' &&
        /^settings-(profile-card|category-|linked-devices|invite|help)/.test(n.props.testID),
    )
    .filter(
      (n, i, all) => all.findIndex(m => m.props.testID === n.props.testID) === i,
    );
  expect(rows.length).toBeGreaterThanOrEqual(10);
  for (const row of rows) {
    const chevrons = row
      .findAllByType(Icon)
      .filter(icon => icon.props.name === 'chevron-forward');
    expect([row.props.testID, chevrons.length]).toEqual([row.props.testID, 1]);
    const style = StyleSheet.flatten(
      typeof row.props.style === 'function'
        ? row.props.style({ pressed: false })
        : row.props.style,
    );
    expect(style.minHeight).toBeGreaterThanOrEqual(44);
  }
  expect(standIns(tree)).toEqual([]);
});

test('a Settings section and the profile draw no text stand-in either', async () => {
  const settings = await mount(
    <SettingsScreen
      initialSection="account"
      onOpenLinkedDevices={() => {}}
      onOpenAccountEmail={() => {}}
    />,
  );
  expect(standIns(settings)).toEqual([]);
  expect(
    settings.root
      .findAll(n => n.props.testID === 'settings-back' && typeof n.props.onPress === 'function')[0]!
      .findAllByType(Icon)
      .map(icon => icon.props.name),
  ).toEqual(['arrow-back']);

  const profile = await mount(
    <ProfileScreen profile={PROFILE} onBack={() => {}} onProfileChanged={() => {}} />,
  );
  expect(standIns(profile)).toEqual([]);
});
