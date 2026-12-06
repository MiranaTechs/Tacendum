import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme';
import { Icon } from './Icon';

/**
 * Teaching copy behind an ⓘ — the house pattern for honest limits. The label says what the
 * disclosure is ABOUT, the glyph says there is more, and the sentences appear
 * in place rather than in a floating sheet — nothing on a security surface
 * should hover.
 *
 * Deliberately dumb: no links, no actions, no per-line styling. A disclosure
 * that can carry controls stops being teaching copy and starts being a menu.
 *
 * Closed, it is one row: the glyph and the label, a button label that stops
 * growing at 1.6x and wraps rather than being cut. Open, its sentences are
 * in the secondary type and the muted ink.
 */

/** The label is a button's label, so it stops growing at 1.6x. */
const LABEL_MAX_SCALE = 1.6;
export function InfoDisclosure({
  label,
  lines,
  testID,
}: {
  /** What the ⓘ explains, e.g. "Who can change this room". */
  label: string;
  /** The teaching copy, one sentence (or short paragraph) per line. */
  lines: readonly string[];
  testID?: string;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Pressable
        onPress={() => setOpen(v => !v)}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        {...(testID ? { testID } : {})}
        style={({ pressed }) => [
          styles.toggle,
          {
            gap: t.space.s4,
            // The pressed wash reaches past the glyph and the words; the
            // negative margin keeps the glyph at the caller's edge.
            paddingHorizontal: t.space.s4,
            marginHorizontal: -t.space.s4,
            minHeight: t.layout.touchTarget,
            minWidth: t.layout.touchTarget,
            borderRadius: t.radius.button,
            backgroundColor: pressed ? t.color.pineWash : 'transparent',
          },
        ]}
      >
        <Icon
          name="information-circle-outline"
          size={t.layout.icon.chevron}
          color={t.color.inkMuted}
        />
        <Text
          maxFontSizeMultiplier={LABEL_MAX_SCALE}
          style={[t.type.buttonCompact, styles.label, { color: t.color.pine }]}
        >
          {label}
        </Text>
      </Pressable>
      {open
        ? lines.map(line => (
            <Text
              key={line}
              style={[
                t.type.secondary,
                { marginTop: t.space.s4, color: t.color.inkMuted },
              ]}
            >
              {line}
            </Text>
          ))
        : null}
    </View>
  );
}

const styles = StyleSheet.create({
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
  },
  // A label too long for the row wraps beside its glyph instead of running
  // off the screen.
  label: { flexShrink: 1 },
});
