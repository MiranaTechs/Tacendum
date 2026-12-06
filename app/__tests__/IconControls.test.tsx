import React from 'react';
import { StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { Path } from 'react-native-svg';
import { CallPicker } from '../src/ui/CallPicker';
import { InfoDisclosure } from '../src/ui/InfoDisclosure';
import { ionicons } from '../src/ui/ionicons';

function mount(element: React.JSX.Element): ReactTestRenderer.ReactTestRenderer {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(element);
  });
  return tree;
}

test('the information control draws an icon and keeps its label, target and expanded state', () => {
  const tree = mount(<InfoDisclosure label="About groups" lines={['Anyone can leave.']} />);
  const control = () => tree.root.findAll(n => n.props.accessibilityLabel === 'About groups'
    && typeof n.props.style === 'function')[0]!;
  expect(control().props.accessibilityRole).toBe('button');
  expect(control().props.accessibilityState.expanded).toBe(false);
  const style = StyleSheet.flatten(control().props.style({ pressed: false }));
  expect(style.minWidth).toBeGreaterThanOrEqual(44);
  expect(style.minHeight).toBeGreaterThanOrEqual(44);
  expect(control().findByType(Path).props.d).toBe(ionicons['information-circle-outline']);
  ReactTestRenderer.act(() => control().props.onPress());
  expect(control().props.accessibilityState.expanded).toBe(true);
});

test('a selected call picker row draws a check and still reports its checked state', () => {
  const peerId = '01J0000000000000000000000A';
  const tree = mount(<CallPicker candidates={[{ peerId, name: 'Dana' }]} cap={6} maxHeight={500} onStart={jest.fn()} onCancel={jest.fn()} />);
  const control = () => tree.root.findAll(n => n.props.testID === `call-picker-row-${peerId}`
    && typeof n.props.style === 'function')[0]!;
  expect(control().props.accessibilityRole).toBe('checkbox');
  expect(control().props.accessibilityLabel).toBe('Dana');
  expect(control().props.accessibilityState.checked).toBe(false);
  expect(control().findAllByType(Path)).toHaveLength(0);
  ReactTestRenderer.act(() => control().props.onPress());
  expect(control().props.accessibilityState.checked).toBe(true);
  expect(control().findByType(Path).props.d).toBe(ionicons.checkmark);
});
