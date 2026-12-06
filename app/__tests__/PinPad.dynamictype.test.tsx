/**
 * The keypad at the largest text size.
 *
 * PinPad is the lock screen and the account-delete re-auth, the two screens
 * nobody can skip, so its digits must never be clipped:
 *
 * the key box is a floor (minHeight), so it grows with the glyph;
 * the key width is asked for (72) with a floor (64), so three keys fit a
 * narrow window without overflowing it;
 * a digit's size is computed from the key and does not follow the system
 * text size, so no text size can push a digit out of its key.
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { themeTokens } from '../src/theme';
import { DIGIT_SIZE, PinPad } from '../src/ui/PinPad';

const t = themeTokens();

function render(value = '12') {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <PinPad value={value} onChange={jest.fn()} onSubmit={jest.fn()} />,
    );
  });
  return tree;
}

const KEY_ID = /^pin-(key-\d|del|submit)$/;

/** Every key's resolved style — host nodes only, in an unpressed state. */
function keyStyles(
  tree: ReactTestRenderer.ReactTestRenderer,
): Record<string, unknown>[] {
  return tree.root
    .findAll(
      n =>
        typeof n.type === 'string' &&
        typeof n.props.testID === 'string' &&
        KEY_ID.test(n.props.testID),
    )
    .map(n => StyleSheet.flatten(n.props.style) as Record<string, unknown>);
}

function unmount(tree: ReactTestRenderer.ReactTestRenderer) {
  ReactTestRenderer.act(() => {
    tree.unmount();
  });
}

describe('PinPad keys grow with the type size', () => {
  test('the key box is a floor, not a fixed height', () => {
    const tree = render();
    const keys = keyStyles(tree);

    expect(keys.length).toBe(12);
    for (const key of keys) {
      expect(key.minHeight).toBe(64);
      // The defect itself: a fixed height clips the glyph it contains.
      expect(key.height).toBeUndefined();
    }

    unmount(tree);
  });

  test('the key width is asked for, not fixed, and has a floor', () => {
    const tree = render();

    for (const key of keyStyles(tree)) {
      // 72 where the row has room, shrinking to no less than 64 where it
      // has not: a fixed width would overflow a narrow window.
      expect(key.flexBasis).toBe(72);
      expect(key.flexShrink).toBe(1);
      expect(key.minWidth).toBe(64);
      expect(key.width).toBeUndefined();
    }

    unmount(tree);
  });

  test('every digit takes a size computed from the key, not the system text size', () => {
    const tree = render();

    const digits = tree.root.findAllByType(Text);
    // Ten digits; delete and submit draw icons, which do not scale.
    expect(digits.length).toBe(10);
    for (const digit of digits) {
      expect(digit.props.allowFontScaling).toBe(false);
      const style = StyleSheet.flatten(digit.props.style) as Record<string, unknown>;
      expect(style.fontSize).toBe(DIGIT_SIZE);
      // A share of the smallest key, so it fits every key.
      expect(DIGIT_SIZE).toBe(Math.round((64 * 7) / 16));
      expect(style.lineHeight as number).toBeLessThan(64);
    }

    unmount(tree);
  });

  test('the pad still spends the scale, not literals', () => {
    const tree = render();
    const styles = tree.root
      .findAll(n => typeof n.type === 'string')
      .map(n => StyleSheet.flatten(n.props.style) as Record<string, unknown>)
      .filter(s => s !== undefined);
    // The dot row is the one host view holding a gap; the four key rows
    // space themselves evenly and step down by the same scale value.
    const gaps = styles.filter(s => s.gap !== undefined);
    expect(gaps.length).toBe(1);
    expect(gaps[0]!.gap).toBe(t.space.s5);
    const rows = styles.filter(s => s.justifyContent === 'space-evenly');
    expect(rows.length).toBe(4);
    for (const s of rows) expect(s.marginBottom).toBe(t.space.s5);

    unmount(tree);
  });

  test('the keys are still keys', () => {
    // Falsifier for the four style pins above: a stylesheet edit that lost the
    // pad entirely would pass every "toBeUndefined" assertion in this file.
    const tree = render('1234');

    const ids = tree.root
      .findAll(
        n =>
          typeof n.type === 'string' &&
          typeof n.props.testID === 'string' &&
          KEY_ID.test(n.props.testID),
      )
      .map(n => n.props.testID as string);

    expect(ids).toEqual([
      'pin-key-1',
      'pin-key-2',
      'pin-key-3',
      'pin-key-4',
      'pin-key-5',
      'pin-key-6',
      'pin-key-7',
      'pin-key-8',
      'pin-key-9',
      'pin-del',
      'pin-key-0',
      'pin-submit',
    ]);

    unmount(tree);
  });
});
