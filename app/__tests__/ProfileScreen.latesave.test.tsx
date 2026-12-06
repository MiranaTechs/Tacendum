/**
 * A profile save that answers after its workspace has closed changes nothing
 * on the screen and tells the app nothing.
 *
 * Saving the profile takes a moment. If a relock or another opening of a
 * workspace lands in that moment, the answer belongs to a workspace that is
 * no longer open: the screen does not take it, show it or hand it on, so the
 * workspace open now never receives another one's card. A save answered in
 * the same opening still does all three.
 */

jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import type { ProfileRow } from '../src/db';
import { messaging } from '../src/messaging';
import { ProfileScreen } from '../src/screens/ProfileScreen';
import { session } from '../src/session';

const RN: typeof import('react-native') = require('react-native');

const PROFILE: ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: 'Ana',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};
const SAVED: ProfileRow = { ...PROFILE, displayName: 'Ana B', profileVersion: 2 };

function renderedText(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(RN.Text)
    .map(n =>
      Array.isArray(n.props.children) ? n.props.children.join('') : String(n.props.children ?? ''),
    )
    .join('\n');
}

function press(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return ReactTestRenderer.act(async () => {
    tree.root.find(n => n.props.testID === id && typeof n.props.onPress === 'function').props.onPress();
  });
}

/** The editor open, a new name typed, Save pressed, and the save held. */
async function saveHeld(onProfileChanged: jest.Mock) {
  let answer!: (row: ProfileRow) => void;
  jest
    .spyOn(messaging, 'saveProfile')
    .mockImplementation(() => new Promise<ProfileRow | null>(resolve => (answer = resolve)));
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ProfileScreen profile={PROFILE} onBack={jest.fn()} onProfileChanged={onProfileChanged} />,
    );
  });
  await press(tree, 'profile-edit');
  await ReactTestRenderer.act(async () => {
    tree.root
      .find(n => n.props.testID === 'profile-name-input' && typeof n.props.onChangeText === 'function')
      .props.onChangeText('Ana B');
  });
  await press(tree, 'profile-save');
  const release = () =>
    ReactTestRenderer.act(async () => {
      answer(SAVED);
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
  return { tree, release };
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('answered in the same opening, the save is shown and handed to the app', async () => {
  const onProfileChanged = jest.fn();
  const { tree, release } = await saveHeld(onProfileChanged);
  await release();
  expect(onProfileChanged).toHaveBeenCalledWith(SAVED);
  expect(renderedText(tree)).toMatch(/^Saved/m);
  await ReactTestRenderer.act(() => tree.unmount());
});

test('answered after the workspace closed, the save is neither shown nor handed to the app', async () => {
  const onProfileChanged = jest.fn();
  const { tree, release } = await saveHeld(onProfileChanged);
  // What a relock or another opening does first.
  session.advanceEpoch();
  await release();
  expect(onProfileChanged).not.toHaveBeenCalled();
  const shown = renderedText(tree);
  expect(shown).not.toMatch(/^Saved/m);
  expect(shown).not.toContain('wasn’t saved');
  // The editor was left as it stood.
  expect(tree.root.findAll(n => n.props.testID === 'profile-save').length).toBeGreaterThan(0);
  await ReactTestRenderer.act(() => tree.unmount());
});
