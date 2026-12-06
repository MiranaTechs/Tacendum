import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import Svg, { Path } from 'react-native-svg';
import { TickGlyph, tickLabel, type TickStatus } from '../src/ui/TickGlyph';
import { ionicons, type IconName } from '../src/ui/ionicons';
import { themeTokens } from '../src/theme';

const t = themeTokens();
const MUTED = t.color.inkMuted;
const READ = t.color.pine;

function draw(status: TickStatus): ReactTestRenderer.ReactTestRenderer {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <TickGlyph status={status} color={MUTED} readColor={READ} />,
    );
  });
  return tree;
}

const states: ReadonlyArray<readonly [TickStatus, IconName, string, string]> = [
  ['pending', 'time-outline', MUTED, 'Sending'],
  ['sent', 'checkmark', MUTED, 'Sent'],
  ['delivered', 'checkmark-done', MUTED, 'Delivered'],
  ['read', 'checkmark-done', READ, 'Read'],
];

test.each(states)('%s has its own status label and the corresponding decorative drawing', (status, name, color, label) => {
  const tree = draw(status);
  const svg = tree.root.findByType(Svg);
  const path = svg.findByType(Path);
  expect(path.props.d).toBe(ionicons[name]);
  expect(path.props.fill).toBe(color);
  expect(tree.root.findAllByType(Text)).toHaveLength(0);
  expect(svg.props.accessibilityElementsHidden).toBe(true);
  expect(svg.props.importantForAccessibility).toBe('no-hide-descendants');
  expect(tickLabel(status)).toBe(label);
});
