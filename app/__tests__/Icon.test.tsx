import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import Svg, { Path } from 'react-native-svg';
import { Icon } from '../src/ui/Icon';
import { ionicons, type IconName } from '../src/ui/ionicons';
import { themeTokens } from '../src/theme';

const color = themeTokens().color.inkStrong;
const names = Object.keys(ionicons) as IconName[];

test('every icon name draws one filled path at the requested size', () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <>{names.map(name => <Icon key={name} name={name} size={24} color={color} />)}</>,
    );
  });
  const drawings = tree.root.findAllByType(Svg);
  expect(drawings).toHaveLength(names.length);
  drawings.forEach((drawing, index) => {
    const path = drawing.findByType(Path);
    expect(path.props.d).toBe(ionicons[names[index]!]);
    expect(path.props.d).toMatch(/^M.+Z$/);
    expect(path.props.fill).toBe(color);
    expect(drawing.props.width).toBe(24);
    expect(drawing.props.height).toBe(24);
    expect(drawing.props.viewBox).toBe('0 0 1000 1000');
    expect(drawing.props.accessible).toBe(false);
    expect(drawing.props.accessibilityLabel).toBeUndefined();
    expect(drawing.props.accessibilityElementsHidden).toBe(true);
    expect(drawing.props.importantForAccessibility).toBe('no-hide-descendants');
  });
});

test('a rotated handset turns around the center and keeps its test ID', () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <Icon name="call" size={24} color={color} rotation={135} testID="handset" />,
    );
  });
  expect(tree.root.findByType(Svg).props.testID).toBe('handset');
  expect(tree.root.findByType(Path).props.transform).toBe('rotate(135 500 500)');
});
