import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme';
import { BrandMark } from '../ui/BrandMark';
import { Icon } from '../ui/Icon';
import { PrimaryButton, TextAction } from '../ui/primitives';
import { UPDATE_COPY } from '../updateGateCopy';
import { usePaneWidth } from '../windowClass';

interface Props {
  onGetStarted: () => void;
  /**
   * The update check this door runs before registration begins
   * (check point 1) is out.
   *
   * It can take seconds — a slow link spends the gate's whole three second
   * ceiling — and for every one of them the button used to sit there looking
   * pressable and doing nothing, which is how a person ends up pressing it
   * twice. Busy is the same treatment the wall's "Check again" already gets,
   * for the same reason: the only control on the screen has to say what it
   * is doing.
   */
  checkingUpdate?: boolean;
  /** "Recover my account" (item 3) — BESIDE
   * registration, never in it: its own door on this surface, its own
   * screen, and the register flow stays identifier-free. */
  onRecover: () => void;
}

/**
 * What Tacendum is, then the one difference a person notices first. The
 * rest of what it does not do belongs to the set-up screen and the store
 * page, where there is room to say it properly.
 */
const TAGLINE = 'Private messages and calls. No phone number needed.';

/**
 * Pre-auth welcome: the mark, the name, one line, and the two doors. Nothing
 * on this screen asks the system for anything; on a device with no account
 * the notification question waits for the create press on the set-up
 * screen.
 *
 * The welcome stands in the upper middle of the screen; the button, the
 * recovery action and the encryption note stand together at the bottom,
 * within the gutters, where a thumb reaches them.
 */
export function LandingScreen({
  onGetStarted,
  checkingUpdate = false,
  onRecover,
}: Props) {
  const t = useTheme();
  // The PANE's width. Landing is a full-window route at
  // every width (a pinned fact), so this answers the window today — the point
  // is that content sizing reads the pane axis, uniformly, everywhere.
  const width = usePaneWidth();
  const gutter =
    width <= t.layout.narrowWidth ? t.layout.gutterNarrow : t.layout.gutterWide;

  return (
    <View style={[styles.root, { backgroundColor: t.color.paperGround }]}>
      {/* Content keeps its natural height at accessibility sizes, so the
          welcome and its actions stay reachable by scrolling. */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingHorizontal: gutter },
        ]}
        showsVerticalScrollIndicator={false}
        bounces={false}
      >
        <View style={styles.hero}>
          <BrandMark size={width <= t.layout.narrowWidth ? 26 : 30} animate />
          {/* The name, said as the screen's header: the mark above it is
              hidden from the screen reader and only shapes it. */}
          <Text
            accessibilityRole="header"
            accessibilityLabel="Tacendum"
            // One word, so one line at every text size: it grows to a limit,
            // then shrinks to fit rather than breaking inside the word.
            maxFontSizeMultiplier={1.3}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.7}
            style={[t.type.brandHero, styles.name, { color: t.color.inkStrong }]}
          >
            Tacendum
          </Text>
          <Text style={[t.type.body, styles.blurb, { color: t.color.inkMuted }]}>
            {TAGLINE}
          </Text>
        </View>

        <PrimaryButton
          label="Get started"
          onPress={onGetStarted}
          busy={checkingUpdate}
          busyLabel={UPDATE_COPY.checking}
          testID="landing-get-started"
          style={styles.cta}
        />

        {/* Recovery sits beside the create door:
            a quiet text action, because the common case is a fresh start —
            and the recover screen leads with what recovery does NOT restore
            before it asks for anything. */}
        <View style={styles.recover}>
          <TextAction
            label="Recover my account"
            onPress={onRecover}
            testID="landing-recover"
          />
        </View>

        <View style={styles.footer}>
          {/* Sized to the note's own type, so the lock stands as tall as
              the words beside it and grows with them. */}
          <Icon
            name="lock-closed"
            size={t.type.compactBody.fontSize}
            color={t.color.inkMuted}
            allowFontScaling
            testID="landing-e2ee-icon"
          />
          <Text style={[t.type.compactBody, styles.footerText, { color: t.color.inkMuted }]}>
            End-to-end encrypted
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingTop: 20 },
  scroll: { flex: 1 },
  scrollContent: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 16,
  },
  // Keep the welcome together on a tablet and preserve its intrinsic height
  // when larger accessibility text needs the ScrollView to grow.
  hero: {
    flexGrow: 1,
    width: '100%',
    maxWidth: 480,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 64,
  },
  name: { marginTop: 24, alignSelf: 'stretch', textAlign: 'center' },
  blurb: { marginTop: 8, maxWidth: 330, textAlign: 'center' },
  // A capped, stretched child starts at the left gutter on wide panes.
  // Explicit width plus center alignment keeps the action under the lockup.
  cta: { width: '100%', alignSelf: 'center', maxWidth: 342, marginTop: 24 },
  recover: { marginTop: 8, alignItems: 'center' },
  footer: {
    marginTop: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerText: { marginLeft: 6 },
});
