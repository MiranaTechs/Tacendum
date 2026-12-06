import React from 'react';
import { View } from 'react-native';
import { useTheme } from '../theme';
import { Icon, type IconName } from './Icon';

interface Props {
  /** The family's outline icon for this empty place. Chat bubbles by
   * default: the empty chat list and an empty conversation. */
  icon?: IconName;
  /** Set for data-bearing instances; decorative ones stay out of VoiceOver. */
  accessibilityLabel?: string;
}

/** The empty state's picture: one icon, the size other messengers use. */
const EMPTY_ICON_SIZE = 48;

/**
 * The picture above an empty place's title and sentence: one outline icon of
 * the app's family, in the muted ink, the way other messengers mark an empty
 * list. It draws nobody: the title and the sentence under it say what the
 * place is for.
 *
 * Used by the empty chat list, an empty conversation and the wide window's
 * empty detail pane. It is never a loading state and never decoration on a
 * card.
 */
export function QuietRoom({
  icon = 'chatbubbles-outline',
  accessibilityLabel,
}: Props) {
  const t = useTheme();
  const decorative = accessibilityLabel === undefined;

  return (
    <View
      accessible={!decorative}
      {...(accessibilityLabel
        ? { accessibilityLabel, accessibilityRole: 'image' as const }
        : {})}
      {...(decorative
        ? {
            accessibilityElementsHidden: true,
            importantForAccessibility: 'no-hide-descendants' as const,
          }
        : {})}
    >
      <Icon
        name={icon}
        size={EMPTY_ICON_SIZE}
        color={t.color.inkMuted}
        testID="empty-state-icon"
      />
    </View>
  );
}
