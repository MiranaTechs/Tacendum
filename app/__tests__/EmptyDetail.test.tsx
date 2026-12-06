/**
 * The wide window's empty detail pane: the empty-state icon over one plain
 * line that says what to do, and nothing a screenshot could disclose.
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import type * as db from '../src/db';
import { ThemeProvider, themeTokens } from '../src/theme';
import { EmptyDetail } from '../src/ui/EmptyDetail';
import { Icon } from '../src/ui/Icon';
import { QuietRoom } from '../src/ui/QuietRoom';

test('says Select a chat under the decorative icon', () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(<EmptyDetail profile={null} />);
  });
  const lines = tree.root.findAllByType(Text).map(n => n.props.children);
  expect(lines).toEqual(['Select a chat']);
  // The picture carries no words of its own, so the line is heard once.
  const art = tree.root.findByType(QuietRoom);
  expect(art.props.accessibilityLabel).toBeUndefined();
  expect(tree.root.findAllByType(Icon).map(i => i.props.name)).toEqual([
    'chatbubbles-outline',
  ]);
});

test('draws nobody: the owner it is handed appears nowhere on the pane', () => {
  const owner: db.ProfileRow = {
    userId: '01KYDBSSDJSPC9J0E5N2AWMJ5Y',
    registrationId: 7,
    displayName: 'Daniel Negash',
    about: '',
    avatarB64: '',
    profileVersion: 1,
  };
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(<EmptyDetail profile={owner} />);
  });
  const lines = tree.root.findAllByType(Text).map(n => n.props.children);
  expect(lines).toEqual(['Select a chat']);
});

test.each(['light', 'dark'] as const)(
  'in %s the line is body text in the muted ink, centred under the glyph on the page ground',
  mode => {
    const t = themeTokens(mode);
    let tree!: ReactTestRenderer.ReactTestRenderer;
    ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(
        <ThemeProvider mode={mode}>
          <EmptyDetail profile={null} />
        </ThemeProvider>,
      );
    });
    const line = tree.root.findByType(Text);
    const style = StyleSheet.flatten(line.props.style) as Record<string, unknown>;
    for (const [key, value] of Object.entries(t.type.body)) {
      expect([key, style[key]]).toEqual([key, value]);
    }
    expect(style.color).toBe(t.color.inkMuted);
    expect(style.textAlign).toBe('center');
    const root = tree.root.find(n => n.props.testID === 'empty-detail' && typeof n.type === 'string');
    expect(StyleSheet.flatten(root.props.style)).toMatchObject({
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: t.color.paperGround,
    });
    ReactTestRenderer.act(() => tree.unmount());
  },
);
