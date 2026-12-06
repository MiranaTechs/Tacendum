import React, { useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { monogram, sanitizeDisplayName, tintIndex } from '../person';
import { themeTokens, useTheme, type Theme } from '../theme';
import { Icon } from './Icon';

/**
 * The forest disc with white letters (6.55:1) that the group-call tile
 * (CallTile) draws for a person with no photo, the same in both appearances.
 * Taken by value from the light palette, the way QrPanel fixes its ink: the
 * dark palette lifts `pine` to a text colour and turns `onPine` charcoal, so
 * the live theme's pair would draw a different face in dark. Avatar and
 * RoomMark draw with `circleColours` below.
 */
export const MONOGRAM_FACE = {
  fill: themeTokens('light').color.pine,
  ink: themeTokens('light').color.onPine,
} as const;

/** The theme's six name-circle pairs, in the order an index picks them. */
const CIRCLES = [
  ['circle1Fill', 'circle1Ink'],
  ['circle2Fill', 'circle2Ink'],
  ['circle3Fill', 'circle3Ink'],
  ['circle4Fill', 'circle4Ink'],
  ['circle5Fill', 'circle5Ink'],
  ['circle6Fill', 'circle6Ink'],
] as const;

/**
 * The ground and ink of a name circle: the pair that the ID picks from the
 * theme of the appearance showing. The ID alone picks it, through
 * `tintIndex`, so a person or a group keeps one colour on every screen,
 * whatever name they carry and in whichever workspace is open, and nothing
 * about it is stored.
 */
export function circleColours(t: Theme, id: string): { fill: string; ink: string } {
  const [fill, ink] = CIRCLES[tintIndex(id, CIRCLES.length)]!;
  return { fill: t.color[fill], ink: t.color[ink] };
}

/**
 * The letters' size as a share of the circle's width: one letter stands
 * larger than two, so a single initial and a pair fill the circle alike.
 */
const ONE_LETTER = 0.42;
const TWO_LETTERS = 0.36;

interface Props {
  peerId: string;
  displayName?: string | null;
  photoB64?: string | null;
  size: number;
  /** Size of the letters; defaults to 0.42 of the disc for one letter and
   * 0.36 for two. The person icon does not take it: it is always half the
   * disc wide. */
  monogramSize?: number;
  /**
   * Letters to draw instead of the derived ones.
   *
   * The call surfaces refuse `personName`'s id fallback BY VALUE (`tileName`)
   * and letter such a peer `?`. They cannot express that through
   * `displayName`: the sentinel would letter as its own initials, and `null`
   * would draw the person icon in place of their `?`.
   */
  monogramOverride?: string;
  /**
   * Set only where the disc is the whole element (a profile hero). Left unset,
   * the avatar is hidden from VoiceOver so a conversation row does not
   * announce its monogram letters before the person's name.
   */
  accessibilityLabel?: string;
  /**
   * 'media' on a surface that carries or awaits video, which is black in
   * both appearances: the disc is drawn with the media palette (the wash,
   * a media hairline, white letters), the same in light and dark, so the
   * person looks the same before the call connects as after. Default 'app':
   * the person's own circle pair from the theme showing (`circleColours`);
   * a photo keeps its hairline ring on the sheet.
   */
  tone?: 'app' | 'media';
}

/**
 * A person, at any size: the photo they shared, else a circle in their own
 * colour carrying their initials, or the person icon when they have shared
 * no name (on a video surface, the media disc). The colour comes from the ID
 * alone, so a person is recognisable by it on every screen. There is no
 * directory: a photo or a name exists only when that person chose to share
 * it, so the circle with initials is the normal case, not an error.
 */
export function Avatar({
  peerId,
  displayName,
  photoB64,
  size,
  monogramSize,
  monogramOverride,
  accessibilityLabel,
  tone = 'app',
}: Props) {
  const t = useTheme();
  // A peer blob can be truncated or not actually JPEG; without this the disc
  // renders empty on every screen at once instead of falling back.
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [photoB64]);

  const media = tone === 'media';
  // A photo sits on the sheet inside its hairline ring; the circle's colours
  // are for the circle alone. On a video surface the photo and the circle
  // share the media disc.
  const disc = {
    width: size,
    height: size,
    borderRadius: t.radius.circle,
    borderWidth: 1,
    borderColor: media ? t.color.mediaLine : t.color.lineStrong,
    backgroundColor: media ? t.color.mediaWash : t.color.paperSheet,
  };
  // The circle on an app surface: the person's own pair, and its 1pt edge is
  // the same fill, so the disc keeps the photo's geometry with no gray ring.
  const circle = circleColours(t, peerId);
  const letters = monogramOverride ?? monogram(peerId, displayName);
  // Two letters for a name of two or more words (`monogram` takes the first
  // and the last word's first letters), one otherwise. The size is computed
  // from the circle, not taken from the text scale: the circle does not grow
  // with the system text size, so its letters must not either.
  const twoLetters =
    monogramOverride !== undefined
      ? Array.from(monogramOverride).length > 1
      : sanitizeDisplayName(displayName).split(' ').length > 1;
  const letterSize =
    monogramSize ?? Math.round(size * (twoLetters ? TWO_LETTERS : ONE_LETTER));
  const monogramDisc = media
    ? disc
    : {
        ...disc,
        borderColor: circle.fill,
        backgroundColor: circle.fill,
      };

  const face =
    photoB64 && !failed ? (
      <Image
        source={{ uri: `data:image/jpeg;base64,${photoB64}` }}
        style={disc}
        resizeMode="cover"
        onError={() => setFailed(true)}
      />
    ) : (
      <View style={[styles.center, monogramDisc]}>
        {letters ? (
          <Text
            style={[
              t.type.rowTitle,
              {
                color: media ? t.color.mediaInk : circle.ink,
                fontSize: letterSize,
                lineHeight: Math.round(letterSize * 1.25),
              },
            ]}
            allowFontScaling={false}
          >
            {letters}
          </Text>
        ) : (
          // No usable name: a person, drawn as one, half the disc wide (at the
          // letters' size an icon looks lost in the circle) and as fixed as
          // the letters are. Characters of the ID are not a name.
          <Icon
            name="person-outline"
            size={Math.round(size * 0.5)}
            allowFontScaling={false}
            color={media ? t.color.mediaInk : circle.ink}
            testID="avatar-person-icon"
          />
        )}
      </View>
    );

  // The wrapper carries no style, so the disc keeps its exact geometry inside
  // the Quiet Room's absolutely positioned 32pt places and the 104pt hero.
  return accessibilityLabel ? (
    <View accessible accessibilityLabel={accessibilityLabel}>
      {face}
    </View>
  ) : (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {face}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center' },
});
