import React from 'react';
import { Icon } from './Icon';

interface Props {
  size?: number;
  color: string;
}

export function PhotoGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="image-outline" size={size} color={color} />;
}

export function CameraGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="camera-outline" size={size} color={color} />;
}

export function DocumentGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="document-text-outline" size={size} color={color} />;
}

export function LocationGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="location-outline" size={size} color={color} />;
}

export function MicGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="mic-outline" size={size} color={color} />;
}

export function PlayGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="play" size={size} color={color} />;
}

export function PauseGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="pause" size={size} color={color} />;
}

export function CloseGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="close" size={size} color={color} />;
}
