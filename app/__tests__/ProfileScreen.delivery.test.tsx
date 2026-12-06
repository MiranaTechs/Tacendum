/**
 * What the profile says about who gets a change.
 *
 * A save is written on this device first and then sent, encrypted, to the
 * people this account chats with. Sending is an attempt: someone offline gets
 * it later, and someone blocked or unreachable may never get it. So neither
 * the sentence under the edit fields nor the notice after an offline save
 * promises that everyone receives it.
 */

jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import type { ProfileRow } from '../src/db';
import { DEVICE_NOUN } from '../src/deviceNoun';
import { messaging } from '../src/messaging';
import { ProfileScreen } from '../src/screens/ProfileScreen';

const RN: typeof import('react-native') = require('react-native');

const PROFILE: ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: 'Ana',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

async function render(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ProfileScreen profile={PROFILE} onBack={jest.fn()} onProfileChanged={jest.fn()} />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function press(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return ReactTestRenderer.act(async () => {
    tree.root
      .find(n => n.props.testID === id && typeof n.props.onPress === 'function')
      .props.onPress();
  });
}

function renderedText(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(RN.Text)
    .map(n =>
      Array.isArray(n.props.children)
        ? n.props.children.join('')
        : String(n.props.children ?? ''),
    )
    .join('\n');
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('the sentence under the edit fields says the save is kept here and sent, and promises no delivery', async () => {
  const tree = await render();
  await press(tree, 'profile-edit');

  const shown = renderedText(tree);
  expect(shown).toContain(
    `When you save, it’s kept on this ${DEVICE_NOUN} and sent, encrypted, to the people you chat with.`,
  );
  // The exceptional cases are named, not hidden behind "everyone".
  expect(shown).toContain(
    'Someone who is offline, blocked or unreachable gets it later, or not at all.',
  );
  expect(shown).not.toMatch(/everyone/i);

  await ReactTestRenderer.act(() => tree.unmount());
});

test('a save made offline says it is kept here and sent once back online, not that the chats get it', async () => {
  // No socket is open in a test: this save is made offline.
  expect(messaging.wsState).not.toBe('open');
  const saveProfile = jest
    .spyOn(messaging, 'saveProfile')
    .mockResolvedValue({ ...PROFILE, displayName: 'Ana B', profileVersion: 2 });
  const tree = await render();
  await press(tree, 'profile-edit');
  await ReactTestRenderer.act(async () => {
    tree.root
      .find(n => n.props.testID === 'profile-name-input' && typeof n.props.onChangeText === 'function')
      .props.onChangeText('Ana B');
  });
  await press(tree, 'profile-save');

  expect(saveProfile).toHaveBeenCalledTimes(1);
  const shown = renderedText(tree);
  expect(shown).toContain(`Saved on this ${DEVICE_NOUN}. It’s sent when you’re back online.`);
  expect(shown).not.toContain('get the update');

  await ReactTestRenderer.act(() => tree.unmount());
});
