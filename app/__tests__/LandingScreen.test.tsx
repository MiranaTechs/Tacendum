import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { LandingScreen } from '../src/screens/LandingScreen';
import { themeTokens } from '../src/theme';
import { Icon } from '../src/ui/Icon';
import { PrimaryButton, TextAction } from '../src/ui/primitives';

/**
 * Welcome: the mark, the name, one line, two doors and the encryption note.
 * The words are pinned exactly because they are the whole screen.
 */

let tree: ReactTestRenderer.ReactTestRenderer;
let onGetStarted: jest.Mock;
let onRecover: jest.Mock;

async function render(props: { checkingUpdate?: boolean } = {}) {
  onGetStarted = jest.fn();
  onRecover = jest.fn();
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <LandingScreen onGetStarted={onGetStarted} onRecover={onRecover} {...props} />,
    );
  });
}

/** Every string drawn by a Text on the screen, in order. */
function texts(): string[] {
  return tree.root
    .findAllByType(Text)
    .map(node => node.props.children)
    .filter((child): child is string => typeof child === 'string');
}

const pressable = (id: string) =>
  tree.root
    .findAllByProps({ testID: id })
    .find(n => typeof n.props.onPress === 'function')!;

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});

it('says what Tacendum is, in the order a person reads it', async () => {
  await render();
  expect(texts()).toEqual([
    'Tacendum',
    'Private messages and calls. No phone number needed.',
    'Get started',
    'Recover my account',
    'End-to-end encrypted',
  ]);
});

it('names the screen with its one header', async () => {
  await render();
  const headers = tree.root
    .findAllByType(Text)
    .filter(n => n.props.accessibilityRole === 'header');
  expect(headers.map(h => h.props.children)).toEqual(['Tacendum']);
  expect(headers[0]!.props.accessibilityLabel).toBe('Tacendum');
});

it('carries no all-capitals line', async () => {
  await render();
  const shouting = texts().filter(s => /[A-Z]{2,}/.test(s) && s === s.toUpperCase());
  expect(shouting).toEqual([]);
});

it('draws the lock beside the encryption note, silent to the screen reader', async () => {
  await render();
  const icon = tree.root.findAllByProps({ testID: 'landing-e2ee-icon' })[0];
  expect(icon).toBeDefined();
  expect(icon.props.name).toBe('lock-closed');
  // The note's own words are what a screen reader says; the drawing is not.
  const svg = tree.root
    .findAll(n => n.props.testID === 'landing-e2ee-icon' && n.props.accessible === false);
  expect(svg.length).toBeGreaterThan(0);
});

it('opens the two doors it offers', async () => {
  await render();
  await ReactTestRenderer.act(async () => {
    pressable('landing-get-started').props.onPress();
  });
  expect(onGetStarted).toHaveBeenCalledTimes(1);
  await ReactTestRenderer.act(async () => {
    pressable('landing-recover').props.onPress();
  });
  expect(onRecover).toHaveBeenCalledTimes(1);
});

it('says it is checking while the update check runs', async () => {
  await render({ checkingUpdate: true });
  const button = tree.root
    .findAllByProps({ testID: 'landing-get-started' })
    .find(n => typeof n.props.accessibilityState === 'object')!;
  expect(button.props.accessibilityState.busy).toBe(true);
  expect(button.props.accessibilityLabel).toBe('Checking…');
});

/** A node's own style, flattened. */
const styleOf = (node: ReactTestRenderer.ReactTestInstance) =>
  StyleSheet.flatten(node.props.style) as Record<string, unknown>;

const textNode = (words: string) =>
  tree.root.findAllByType(Text).find(n => n.props.children === words)!;

describe('the type and ink each line takes', () => {
  const t = themeTokens('light');

  it('sets the name in the wordmark role, in the strong ink', async () => {
    await render();
    expect(styleOf(textNode('Tacendum'))).toMatchObject({
      ...t.type.brandHero,
      color: t.color.inkStrong,
    });
  });

  it('sets the line under the name in body type and the muted ink, centred', async () => {
    await render();
    expect(styleOf(textNode('Private messages and calls. No phone number needed.'))).toMatchObject({
      ...t.type.body,
      color: t.color.inkMuted,
      textAlign: 'center',
    });
  });

  it('sets the encryption note in the small type and the muted ink, its lock as tall as that type', async () => {
    await render();
    expect(styleOf(textNode('End-to-end encrypted'))).toMatchObject({
      ...t.type.compactBody,
      color: t.color.inkMuted,
    });
    const lock = tree.root.findAllByType(Icon).find(n => n.props.testID === 'landing-e2ee-icon')!;
    expect(lock.props).toMatchObject({ size: t.type.compactBody.fontSize, color: t.color.inkMuted });
  });

  it('draws Get started as the one filled button and recovery as a text action under it', async () => {
    await render();
    const filled = tree.root.findAllByType(PrimaryButton);
    expect(filled.map(n => n.props.testID)).toEqual(['landing-get-started']);
    const quiet = tree.root.findAllByType(TextAction);
    expect(quiet.map(n => n.props.testID)).toEqual(['landing-recover']);
  });
});

it('keeps the name on one line at the largest text sizes: capped growth, then shrink to fit, never a break inside the word', async () => {
  await render();
  const name = tree.root
    .findAllByType(Text)
    .find(n => n.props.accessibilityRole === 'header')!;
  expect(name.props.numberOfLines).toBe(1);
  expect(name.props.adjustsFontSizeToFit).toBe(true);
  expect(name.props.minimumFontScale).toBe(0.7);
  expect(name.props.maxFontSizeMultiplier).toBe(1.3);
});
