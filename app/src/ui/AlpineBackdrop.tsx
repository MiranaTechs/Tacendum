import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useTheme } from '../theme';

/**
 * The illustration ships in the app. It needs no network or photo access.
 * Pin the peak on the right even when only a narrow slice fits in a pane.
 */
export function AlpineBackdrop({
  variant,
}: {
  variant: 'inbox' | 'conversation';
}): React.JSX.Element | null {
  const t = useTheme();
  const { top } = useSafeAreaInsets();
  if (t.look !== 'blue') return null;

  const inbox = variant === 'inbox';
  const ground = inbox ? t.color.paperGround : t.color.chatBackground;
  const dark = t.scheme === 'dark';
  const alpha = inbox
    ? { dark: 0.2, light: 0.34 }
    : { dark: 0.28, light: 0.54 };

  return (
    <View
      testID={`alpine-${variant}`}
      style={[
        styles.viewport,
        inbox ? [styles.header, { top: -top }] : styles.thread,
      ]}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Image
        accessible={false}
        source={require('../assets/alpine.png')}
        style={[styles.peak, { opacity: dark ? alpha.dark : alpha.light }]}
        resizeMode="cover"
      />
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="fade" x1="0%" x2="0%" y1="0%" y2="100%">
            <Stop offset="0%" stopColor={ground} stopOpacity={inbox ? 0 : 1} />
            <Stop
              offset={inbox ? '74%' : '90%'}
              stopColor={ground}
              stopOpacity={inbox ? 1 : 0}
            />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#fade)" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  viewport: { position: 'absolute', left: 0, right: 0, overflow: 'hidden' },
  header: { height: 245 },
  thread: { bottom: 0, height: '65%' },
  peak: {
    position: 'absolute',
    top: 0,
    right: 0,
    // Clear the bundled image's intrinsic width so the pane determines scale.
    width: undefined,
    height: '100%',
    minWidth: '100%',
    aspectRatio: 1942 / 809,
  },
});
