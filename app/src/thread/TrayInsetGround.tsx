import React from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeyboardInset } from '../keyboardInset';
import type { Theme } from '../theme';
import { stylesFor } from './styles';

/**
 * The bottom inset under a tray at the foot of the conversation: the
 * composer's, or the photo review that takes its place.
 *
 * The app's root pads its safe area and paints that padding in the page's
 * ground. The tray stands on the conversation's ground, so the strip beside
 * the home indicator would be a band of the page's ground under it. The tray
 * paints that strip itself, in its own ground: a view drawn downward from the
 * tray's bottom edge over the inset, as wide as the tray, so in a wide window
 * only the conversation's pane is painted. It assumes the tray is the last
 * thing on its screen, at the bottom of the safe area, as both trays are.
 *
 * While a keyboard is docked over the pane the tray stands on the keyboard
 * and the inset lies under it, so nothing is drawn. Nothing moves, it takes
 * no touch and a screen reader does not reach it.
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
