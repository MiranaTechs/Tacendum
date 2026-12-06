import { GroundProvider } from '../ui/ground';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { shortId, spellId } from '../person';
import { useTheme } from '../theme';
import { Icon } from '../ui/Icon';
import {
  InlineError,
  OutlineButton,
  PrimaryButton,
  ScreenHeader,
  TextAction,
} from '../ui/primitives';
import {
  groupedCell, groupedHeading, groupedList, groupedRow, groupedRowBody, groupedRowLeading,
} from '../ui/recipes';
import {
  currentRoster,
  LINKING_COPY,
  mutateRoster,
  onRecoveryNotice,
  onRosterChanged,
  reconcilePendingLink,
  redrivePendingMutations,
} from '../linking';
import * as accounts from '../accounts';
import { ACCOUNTS_COPY } from '../accountsCopy';
import { DEVICE_NOUN } from '../deviceNoun';
import * as db from '../db';
import type { LinkedDeviceRow, ProfileRow, RecoveryNoticeRow } from '../db';
import { DEVICE_CLASSES, type DeviceClass } from '@tacendum/shared';

/**
 * "Linked devices": the roster this device
 * holds, rendered from ceremony results and the server's fan-out notices —
 * the loud device-list discipline as a screen. Only members still IN the
 * group are listed: a revoked or unlinked device has disappeared from the
 * roster (its history row survives underneath, for event rendering).
 *
 * Per-device drill-down is first-class (the rule applied at home):
 * every row opens to its own detail with the two the design verbs — unlink
 * (amicable) and revoke (lost/stolen) — each behind its own consent-grade
 * confirmation, and the local-record disclosure states plainly that this
 * list is this device's own, never synced: a human act is not propagated.
 *
 * Every mutation is identity-SIGNED by this device (linking.mutateRoster →
 * native signLinkOp): a stolen bearer session alone can never edit this
 * screen's truth, and the server's epoch condition — not this UI — is the
 * authorization.
 */

const [, tabletClass, desktopClass] = DEVICE_CLASSES;

type Detail =
  | { name: 'list' }
  | { name: 'device'; device: LinkedDeviceRow; confirm: 'unlink' | 'revoke' | null; busy: boolean; error: boolean };

export function LinkedDevicesScreen({
  profile,
  onBack,
  onLinkNew,
  backHandlerRef,
}: {
  profile: ProfileRow;
  onBack: () => void;
  onLinkNew: () => void;
  /** Gives the owning route transition the Back this screen answers itself,
   * so the edge swipe does what the chevron and Android's Back do. */
  backHandlerRef?: React.MutableRefObject<(() => boolean) | null>;
}) {
  const t = useTheme();
  const [roster, setRoster] = useState<LinkedDeviceRow[] | 'failed' | null>(null);
  const rosterRead = useRef(0);
  const [detail, setDetail] = useState<Detail>({ name: 'list' });
  const mutationBusy = useRef(false);
  /** The recovery lifecycle as this member device heard it:
   * requested carries the CANCEL
   * capability; cancelled/completed are the settled loudness. */
  const [recovery, setRecovery] = useState<RecoveryNoticeRow | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelFailed, setCancelFailed] = useState(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const refresh = useCallback(() => {
    const read = ++rosterRead.current;
    void currentRoster()
      .then(rows => {
        if (mounted.current && rosterRead.current === read) setRoster(rows);
      })
      .catch(() => {
        if (mounted.current && rosterRead.current === read) setRoster('failed');
      });
    void db
      .loadRecoveryNotice()
      .then(row => {
        if (mounted.current) setRecovery(row);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    refresh();
    // A submitted offer whose acceptance committed after the scan screen
    // unmounted: check for it on open. A completed link refreshes the roster.
    void reconcilePendingLink().catch(() => undefined);
    // And the re-drive half: a signed roster mutation persisted
    // before a crash is re-driven byte-identical inside its own expiry —
    // the server's idempotent completion path finishes the teardown.
    void redrivePendingMutations().catch(() => undefined);
    const offRoster = onRosterChanged(refresh);
    const offRecovery = onRecoveryNotice(refresh);
    return () => {
      offRoster();
      offRecovery();
    };
  }, [refresh]);

  const cancelRecovery = useCallback(() => {
    setCancelBusy(true);
    setCancelFailed(false);
    void accounts
      .cancelRecovery()
      .then(outcome => {
        if (outcome !== 'ok') setCancelFailed(true);
      })
      .catch(() => setCancelFailed(true))
      .finally(() => {
        setCancelBusy(false);
        refresh();
      });
  }, [refresh]);

  /** When completion becomes possible, in a person's words. */
  const completesLabel = (completesAtSeconds: number): string =>
    new Date(completesAtSeconds * 1000).toLocaleString(undefined, {
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });

  const runMutation = useCallback(
    (device: LinkedDeviceRow, op: 'unlink' | 'revoke') => {
      const open = detailRef.current;
      if (mutationBusy.current || open.name !== 'device' ||
          open.device.userId !== device.userId || open.confirm !== op) return;
      mutationBusy.current = true;
      setDetail({ name: 'device', device, confirm: op, busy: true, error: false });
      void mutateRoster(op, { userId: device.userId, class: device.class })
        .then(() => {
          detailRef.current = { name: 'list' };
          setDetail(detailRef.current);
          refresh();
        })
        .catch(() => {
          detailRef.current = { name: 'device', device, confirm: null, busy: false, error: true };
          setDetail(detailRef.current);
          // The refusal path refreshes too (the linking module's stated
          // contract): a stale local row must not keep rendering as if the
          // refusal never happened.
          refresh();
        })
        .finally(() => {
          mutationBusy.current = false;
        });
    },
    [refresh],
  );

  /** Back inside this screen, for Android's Back and the edge swipe as for
   * the chevron: with a device's detail open it closes the detail to the
   * roster, and while an unlink or a key disabling runs it is taken and
   * changes nothing. False on the roster, where Back leaves the screen. */
  const detailRef = useRef(detail);
  detailRef.current = detail;
  const keepLinked = () => {
    const open = detailRef.current;
    if (mutationBusy.current || open.name !== 'device') return;
    detailRef.current = { ...open, confirm: null };
    setDetail(detailRef.current);
  };
  const backWithinScreen = useCallback((): boolean => {
    const open = detailRef.current;
    if (open.name !== 'device') return false;
    if (!open.busy) setDetail({ name: 'list' });
    return true;
  }, []);

  useEffect(() => {
    // React Native asks the newest listener first, so this screen answers
    // Android's Back before the router does.
    if (backHandlerRef) backHandlerRef.current = backWithinScreen;
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      backWithinScreen,
    );
    return () => {
      if (backHandlerRef?.current === backWithinScreen) backHandlerRef.current = null;
      subscription.remove();
    };
  }, [backHandlerRef, backWithinScreen]);

  const deviceName = detail.name === 'device'
    ? `${LINKING_COPY.slotLabel(detail.device.class)} ${shortId(detail.device.userId)}`
    : '';
  const revokeLabel = `Permanently disable the key for ${deviceName}`;

  const [question, ...details] = (detail.name !== 'device' || detail.confirm === null
    ? ''
    : detail.confirm === 'unlink'
      ? LINKING_COPY.unlinkConfirm(
          detail.device.userId === profile.userId ? 'this device' : shortId(detail.device.userId),
        )
      : LINKING_COPY.revokeConfirm(deviceName)).split('? ');

  const inset = { marginHorizontal: t.layout.gutter };
  const destructiveRow = (label: string, onPress: () => void, testID: string, disabled: boolean) => (
    <View style={groupedCell(t)}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
        onPress={onPress}
        disabled={disabled}
        testID={testID}
        style={({ pressed }) => [
          groupedRow(t),
          pressed && !disabled && { backgroundColor: t.color.dangerWash },
        ]}
      >
        <View style={[groupedRowBody(t, true), { paddingVertical: t.space.s4 }]}>
          <Text style={[t.type.body, { color: disabled ? t.color.inkMuted : t.color.danger }]}>{label}</Text>
        </View>
      </Pressable>
    </View>
  );

  return (
  <GroundProvider ground="grouped">
    <View style={[styles.screen, groupedList(t)]}>
      <ScreenHeader
        title="Linked devices"
        // While an unlink or a key disabling runs there is no Back to offer.
        onBack={detail.name === 'list' ? onBack
          : detail.busy ? undefined : () => setDetail({ name: 'list' })}
        testIDBack="linked-devices-back"
      />
      <ScrollView contentContainerStyle={{ paddingVertical: t.space.s6, gap: t.space.s6 }}>
        {detail.name === 'list' && (
          <>
            {/* THE RECOVERY LIFECYCLE, surfaced honestly: a
                pending recovery is a claim on THIS account's grouping, and
                the cancel — which WINS, at any moment inside the delay —
                belongs to every member device, this one included. */}
            {recovery?.kind === 'requested' && (
              <View style={[inset, { gap: t.space.s4 }]} testID="recovery-banner">
                <Text style={[t.type.body, { color: t.color.warningInk }]}>
                  {ACCOUNTS_COPY.noticeRequested(
                    // The slot word reaches glass only through the one
                    // chokepoint; a class the row somehow lacks falls back
                    // to the enum's first slot rather than spelling one.
                    LINKING_COPY.slotLabel((recovery.class ?? DEVICE_CLASSES[0]) as DeviceClass),
                    recovery.completesAt != null
                      ? completesLabel(recovery.completesAt)
                      : 'it completes',
                  )}
                </Text>
                {cancelFailed && (
                  <InlineError message={ACCOUNTS_COPY.noticeCancelFailed} />
                )}
                <PrimaryButton
                  label={ACCOUNTS_COPY.noticeCancelAction}
                  onPress={cancelRecovery}
                  disabled={cancelBusy}
                  testID="recovery-cancel"
                />
              </View>
            )}
            {recovery?.kind === 'cancelled' && (
              <Text
                style={[t.type.compactBody, inset, { color: t.color.inkMuted }]}
                testID="recovery-cancelled"
              >
                {ACCOUNTS_COPY.noticeCancelled}
              </Text>
            )}
            {recovery?.kind === 'completed' && (
              <Text
                style={[t.type.body, inset, { color: t.color.warningInk }]}
                testID="recovery-completed"
              >
                {ACCOUNTS_COPY.noticeCompleted(
                  LINKING_COPY.slotLabel((recovery.class ?? DEVICE_CLASSES[0]) as DeviceClass),
                )}
              </Text>
            )}
            <View style={groupedCell(t)}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Link a device"
                accessibilityState={{ disabled: false }}
                onPress={onLinkNew}
                testID="open-link-device"
                style={({ pressed }) => [
                  groupedRow(t),
                  { minHeight: t.layout.rowHeight },
                  pressed && { backgroundColor: t.color.pineWash },
                ]}
              >
                <View style={[
                  styles.disc,
                  {
                    width: t.layout.actionDisc,
                    height: t.layout.actionDisc,
                    borderRadius: t.radius.circle,
                    backgroundColor: t.color.accentTint,
                    marginRight: t.space.s5,
                  },
                ]}>
                  <Icon name="link-outline" size={t.layout.icon.action} color={t.color.onAccentTint} />
                </View>
                <View style={groupedRowBody(t, true)}>
                  <Text style={[t.type.bodyStrong, { color: t.color.pine }]}>Link a device</Text>
                </View>
              </Pressable>
            </View>
            {roster === 'failed' && (
              <View style={inset}>
                <InlineError message="Tacendum couldn’t load your linked devices." testID="roster-error" />
                <TextAction
                  label="Try again"
                  onPress={() => {
                    setRoster(null);
                    refresh();
                  }}
                  testID="roster-retry"
                />
              </View>
            )}
            {Array.isArray(roster) && roster.length === 0 && (
              <Text style={[t.type.body, inset, { color: t.color.inkMuted }]} testID="roster-empty">
                {`No linked devices are recorded on this ${DEVICE_NOUN}.`}
              </Text>
            )}
            {Array.isArray(roster) && roster.length > 0 ? (
            <View style={groupedCell(t)} testID="linked-devices-roster">
            {roster.map((device, index) => (
              <Pressable
                key={device.userId}
                testID={`linked-device-${device.userId}`}
                accessibilityRole="button"
                accessibilityState={{ disabled: false }}
                // Announced the way it is shown: the own device is
                // "This device", and the class reaches the label only
                // through the shared slot label helper — never the raw
                // token.
                accessibilityLabel={`${
                  device.userId === profile.userId
                    ? 'This device'
                    : `Device ${shortId(device.userId)}`
                }, ${LINKING_COPY.slotLabel(device.class)}`}
                onPress={() =>
                  setDetail({
                    name: 'device',
                    device,
                    confirm: null,
                    busy: false,
                    error: false,
                  })
                }
                style={({ pressed }) => [
                  groupedRow(t),
                  pressed && { backgroundColor: t.color.pineWash },
                ]}
              >
                <View style={groupedRowLeading(t)}>
                  <Icon
                    name={device.class === tabletClass
                      ? 'tablet-portrait-outline'
                      : device.class === desktopClass ? 'desktop-outline' : 'phone-portrait-outline'}
                    size={t.layout.icon.row}
                    color={t.color.pine}
                  />
                </View>
                <View style={groupedRowBody(t, index === 0)}>
                  <View style={[styles.rowText, { paddingVertical: t.space.s4, gap: t.space.s1 }]}>
                    <Text style={[t.type.body, { color: t.color.inkStrong }]}>
                      {LINKING_COPY.slotLabel(device.class)}
                    </Text>
                    <Text style={[t.type.utilityData, { color: t.color.inkMuted }]}>
                      {shortId(device.userId)}
                    </Text>
                    {device.userId === profile.userId ? (
                      <Text style={[t.type.secondary, { color: t.color.inkMuted }]}>This device</Text>
                    ) : null}
                  </View>
                  <Icon name="chevron-forward" size={t.layout.icon.chevron} color={t.color.inkMuted} />
                </View>
              </Pressable>
            ))}
            </View>
            ) : null}
          </>
        )}

        {detail.name === 'device' && (
          <>
            <View>
              <Text style={groupedHeading(t)} accessibilityRole="header">
                {LINKING_COPY.slotLabel(detail.device.class)}
              </Text>
              <View style={[groupedCell(t), { padding: t.space.s6, gap: t.space.s4 }]}>
                <Text
                  style={[t.type.utilityData, { color: t.color.inkStrong }]}
                  accessibilityLabel={spellId(detail.device.userId)}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                  maxFontSizeMultiplier={1.6}
                  testID="device-detail-id"
                >
                  {detail.device.userId}
                </Text>
                <Text style={[t.type.secondary, { color: t.color.inkMuted }]}>
                  {LINKING_COPY.verificationLocal}
                </Text>
                {detail.error && <InlineError message={LINKING_COPY.rosterRefused} />}
              </View>
            </View>
            {detail.confirm === null && (
              <>
                {destructiveRow(
                  detail.device.userId === profile.userId ? 'Unlink this device' : 'Unlink',
                  () => setDetail({ ...detail, confirm: 'unlink', error: false }),
                  'device-unlink',
                  detail.busy,
                )}
                {detail.device.userId !== profile.userId && destructiveRow(
                  revokeLabel,
                  () => setDetail({ ...detail, confirm: 'revoke', error: false }),
                  'device-revoke',
                  detail.busy,
                )}
              </>
            )}
            {detail.confirm === 'unlink' && (
              <View style={[inset, { gap: t.space.s5 }]}>
                <Text style={[t.type.bodyStrong, { color: t.color.inkStrong }]}>{`${question}?`}</Text>
                <Text style={[t.type.compactBody, { color: t.color.inkBody }]}>{details.join('? ')}</Text>
                <OutlineButton
                  tone="danger"
                  label="Unlink"
                  testID="confirm-unlink"
                  onPress={() => runMutation(detail.device, 'unlink')}
                  disabled={detail.busy}
                />
                <TextAction
                  label="Keep it linked"
                  testID="cancel-mutation"
                  onPress={keepLinked}
                  disabled={detail.busy}
                />
              </View>
            )}
            {detail.confirm === 'revoke' && (
              <View style={[inset, { gap: t.space.s5 }]}>
                <Text style={[t.type.bodyStrong, { color: t.color.inkStrong }]}>{`${question}?`}</Text>
                <Text style={[t.type.compactBody, { color: t.color.inkBody }]}>{details.join('? ')}</Text>
                <OutlineButton
                  tone="danger"
                  label={revokeLabel}
                  testID="confirm-revoke"
                  onPress={() => runMutation(detail.device, 'revoke')}
                  disabled={detail.busy}
                />
                <TextAction
                  label="Keep it linked"
                  testID="cancel-mutation"
                  onPress={keepLinked}
                  disabled={detail.busy}
                />
              </View>
            )}
            {detail.busy && (
              <Text style={[t.type.secondary, inset, { color: t.color.inkMuted }]}>Working…</Text>
            )}
          </>
        )}
      </ScrollView>
    </View>
  </GroundProvider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  disc: { alignItems: 'center', justifyContent: 'center' },
  rowText: { flex: 1 },
});
