import React from 'react';
import { View } from 'react-native';
import { Icon, type IconName } from './Icon';

export type TickStatus = 'pending' | 'sent' | 'delivered' | 'read';

interface Props {
  status: TickStatus;
  /** Muted ink for sent/delivered. */
  color: string;
  /** Accent for read. */
  readColor: string;
  size?: number;
}

const GLYPH: Record<TickStatus, IconName> = {
  pending: 'time-outline',
  sent: 'checkmark',
  delivered: 'checkmark-done',
  read: 'checkmark-done',
};

export function TickGlyph({
  status,
  color,
  readColor,
  size = 14,
}: Props): React.JSX.Element {
  const double = status === 'delivered' || status === 'read';
  return (
    // Keep the space reserved next to the timestamp for single and double ticks.
    <View style={{ width: double ? size * 1.35 : size, alignItems: 'center' }}>
      <Icon name={GLYPH[status]} size={size} color={status === 'read' ? readColor : color} />
    </View>
  );
}

/** What VoiceOver says instead of the shape. */
export function tickLabel(status: TickStatus): string {
  switch (status) {
    case 'sent':
      return 'Sent';
    case 'delivered':
      return 'Delivered';
    case 'read':
      return 'Read';
    default:
      return 'Sending';
  }
}
