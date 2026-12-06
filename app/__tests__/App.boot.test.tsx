/**
 * The boot frame: the brand mark arrives centred (the outlined bubble, a
 * beat, the filled reply) over the bare paper field the launch storyboard
 * put up. The mark must be the animated BrandMark — a static one would leave
 * the storyboard hand-off dead — and the frame must still give VoiceOver the
 * name.
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';
import { BrandMark } from '../src/ui/BrandMark';

test('the boot frame animates the mark, the outlined bubble before the filled reply, and names it for VoiceOver', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(<App />);
  });

  const mark = tree.root.findByType(BrandMark);
  expect(mark.props.animate).toBe(true);
  // Each bubble is its own layer, so the two can arrive one after the
  // other: the outlined bubble first, then the filled reply.
  const layers = mark
    .findAll(node => typeof node.type === 'string' && /^brand-mark-/.test(node.props.testID ?? ''))
    .map(node => node.props.testID);
  expect(layers).toEqual(['brand-mark-opening', 'brand-mark-answer']);

  const named = tree.root.findAll(
    node =>
      node.props?.accessibilityLabel === 'Tacendum' &&
      node.props?.accessibilityRole === 'header',
  );
  expect(named.length).toBeGreaterThan(0);

  // Unmount inside act, as App.test.tsx does: the boot effect resolves
  // asynchronously and the arrival animation keeps timers.
  await ReactTestRenderer.act(() => {
    tree.unmount();
  });
});
