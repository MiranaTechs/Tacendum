import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  // Deprecated in core but still shipped (the trade this screen made before
  // this file existed): the whole point of an ID is that it gets pasted.
  Clipboard,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { shareIdMessage } from '../../peerId';
import { spellId } from '../../person';
import { groupIdLines } from '../../reachClassifier';
import { useTheme } from '../../theme';
import { Icon, type IconName } from '../../ui/Icon';
import { InfoDisclosure } from '../../ui/InfoDisclosure';
import { QrPanel } from '../../ui/QrPanel';
import { InlineError, InlineNotice, OutlineButton } from '../../ui/primitives';
import * as recipes from '../../ui/recipes';
import { shareWithAnchor } from '../../ui/shareWithAnchor';
import { useTransientNotice } from '../../ui/useTransientNotice';
import { CopyGlyph, ShareGlyph } from './glyphs';

export interface MyIdCopy {
  title: string;
  subtitle: string;
  show: string;
  hide: string;
  ownIdHint: string;
  copyId: string;
  shareId: string;
  copied: string;
  copyFailed: string;
  infoLabel: string;
  info: readonly string[];
}

export function MyIdSection({
  id,
  open,
  onToggle,
  copy,
  onSectionLayout,
}: {
  id: string;
  open: boolean;
  onToggle: () => void;
  copy: MyIdCopy;
  /** The section's top within its parent, for the screen's scroll-to. */
  onSectionLayout?: (y: number) => void;
}): React.JSX.Element {
  const t = useTheme();
  const { fontScale } = useWindowDimensions();
  // Below the first iOS accessibility size, so the two buttons stack before
  // their labels have to wrap (the IdentityRow threshold).
  const stacked = fontScale > 1.35;
  const [copyFailed, setCopyFailed] = useState(false);
  const { notice, seq, show, clear } = useTransientNotice(3000);
  /** The Share button, so the iPad popover points at it. */
  const shareAnchor = useRef<View>(null);

  // A confirmation belongs to the section it confirms: closing takes it away.
  useEffect(() => {
    if (!open) {
      clear();
      setCopyFailed(false);
    }
  }, [open, clear]);

  const copySelfId = useCallback(() => {
    // The bare ID and no pasteboard expiry: an ID is an address, not a
    // secret — the whole point is that it gets pasted.
    try {
      Clipboard.setString(id);
      setCopyFailed(false);
      show(copy.copied);
    } catch {
      clear();
      setCopyFailed(true);
    }
  }, [id, show, clear, copy.copied]);

  const shareSelfId = useCallback(() => {
    void (async () => {
      try {
        // `message` only: a `url` makes iOS rank Safari above Messages, and
        // this ID is meant for one person, not a post.
        await shareWithAnchor({ message: shareIdMessage(id) }, shareAnchor);
      } catch {
        // Dismissing the sheet is not a failure.
      }
    })();
  }, [id]);

  const layOut = useCallback(
    (event: LayoutChangeEvent) => onSectionLayout?.(event.nativeEvent.layout.y),
    [onSectionLayout],
  );

  return (
    <View
      testID="my-id-section"
      onLayout={layOut}
    >
      <View testID="my-id-row">
        <StartChatRow
          testID="show-self-id"
          label={open ? copy.hide : copy.show}
          subtitle={open ? undefined : copy.subtitle}
          leading={<EntryIcon name="qr-code-outline" />}
          onPress={onToggle}
          expanded={open}
        />
      </View>
      {open ? (
        <>
          {/* Mounted only while open, so the QR is encoded on request. */}
          <QrPanel id={id} />
          <Text
            testID="my-id-title"
            accessibilityRole="header"
            style={[recipes.groupedHeading(t), styles.idTitle]}
          >
            {copy.title}
          </Text>
          {/* A large, regular-weight ID to read out in groups. */}
          <Text
            selectable
            testID="self-user-id"
            accessibilityLabel={spellId(id)}
            accessibilityHint={copy.ownIdHint}
            maxFontSizeMultiplier={2}
            style={[t.type.idDisplay, styles.ownId, { color: t.color.inkStrong }]}
          >
            {groupIdLines(id)}
          </Text>
          <View
            testID="my-id-actions"
            style={[styles.actions, stacked ? styles.actionsStacked : styles.actionsRow]}
          >
            <OutlineButton
              testID="copy-self-id"
              label={copy.copyId}
              leading={<CopyGlyph color={t.color.pine} />}
              onPress={copySelfId}
              style={stacked ? undefined : styles.actionInRow}
            />
            <View
              ref={shareAnchor}
              collapsable={false}
              style={stacked ? undefined : styles.actionInRow}
            >
              <OutlineButton
                testID="share-self-id"
                label={copy.shareId}
                leading={<ShareGlyph color={t.color.pine} />}
                onPress={shareSelfId}
              />
            </View>
          </View>
          {copyFailed ? (
            <InlineError message={copy.copyFailed} testID="self-id-copy-error" />
          ) : null}
          {notice ? (
            <InlineNotice tone="pine" message={notice} seq={seq} testID="self-id-copied" />
          ) : null}
          <View style={styles.info}>
            <InfoDisclosure label={copy.infoLabel} lines={copy.info} testID="my-id-info" />
          </View>
        </>
      ) : null}
    </View>
  );
}

/** The disc at the left of an action row: the pale accent with its glyph. */
export function EntryIcon({ name, disabled = false }: { name: IconName; disabled?: boolean }) {
  const t = useTheme();
  return (
    <View
      style={[
        styles.icon,
        {
          width: t.layout.actionDisc,
          height: t.layout.actionDisc,
          borderRadius: t.radius.circle,
          backgroundColor: t.color.accentTint,
        },
      ]}
    >
      <Icon
        name={name}
        size={t.layout.icon.action}
        color={disabled ? t.color.inkMuted : t.color.onAccentTint}
      />
    </View>
  );
}

/**
 * A row of New chat: an action row (tone pine: the label in pine, after its
 * disc) or a person row (tone strong: the name in body, after their circle).
 * Rows of one list are parted by a hairline that starts at the text's left
 * edge; the first row of a list has none above it.
 */
export function StartChatRow({
  label,
  accessibilityLabel = label,
  subtitle,
  tone = 'pine',
  leading,
  onPress,
  disabled = false,
  expanded,
  first = false,
  testID,
}: {
  label: string;
  accessibilityLabel?: string;
  subtitle?: string;
  tone?: 'pine' | 'strong';
  leading: React.ReactNode;
  onPress: () => void;
  disabled?: boolean;
  expanded?: boolean;
  /** The first row of its list: no hairline above it. */
  first?: boolean;
  testID: string;
}) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={subtitle}
      accessibilityState={{ disabled, expanded }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        recipes.groupedRow(t),
        {
          gap: t.space.s5,
          minHeight: t.layout.rowHeight,
          minWidth: t.layout.touchTarget,
          backgroundColor: pressed ? t.color.pineWash : 'transparent',
        },
      ]}
    >
      {leading}
      <View testID={`${testID}-text`} style={recipes.groupedRowBody(t, first)}>
        <View style={styles.title}>
          <Text maxFontSizeMultiplier={tone === 'strong' ? undefined : 1.6} style={[
            tone === 'strong' ? t.type.body : t.type.bodyStrong,
            { color: disabled ? t.color.inkMuted : tone === 'strong' ? t.color.inkStrong : t.color.pine },
          ]}>
            {label}
          </Text>
          {subtitle ? (
            <Text style={[t.type.secondary, { color: t.color.inkMuted }]}>{subtitle}</Text>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  icon: { alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, paddingVertical: 6 },

  // The column already stands at the gutter.
  idTitle: { marginTop: 16, marginHorizontal: 0 },
  ownId: { marginTop: 2 },
  actions: { marginTop: 16, gap: 12 },
  actionsRow: { flexDirection: 'row' },
  actionsStacked: { flexDirection: 'column' },
  actionInRow: { flex: 1 },
  info: { marginTop: 4 },
});
