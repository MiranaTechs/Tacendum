/**
 * A double-tap on the submit key must not run
 * two concurrent unlocks (the second wiped real data via the old boot
 * catch). The pad latches while a verdict is in flight and after success.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import * as lock from '../src/lock';
import { LockScreen } from '../src/screens/LockScreen';
import { themeTokens } from '../src/theme';

async function render(
  onUnlocked: (v: 'real' | 'duress') => void,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<LockScreen onUnlocked={onUnlocked} />);
  });
  return tree;
}

test('a double-tap on submit produces exactly one verify and one unlock', async () => {
  let release!: (v: Awaited<ReturnType<typeof lock.verify>>) => void;
  const verify = jest
    .spyOn(lock, 'verify')
    .mockImplementation(() => new Promise(resolve => (release = resolve)));
  const cooldown = jest
    .spyOn(lock, 'cooldownRemainingMs')
    .mockResolvedValue(0);
  const onUnlocked = jest.fn();
  try {
    const tree = await render(onUnlocked);
    for (const digit of ['1', '2', '3', '4']) {
      await ReactTestRenderer.act(async () => {
        tree.root.findByProps({ testID: `pin-key-${digit}` }).props.onPress();
      });
    }
    const submit = tree.root.findByProps({ testID: 'pin-submit' });
    // Two taps in the same tick — the busy STATE cannot have re-rendered yet,
    // so only a synchronous latch can stop the second.
    await ReactTestRenderer.act(async () => {
      submit.props.onPress();
      submit.props.onPress();
    });
    release({ verdict: 'real' });
    await ReactTestRenderer.act(async () => {});

    expect(verify).toHaveBeenCalledTimes(1);
    expect(onUnlocked).toHaveBeenCalledTimes(1);
  } finally {
    verify.mockRestore();
    cooldown.mockRestore();
  }
});

describe('the lock screen keypad', () => {
  async function typed(digits: string): Promise<ReactTestRenderer.ReactTestRenderer> {
    const tree = await render(jest.fn());
    for (const digit of digits) {
      await ReactTestRenderer.act(async () => {
        tree.root.findByProps({ testID: `pin-key-${digit}` }).props.onPress();
      });
    }
    return tree;
  }

  test('looks the same whichever code is being typed, the real one or its reverse', async () => {
    const cooldown = jest.spyOn(lock, 'cooldownRemainingMs').mockResolvedValue(0);
    try {
      const real = await typed('1357');
      const reversed = await typed('7531');
      // Only the count of digits shows; the screen is byte for byte the same.
      expect(JSON.stringify(reversed.toJSON())).toBe(JSON.stringify(real.toJSON()));
      ReactTestRenderer.act(() => {
        real.unmount();
        reversed.unmount();
      });
    } finally {
      cooldown.mockRestore();
    }
  });

  test('the dots and keys sit right under the prompt, with no gap that grows with the window', async () => {
    const cooldown = jest.spyOn(lock, 'cooldownRemainingMs').mockResolvedValue(0);
    try {
      const tree = await render(jest.fn());
      const pad = tree.root.findByProps({ accessibilityLabel: 'Passcode keypad' });
      // The pad's area is the first host view above the pad.
      let area = pad.parent;
      while (area && typeof area.type !== 'string') area = area.parent;
      const style = StyleSheet.flatten(area!.props.style) as Record<string, unknown>;
      // A flexible area centring the pad left a gap under the prompt that
      // grew with the window's height; a fixed margin does not.
      expect(style.flex).toBeUndefined();
      expect(style.flexGrow).toBeUndefined();
      expect(style.marginTop).toBe(24);
      // Stretched, so the pad's own width (up to 320) has a width to take.
      expect(style.alignSelf).toBe('stretch');
      ReactTestRenderer.act(() => tree.unmount());
    } finally {
      cooldown.mockRestore();
    }
  });
});

describe('the lock screen line', () => {
  const t = themeTokens();

  function line(tree: ReactTestRenderer.ReactTestRenderer) {
    const node = tree.root.findAll(
      n => n.props.testID === 'lock-hint' && typeof n.type !== 'string',
    )[0]!;
    return {
      words: String(node.props.children),
      cap: node.props.maxFontSizeMultiplier as number | undefined,
      style: StyleSheet.flatten(node.props.style) as Record<string, unknown>,
    };
  }

  /** The prompt, a wrong code and the wait each in the row-title type,
   * centred, with one line's floor and the 1.6x title limit. */
  function expectLine(tree: ReactTestRenderer.ReactTestRenderer, words: RegExp) {
    const { words: said, cap, style } = line(tree);
    expect(said).toMatch(words);
    expect(style.fontSize).toBe(t.type.rowTitle.fontSize);
    expect(style.fontWeight).toBe(t.type.rowTitle.fontWeight);
    expect(style.lineHeight).toBe(t.type.rowTitle.lineHeight);
    expect(style.letterSpacing).toBe(t.type.rowTitle.letterSpacing);
    expect(style.textAlign).toBe('center');
    expect(style.minHeight).toBe(t.type.rowTitle.lineHeight);
    expect(cap).toBe(1.6);
  }

  async function submit(tree: ReactTestRenderer.ReactTestRenderer, code: string) {
    for (const digit of code) {
      await ReactTestRenderer.act(async () => {
        tree.root.findByProps({ testID: `pin-key-${digit}` }).props.onPress();
      });
    }
    await ReactTestRenderer.act(async () => {
      tree.root.findByProps({ testID: 'pin-submit' }).props.onPress();
    });
  }

  test('is centred in the row-title type for the prompt, a wrong code and the wait alike', async () => {
    const cooldown = jest.spyOn(lock, 'cooldownRemainingMs').mockResolvedValue(0);
    const verify = jest
      .spyOn(lock, 'verify')
      .mockResolvedValueOnce({ verdict: 'fail' } as Awaited<ReturnType<typeof lock.verify>>)
      .mockResolvedValueOnce({ verdict: 'cooldown', retryInMs: 60_000 } as Awaited<
        ReturnType<typeof lock.verify>
      >);
    try {
      const tree = await render(jest.fn());
      expectLine(tree, /^Enter your code$/);
      await submit(tree, '1234');
      expectLine(tree, /^Wrong code$/);
      await submit(tree, '1234');
      expectLine(tree, /^Try again in /);
      ReactTestRenderer.act(() => tree.unmount());
    } finally {
      verify.mockRestore();
      cooldown.mockRestore();
    }
  });

  test('the screen keeps the side margin of the layout table', async () => {
    const cooldown = jest.spyOn(lock, 'cooldownRemainingMs').mockResolvedValue(0);
    try {
      const tree = await render(jest.fn());
      const screen = tree.root.findAll(
        n => n.props.testID === 'lock-screen' && typeof n.type !== 'string',
      )[0]!;
      const style = StyleSheet.flatten(screen.props.style) as Record<string, unknown>;
      expect(style.paddingHorizontal).toBe(t.layout.gutter);
      ReactTestRenderer.act(() => tree.unmount());
    } finally {
      cooldown.mockRestore();
    }
  });
});
