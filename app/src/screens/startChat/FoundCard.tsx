import React, { useEffect, useRef } from 'react';
import {
  AccessibilityInfo,
  findNodeHandle,
  Platform,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { monogram } from '../../person';
import { useTheme } from '../../theme';
import { Avatar } from '../../ui/Avatar';
import { InfoDisclosure } from '../../ui/InfoDisclosure';
import { InlineError, PrimaryButton } from '../../ui/primitives';
import * as recipes from '../../ui/recipes';

/**
 * A matching account is labelled with the submitted address, never the
 * resolved account ID. Read the result before the Message action, keeping
 * local opening errors on this card without repeating the lookup.
 */
export interface FoundCardProps {
  label: string;
  /** The found person's account ID. Never drawn or spoken: it only picks the
   * circle's colour pair, the pair their chat will wear. Left out, the circle
   * takes the pair an empty ID picks. */
  peerId?: string;
  devicesLine: string;
  existingLine: string | null;
  buttonLabel: string;
  buttonA11y: string;
  infoLabel: string;
  infoLines: readonly string[];
  onStart: () => void;
  /** Spoken on iOS when the card appears. */
  announce: string;
  /** Which found person this is: the announcement and the focus move happen
   * once per key, never again on a re-render. */
  focusKey: string;
  error?: { message: string; seq: number };
}

export function FoundCard({
  label,
  peerId = '',
  devicesLine,
  existingLine,
  buttonLabel,
  buttonA11y,
  infoLabel,
  infoLines,
  onStart,
  announce,
  focusKey,
  error,
}: FoundCardProps): React.JSX.Element {
  const t = useTheme();
  const whoRef = useRef<View>(null);

  useEffect(() => {
    if (Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibilityWithOptions(announce, { queue: true });
    }
    const tag = findNodeHandle(whoRef.current);
    if (tag != null) AccessibilityInfo.setAccessibilityFocus(tag);
  }, [announce, focusKey]);

  // Taken as every circle takes its initial, so an emoji or a letter outside
  // the basic plane is drawn whole, never cut in half.
  const initial = monogram(peerId, label) || '?';
  const whoLabel = [label, devicesLine, existingLine].filter(Boolean).join(', ');

  return (
    <View testID="discovery-result-card" style={[recipes.card(t), styles.card]}>
      <View style={styles.row}>
        {/* The shared face, so the found person looks like every other
            person: its letter is geometry, frozen at every text size, and
            the name beside it scales. The one letter keeps the heading size
            the card's own disc drew it at; Avatar's default fraction of the
            disc is sized for two. Hidden from screen readers, so the name
            line starts with the name. */}
        <View
          testID="discovery-result-disc"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Avatar
            peerId={peerId}
            displayName={label}
            monogramOverride={initial}
            size={t.layout.avatar.person}
            monogramSize={t.type.sectionTitle.fontSize}
          />
        </View>
        <View
          ref={whoRef}
          testID="discovery-result-who"
          accessible
          accessibilityLabel={whoLabel}
          accessibilityLiveRegion="polite"
          style={styles.who}
        >
          <Text style={[t.type.rowTitle, { color: t.color.inkStrong }]}>{label}</Text>
          <Text style={[t.type.secondary, styles.line, { color: t.color.inkMuted }]}>
            {devicesLine}
          </Text>
          {existingLine ? (
            <Text style={[t.type.secondary, styles.line, { color: t.color.inkMuted }]}>
              {existingLine}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.info}>
        <InfoDisclosure label={infoLabel} lines={infoLines} testID="discovery-result-info" />
      </View>
      <PrimaryButton
        label={buttonLabel}
        accessibilityLabel={buttonA11y}
        onPress={onStart}
        testID="discovery-result"
        style={styles.start}
      />
      {error ? (
        <InlineError
          message={error.message}
          seq={error.seq}
          surface={t.color.paperSheet}
          testID="start-chat-error"
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginTop: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  who: { flex: 1 },
  line: { marginTop: 2 },
  info: { marginTop: 8 },
  start: { marginTop: 4 },
});
