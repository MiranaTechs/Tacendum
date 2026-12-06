/**
 * Settings › SCREEN: the blank-while-recorded choice. Its switch flips the
 * screenSecurity policy and persists it; the section also carries the honest
 * screenshot sentence (blocking is impossible on iOS — only disclosure).
 */

import React from 'react';
import { StyleSheet, Switch } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { maySendTo } from '../src/blocking';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { screenSecurity } from '../src/screenSecurity';
import { session } from '../src/session';

const crypto = jest.requireMock('tacendum-crypto') as {
  __keychain: Map<string, string>;
};

beforeEach(() => {
  crypto.__keychain.clear();
  session.setMode('real');
});

afterEach(async () => {
  // The singleton carries state across tests in this file; put it back.
  await screenSecurity.setBlankEnabled(true);
});

async function renderSettings(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <SettingsScreen
        onBack={jest.fn()}
        onOpenLinkedDevices={jest.fn()}
        onOpenAccountEmail={jest.fn()}
      />,
    );
  });
  await ReactTestRenderer.act(async () => {});
  await ReactTestRenderer.act(async () => {
    tree.root
      .findByProps({ testID: 'settings-category-privacy' })
      .props.onPress();
  });
  return tree;
}

function row(tree: ReactTestRenderer.ReactTestRenderer) {
  const found = tree.root.findAll(
    n => n.props.testID === 'settings-screensec-switch',
  );
  expect(found.length).toBeGreaterThan(0);
  return found[0];
}

test('blanking is on by default and the switch flips and persists it', async () => {
  const tree = await renderSettings();

  // One row is the control: spoken as a switch, its title as its label.
  expect(row(tree).props.accessibilityRole).toBe('switch');
  expect(row(tree).props.accessibilityLabel).toBe(
    'Hide messages while the screen is shared or recorded',
  );
  expect(row(tree).props.accessibilityState).toEqual({ checked: true });
  expect(row(tree).findByType(Switch).props.value).toBe(true);
  // The whole row is the touch target, at least 44 points high.
  const style = StyleSheet.flatten(row(tree).props.style({ pressed: false }));
  expect(style.minHeight).toBeGreaterThanOrEqual(44);

  await ReactTestRenderer.act(async () => {
    row(tree).props.onPress();
  });
  expect(screenSecurity.blankEnabled).toBe(false);
  expect(crypto.__keychain.get('screensec.blank')).toBe('0');
  expect(row(tree).props.accessibilityState).toEqual({ checked: false });
  expect(row(tree).findByType(Switch).props.value).toBe(false);

  await ReactTestRenderer.act(async () => {
    row(tree).props.onPress();
  });
  expect(screenSecurity.blankEnabled).toBe(true);
  expect(crypto.__keychain.get('screensec.blank')).toBe('1');

  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
});

test('the section tells the truth about screenshots', async () => {
  const tree = await renderSettings();
  // The screenshot sentence is the SECTION's ⓘ: closed until opened,
  // under the sheet.
  await ReactTestRenderer.act(async () => {
    tree.root
      .findAll(
        n =>
          n.props.testID === 'settings-shot-info' &&
          n.props.onPress !== undefined,
      )[0]
      .props.onPress();
  });
  const texts = tree.root
    .findAllByType(require('react-native').Text)
    .map(n =>
      Array.isArray(n.props.children)
        ? n.props.children.join('')
        : String(n.props.children ?? ''),
    );
  expect(texts.some(s => s.includes('Screenshots can’t be blocked'))).toBe(
    true,
  );
  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
});

test('the screenshot sentence promises the notice only where it can go', async () => {
  // The exception, from the gate the notice passes: a blocked person is
  // never sent one.
  expect(maySendTo('screenshotNotice', { blockedAt: Date.now() })).toBe(false);
  expect(maySendTo('screenshotNotice', { blockedAt: null })).toBe(true);

  const tree = await renderSettings();
  await ReactTestRenderer.act(async () => {
    tree.root
      .findAll(
        n =>
          n.props.testID === 'settings-shot-info' &&
          n.props.onPress !== undefined,
      )[0]
      .props.onPress();
  });
  const shown = JSON.stringify(tree.toJSON());
  expect(shown).toContain(
    'When you take one in a chat, Tacendum sends the chat a notice that says ' +
      'so, unless you have blocked someone in it or the notice can’t be sent.',
  );
  expect(shown).not.toMatch(/on both sides|for both sides|always/);
  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
});
