import React from 'react';
import { Icon } from './Icon';

interface Props {
  size?: number;
  color: string;
}

export function MicGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="mic-outline" size={size} color={color} />;
}

export function MicMutedGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="mic-off-outline" size={size} color={color} />;
}

export function FlipCameraGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="camera-reverse-outline" size={size} color={color} />;
}

export function SpeakerGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="volume-high-outline" size={size} color={color} />;
}

export function AddPersonGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="person-add-outline" size={size} color={color} />;
}

export function MinimizeGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="contract-outline" size={size} color={color} />;
}

export function EndCallGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="call" size={size} color={color} rotation={135} />;
}
