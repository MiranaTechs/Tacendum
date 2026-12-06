/**
 * The keypad a finger can use.
 *
 * One component serves the lock screen, the App Lock set-up and the
 * delete-account check. Its keys are a three-column grid as wide as the
 * container up to 320 points, every key a target of at least 64 points, and
 * delete and submit are keys of the same size that draw icons. Nothing in its
 * layout follows the number of digits typed: on the lock screen that would
 * let the screen change shape with the code being entered.
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { Icon } from '../src/ui/Icon';
import { PinPad } from '../src/ui/PinPad';

function render(value: string) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <PinPad value={value} onChange={jest.fn()} onSubmit={jest.fn()} />,
    );
  });
  return tree;
}

function unmount(tree: ReactTestRenderer.ReactTestRenderer) {
  ReactTestRenderer.act(() => {
    tree.unmount();
  });
}

const KEY_ID = /^pin-(key-\d|del|submit)$/;

type Style = Record<string, unknown>;

function hostKeys(tree: ReactTestRenderer.ReactTestRenderer) {
  return tree.root.findAll(
    n =>
      typeof n.type === 'string' &&
      typeof n.props.testID === 'string' &&
      KEY_ID.test(n.props.testID),
  );
}

/** Every host view's resolved style, in tree order: the pad's whole layout. */
function layout(tree: ReactTestRenderer.ReactTestRenderer): Style[] {
  return tree.root
    .findAll(n => typeof n.type === 'string')
    .map(n => (StyleSheet.flatten(n.props.style) ?? {}) as Style);
}

/** Only what places and sizes a box, not what paints it. */
const GEOMETRY = [
  'width',
  'minWidth',
  'maxWidth',
  'height',
  'minHeight',
  'maxHeight',
  'flex',
  'flexGrow',
  'flexShrink',
  'flexBasis',
  'aspectRatio',
  'alignSelf',
  'alignItems',
  'justifyContent',
  'flexDirection',
  'gap',
  'margin',
  'marginTop',
  'marginBottom',
  'padding',
] as const;

function geometry(style: Style): Style {
  const out: Style = {};
  for (const key of GEOMETRY) if (style[key] !== undefined) out[key] = style[key];
  return out;
}

describe('PinPad layout', () => {
  test('every key, delete and submit included, is a target of at least 44 points', () => {
    const tree = render('12');
    const keys = hostKeys(tree);
    expect(keys.length).toBe(12);

    const boxes = keys.map(k => geometry(StyleSheet.flatten(k.props.style) as Style));
    for (const box of boxes) {
      expect(box.minWidth).toBeGreaterThanOrEqual(44);
      expect(box.minHeight).toBeGreaterThanOrEqual(44);
      // At least 64 across, asking for 72 where the row has room.
      expect(box.minWidth).toBeGreaterThanOrEqual(64);
      expect(box.flexBasis).toBe(72);
    }
    // Delete and submit are the same box as a digit.
    const digit = boxes[0];
    for (const box of boxes) expect(box).toEqual(digit);

    unmount(tree);
  });

  test('the pad takes its container width up to 320, centred, whatever its content', () => {
    const tree = render('');
    const pad = tree.root.find(
      n => typeof n.type === 'string' && n.props.accessibilityLabel === 'Passcode keypad',
    );
    const style = StyleSheet.flatten(pad.props.style) as Style;
    // A definite width: the pad does not shrink to the widest child, which
    // is how a long row of dots would widen the key rows under it.
    expect(style.width).toBe('100%');
    expect(style.maxWidth).toBe(320);
    expect(style.alignSelf).toBe('center');

    unmount(tree);
  });

  test("the rows' and keys' layout does not depend on how many digits are entered", () => {
    const empty = render('');
    const full = render('1234567890');

    const a = layout(empty).map(geometry);
    const b = layout(full).map(geometry);
    // Ten dots against four: the dot row has six more children, nothing
    // else differs. Compare everything but the dots themselves.
    const notDot = (s: Style) => !(s.width === 13 && s.height === 13);
    expect(b.filter(notDot)).toEqual(a.filter(notDot));
    expect(a.filter(notDot).length).toBeGreaterThan(12);

    unmount(empty);
    unmount(full);
  });

  test('no text character stands in for an icon: delete and submit draw icons', () => {
    const tree = render('1234');

    const texts = tree.root
      .findAllByType(Text)
      .map(n => React.Children.toArray(n.props.children).join(''));
    // The only text on the pad is the ten digits.
    expect(texts.sort()).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
    expect(JSON.stringify(tree.toJSON())).not.toMatch(/[⌫⏎←→✓×]/);

    const del = tree.root.find(n => n.props.testID === 'pin-del');
    const submit = tree.root.find(n => n.props.testID === 'pin-submit');
    expect(del.findAllByType(Icon).map(i => i.props.name)).toEqual(['backspace-outline']);
    expect(submit.findAllByType(Icon).map(i => i.props.name)).toEqual(['checkmark']);
    // The icon is silent; the key carries the name a screen reader says.
    expect(del.props.accessibilityLabel).toBe('Delete digit');
    expect(submit.props.accessibilityLabel).toBe('Unlock');

    unmount(tree);
  });

  test('the digits use the system face, not the monospace one', () => {
    const tree = render('');

    for (const text of tree.root.findAllByType(Text)) {
      const style = StyleSheet.flatten(text.props.style) as Style;
      expect(style.fontFamily).toBeUndefined();
    }

    unmount(tree);
  });
});
