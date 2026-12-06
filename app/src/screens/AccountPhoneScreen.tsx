import { GroundProvider } from '../ui/ground';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { PENDING_CODE_TTL_MS, formatResendClock, resendWaitMs } from '../accounts';
import * as accountsPhone from '../accountsPhone';
import { ACCOUNTS_PHONE_COPY } from '../accountsPhoneCopy';
import * as db from '../db';
import { useKeyboardInset } from '../keyboardInset';
import { PHONE_UI_ENABLED } from '../phoneUi';
import { useTheme } from '../theme';
import { Icon } from '../ui/Icon';
import { PRIVACY_URL, TERMS_URL } from '../version';
import { InfoDisclosure } from '../ui/InfoDisclosure';
import {
  InlineError,
  InlineNotice,
  OutlineButton,
  PrimaryButton,
  ScreenHeader,
  TextAction,
} from '../ui/primitives';
import {
  field, fieldError, fieldFocused, groupedCell, groupedHeading, groupedList,
  groupedRow, groupedRowBody, placeholderColor, switchColours,
} from '../ui/recipes';

interface Props {
  onBack: () => void;
}

/**
 * Phone attachment and discoverability use their own copy and state machine.
 * PHONE_UI_ENABLED gates both this screen and its Settings entry, including
 * programmatic navigation.
 *
 * Numbers must include their country code; malformed input is rejected locally
 * without guessing or changing it. Discovery consent is separate from email
 * consent, and the help text explains that phone hashes resist leaks but do
 * not hide the roughly 10^10 phone-number search space from the server.
 *
 * SMS consent starts unchecked on each visit and gates sending. It is separate
 * from discovery consent and is not persisted. The carrier's opt-in sentence
 * stays beside independently tappable Terms and Privacy links so opening a
 * policy cannot change consent.
 */
/** Whether a code requested at `requestedAt` can still be entered — the
 * AccountEmailScreen helper, per class. */
function codeWindowOpenAt(requestedAt: number | null, now: number): boolean {
  if (requestedAt == null) return false;
  const age = now - requestedAt;
  return age >= 0 && age < PENDING_CODE_TTL_MS;
}

/** The label of the information line under the intro's first sentence: it
 * holds the rest of the intro, as the email screen's line does. */
export const NUMBER_INTRO_INFO_LABEL = 'What a phone number is used for';

export function AccountPhoneScreen({ onBack }: Props) {
  const t = useTheme();
  const keyboardInset = useKeyboardInset();
  const [identifier, setIdentifier] = useState<db.PhoneIdentifierRow | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [numberDraft, setNumberDraft] = useState('');
  const [codeDraft, setCodeDraft] = useState('');
  const [focusedField, setFocusedField] = useState<'number' | 'code' | null>(null);
  const errorAnchor = useRef<'number' | 'code' | 'discovery' | 'remove'>('number');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingUnlink, setConfirmingUnlink] = useState(false);
  // The SMS consent checkbox (the toll-free DIGITAL_FORM opt-in): UNCHECKED
  // by default, and PER SCREEN VISIT on purpose — plain component state,
  // never persisted, so every visit to this form re-asks. Within one visit
  // the box stays live and visible beside the button (a resend renders it
  // still checked, and unchecking it re-darkens the send) — consent here is
  // per visit, not per send.
  const [smsConsent, setSmsConsent] = useState(false);
  /**
   * When THIS mount last sent a code — the email screen's memory, per class;
   * the row carries the same moment after the refresh. */
  const [sentAt, setSentAt] = useState<number | null>(null);

  /** Read by the system-back handler, which is registered once and must see
   * what is open at the moment of the press, not at subscription. */
  const unlinkRef = useRef(false);
  unlinkRef.current = confirmingUnlink;

  useEffect(() => {
    // Android Back dismisses the unlink confirmation before leaving for
    // Settings. This listener mounts after the router's, so React Native asks
    // it first and stops when it returns true. With no confirmation open,
    // return false for normal navigation. The ref keeps the once-registered
    // handler current. BackHandler is inert on iOS.
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        if (!unlinkRef.current) return false;
        setConfirmingUnlink(false);
        return true;
      },
    );
    return () => subscription.remove();
  }, []);

  const refresh = useCallback(() => {
    void db
      .loadPhoneIdentifier()
      .then(row => {
        setIdentifier(row);
        // The durable pending row is this screen's context after a relaunch
        // — the email screen's restore, per class: prefill an EMPTY draft,
        // and re-say the code-sent notice while the code lives.
        if (row?.phone == null && row?.pendingPhone != null) {
          const pendingPhone = row.pendingPhone;
          setNumberDraft(draft => (draft === '' ? pendingPhone : draft));
          if (codeWindowOpenAt(row.pendingRequestedAt, Date.now())) {
            setNotice(current => current ?? ACCOUNTS_PHONE_COPY.numberCodeSent(pendingPhone));
          }
        }
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  useEffect(refresh, [refresh]);

  const run = useCallback(
    (work: () => Promise<void>) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setError(null);
      void work()
        .catch(() => setError(ACCOUNTS_PHONE_COPY.numberUnlinkRefused))
        .finally(() => {
          busyRef.current = false;
          setBusy(false);
          refresh();
        });
    },
    [refresh],
  );

  const requestCode = () =>
    run(async () => {
      const outcome = await accountsPhone.requestPhoneAttachCode(numberDraft);
      if (outcome === 'sent') {
        setSentAt(Date.now());
        setNotice(ACCOUNTS_PHONE_COPY.numberCodeSent(numberDraft.trim()));
      } else {
        setNotice(null);
        // A transport failure is not a refusal: nothing was checked, so
        // the refusal sentence would lie.
        setError(
          outcome === 'invalid'
            ? ACCOUNTS_PHONE_COPY.numberInvalid
            : outcome === 'failed'
              ? ACCOUNTS_PHONE_COPY.failed
              : ACCOUNTS_PHONE_COPY.numberRefused,
        );
      }
    });

  const verifyCode = () =>
    run(async () => {
      const pendingNumber = identifier?.pendingPhone;
      if (!pendingNumber) return;
      const outcome = await accountsPhone.confirmPhoneAttach(pendingNumber, codeDraft.trim());
      if (outcome === 'attached') {
        setNotice(null);
        setCodeDraft('');
      } else {
        setError(
          outcome === 'failed' ? ACCOUNTS_PHONE_COPY.failed : ACCOUNTS_PHONE_COPY.numberRefused,
        );
      }
    });

  const toggleDiscoverable = (on: boolean) =>
    run(async () => {
      const outcome = await accountsPhone.setPhoneDiscoverable(on);
      if (outcome !== 'ok') setError(ACCOUNTS_PHONE_COPY.discoverableFailed);
    });

  const unlink = () => {
    if (!unlinkRef.current) return;
    run(async () => {
      const outcome = await accountsPhone.unlinkPhoneIdentifier();
      unlinkRef.current = false;
      setConfirmingUnlink(false);
      if (outcome !== 'ok') setError(ACCOUNTS_PHONE_COPY.numberUnlinkRefused);
    });
  };

  /**
   * Open a policy page — RegisterScreen's openPolicy verbatim, same silent
   * reasoning: these are reference links, the URLs are compile-time
   * constants, and the only realistic failure is a device with no https
   * handler, where an error banner would only scare someone off a page they
   * were opening voluntarily.
   */
  const openPolicy = async (url: string) => {
    try {
      await Linking.openURL(url);
    } catch {
      // Intentionally silent — see above.
    }
  };

  const verified = identifier?.phone != null;
  const pending = !verified && identifier?.pendingPhone != null;
  // The code field exists only while the code can still be entered: a
  // field for a code that expired days ago is a dead end, while "Send
  // another code" stays live from the same row.
  const codeWindowOpen =
    pending && codeWindowOpenAt(identifier?.pendingRequestedAt ?? null, Date.now());
  // The boundary re-render (the email screen's timer), ABOVE the feature-gate
  // return: a hook after a conditional return breaks the rules of hooks.
  const [, setClockTick] = useState(0);
  useEffect(() => {
    if (!codeWindowOpen) return;
    const closesAt = (identifier?.pendingRequestedAt ?? 0) + PENDING_CODE_TTL_MS;
    const timer = setTimeout(
      () => setClockTick(n => n + 1),
      Math.max(250, closesAt - Date.now() + 250),
    );
    return () => clearTimeout(timer);
  });
  // THE RESEND MINUTE on the button — the email screen's countdown, per
  // class (the server's phoneResend budget is the same 60 s).
  const resendFrom =
    Math.max(sentAt ?? 0, identifier?.pendingRequestedAt ?? 0) || null;
  const resendWait = resendWaitMs(resendFrom, Date.now());
  useEffect(() => {
    if (resendWait <= 0) return;
    const timer = setTimeout(() => setClockTick(n => n + 1), Math.min(1_000, resendWait));
    return () => clearTimeout(timer);
  });

  // Gate the screen itself so programmatic navigation cannot expose disabled
  // phone features.
  if (!PHONE_UI_ENABLED) return null;

  const RequestButton = codeWindowOpen ? TextAction : PrimaryButton;
  const cell = [groupedCell(t), { marginHorizontal: t.space.s0 }];
  const rowBody = groupedRowBody(t, true);
  const secondary = [t.type.secondary, { color: t.color.inkMuted }];
  const errorLine = error ? <InlineError message={error} testID="account-number-error" /> : null;
  const noticeLine = notice ? (
    <InlineNotice tone="pine" message={notice} testID="account-number-notice" />
  ) : null;
  const codeError = codeWindowOpen && errorAnchor.current === 'code';
  const discoveryError = errorAnchor.current === 'discovery';
  const placeError = <Args extends unknown[]>(
    anchor: typeof errorAnchor.current,
    action: (...args: Args) => void,
  ) => (...args: Args) => {
    if (busyRef.current) return;
    errorAnchor.current = anchor;
    action(...args);
  };

  const [unlinkQuestion, ...unlinkDetails] = identifier?.phone != null
    ? ACCOUNTS_PHONE_COPY.numberUnlinkConfirm(identifier.phone).split('? ')
    : [];
  const ground = verified ? 'grouped' : 'page';
  // The intro's first sentence stands above the form; the rest of it, word
  // for word and in order, is what the information line under it holds.
  // Cut at the first ". " the way a confirmation's question is cut at "? ".
  const [introLead, ...introRest] = ACCOUNTS_PHONE_COPY.numberIntro.split('. ');

  return (
  <GroundProvider ground={ground}>
    <View
      style={[
        styles.root,
        ground === 'grouped' ? groupedList(t) : { backgroundColor: t.color.paperGround },
        { paddingBottom: keyboardInset },
      ]}
    >
      <ScreenHeader
        title={ACCOUNTS_PHONE_COPY.numberTitle}
        onBack={onBack}
        testIDBack="account-number-back"
      />
      <ScrollView
        contentContainerStyle={[styles.body, { paddingHorizontal: t.layout.gutter, paddingTop: t.space.s4, paddingBottom: t.space.s11 }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[styles.column, { maxWidth: t.layout.contentMax, gap: t.space.s5 }]}>
        <Text style={[t.type.body, { color: t.color.inkBody }]}>
          {`${introLead}.`}
        </Text>
        <InfoDisclosure
          label={NUMBER_INTRO_INFO_LABEL}
          lines={[introRest.join('. ')]}
          testID="account-number-intro-info"
        />

        {!loaded ? errorLine : null}
        {!loaded || verified ? noticeLine : null}

        {loaded && !verified ? (
          <>
            <Text style={secondary}>{ACCOUNTS_PHONE_COPY.numberTitle}</Text>
            <TextInput
              value={numberDraft}
              onFocus={() => setFocusedField('number')}
              onBlur={() => setFocusedField(null)}
              onChangeText={setNumberDraft}
              placeholder={ACCOUNTS_PHONE_COPY.numberPlaceholder}
              placeholderTextColor={placeholderColor(t)}
              keyboardAppearance={t.scheme}
              selectionColor={t.color.pine}
              cursorColor={t.color.pine}
              accessibilityLabel={ACCOUNTS_PHONE_COPY.numberTitle}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="phone-pad"
              testID="account-number-input"
              style={[
                field(t),
                focusedField === 'number' && fieldFocused(t),
                error && !codeError && fieldError(t),
              ]}
            />
            <Text style={secondary}>{ACCOUNTS_PHONE_COPY.numberFormatNote}</Text>
            {!codeError ? errorLine : null}
            {noticeLine}
            {/* THE SMS CONSENT ROW (the US toll-free registration's
                DIGITAL_FORM opt-in): its OWN row, never bundled into any
                other consent, unchecked until the owner checks it — a typed
                number alone is not consent. The sentence is the ONE deck
                string the carrier registration quotes byte-for-byte. */}
            <Pressable
              onPress={() => setSmsConsent(v => !v)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: smsConsent }}
              accessibilityLabel={ACCOUNTS_PHONE_COPY.smsConsentLabel}
              testID="account-number-sms-consent"
              style={[styles.consentRow, { gap: t.space.s5, minHeight: t.layout.touchTarget }]}
            >
              <View
                style={[
                  styles.checkbox,
                  {
                    width: t.layout.checkbox,
                    height: t.layout.checkbox,
                    borderRadius: t.radius.checkbox,
                    borderWidth: t.hairline,
                    marginTop: t.space.s1,
                    borderColor: smsConsent ? t.color.pine : t.color.lineField,
                    backgroundColor: smsConsent ? t.color.pine : t.color.paperSheet,
                  },
                ]}
              >
                {smsConsent ? (
                  <Icon name="checkmark" size={t.layout.icon.chevron} color={t.color.onPine} />
                ) : null}
              </View>
              <Text
                style={[t.type.body, styles.consentText, { color: t.color.inkBody }]}
              >
                {ACCOUNTS_PHONE_COPY.smsConsentLabel}
              </Text>
            </Pressable>
            {/* Terms and Privacy sit beside the SMS opt-in as independent
                press targets: opening a policy must never toggle consent. */}
            <View style={[styles.consentPolicyRow, { marginLeft: t.layout.checkbox + t.space.s5 }]}>
              <TextAction
                label={ACCOUNTS_PHONE_COPY.smsConsentTermsLabel}
                onPress={() => void openPolicy(TERMS_URL)}
                testID="account-number-sms-terms"
              />
              <Text
                style={[t.type.compactBody, { color: t.color.inkMuted, marginHorizontal: t.space.s1 }]}
              >
                ·
              </Text>
              <TextAction
                label={ACCOUNTS_PHONE_COPY.smsConsentPrivacyLabel}
                onPress={() => void openPolicy(PRIVACY_URL)}
                testID="account-number-sms-privacy"
              />
            </View>
            <RequestButton
              label={
                resendWait > 0
                  ? ACCOUNTS_PHONE_COPY.numberRequestAgainIn(formatResendClock(resendWait))
                  : pending
                    ? ACCOUNTS_PHONE_COPY.numberRequestAgain
                    : ACCOUNTS_PHONE_COPY.numberRequest
              }
              onPress={placeError('number', requestCode)}
              disabled={busy || numberDraft.trim() === '' || !smsConsent || resendWait > 0}
              testID="account-number-request"
            />
            {/* The help text behind ⓘ explains the phone class's
                recipient budget — the email surface's pattern at this
                class's own numbers (3/day, one per minute). Never in the
                error banner: the refusal stays collapsed by design. */}
            <InfoDisclosure
              label={ACCOUNTS_PHONE_COPY.numberCodeBudgetLabel}
              lines={ACCOUNTS_PHONE_COPY.numberCodeBudget}
              testID="account-number-code-budget"
            />
            {codeWindowOpen ? (
              <>
                <Text style={secondary}>{ACCOUNTS_PHONE_COPY.codePlaceholder}</Text>
                <TextInput
                  value={codeDraft}
                  onFocus={() => setFocusedField('code')}
                  onBlur={() => setFocusedField(null)}
                  onChangeText={setCodeDraft}
                  placeholderTextColor={placeholderColor(t)}
                  keyboardAppearance={t.scheme}
                  selectionColor={t.color.pine}
                  cursorColor={t.color.pine}
                  accessibilityLabel={ACCOUNTS_PHONE_COPY.codePlaceholder}
                  keyboardType="number-pad"
                  maxLength={6}
                  autoComplete="one-time-code"
                  textContentType="oneTimeCode"
                  testID="account-number-code"
                  style={[
                    field(t),
                    t.type.verificationCode,
                    focusedField === 'code' && fieldFocused(t),
                    error && codeError && fieldError(t),
                  ]}
                />
                {codeError ? errorLine : null}
                <PrimaryButton
                  label={ACCOUNTS_PHONE_COPY.numberVerify}
                  onPress={placeError('code', verifyCode)}
                  disabled={busy || codeDraft.trim().length !== 6}
                  testID="account-number-verify"
                />
              </>
            ) : null}
          </>
        ) : null}

        {loaded && verified ? (
          <>
            <View style={[...cell, { padding: t.space.s6 }]} testID="account-number-identity">
              <Text
                style={[t.type.body, { color: t.color.inkStrong }]}
                testID="account-number-verified"
              >
                {ACCOUNTS_PHONE_COPY.numberVerified(identifier!.phone!)}
              </Text>
            </View>

            {/* Phone discovery consent defaults off and has its own persisted
                row, independent of the other discovery classes. */}
            <View>
            <Text
              accessibilityRole="header"
              style={[groupedHeading(t), { marginHorizontal: t.space.s0 }]}
            >
              {ACCOUNTS_PHONE_COPY.discoverableTitle}
            </Text>
            <View style={cell}>
            {identifier!.restoredAt != null ? (
              <View style={{ padding: t.space.s6 }}>
                <InlineNotice
                  tone="quiet"
                  message={ACCOUNTS_PHONE_COPY.discoverableRestored}
                  testID="number-discoverable-restored"
                />
              </View>
            ) : null}
            <View style={groupedRow(t)}>
              <View style={rowBody}>
              <Text
                style={[t.type.body, styles.consentText, { marginRight: t.space.s5, color: t.color.inkBody }]}
              >
                {ACCOUNTS_PHONE_COPY.discoverableLabel}
              </Text>
              <Switch
                value={identifier!.discoverable}
                onValueChange={placeError('discovery', toggleDiscoverable)}
                disabled={busy}
                hitSlop={t.space.s4}
                accessibilityLabel={ACCOUNTS_PHONE_COPY.discoverableLabel}
                // Painted here, or the control paints itself iOS system
                // green: every switch's colours, from one place (recipes).
                trackColor={{
                  false: switchColours(t).trackColor.false,
                  true: switchColours(t).trackColor.true,
                }}
                thumbColor={switchColours(t).thumbColor}
                ios_backgroundColor={switchColours(t).ios_backgroundColor}
                testID="number-discoverable-toggle"
              />
              </View>
            </View>
            {/* The honest-weakness and per-class facts, behind the ⓘ in full. */}
            <View style={{ paddingHorizontal: t.space.s6 }}>
              <InfoDisclosure
                label={ACCOUNTS_PHONE_COPY.discoverableExplainLabel}
                lines={ACCOUNTS_PHONE_COPY.discoverableExplain}
                testID="number-discoverable-info"
              />
            </View>
            </View>
            </View>
            {discoveryError ? errorLine : null}

            {confirmingUnlink ? (
              <>
                <Text style={[t.type.bodyStrong, { color: t.color.inkStrong }]}>{`${unlinkQuestion}?`}</Text>
                <Text style={[t.type.compactBody, { color: t.color.inkBody }]}>{unlinkDetails.join('? ')}</Text>
                <OutlineButton
                  tone="danger"
                  label={ACCOUNTS_PHONE_COPY.numberUnlink}
                  onPress={placeError('remove', unlink)}
                  disabled={busy}
                  testID="account-number-unlink-confirm"
                />
                <TextAction
                  label={ACCOUNTS_PHONE_COPY.numberUnlinkKeep}
                  onPress={() => {
                    if (busyRef.current) return;
                    unlinkRef.current = false;
                    setConfirmingUnlink(false);
                  }}
                  disabled={busy}
                  testID="account-number-unlink-cancel"
                />
              </>
            ) : (
              <View style={cell}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={ACCOUNTS_PHONE_COPY.numberUnlink}
                  accessibilityState={{ disabled: false }}
                  onPress={() => setConfirmingUnlink(true)}
                  testID="account-number-unlink"
                  style={({ pressed }) => [
                    groupedRow(t),
                    pressed && { backgroundColor: t.color.dangerWash },
                  ]}
                >
                  <View style={rowBody}>
                    <Text style={[t.type.body, { color: t.color.danger }]}>
                      {ACCOUNTS_PHONE_COPY.numberUnlink}
                    </Text>
                  </View>
                </Pressable>
              </View>
            )}
            {!discoveryError ? errorLine : null}
          </>
        ) : null}
        </View>
      </ScrollView>
    </View>
  </GroundProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  body: { alignItems: 'center' },
  column: { width: '100%' },
  consentRow: { flexDirection: 'row', alignItems: 'flex-start' },
  checkbox: { alignItems: 'center', justifyContent: 'center' },
  consentText: { flex: 1 },
  consentPolicyRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
});
