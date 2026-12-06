import React from 'react';
import { Icon } from './Icon';

interface Props {
  size?: number;
  color: string;
}

export function VideoGlyph({ size = 20, color }: Props): React.JSX.Element {
  return <Icon name="videocam-outline" size={size} color={color} />;
}

export function PhoneGlyph({ size = 20, color }: Props): React.JSX.Element {
  return <Icon name="call-outline" size={size} color={color} />;
}
