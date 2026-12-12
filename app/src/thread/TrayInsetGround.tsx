import React from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeyboardInset } from '../keyboardInset';
import type { Theme } from '../theme';
import { stylesFor } from './styles';

/**
 * Photo review replaces the floating composer with an opaque tray. Continue
 * its background through the home indicator, covering the illustration in
 * this pane only. A docked keyboard already covers the bottom inset.
 */
export function TrayInsetGround({
  theme: t,
}: {
  theme: Theme;
}): React.JSX.Element | null {
  const { bottom } = useSafeAreaInsets();
  const keyboard = useKeyboardInset();
  if (bottom <= 0 || keyboard > 0) return null;
  return (
    <View
      testID="tray-inset-ground"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[stylesFor(t).trayInsetGround, { bottom: -bottom, height: bottom }]}
    />
  );
}
