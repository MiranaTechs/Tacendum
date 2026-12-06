import React from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { useTheme } from '../theme';
import { InfoDisclosure } from './InfoDisclosure';
import { InlineError } from './primitives';
import { groupedRow, groupedRowBody, switchColours } from './recipes';

/** A chip's label, like every button label, stops growing at 1.6x. */
const CHIP_LABEL_MAX_SCALE = 1.6;

/**
 * A labelled row of exclusive chips, for a choice among named values (two
 * or more); an on/off setting is a `SwitchRow`, below. Ten copies of the
 * same ~45-line Pressable block lived in SettingsScreen, and every review
 * of one had to be repeated on nine.
 *
 * What travels with the row, so the sheet reads as one unit per setting:
 *  - `note`: a consent-grade one-liner that stays VISIBLE under the chips
 *    (the cost of the switch, said before it is thrown);
 *  - `info`: the teaching paragraph, behind the house ⓘ —
 *    directly under its own row, never a wall of prose after the sheet;
 *  - `error`: the row's own inline error (a failed write).
 *
 * TestIDs are derived, and pinned by the Settings suites:
 * `${testIDPrefix}-${key}` per chip (booleans → `on`/`off`, everything else
 * → the value itself), `${testIDPrefix}-note`, `${testIDPrefix}-info`
 * (overridable) and `${testIDPrefix}-error`.
 *
 * Every visual is a theme token — a selected chip is white with a 1.5pt
 * forest outline, the others a gray hairline. Each chip is at least the
 * 44-point touch target high, with 8 points between chips across and down.
 *
 * Both rows are rows of a grouped list (recipes.ts): at least the grouped
 * row's height, the label in the body type and a line under it in the
 * secondary type. A row that is not the first of its cell (`first={false}`)
 * draws the hairline between rows, from its label's left edge. */

export interface ChoiceOption<T> {
  label: string;
  value: T;
}

export interface ChoiceRowInfo {
  label: string;
  lines: readonly string[];
  testID?: string;
}

interface Props<T extends string | number | boolean> {
  label: string;
  options: readonly ChoiceOption<T>[];
  value: T;
  onChange: (next: T) => void;
  /** Pass a boolean to expose `disabled` in every chip's accessibility
   * state (the push row does, while its network step runs); leave it out
   * and the state carries `selected` alone, as the other rows always did. */
  disabled?: boolean;
  testIDPrefix: string;
  note?: string;
  info?: ChoiceRowInfo;
  error?: string | null;
  /** False for a row under another row of its cell: it draws the hairline
   * between them. The first row of a cell, the default, draws none. */
  first?: boolean;
}

function chipKey(value: string | number | boolean): string {
  return typeof value === 'boolean' ? (value ? 'on' : 'off') : String(value);
}

/** A selected chip's forest outline. The others keep a hairline: at a
 * hairline the forest edge all but vanished, and the label's forest and the
 * muted gray are 1.04:1 apart, so the selection rested on hue alone. */
export const CHIP_SELECTED_EDGE = 1.5;

export function ChoiceRow<T extends string | number | boolean>({
  label,
  options,
  value,
  onChange,
  disabled,
  testIDPrefix,
  note,
  info,
  error,
  first = true,
}: Props<T>) {
  const t = useTheme();
  return (
    <View style={groupedRow(t)}>
      {/* The chips need the row's width, so they stand under the label
          rather than beside it. */}
      <View
        style={[
          groupedRowBody(t, first),
          styles.column,
          { paddingVertical: t.space.s4, gap: t.space.s4 },
        ]}
      >
        <Text style={[t.type.body, { color: t.color.inkStrong }]}>{label}</Text>
        <View style={[styles.choices, { gap: t.space.s4 }]}>
          {options.map(option => {
            const selected = value === option.value;
            const key = chipKey(option.value);
            const edge = selected ? CHIP_SELECTED_EDGE : t.hairline;
            // The padding gives back what the heavier edge takes, so selecting
            // a chip never moves it or its neighbours.
            const giveBack = edge - t.hairline;
            return (
              <Pressable
                key={key}
                accessibilityRole="button"
                accessibilityState={
                  disabled === undefined ? { selected } : { selected, disabled }
                }
                testID={`${testIDPrefix}-${key}`}
                disabled={disabled}
                onPress={() => onChange(option.value)}
                style={[
                  styles.chip,
                  {
                    minHeight: t.layout.touchTarget,
                    borderRadius: t.radius.button,
                    backgroundColor: 'transparent',
                    borderWidth: edge,
                    borderColor: selected ? t.color.pineLine : t.color.lineSoft,
                    paddingHorizontal: t.space.s5 - giveBack,
                    paddingVertical: t.space.s4 - giveBack,
                  },
                ]}
              >
                <Text
                  maxFontSizeMultiplier={CHIP_LABEL_MAX_SCALE}
                  style={[
                    t.type.buttonCompact,
                    { color: selected ? t.color.pine : t.color.inkMuted },
                  ]}
                >
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {note ? (
          <Text
            testID={`${testIDPrefix}-note`}
            style={[t.type.secondary, { color: t.color.inkMuted }]}
          >
            {note}
          </Text>
        ) : null}
        {info ? (
          <InfoDisclosure
            label={info.label}
            lines={info.lines}
            testID={info.testID ?? `${testIDPrefix}-info`}
          />
        ) : null}
        {error ? <InlineError message={error} testID={`${testIDPrefix}-error`} /> : null}
      </View>
    </View>
  );
}

interface SwitchRowProps {
  label: string;
  value: boolean;
  onChange: (next: boolean) => void;
  /** Pass a boolean to expose `disabled` in the row's accessibility state
   * (while a write is in flight); leave it out and the state carries
   * `checked` alone. */
  disabled?: boolean;
  testIDPrefix: string;
  /** At most one short line under the title: what the setting does, or a
   * condition a person must know before switching. */
  caption?: string;
  /** The caption's testID; `${testIDPrefix}-note` unless given. */
  captionTestID?: string;
  info?: ChoiceRowInfo;
  error?: string | null;
  /** False for a row under another row of its cell: it draws the hairline
   * between them. The first row of a cell, the default, draws none. */
  first?: boolean;
}

/**
 * An on/off setting as one row: the title at the left, the platform's
 * switch at the right, and under the title at most one short line. The
 * longer explanation sits behind the row's ⓘ, under it.
 *
 * The whole row is the control: one press target at least a row high,
 * spoken as a switch with the title as its label and its state as checked.
 * The drawn switch only shows the state, so it takes no touches and is not
 * a second stop for a screen reader.
 *
 * TestIDs: `${testIDPrefix}-switch` on the row, the caption's (see
 * `captionTestID`), `${testIDPrefix}-info` (overridable) and
 * `${testIDPrefix}-error`.
 */
export function SwitchRow({
  label,
  value,
  onChange,
  disabled,
  testIDPrefix,
  caption,
  captionTestID,
  info,
  error,
  first = true,
}: SwitchRowProps) {
  const t = useTheme();
  return (
    <View>
      <Pressable
        accessibilityRole="switch"
        accessibilityLabel={label}
        accessibilityHint={caption}
        accessibilityState={
          disabled === undefined ? { checked: value } : { checked: value, disabled }
        }
        testID={`${testIDPrefix}-switch`}
        disabled={disabled}
        onPress={() => onChange(!value)}
        style={({ pressed }) => [
          groupedRow(t),
          { backgroundColor: pressed ? t.color.paperInset : 'transparent' },
        ]}
      >
        <View style={[groupedRowBody(t, first), { gap: t.space.s5 }]}>
          <View style={[styles.switchText, { paddingVertical: t.space.s4 }]}>
            <Text style={[t.type.body, { color: t.color.inkStrong }]}>{label}</Text>
            {caption ? (
              <Text
                testID={captionTestID ?? `${testIDPrefix}-note`}
                style={[
                  t.type.secondary,
                  { marginTop: t.space.s1, color: t.color.inkMuted },
                ]}
              >
                {caption}
              </Text>
            ) : null}
          </View>
          <View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Switch
              value={value}
              disabled={disabled}
              // Every switch's colours, from one place (recipes).
              trackColor={{
                false: switchColours(t).trackColor.false,
                true: switchColours(t).trackColor.true,
              }}
              thumbColor={switchColours(t).thumbColor}
              ios_backgroundColor={switchColours(t).ios_backgroundColor}
            />
          </View>
        </View>
      </Pressable>
      {info || error ? (
        // Under the row, at its label's left edge.
        <View
          style={{
            paddingHorizontal: t.space.s6,
            paddingBottom: t.space.s4,
          }}
        >
          {info ? (
            <InfoDisclosure
              label={info.label}
              lines={info.lines}
              testID={info.testID ?? `${testIDPrefix}-info`}
            />
          ) : null}
          {error ? <InlineError message={error} testID={`${testIDPrefix}-error`} /> : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  /** A choice row's body is a column: the label, the chips, then its lines. */
  column: { flexDirection: 'column', alignItems: 'stretch' },
  choices: { flexDirection: 'row', flexWrap: 'wrap' },
  // Padding is set per chip (the spacing scale less the edge).
  chip: {
    maxWidth: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  switchText: { flex: 1 },
});
