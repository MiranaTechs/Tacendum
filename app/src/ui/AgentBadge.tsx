import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { useTheme } from '../theme';

/**
 * The compact AI marker (the Art. 50 in-conversation
 * marker). One anatomy for both surfaces — the thread's per-message tag and
 * the roster's attribution — copied from the roster's owner badge
 * (GroupProfileScreen `ownerBadge`): utilityLabel face, body ink, lineStrong
 * outline, the small radius. Outlined, never filled: a filled pill would sit
 * heavier than the owner badge beside it and start reading as a status.
 *
 * WHERE THE TRUTH COMES FROM is the caller's contract, stated here because
 * this component must never grow a second path: render this ONLY from the
 * `machine_peers` lookup of an AUTHENTICATED id (row.authorId in rooms, the
 * thread's peer in a 1:1) — never from message text, a shared display name,
 * or anything else a peer composes. The badge is words, not colour alone,
 * and it is attribution, not verification: it may never say "verified".
 *
 * Visual-only by default (`accessibilityElementsHidden`): each surface
 * carries the spoken attribution in its own label (the bubble's
 * accessibilityLabel, the member row's), where it reads in order — a marker
 * spoken after the words is a disclosure that came too late.
 */
export function AgentBadge({
  label,
  testID,
}: {
  label: string;
  testID?: string;
}) {
  const t = useTheme();
  return (
    <Text
      {...(testID ? { testID } : {})}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      // One line, always: a larger text size shrinks it to fit before it
      // would cut a word.
      numberOfLines={1}
      adjustsFontSizeToFit
      minimumFontScale={0.7}
      style={[
        t.type.utilityLabel,
        styles.badge,
        {
          paddingHorizontal: t.space.s3,
          paddingVertical: t.space.s1,
          color: t.color.inkBody,
          borderColor: t.color.lineStrong,
          borderRadius: t.radius.small,
        },
      ]}
    >
      {label}
    </Text>
  );
}

const styles = StyleSheet.create({
  badge: {
    borderWidth: 1,
    alignSelf: 'center',
    flexShrink: 0,
  },
});
