import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme, type Theme } from '../theme';
import { Icon, type IconName } from './Icon';

/**
 * The home-level tab rail: Chats, Calls and Settings.
 *
 * The rail is a sibling of the scrollable content inside the safe area.
 * Keep space for the whole control, including larger labels, so the last
 * row always scrolls clear of it. The selected background wraps both the
 * glyph and its label. An unread count belongs to the Chats icon, while
 * the accessible name carries the full number even above 99.
 */

export type HomeTab = 'chats' | 'calls' | 'settings';

interface Props {
  active: HomeTab;
  onSelect(tab: HomeTab): void;
  /** How many chats hold unread messages; none is drawn at zero. */
  unreadChats?: number;
}

/** A tab's label grows with Dynamic Type up to 1.6×, the limit every
 * label of the app's chrome takes, then stops. */
const LABEL_MAX_SCALE = 1.6;
/** The count's digits stop at 1.5×, so the count stays on its pill. */
const BADGE_MAX_SCALE = 1.5;
/** Past this the badge reads "99+"; the spoken name keeps the exact number. */
const BADGE_MAX = 99;

/** The name a tab is spoken by: the Chats tab says its unread count. */
export function tabLabel(
  label: string,
  key: HomeTab,
  unreadChats: number,
): string {
  if (key !== 'chats' || unreadChats <= 0) return label;
  return unreadChats === 1
    ? `${label}, 1 unread chat`
    : `${label}, ${unreadChats} unread chats`;
}

const TABS: {
  key: HomeTab;
  label: string;
  rest: IconName;
  selected: IconName;
}[] = [
  {
    key: 'chats',
    label: 'Chats',
    rest: 'chatbubbles-outline',
    selected: 'chatbubbles',
  },
  { key: 'calls', label: 'Calls', rest: 'call-outline', selected: 'call' },
  {
    key: 'settings',
    label: 'Settings',
    rest: 'settings-outline',
    selected: 'settings',
  },
];

export function TabBar({
  active,
  onSelect,
  unreadChats = 0,
}: Props): React.JSX.Element {
  const t = useTheme();
  const styles = useMemo(() => makeStyles(t), [t]);
  return (
    <View testID="tab-background" style={styles.ground}>
      <View style={styles.rail} accessibilityRole="tablist">
        {TABS.map(({ key, label, rest, selected }) => {
          const isActive = key === active;
          const ink = isActive ? t.color.onAccentTint : t.color.tabInactive;
          return (
            <Pressable
              key={key}
              style={[styles.tab, isActive && styles.selected]}
              onPress={() => onSelect(key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: isActive }}
              accessibilityLabel={tabLabel(label, key, unreadChats)}
              testID={`tab-${key}`}
            >
              <View testID={`tab-pill-${key}`} style={styles.pill}>
                <Icon
                  name={isActive ? selected : rest}
                  size={t.layout.icon.tab}
                  color={ink}
                  testID={`tab-icon-${key}`}
                />
                {key === 'chats' && unreadChats > 0 ? (
                  // Drawn, not spoken: the tab's own name already says it.
                  <View
                    testID="tab-badge-chats"
                    style={[
                      styles.badge,
                      {
                        borderColor: isActive
                          ? t.color.accentTint
                          : t.color.paperLayer,
                      },
                    ]}
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                  >
                    <Text
                      style={[t.type.tabBadge, { color: t.color.onPine }]}
                      maxFontSizeMultiplier={BADGE_MAX_SCALE}
                      numberOfLines={1}
                    >
                      {unreadChats > BADGE_MAX
                        ? `${BADGE_MAX}+`
                        : String(unreadChats)}
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text
                style={[
                  isActive ? t.type.tabLabelSelected : t.type.tabLabel,
                  { color: ink },
                ]}
                maxFontSizeMultiplier={LABEL_MAX_SCALE}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function makeStyles(t: Theme) {
  return StyleSheet.create({
    ground: {
      paddingHorizontal: t.space.s6,
      paddingVertical: t.space.s3,
      backgroundColor: t.color.barGround,
    },
    rail: {
      flexDirection: 'row',
      padding: t.space.s3,
      borderRadius: t.radius.circle,
      borderWidth: t.hairline,
      borderColor: t.color.lineSoft,
      backgroundColor: t.color.paperLayer,
      shadowColor: t.color.mediaBlack,
      shadowOpacity: t.scheme === 'dark' ? 0.18 : 0.08,
      shadowOffset: { width: 0, height: 3 },
      shadowRadius: 10,
      elevation: 3,
    },
    tab: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: t.layout.tabBarHeight,
      borderRadius: t.radius.circle,
      paddingTop: t.layout.tabBadge / 2,
      paddingBottom: t.space.s2,
      paddingHorizontal: t.space.s2,
    },
    selected: { backgroundColor: t.color.accentTint },
    /** Fixed icon slot for positioning the count at all text sizes. */
    pill: {
      width: t.layout.tabPill.width,
      height: t.layout.tabPill.height,
      borderRadius: t.radius.tabPill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    /** At the icon's upper end: its leading edge just inside the icon's
     * trailing edge. The badge's height,
     * and at least as wide, so one digit is a round pill and "99+" a longer
     * one. */
    badge: {
      position: 'absolute',
      top: -t.space.s3,
      backgroundColor: t.color.pine,
      borderWidth: 1,
      start: (t.layout.tabPill.width + t.layout.icon.tab) / 2 - t.space.s3,
      minWidth: t.layout.tabBadge,
      minHeight: t.layout.tabBadge,
      paddingHorizontal: t.space.s2,
      borderRadius: t.radius.circle,
      alignItems: 'center',
      justifyContent: 'center',
    },
  });
}
