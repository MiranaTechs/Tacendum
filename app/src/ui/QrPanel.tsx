import { useGround } from './ground';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { DEVICE_NOUN } from '../deviceNoun';
import * as qr from '../qr';
import { session } from '../session';
import { themeTokens, useTheme } from '../theme';
import { usePaneWidth } from '../windowClass';
import { InlineError, TextAction } from './primitives';
import { card } from './recipes';
import { shareWithAnchor } from './shareWithAnchor';

/**
 * Your own Tacendum ID, drawn as a picture you can hand over.
 *
 * There is no directory, so an ID only travels the way a phone number does —
 * one person gives it to another. The written 26 characters survive a phone
 * call; the picture survives a text message. Both are the same ID, and the
 * screen keeps a written copy for someone who cannot scan it.
 *
 * Mounted only while expanded, so the encode is lazy by construction and a
 * CoreImage failure can never degrade the screen every new chat starts from.
 *
 * `shareable={false}` makes it display only: the code is drawn from memory
 * and shown, and no picture is offered, written to a file or cleaned up.
 */

const COPY = {
  helper: 'This QR code holds your Tacendum ID and nothing else.',
  share: 'Share as a picture',
  /** Under the share action: sending a picture cannot be undone from here. */
  shareStays: 'A picture you send stays wherever you send it.',
  explainToggle: 'What this is',
  explain: [
    'There’s no name, phone number or link in this code.',
    `Tacendum makes it on this ${DEVICE_NOUN} without sending it to the server.`,
    'Anyone who has the picture can start a chat with you. If you share it, you choose where it goes.',
  ],
  drawFailed: 'Tacendum couldn’t draw your QR code. You can still use the written ID.',
  // The code itself is still on screen when this shows, so the sentence points
  // at the two things that do still work rather than at the written ID alone.
  shareFailed:
    'Tacendum couldn’t prepare the picture to send. You can still show this code on screen, or use the written ID.',
  imageLabel: 'QR code for your Tacendum ID',
  imageHint: 'Your ID in picture form. The same ID is written out on this screen.',
} as const;

/**
 * The QR uses the default light palette's strong ink and page ground.
 * Dark modules on light paper scan in either mode or colour theme.
 * The encoder keeps this pair when the theme changes so a code being
 * scanned stays on screen.
 */
const QR_DARK_HEX = themeTokens('light').color.inkStrong;
const QR_LIGHT_HEX = themeTokens('light').color.paperGround;

/** The square the panel draws at, before the viewport gets a say. */
const QR_SIDE = 176;
/** Below this the code stops being scannable off a screen at all. */
const QR_SIDE_MIN = 120;

export function QrPanel({
  id,
  shareable = true,
}: {
  id: string;
  /** False: show the code only. No share action, so no file is ever
   * written for a share sheet and none needs taking off the disk. */
  shareable?: boolean;
}) {
  const t = useTheme();
  const ground = useGround();
  // The PANE's width, never the window's: this panel
  // renders inside Profile/StartChat, which the wide shell puts in a pane —
  // the square sizes against the width it actually has. Compact answers
  // the window, as it always did (usePaneWidth's fallback).
  const width = usePaneWidth();
  const [drawn, setDrawn] = useState<qr.SelfQr | null>(null);
  /** The draw failed, so there is no picture — this one replaces the square. */
  const [error, setError] = useState<string | null>(null);
  /**
   * The picture drew fine but could not be put on disk for the share sheet.
   * A separate slot on purpose: hiding a QR that is currently being scanned
   * because a file write failed takes the panel's whole job away, and it never
   * came back — nothing re-runs the encode effect.
   */
  const [shareError, setShareError] = useState<string | null>(null);
  const [explain, setExplain] = useState(false);
  /** The share button, so the iPad popover points at it. */
  const shareAnchor = useRef<View>(null);
  /** False once the panel has closed: a picture written after that is never
   * offered to a share sheet. */
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  // The ink is passed in from the module's own constants, never held by qr.ts
  // or the native module — see QR_DARK_HEX above for why they are the light
  // palette's and not this render's.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await qr.encodeSelfQr(id, {
          darkHex: QR_DARK_HEX,
          lightHex: QR_LIGHT_HEX,
        });
        if (cancelled) return;
        setDrawn(next);
        setError(null);
      } catch {
        // The class is the contract; the thrown text is never shown.
        if (cancelled) return;
        setError(COPY.drawFailed);
      }
    })();
    return () => {
      cancelled = true;
    };
    // The id alone: the ink is constant, so this runs once per person.
  }, [id]);

  // The share file goes when the panel does — not when Share.share resolves,
  // because AirDrop keeps reading it after the sheet dismisses. Unmount is the
  // first moment nothing can still want it, and it is also the moment the
  // person closed the picture.
  // A display-only panel never wrote one, so it asks for no clean-up.
  useEffect(
    () =>
      shareable
        ? () => {
            void qr.clearShareImage();
          }
        : undefined,
    [shareable],
  );

  const shareImage = useCallback(() => {
    if (drawn === null) return;
    // A retry that works must clear what the last one said.
    setShareError(null);
    const sameSession = session.captureIdentity();
    void (async () => {
      try {
        const uri = await qr.writeShareImage(drawn.pngB64);
        // The panel closed, or the phone relocked, while the file was being
        // written: nothing is presented, and the file goes, since the
        // clean-up on close ran before it existed.
        if (!shown.current || !sameSession()) {
          void qr.clearShareImage();
          return;
        }
        // `url` only: a `message` alongside it makes iOS rank Safari above
        // Messages, and a caption would put the plaintext ID back into a
        // place that syncs.
        await shareWithAnchor({ url: uri }, shareAnchor);
      } catch (err) {
        // Dismissing the sheet rejects, and backing out is not a failure.
        if (err instanceof qr.QrShareFailed) setShareError(COPY.shareFailed);
      }
    })();
  }, [drawn]);

  // The shared card takes the fill for the ground it stands on.
  const box = card(t, ground);
  const surface = ground === 'grouped' ? t.color.paperLayer : t.color.paperSheet;
  // Geometry, not text: at a 3.1x accessibility size a scaled 176pt square is
  // wider than the viewport and unscannable. Every *word* in this panel still
  // scales. The square takes what is left of the pane once the caller's two
  // gutters and the card's padding on both sides are taken off.
  const side = Math.min(
    QR_SIDE,
    Math.max(
      QR_SIDE_MIN,
      width - 2 * t.layout.gutter - 2 * Number(box.padding),
    ),
  );

  return (
    <View style={[styles.panel, box, { marginTop: t.space.s5 }]}>
      {error ? (
        <InlineError
          message={error}
          testID="self-qr-error"
          surface={surface}
        />
      ) : drawn === null ? (
        // The square's space while CoreImage draws, so the panel does not jump
        // when the picture lands. Not an Image with an empty uri (iOS warns),
        // and nothing to announce yet.
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.image, { width: side, height: side }]}
        />
      ) : (
        <Image
          source={{ uri: drawn.dataUri }}
          resizeMode="contain"
          accessible
          accessibilityRole="image"
          // Deliberately not the spelled ULID: the same 26 characters are
          // spelled on this screen, without repeating it for the picture.
          accessibilityLabel={COPY.imageLabel}
          accessibilityHint={COPY.imageHint}
          testID="self-qr-image"
          style={[styles.image, { width: side, height: side }]}
        />
      )}

      <Text
        style={[
          t.type.compactBody,
          { marginTop: t.space.s5, color: t.color.inkMuted },
        ]}
      >
        {COPY.helper}
      </Text>

      <View style={[styles.actions, { marginTop: t.space.s3 }]}>
        {shareable ? (
          <TextAction
            ref={shareAnchor}
            label={COPY.share}
            onPress={shareImage}
            disabled={drawn === null}
            testID="share-self-qr"
          />
        ) : null}
        <TextAction
          label={COPY.explainToggle}
          onPress={() => setExplain(open => !open)}
          testID="self-qr-explain"
        />
      </View>
      {shareable ? (
        <Text
          testID="self-qr-share-stays"
          style={[t.type.compactBody, { color: t.color.inkMuted }]}
        >
          {COPY.shareStays}
        </Text>
      ) : null}

      {shareError !== null ? (
        // Under the actions, never in place of the picture: the code on screen
        // is still perfectly scannable, and the failure is about the file the
        // share sheet wanted, not about the QR.
        <InlineError
          message={shareError}
          testID="self-qr-share-error"
          surface={surface}
        />
      ) : null}

      {explain
        ? COPY.explain.map(line => (
            <Text
              key={line}
              style={[
                t.type.compactBody,
                { marginTop: t.space.s4, color: t.color.inkMuted },
              ]}
            >
              {line}
            </Text>
          ))
        : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {},
  image: { alignSelf: 'center' },
  actions: { flexDirection: 'row' },
});
