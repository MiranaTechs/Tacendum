import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useTheme } from '../theme';
import { useReduceMotion } from '../useReduceMotion';

/**
 * Two speech bubbles, the brand's own drawing and the app icon's: an
 * outlined bubble opens at upper left (them), then a filled bubble answers
 * at lower right (you), each with its tail. The paths are in the drawing's
 * units, where a bubble is 200 tall; the mark's box is 624 x 518 from
 * (200, 300).
 */
const MARK = {
  viewBox: '200 300 624 518',
  width: 624 / 200,
  height: 518 / 200,
  /** The outlined bubble: a ring, filled even-odd, so its inside shows the ground. */
  opening:
    'M300 300 H600 A100 100 0 0 1 600 500 H300 A100 100 0 0 1 300 300 Z M300 344 H600 A56 56 0 0 1 600 456 H300 A56 56 0 0 1 300 344 Z',
  openingTail: 'M292 488 L404 498 L262 574 Q242 584 246 562 Z',
  /** The filled bubble with its tail. */
  answer:
    'M424 532 H724 A100 100 0 0 1 724 732 L766 808 Q772 822 758 816 L632 732 H424 A100 100 0 0 1 424 532 Z',
} as const;

/** The beat between the two turns. A conversation is the pause, not the pair. */
const BEAT_MS = 420;

interface Props {
  /** One bubble's height; everything else is derived from it. */
  size?: number;
  /** Ink for a filled tile. Bare marks use the theme accent. */
  color?: string;
  /** Play the arrival once on mount. */
  animate?: boolean;
}

export function BrandMark({ size = 30, animate = false, color }: Props) {
  const t = useTheme();
  const reduceMotion = useReduceMotion();
  // Start visible unless we are actually going to animate, so the mark can
  // never be left invisible by a setting change or an interrupted mount.
  // The outlined bubble first, then your reply.
  const them = useRef(new Animated.Value(animate ? 0 : 1)).current;
  const you = useRef(new Animated.Value(animate ? 0 : 1)).current;

  useEffect(() => {
    if (!animate || reduceMotion) {
      you.setValue(1);
      them.setValue(1);
      return;
    }
    const arrive = Animated.stagger(BEAT_MS, [
      Animated.timing(them, {
        toValue: 1,
        duration: t.motion.surface,
        easing: t.motion.easing,
        useNativeDriver: true,
      }),
      Animated.timing(you, {
        toValue: 1,
        duration: t.motion.surface,
        easing: t.motion.easing,
        useNativeDriver: true,
      }),
    ]);
    arrive.start();
    // A running timing keeps its own timer and reads the easing every frame;
    // left alive past this screen it ticks against a torn-down tree.
    return () => arrive.stop();
  }, [animate, reduceMotion, you, them, t.motion]);

  const rise = (v: Animated.Value) => ({
    opacity: v,
    transform: [
      {
        translateY: v.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }),
      },
    ],
  });

  const width = MARK.width * size;
  const height = MARK.height * size;
  // Each bubble is its own layer over the whole mark, so the two can arrive
  // one after the other; the layers share one box and one viewBox.
  const drawing = (paths: React.ReactNode) => (
    <Svg width={width} height={height} viewBox={MARK.viewBox}>
      {paths}
    </Svg>
  );

  return (
    <View
      style={{ width, height }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Animated.View
        testID="brand-mark-opening"
        style={[StyleSheet.absoluteFill, rise(them)]}
      >
        {drawing(
          <>
            <Path d={MARK.opening} fill={color ?? t.color.pine} fillRule="evenodd" />
            <Path d={MARK.openingTail} fill={color ?? t.color.pine} />
          </>,
        )}
      </Animated.View>
      <Animated.View
        testID="brand-mark-answer"
        style={[StyleSheet.absoluteFill, rise(you)]}
      >
        {drawing(<Path d={MARK.answer} fill={color ?? t.color.pine} />)}
      </Animated.View>
    </View>
  );
}

/**
 * The in-app horizontal lockup: the mark, then the
 * wordmark. Because it carries the name, a screen showing this must not also
 * show a separate wordmark — that is the whole point of a lockup.
 *
 * The mark arrives first, then the name, so the brand assembles the same way
 * a conversation does.
 */
/**
 * In the brand's lockup drawing the mark stands 1.1x the wordmark's point
 * size, its top level with the cursor's: beside the name rather than
 * towering over it. The mark is 2.59 bubbles tall, so the bubble height that
 * reproduces that relationship is 0.43 x the wordmark size.
 */
const BAR_PER_POINT = 0.43;

export function BrandLockup({
  size = 30,
  animate = false,
}: {
  /** Wordmark point size; the mark is derived from it. */
  size?: number;
  animate?: boolean;
}) {
  const t = useTheme();
  const reduceMotion = useReduceMotion();
  const word = useRef(new Animated.Value(animate ? 0 : 1)).current;

  useEffect(() => {
    if (!animate || reduceMotion) {
      word.setValue(1);
      return;
    }
    // Lands after the mark's own two turns (a beat plus its arrival).
    const name = Animated.timing(word, {
      toValue: 1,
      delay: BEAT_MS + t.motion.surface,
      duration: t.motion.surface,
      easing: t.motion.easing,
      useNativeDriver: true,
    });
    name.start();
    return () => name.stop();
  }, [animate, reduceMotion, word, t.motion]);

  return (
    <View
      style={styles.lockup}
      accessible
      accessibilityRole="header"
      accessibilityLabel="Tacendum"
    >
      <BrandMark size={size * BAR_PER_POINT} animate={animate} />
      <Animated.View style={[styles.lockupWord, { opacity: word }]}>
        <Text
          // A fixed logo drawing, named by the accessible parent. Body copy
          // still follows Dynamic Type; scaling this wordmark would clip it.
          allowFontScaling={false}
          style={[
            t.type.brandHero,
            {
              fontSize: size,
              lineHeight: size * 1.2,
              color: t.color.inkStrong,
            },
          ]}
        >
          TACENDUM
        </Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  lockup: { flexDirection: 'row', alignItems: 'center' },
  lockupWord: { flexDirection: 'row', alignItems: 'center', marginLeft: 14 },
});
