/**
 * The AI marker, drawn: the small label type in the body ink, outlined in
 * lineStrong at the small radius, on one line that shrinks to fit rather
 * than cut a word, and silent to a screen reader (each surface speaks the
 * attribution in its own label).
 */
import React from 'react';
import { StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { ThemeProvider, themeTokens } from '../src/theme';
import { AgentBadge } from '../src/ui/AgentBadge';

describe.each(['light', 'dark'] as const)('in %s', mode => {
  const t = themeTokens(mode);

  test('the badge takes the small label type, its outline and radius from the tables, on one line', () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(
        <ThemeProvider mode={mode}>
          <AgentBadge label="AI" testID="badge" />
        </ThemeProvider>,
      );
    });
    const badge = tree.root.findByType(Text);
    const style = StyleSheet.flatten(badge.props.style) as Record<string, unknown>;
    for (const key of ['fontSize', 'fontWeight', 'lineHeight'] as const) {
      expect(style[key]).toBe(t.type.utilityLabel[key]);
    }
    expect(style.color).toBe(t.color.inkBody);
    expect(style.borderColor).toBe(t.color.lineStrong);
    expect(style.borderRadius).toBe(t.radius.small);
    expect(style.paddingHorizontal).toBe(t.space.s3);
    expect(style.paddingVertical).toBe(t.space.s1);
    expect(badge.props.numberOfLines).toBe(1);
    expect(badge.props.adjustsFontSizeToFit).toBe(true);
    expect(badge.props.minimumFontScale).toBe(0.7);
    expect(badge.props.accessibilityElementsHidden).toBe(true);
    expect(badge.props.importantForAccessibility).toBe('no-hide-descendants');
    ReactTestRenderer.act(() => tree.unmount());
  });
});
