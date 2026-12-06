import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useTheme } from '../theme';
import { circleColours } from './Avatar';
import { Icon } from './Icon';

interface Props {
  roomId: string;
  /** The group's shown name. Not drawn: the icon is what marks a group, and
   * letters would only repeat the name that stands beside the mark. */
  name?: string | null;
  size: number;
  /**
   * Set only where the mark is the whole element. Left unset, the mark is
   * hidden from VoiceOver so a conversation row starts with the group's
   * name, as Avatar does for a person.
   */
  accessibilityLabel?: string;
  testID?: string;
}

/**
 * A group, at any size: the same circle a person with no photo gets, in the
 * colour the group's ID picks (`circleColours`), carrying the people icon in
 * place of letters. The icon is what tells a group from a person at a glance
 * in a list that mixes both, and the ID keeps the group one colour on every
 * screen. Groups carry no photo, so this circle is how every group looks.
 *
 * The mark is visual only. Every surface that shows it also says "group" in
 * words (the list row "Kitchen, group, …", the conversation header
 * "Kitchen, group, 3 people"), because a difference only the eye can see is
 * not a difference for everyone.
 */
export function RoomMark({
  roomId,
  size,
  accessibilityLabel,
  testID,
}: Props) {
  const t = useTheme();
  const circle = circleColours(t, roomId);

  const mark = (
    <View
      style={[
        styles.center,
        {
          width: size,
          height: size,
          borderRadius: t.radius.circle,
          // The edge is the fill, as on a person's circle, so the two keep
          // one geometry.
          borderWidth: 1,
          borderColor: circle.fill,
          backgroundColor: circle.fill,
        },
      ]}
      {...(testID ? { testID } : {})}
    >
      <Icon
        name="people"
        // Half the circle wide, as a person's icon is, and fixed: the circle
        // does not grow with the text size, so the icon must not.
        size={Math.round(size * 0.5)}
        allowFontScaling={false}
        color={circle.ink}
        testID="room-mark-icon"
      />
    </View>
  );

  // The wrapper carries no style, so the mark keeps its exact geometry in
  // every slot the Avatar disc occupies.
  return accessibilityLabel ? (
    <View accessible accessibilityLabel={accessibilityLabel}>
      {mark}
    </View>
  ) : (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {mark}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center' },
});
