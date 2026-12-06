/**
 * Which ground a screen stands on: the page's own ground, or the grouped
 * ground whose cells are layers. A component reads it to draw a field, a
 * card or a header that stands off whichever ground is behind it.
 */
import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { GroundProvider, useGround, type Ground } from '../src/ui/ground';

function Probe() {
  return <Text>{useGround()}</Text>;
}

function render(node: React.ReactElement): string {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(node);
  });
  const text = tree.root.findByType(Text).props.children as Ground;
  ReactTestRenderer.act(() => tree.unmount());
  return text;
}

test('with no provider above, a component stands on the page', () => {
  expect(render(<Probe />)).toBe('page');
});

test('a provider gives its ground to what it holds', () => {
  expect(
    render(
      <GroundProvider ground="grouped">
        <Probe />
      </GroundProvider>,
    ),
  ).toBe('grouped');
  expect(
    render(
      <GroundProvider ground="page">
        <Probe />
      </GroundProvider>,
    ),
  ).toBe('page');
});

test('the nearest provider wins', () => {
  expect(
    render(
      <GroundProvider ground="grouped">
        <GroundProvider ground="page">
          <Probe />
        </GroundProvider>
      </GroundProvider>,
    ),
  ).toBe('page');
  expect(
    render(
      <GroundProvider ground="page">
        <GroundProvider ground="grouped">
          <Probe />
        </GroundProvider>
      </GroundProvider>,
    ),
  ).toBe('grouped');
});
