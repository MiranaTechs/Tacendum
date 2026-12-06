import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme, type Theme } from '../theme';
import { Icon, type IconName } from './Icon';

/**
 * The home-level tab rail: Chats, Calls and Settings.
 *
 * Deliberately a plain rail rather than a navigation library — the app's
 * router is a hand-rolled switch in App.tsx, and these three are its only
 * peers. Rendered under the home routes themselves (chats, calls and the
 * Settings root), inside the SafeAreaView, so it needs no inset arithmetic
 * of its own.
 *
 * Each tab is an icon over its label, in a row at least `layout.tabBarHeight`
 * high on the bar's own ground (barGround) under its top edge (barLine, which
 * blends into the bar where the theme draws no edge). Every icon stands in a
 * pill's box (layout.tabPill, radius.tabPill): the selected tab's pill is
 * filled with accentTint and holds the filled icon in onAccentTint, its label
 * in tabLabelSelected and inkStrong; every other tab draws the outline icon
 * and its label in tabInactive, its pill's box empty, so nothing moves when
 * the selection changes. Selection is carried by shape, by the pill and by
 * the spoken selected state as well as by colour. The label takes a Dynamic
 * Type cap, because a rail is a fixed frame, and shrinks to fit its one line
 * rather than break.
 *
 * The Chats tab carries a count of the chats with unread messages: a danger
 * pill at the icon's upper end, half of it over the pill's top edge, and the
 * same number spoken as part of the tab's name. The rail draws whatever count
 * it is handed; where the count comes from is App.tsx's business. */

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
export function tabLabel(label: string, key: HomeTab, unreadChats: number): string {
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
    <View style={styles.rail} accessibilityRole="tablist">
      {TABS.map(({ key, label, rest, selected }) => {
        const isActive = key === active;
        const ink = isActive ? t.color.onAccentTint : t.color.tabInactive;
        return (
          <Pressable
            key={key}
            style={styles.tab}
            onPress={() => onSelect(key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: isActive }}
            accessibilityLabel={tabLabel(label, key, unreadChats)}
            testID={`tab-${key}`}
          >
            <View
              testID={`tab-pill-${key}`}
              style={[styles.pill, isActive ? styles.pillSelected : styles.pillResting]}
            >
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
                  style={[styles.badge, { backgroundColor: t.color.danger }]}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                >
                  <Text
                    style={[t.type.tabBadge, { color: t.color.onPine }]}
                    maxFontSizeMultiplier={BADGE_MAX_SCALE}
                    numberOfLines={1}
                  >
                    {unreadChats > BADGE_MAX ? `${BADGE_MAX}+` : String(unreadChats)}
                  </Text>
                </View>
              ) : null}
            </View>
            <Text
              style={[
                isActive ? t.type.tabLabelSelected : t.type.tabLabel,
                { color: isActive ? t.color.inkStrong : t.color.tabInactive },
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
  );
}

function makeStyles(t: Theme) {
  return StyleSheet.create({
    rail: {
      flexDirection: 'row',
      borderTopWidth: t.hairline,
      borderTopColor: t.color.barLine,
      backgroundColor: t.color.barGround,
    },
    /** The row is at least the tab bar's height above the bottom inset,
     * which the screen's safe area adds under it; larger text grows it,
     * never clips. The space above the pill holds the half of the count
     * that stands over the pill's edge, inside the bar. */
    tab: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: t.layout.tabBarHeight,
      paddingTop: t.layout.tabBadge / 2,
      paddingBottom: t.space.s1,
      gap: t.space.s1,
    },
    /** The pill's box, the icon centred in it. */
    pill: {
      width: t.layout.tabPill.width,
      height: t.layout.tabPill.height,
      borderRadius: t.radius.tabPill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pillSelected: { backgroundColor: t.color.accentTint },
    pillResting: { backgroundColor: 'transparent' },
    /** At the icon's upper end: its leading edge just inside the icon's
     * trailing edge, its middle on the pill's top edge. The badge's height,
     * and at least as wide, so one digit is a round pill and "99+" a longer
     * one. */
    badge: {
      position: 'absolute',
      top: -t.layout.tabBadge / 2,
      start: (t.layout.tabPill.width + t.layout.icon.tab) / 2 - t.space.s3,
      minWidth: t.layout.tabBadge,
      minHeight: t.layout.tabBadge,
      paddingHorizontal: t.space.s3,
      borderRadius: t.radius.circle,
      alignItems: 'center',
      justifyContent: 'center',
    },
  });
}
