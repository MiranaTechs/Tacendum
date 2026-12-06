import React from 'react';
import { Platform } from 'react-native';
import { Icon } from '../../ui/Icon';

interface Props {
  size?: number;
  color: string;
}

export function ScanGlyph({ size = 22, color }: Props): React.JSX.Element {
  return <Icon name="scan-outline" size={size} color={color} />;
}

export function IdGlyph({ size = 16, color }: Props): React.JSX.Element {
  return <Icon name="id-card-outline" size={size} color={color} />;
}

export function PersonGlyph({ size = 16, color }: Props): React.JSX.Element {
  return <Icon name="person-outline" size={size} color={color} />;
}

export function MailGlyph({ size = 16, color }: Props): React.JSX.Element {
  return <Icon name="mail-outline" size={size} color={color} />;
}

export function CheckGlyph({ size = 14, color }: Props): React.JSX.Element {
  return <Icon name="checkmark" size={size} color={color} />;
}

export function ClearGlyph({ size = 20, color }: Props): React.JSX.Element {
  return <Icon name="close-circle" size={size} color={color} />;
}

/** Keep disclosure arrows pointing down when closed and up when open. */
export function ChevronGlyph({
  size = 22,
  color,
  up = false,
}: Props & { up?: boolean }): React.JSX.Element {
  return <Icon name="chevron-forward" size={size} color={color} rotation={up ? -90 : 90} />;
}

export function CopyGlyph({ size = 20, color }: Props): React.JSX.Element {
  return <Icon name="copy-outline" size={size} color={color} />;
}

export function ShareGlyph({ size = 20, color }: Props): React.JSX.Element {
  const name = Platform.OS === 'android' ? 'share-social-outline' : 'share-outline';
  return <Icon name={name} size={size} color={color} />;
}
