import React, { memo, useEffect, useState } from 'react';
import { Animated, Easing, View } from 'react-native';
import { useTheme } from '../theme';
import { stylesFor } from './styles';

/** Direct chats keep the privacy label visible while the other person types. */
export const TypingBubble = memo(function TypingBubbleInner({
  label,
  reduceMotion,
}: {
  label: string;
  reduceMotion: boolean;
}) {
  const styles = stylesFor(useTheme());
  const [phase] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (reduceMotion) return;
    const loop = Animated.loop(
      Animated.timing(phase, {
        toValue: 1,
        duration: 1200,
        easing: Easing.linear,
        useNativeDriver: true,
        // A running interaction would hold up new FlatList rows.
        isInteraction: false,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [phase, reduceMotion]);

  return (
    <View
      testID="thread-typing"
      accessible
      accessibilityRole="text"
      accessibilityLabel={label}
      accessibilityLiveRegion="polite"
      style={styles.typingBubble}
    >
      {[0, 1, 2].map(i => (
        <Animated.View
          key={i}
          style={[
            styles.typingDot,
            {
              opacity: reduceMotion
                ? 1 - i * 0.2
                : phase.interpolate({
                    inputRange: [0, 0.2 + i * 0.25, 0.4 + i * 0.25, 1],
                    outputRange: [0.4, 1, 0.4, 0.4],
                  }),
            },
          ]}
        />
      ))}
    </View>
  );
});
