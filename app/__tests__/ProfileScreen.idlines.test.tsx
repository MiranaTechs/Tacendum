/**
 * The own ID on the profile never leaves one character alone on a line.
 *
 * It is shown in groups of four, with one place a line may break: after the
 * fourth group. Where the row is wide enough it stays on one line; where it
 * is not, it wraps into two balanced lines, four groups and then the rest.
 * Copy and Share still hand over the bare 26 characters.
 */

jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import type { ProfileRow } from '../src/db';
import { spellId } from '../src/person';
import { ThemeProvider, themeTokens } from '../src/theme';
import { ProfileScreen, profileIdText } from '../src/screens/ProfileScreen';

const RN: typeof import('react-native') = require('react-native');

const PROFILE: ProfileRow = {
  userId: '01M94Z383NPMYMPPTVK65ZRZVK',
  registrationId: 7,
  displayName: 'Daniel',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

const NBSP = ' ';

async function render(mode: 'light' | 'dark' = 'light'): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode}>
        <ProfileScreen profile={PROFILE} onBack={jest.fn()} onProfileChanged={jest.fn()} />
      </ThemeProvider>,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function idText(tree: ReactTestRenderer.ReactTestRenderer) {
  return tree.root.find(
    n => n.props.testID === 'profile-user-id' && n.type === RN.Text,
  );
}

test('the ID is drawn in groups of four that can break only after the fourth group', async () => {
  const tree = await render();
  const shown = String(idText(tree).props.children);

  expect(shown).toBe(
    ['01M9', '4Z38', '3NPM', 'YMPP'].join(NBSP) + ' ' + ['TVK6', '5ZRZ', 'VK'].join(NBSP),
  );
  // Exactly one place a line may break, and it sits between the two halves.
  expect(shown.split(' ')).toEqual([
    `01M9${NBSP}4Z38${NBSP}3NPM${NBSP}YMPP`,
    `TVK6${NBSP}5ZRZ${NBSP}VK`,
  ]);
  // Nothing is added or lost: the same 26 characters, in order.
  expect(shown.replace(/\s/g, '')).toBe(PROFILE.userId);

  await ReactTestRenderer.act(() => tree.unmount());
});

test.each(['light', 'dark'] as const)('in %s, the grouped ID uses the data role and is spoken character by character', async mode => {
  const tree = await render(mode);
  const t = themeTokens(mode);
  const id = idText(tree);
  const spoken = String(id.props.accessibilityLabel);
  expect(RN.StyleSheet.flatten(id.props.style)).toMatchObject({ ...t.type.utilityData, color: t.color.inkStrong });
  expect(spoken).toBe(spellId(PROFILE.userId));
  expect(spoken.replace(/\s/g, '')).toBe(PROFILE.userId);
  await ReactTestRenderer.act(() => tree.unmount());
});

test('Copy and Share still hand over the bare 26 characters', async () => {
  const setString = jest.spyOn(RN.Clipboard, 'setString').mockImplementation(() => {});
  const share = jest
    .spyOn(RN.Share, 'share')
    .mockResolvedValue({ action: 'sharedAction' } as never);
  const tree = await render();

  await ReactTestRenderer.act(async () => {
    tree.root
      .find(n => n.props.testID === 'copy-profile-user-id' && typeof n.props.onPress === 'function')
      .props.onPress();
  });
  expect(setString).toHaveBeenCalledWith(PROFILE.userId);

  await ReactTestRenderer.act(async () => {
    tree.root
      .find(n => n.props.testID === 'share-profile-user-id' && typeof n.props.onPress === 'function')
      .props.onPress();
  });
  const message = (share.mock.calls[0]![0] as { message: string }).message;
  expect(message.split('\n')[1]).toBe(PROFILE.userId);

  setString.mockRestore();
  share.mockRestore();
  await ReactTestRenderer.act(() => tree.unmount());
});

test('an ID of four groups or fewer has no break at all', () => {
  expect(profileIdText('ABCDEFGH')).toBe(`ABCD${NBSP}EFGH`);
});
