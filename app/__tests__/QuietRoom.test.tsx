/**
 * The empty-state picture is one ordinary icon.
 *
 * Above an empty place's title and sentence sits one outline icon of the
 * app's family, 48 points, in the muted ink: chat bubbles for the empty chat
 * list and an empty conversation. It draws nobody, so it carries no name, no
 * initials and no photo, and a person's profile, whose own large circle
 * leads the page, has none.
 */

import React from 'react';
import { Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { themeTokens } from '../src/theme';
import { Avatar } from '../src/ui/Avatar';
import { Icon } from '../src/ui/Icon';
import { QuietRoom } from '../src/ui/QuietRoom';

const theme = themeTokens();

function render(element: React.ReactElement) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(element);
  });
  return tree;
}

test('one outline icon, 48 points, in the muted ink, and nothing else', () => {
  const tree = render(<QuietRoom />);
  const icons = tree.root.findAllByType(Icon);
  expect(icons).toHaveLength(1);
  expect(icons[0]!.props.name).toBe('chatbubbles-outline');
  expect(icons[0]!.props.size).toBe(48);
  expect(icons[0]!.props.color).toBe(theme.color.inkMuted);
  expect(icons[0]!.props.testID).toBe('empty-state-icon');
  // No people drawn, no caption.
  expect(tree.root.findAllByType(Avatar)).toHaveLength(0);
  expect(tree.root.findAllByType(Text)).toHaveLength(0);
  ReactTestRenderer.act(() => tree.unmount());
});

test('decorative unless it is given a label, so the title under it is heard once', () => {
  const tree = render(<QuietRoom />);
  const root = tree.root.findAll(n => typeof n.type === 'string')[0]!;
  expect(root.props.accessibilityElementsHidden).toBe(true);
  expect(root.props.importantForAccessibility).toBe('no-hide-descendants');
  ReactTestRenderer.act(() => tree.unmount());
});

test('a place that is not about chats can draw its own icon of the family', () => {
  const tree = render(<QuietRoom icon="call-outline" />);
  expect(tree.root.findByType(Icon).props.name).toBe('call-outline');
  ReactTestRenderer.act(() => tree.unmount());
});
