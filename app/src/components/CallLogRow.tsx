import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme';

/**
 * A call, rendered inline in the thread: one of the conversation's chips,
 * centred in the timeline, with the incoming bubble's fill and the day chip's corner.
 *
 * **These rows are LOCAL.** Each side derives its own from its own state
 * machine and the two never exchange log data, so a peer cannot write into
 * your call history — they cannot forge a call you never received, and they
 * cannot delete one you did. That is why a missed call here is trustworthy in
 * a way a server-rendered history would not be.
 */

export interface CallLogRowData {
  cid: string;
  direction: 'in' | 'out';
  kind: 'audio' | 'video';
  reason: string | null;
  connectedAt: number | null;
  endedAt: number | null;
  missed: boolean;
}

export interface CallLogRowProps {
  row: CallLogRowData;
  /** Tapping places a new call of the same kind to the same peer. Absent
   * where no call can be placed (a conversation that sends nothing): the row
   * is then a plain record, with nothing to tap. */
  onRedial?: (kind: 'audio' | 'video') => void;
}

/**
 * What the row says.
 *
 * The distinctions matter to a person in a way the reason codes do not:
 * "Missed" and "Declined" are different events, and a call that never
 * connected is not a zero-second call. `connectedAt === null` is the fact that
 * separates them, so it decides the label rather than the duration.
 */
export function callLabel(row: CallLogRowData): string {
  const kind = row.kind === 'video' ? 'Video call' : 'Audio call';
  if (row.missed) return row.direction === 'in' ? `Missed ${kind.toLowerCase()}` : `${kind}, no answer`;
  switch (row.reason) {
    // `missed` is only ever true for the RECEIVING side (`logRow` in the
    // reducer), so the caller's rows arrive here with it false: an outgoing
    // call that rang out, or that the caller gave up on, used to render as a
    // bare "Outgoing audio call" with no duration — the "no answer" copy
    // above was unreachable from this side. Branched on the reason instead.
    case 'timeout':
      return row.direction === 'out' ? `${kind}, no answer` : `Missed ${kind.toLowerCase()}`;
    case 'cancelled':
      return row.direction === 'out' ? `${kind}, cancelled` : `Missed ${kind.toLowerCase()}`;
    case 'decline':
      return row.direction === 'in' ? `${kind} declined` : `${kind} declined`;
    case 'busy':
      return `${kind}, busy`;
    case 'failed_ice':
    case 'failed_media':
      return `${kind} failed to connect`;
    case 'blocked':
    case 'unsupported':
      return `${kind} could not be placed`;
    default:
      return row.direction === 'in' ? `Incoming ${kind.toLowerCase()}` : `Outgoing ${kind.toLowerCase()}`;
  }
}

/** `null` when the call never connected — deliberately not "0:00", which
 * would assert that a call took place. */
export function callDuration(row: CallLogRowData): string | null {
  if (row.connectedAt === null || row.endedAt === null) return null;
  const total = Math.max(0, Math.floor((row.endedAt - row.connectedAt) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  const hours = Math.floor(minutes / 60);
  const mm = hours > 0 ? String(minutes % 60).padStart(2, '0') : String(minutes);
  return hours > 0
    ? `${hours}:${mm}:${String(seconds).padStart(2, '0')}`
    : `${mm}:${String(seconds).padStart(2, '0')}`;
}

export function CallLogRow({ row, onRedial }: CallLogRowProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => makeStyles(theme), [theme]);

  const label = callLabel(row);
  const duration = callDuration(row);
  // Missed rows are `danger`; everything else is subdued. Colour is a second
  // signal — the words already say the direction and whether it was missed,
  // so a person who cannot distinguish the colours loses nothing.
  const tone = row.missed ? theme.color.danger : theme.color.bubbleInMeta;

  // The chip is drawn at its own height inside a frame at least 44 points
  // high, so the target stays a full one while the chip stays a chip. A long
  // label wraps inside the chip rather than being cut.
  const chip = (pressed: boolean) => (
    <View
      testID="call-log-chip"
      style={[
        styles.chip,
        { backgroundColor: pressed ? theme.color.paperInset : theme.color.bubbleIn },
      ]}
    >
      <Text style={[theme.type.compactBody, styles.label, { color: tone }]}>
        {label}
      </Text>
      {duration !== null && (
        <Text style={[theme.type.compactBody, styles.duration]}>{duration}</Text>
      )}
    </View>
  );
  if (!onRedial) {
    return (
      <View
        accessible
        accessibilityLabel={duration ? `${label}, ${duration}.` : `${label}.`}
        style={styles.row}
      >
        {chip(false)}
      </View>
    );
  }
  return (
    <Pressable
      onPress={() => onRedial(row.kind)}
      accessibilityRole="button"
      accessibilityLabel={duration ? `${label}, ${duration}. Call back.` : `${label}. Call back.`}
      style={styles.row}
    >
      {({ pressed }) => chip(pressed)}
    </Pressable>
  );
}

function makeStyles(theme: ReturnType<typeof useTheme>) {
  return StyleSheet.create({
    /** The frame: centred in the timeline, at least a touch target high. */
    row: {
      alignSelf: 'center',
      justifyContent: 'center',
      maxWidth: '100%',
      minHeight: theme.layout.touchTarget,
    },
    /** The chip: its fill stands off the conversation's ground, so it needs
     * no outline. */
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.s4,
      paddingVertical: theme.space.s2,
      paddingHorizontal: theme.space.s5,
      borderRadius: theme.radius.dayChip,
    },
    label: { flexShrink: 1, textAlign: 'center' },
    /** The duration's figures keep one width, so the chip does not jitter. */
    duration: { color: theme.color.bubbleInMeta, fontVariant: ['tabular-nums'] },
  });
}
