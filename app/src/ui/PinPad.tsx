import React from 'react';
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useTheme } from '../theme';
import { Icon } from './Icon';

/**
 * Shared passcode entry: a dot row and a 3×4 pad, the pattern a phone's own
 * passcode screen uses. Codes are 4-10 digits, so the pad carries an
 * explicit submit key instead of auto-submitting at a known length — the
 * lock screen must not disclose how long the code is.
 *
 * Every key is round and the same size: a digit on a filled key, delete and
 * submit as glyphs on no fill. An empty dot is an outline, an entered one is
 * filled. Nothing is drawn differently for one code than for another.
 */

const MAX_CODE_LENGTH = 10;
/** The widest the pad grows; a wide pane still gets a phone-sized keypad. */
const KEYPAD_MAX = 320;
/** A key's size where the row has room for it, and the least it shrinks to. */
const KEY_SIZE = 72;
const KEY_MIN = 64;
/**
 * A digit's size is a share of the key's: computed from the least the key
 * shrinks to, so it fits every key. A digit is a label on a key of fixed
 * size, so it does not grow with the system text size.
 */
export const DIGIT_SIZE = Math.round((KEY_MIN * 7) / 16);
const DIGIT_LINE = Math.round(DIGIT_SIZE * 1.2);
const KEY_ROWS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['del', '0', 'submit'],
] as const;

interface Props {
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
  /** What the submit key does, for VoiceOver — "Unlock" on the lock screen; a
   * pad that guards another verb (the account delete) names that verb
   * instead. */
  submitLabel?: string;
}

export function PinPad({ value, onChange, onSubmit, disabled, submitLabel }: Props) {
  const t = useTheme();
  const dotCount = Math.max(4, value.length);
  const canSubmit = !disabled && value.length >= 4;
  // A digit on a key is a label, not a code to compare character by
  // character, so it takes the system face and weight of the body type, at
  // the size the key gives it.
  const digitFace = {
    ...t.type.body,
    fontSize: DIGIT_SIZE,
    lineHeight: DIGIT_LINE,
  };

  return (
    <View accessibilityLabel="Passcode keypad" style={styles.pad}>
      <View
        style={[
          styles.dots,
          { gap: t.space.s5, marginBottom: t.space.s8, minHeight: t.space.s6 },
        ]}
        accessibilityLabel={`${value.length} digits entered`}
        accessibilityLiveRegion="polite"
      >
        {Array.from({ length: dotCount }, (_, i) => (
          <View
            key={i}
            style={[
              styles.dot,
              {
                borderRadius: t.radius.circle,
                borderWidth: 1,
                // Empty: an outline a control is known by. Entered: filled.
                borderColor:
                  i < value.length ? t.color.inkStrong : t.color.lineField,
                backgroundColor:
                  i < value.length ? t.color.inkStrong : 'transparent',
              },
            ]}
          />
        ))}
      </View>
      {KEY_ROWS.map(row => (
        <View
          key={row.join()}
          style={[styles.row, { marginBottom: t.space.s5 }]}
        >
          {row.map(key => {
            const isDelete = key === 'del';
            const isSubmit = key === 'submit';
            const keyDisabled =
              disabled ||
              (isDelete && value.length === 0) ||
              (isSubmit && !canSubmit);
            const ink = keyDisabled
              ? t.color.inkMuted
              : isSubmit
                ? t.color.pine
                : t.color.inkStrong;
            return (
              <Pressable
                key={key}
                testID={isDelete ? 'pin-del' : isSubmit ? 'pin-submit' : `pin-key-${key}`}
                accessibilityRole="button"
                accessibilityLabel={
                  isDelete ? 'Delete digit' : isSubmit ? (submitLabel ?? 'Unlock') : key
                }
                accessibilityState={{ disabled: keyDisabled }}
                disabled={keyDisabled}
                onPress={() => {
                  if (isDelete) {
                    onChange(value.slice(0, -1));
                    announceCount(value.length - 1);
                  } else if (isSubmit) {
                    onSubmit();
                  } else if (value.length < MAX_CODE_LENGTH) {
                    onChange(value + key);
                    announceCount(value.length + 1);
                  }
                }}
                style={({ pressed }) => [
                  styles.key,
                  {
                    borderRadius: t.radius.circle,
                    backgroundColor: pressed
                      ? t.color.paperInset
                      : isDelete || isSubmit
                        ? 'transparent'
                        : t.color.paperSheet,
                  },
                ]}
              >
                {isDelete || isSubmit ? (
                  <Icon
                    name={isDelete ? 'backspace-outline' : 'checkmark'}
                    // The size the family's glyphs take in the tab bar.
                    size={t.layout.icon.tab}
                    color={ink}
                    testID={isDelete ? 'pin-del-icon' : 'pin-submit-icon'}
                  />
                ) : (
                  <Text
                    // The key's own size sets the digit's: a larger system
                    // text size cannot push it out of its key, and this is the
                    // screen you cannot skip.
                    allowFontScaling={false}
                    style={[digitFace, { color: ink }]}
                  >
                    {key}
                  </Text>
                )}
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

/** iOS has no live regions — VoiceOver reads the tapped key, and this adds
 * the running count the dot row shows sighted users. */
function announceCount(count: number): void {
  if (Platform.OS === 'ios') {
    AccessibilityInfo.announceForAccessibility(
      `${Math.max(0, count)} digits entered`,
    );
  }
}

/**
 * Structure only. Every step is spent from the scale at the call site above
 * (the dot row's 28 and 14 were off it; they are now s8 and s6). Every size
 * here is fixed by the window, never by what has been typed: the pad takes
 * its container's width up to KEYPAD_MAX, so a row of ten dots above it
 * cannot widen or narrow the keys.
 */
const styles = StyleSheet.create({
  pad: {
    width: '100%',
    maxWidth: KEYPAD_MAX,
    alignSelf: 'center',
  },
  dots: {
    flexDirection: 'row',
    justifyContent: 'center',
  },
  dot: { width: 13, height: 13 },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-evenly',
  },
  key: {
    // A round key of KEY_SIZE where the row has room, never under KEY_MIN:
    // the basis asks for the full size, a narrow row may shrink it down to
    // the floor, and the ratio keeps it round. Delete and submit are the
    // same box, so every target is the same size.
    flexGrow: 0,
    flexShrink: 1,
    flexBasis: KEY_SIZE,
    minWidth: KEY_MIN,
    minHeight: KEY_MIN,
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
