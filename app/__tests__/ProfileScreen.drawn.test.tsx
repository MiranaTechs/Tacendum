/**
 * The own profile, drawn as the profile pages people know: the circle, the
 * name and the line under it lead; the ID stands in a grouped cell with the
 * QR panel under it; editing is drawn as set-up draws it — the circle with
 * its words under it, each line a labelled field, and what a save does in a
 * card — under a header of its own with the pushed header's measures.
 */

jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));

import { GroundProvider } from '../src/ui/ground';
import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer, { type ReactTestInstance } from 'react-test-renderer';
import type { ProfileRow } from '../src/db';
import { ProfileScreen } from '../src/screens/ProfileScreen';
import { ThemeProvider, themeTokens, type Look } from '../src/theme';
import { Avatar } from '../src/ui/Avatar';
import { TextAction } from '../src/ui/primitives';
import {
  card,
  field,
  groupedCell,
  placeholderColor,
} from '../src/ui/recipes';

const t = themeTokens();

const PROFILE: ProfileRow = {
  userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
  registrationId: 7,
  displayName: 'Daniel',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

async function render(
  profile: ProfileRow = PROFILE,
  mode: 'light' | 'dark' = 'light',
  look: Look = 'blue',
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode} look={look}>
        <ProfileScreen profile={profile} onBack={jest.fn()} onProfileChanged={jest.fn()} />
      </ThemeProvider>,
    );
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function flat(node: ReactTestInstance): Record<string, unknown> {
  return (StyleSheet.flatten(node.props.style) ?? {}) as Record<string, unknown>;
}

function host(
  tree: ReactTestRenderer.ReactTestRenderer,
  id: string,
): ReactTestInstance {
  return tree.root.findAll(
    n => n.props.testID === id && typeof n.type === 'string',
  )[0]!;
}

function textNode(
  tree: ReactTestRenderer.ReactTestRenderer,
  words: string,
): ReactTestInstance {
  return tree.root.find(n => n.type === Text && n.props.children === words);
}

function enclosing(
  node: ReactTestInstance,
  test: (n: ReactTestInstance) => boolean,
): ReactTestInstance | null {
  for (let at = node.parent; at; at = at.parent) if (test(at)) return at;
  return null;
}

function isCell(node: ReactTestInstance): boolean {
  const cell = groupedCell(t);
  return (
    typeof node.type === 'string' &&
    flat(node).backgroundColor === cell.backgroundColor &&
    flat(node).borderRadius === cell.borderRadius
  );
}

function press(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return ReactTestRenderer.act(async () => {
    tree.root
      .find(n => n.props.testID === id && typeof n.props.onPress === 'function')
      .props.onPress();
  });
}

/** The screen's own outermost View. */
function root(tree: ReactTestRenderer.ReactTestRenderer): ReactTestInstance {
  return tree.root.findAll(n => typeof n.type === 'string')[0]!;
}

test('the profile stands on the grouped ground, and editing on the page ground as set-up does', async () => {
  const tree = await render();
  expect(flat(root(tree)).backgroundColor).toBe(t.color.groupedGround);
  expect(tree.root.findByType(GroundProvider).props.ground).toBe('grouped');
  await press(tree, 'profile-edit');
  expect(flat(root(tree)).backgroundColor).toBe(t.color.paperGround);
  expect(tree.root.findByType(GroundProvider).props.ground).toBe('page');
  await ReactTestRenderer.act(() => tree.unmount());
});

test('who it is leads: the hero circle, the name in the display role, the line under it in the secondary role and muted ink', async () => {
  const tree = await render();
  const circle = tree.root.findByType(Avatar);
  expect(circle.props.size).toBe(t.layout.avatar.hero);
  // The letters are sized from the circle itself, not from a text role.
  expect(circle.props.monogramSize).toBeUndefined();

  const name = textNode(tree, 'Daniel');
  expect(flat(name).fontSize).toBe(t.type.display.fontSize);
  expect(flat(name).fontWeight).toBe(t.type.display.fontWeight);
  expect(name.props.maxFontSizeMultiplier).toBe(1.3);
  expect(name.props.numberOfLines).toBe(1);
  expect(name.props.adjustsFontSizeToFit).toBe(true);
  expect(name.props.minimumFontScale).toBe(0.7);

  const line = textNode(tree, 'Say something about yourself');
  expect(flat(line).fontSize).toBe(t.type.secondary.fontSize);
  expect(flat(line).color).toBe(t.color.inkMuted);
  await ReactTestRenderer.act(() => tree.unmount());
});

test('the ID stands in a grouped cell, and the QR panel opens under the cell, not in it', async () => {
  const tree = await render();
  const cell = enclosing(host(tree, 'profile-user-id'), isCell);
  expect(cell).not.toBeNull();
  await press(tree, 'profile-show-qr');
  const panel = host(tree, 'profile-qr-inset');
  expect(flat(panel.findAll(n => typeof n.type === 'string')[1]!)).toMatchObject(card(t, 'grouped'));
  expect(enclosing(panel, isCell)).toBeNull();
  expect(enclosing(host(tree, 'profile-show-qr'), isCell)).toBeNull();
  await ReactTestRenderer.act(() => tree.unmount());
});

test('editing: the photo control is the hero circle with its words under it as text actions', async () => {
  const tree = await render({ ...PROFILE, avatarB64: 'QUJD' });
  await press(tree, 'profile-edit');
  expect(tree.root.findByType(Avatar).props.size).toBe(t.layout.avatar.hero);
  const actions = tree.root.findAllByType(TextAction);
  const byLabel = (label: string) => actions.find(a => a.props.label === label);
  expect(byLabel('Choose photo')).toBeDefined();
  expect(byLabel('Take photo')).toBeDefined();
  expect(byLabel('Remove photo')!.props.tone).toBe('danger');
  await ReactTestRenderer.act(() => tree.unmount());
});

test('editing: each line is the shared field with its label above it in the secondary role, outlined in the accent while focused', async () => {
  const tree = await render();
  await press(tree, 'profile-edit');
  for (const [id, label] of [
    ['profile-name-input', 'Name'],
    ['profile-about-input', 'About'],
  ] as const) {
    const input = () => host(tree, id);
    expect(flat(input()).backgroundColor).toBe(field(t).backgroundColor);
    expect(flat(input()).borderRadius).toBe(t.radius.field);
    expect(flat(input()).borderColor).toBe(t.color.lineInput);
    expect(flat(input()).fontSize).toBe(t.type.input.fontSize);
    expect(input().props.placeholderTextColor).toBe(placeholderColor(t));
    const words = textNode(tree, label);
    expect(flat(words).fontSize).toBe(t.type.secondary.fontSize);
    expect(flat(words).color).toBe(t.color.inkMuted);

    await ReactTestRenderer.act(async () => {
      tree.root
        .find(n => n.props.testID === id && typeof n.props.onFocus === 'function')
        .props.onFocus();
    });
    expect(flat(input()).borderColor).toBe(t.color.pine);
    expect(flat(input()).borderWidth).toBe(t.layout.focusOutline);
  }
  await ReactTestRenderer.act(() => tree.unmount());
});

test('editing: what a save does stands in the shared card', async () => {
  const tree = await render();
  await press(tree, 'profile-edit');
  const box = host(tree, 'profile-privacy');
  expect(flat(box).backgroundColor).toBe(card(t).backgroundColor);
  expect(flat(box).borderRadius).toBe(t.radius.card);
  expect(flat(box).padding).toBe(card(t).padding);
  expect(flat(box).borderLeftWidth).toBeUndefined();
  await ReactTestRenderer.act(() => tree.unmount());
});

test('editing keeps a header of its own with the pushed header’s height, title role and hairline; its labels stay on one line and stop growing at 1.6x', async () => {
  const tree = await render();
  const edit = host(tree, 'profile-edit').findByType(Text);
  expect(edit.props.maxFontSizeMultiplier).toBe(1.6);
  expect(edit.props.numberOfLines).toBe(1);
  expect(edit.props.adjustsFontSizeToFit).toBe(true);

  await press(tree, 'profile-edit');
  const title = textNode(tree, 'Edit profile');
  expect(flat(title).fontSize).toBe(t.type.screenTitle.fontSize);
  expect(title.props.maxFontSizeMultiplier).toBe(1.6);
  const bar = enclosing(
    title,
    n => typeof n.type === 'string' && flat(n).minHeight === t.layout.headerHeight,
  )!;
  expect(flat(bar).borderBottomWidth).toBe(t.hairline);
  expect(flat(bar).borderBottomColor).toBe(t.color.lineSoft);
  for (const id of ['profile-cancel', 'profile-save']) {
    const words = host(tree, id).findByType(Text);
    expect(words.props.maxFontSizeMultiplier).toBe(1.6);
    expect(words.props.numberOfLines).toBe(1);
    expect(words.props.adjustsFontSizeToFit).toBe(true);
    expect(words.props.minimumFontScale).toBe(0.7);
  }
  await ReactTestRenderer.act(() => tree.unmount());
});

test('the grouped profile and its QR panel use the selected theme', async () => {
  const look = 'green';
  const tokens = themeTokens('light', look);
  const tree = await render(PROFILE, 'light', look);
  expect(flat(root(tree)).backgroundColor).toBe(tokens.color.groupedGround);
  await press(tree, 'profile-show-qr');
  const inset = host(tree, 'profile-qr-inset');
  expect(flat(inset.findAll(n => typeof n.type === 'string')[1]!)).toMatchObject(card(tokens, 'grouped'));
  await ReactTestRenderer.act(() => tree.unmount());
});
