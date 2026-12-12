import React from 'react';
import { Image, StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { ThemeProvider } from '../src/theme';
import { AlpineBackdrop } from '../src/ui/AlpineBackdrop';

describe.each(['inbox', 'conversation'] as const)('%s artwork', variant => {
  test('a local, decorative image follows light, dark and green preferences', async () => {
    const render = (mode: 'light' | 'dark', look: 'blue' | 'green') => (
      <ThemeProvider mode={mode} look={look}>
        <AlpineBackdrop variant={variant} />
      </ThemeProvider>
    );
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(render('light', 'blue'));
    });
    const container = tree.root.findByProps({ testID: 'alpine-' + variant });
    expect(container.props.pointerEvents).toBe('none');
    expect(container.props.accessibilityElementsHidden).toBe(true);
    expect(container.props.importantForAccessibility).toBe(
      'no-hide-descendants',
    );
    const picture = () => tree.root.findByType(Image);
    expect(picture().props.source).toEqual(require('../src/assets/alpine.png'));
    const light = StyleSheet.flatten(picture().props.style).opacity;
    await ReactTestRenderer.act(() => tree.update(render('dark', 'blue')));
    expect(StyleSheet.flatten(picture().props.style).opacity).toBeLessThan(
      light,
    );
    for (const mode of ['light', 'dark'] as const) {
      await ReactTestRenderer.act(() => tree.update(render(mode, 'green')));
      expect(tree.root.findAllByType(Image)).toHaveLength(0);
    }
  });
});
