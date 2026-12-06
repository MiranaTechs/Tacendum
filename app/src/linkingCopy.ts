import { DEVICE_NOUN, type DeviceSlotClass } from './deviceNoun';

const SHOW_QR = '1. On the new device, open New chat › Show my QR code.';
const COMPARE = '5. Compare the two verification codes.';
const CONFIRM = '6. If the codes match, confirm on the new device.';
const FIND_REQUEST = '4. On the new device, close New chat and go to Chats or Calls to see its verification code.';

/**
 * The device-linking copy deck — one deck for the
 * three linking surfaces, consent-grade, and deliberately PURE: no api, no
 * db, no react-native beyond the noun token, so device-noun.test.ts can load
 * it per idiom exactly as it loads blocking/safety/vault (the device-noun
 * discipline). Every device-naming sentence interpolates `DEVICE_NOUN` —
 * hardcoding any device noun here fails that suite on the idioms it lies to.
 */
export const LINKING_COPY = {
  scanIntro: [SHOW_QR, '2. Scan that QR code with this device.'].join('\n'),
  codeInstruction: `3. On this ${DEVICE_NOUN}, tap Send link request.`,
  codeInstructionNew: (who: string) =>
    [`The device with Tacendum ID ${who} wants to link this one to its account.`, COMPARE, CONFIRM].join('\n'),
  waiting: [FIND_REQUEST, COMPARE, CONFIRM].join('\n'),
  /** The pinned history-stance sentence, verbatim — byte-pinned by the
   * link-ceremony suite; do not reword casually. */
  historyStance: 'This device shows messages from today forward.',
  /** New-device side, refused because this install is lived-in (client half). */
  notPristine: `This ${DEVICE_NOUN} already has chats or other history. Only a freshly set up device can join another account, so its old data can’t be shared with that account.`,
  /** Roster screen: the amicable removal. */
  unlinkConfirm: (name: string) =>
    `Unlink ${name}? It keeps what it already received and continues as its own account. Your other devices stop sending to it.`,
  /** Roster screen: the lost/stolen removal (honest cost stated). */
  revokeConfirm: (name: string) =>
    `Permanently disable the key for ${name}? It won’t receive new messages on this account. It keeps what it already has.`,
  /** Per-device drill-down: the list is local truth, per device (a
   * human act is never propagated). Reworded deliberately: the old
   * sentence promised a verification act this screen does not offer. */
  verificationLocal: `This list is this ${DEVICE_NOUN}'s own record of your devices. Each device keeps its own list — nothing here is copied between them.`,
  /** The collapsed refusal, rendered honestly: the server deliberately does
   * not say which condition refused. The way back names the
   * real order (the proof pass, 2026-10-08): the ceremony STARTS on this
   * device, by scanning the new device's code — "start again from the new
   * device" contradicted the join guidance below. */
  refused:
    'The link didn’t finish. The request may have expired, or the account may already have another device of that kind. On the new device, open New chat › Show my QR code, then scan that code here.',
  /** The offer ran out before the new device confirmed: said as what it is,
   * never dressed as the collapsed refusal above. */
  expired:
    'The request expired before the new device confirmed it. To try again, open New chat › Show my QR code on the new device and scan that code here.',
  /** The link-offer budget (5 a burst, 10 an hour per device), told apart
   * by its 429 (the proof pass): a few retries in a row drew the collapsed
   * sentence above, which blamed an expired link. */
  rateLimited:
    'Too many link attempts from this device. Wait an hour and try again — an account can start at most 10 links an hour.',
  /** The OFFERER's end of a completed ceremony (the proof pass): this device
   * keeps its whole history; it is the NEW device that starts from today.
   * `historyStance` keeps its pinned bytes for the acceptor. */
  linkedOfferer: 'Linked. The new device shows messages from today forward.',
  /** A roster change that did not land — an unlink, a revoke (the proof
   * pass: the LINK refusal above used to stand in for it, sending the
   * person to "start again from the new device" over an unlink). */
  rosterRefused:
    'That did not work. Try again in a moment; if the device has already left the account, the list shows it on its next refresh.',
  /** A TRANSPORT failure — offline, DNS, a timeout — and never the server's
   * refusal: the refused sentence above would blame an expired link for a
   * request that never arrived. The account decks' sentence, byte-for-byte.
   */
  transportFailed: 'Could not reach Tacendum. Check your connection and try again.',
  /** The scan side's reading failures, per class — the class is the
   * contract, never the thrown text. The photo sentences are
   * StartChatScreen's, byte-for-byte: the same iOS condition must never get
   * two different sentences. */
  cameraFailed:
    'Tacendum couldn’t use the camera. Check that Tacendum has camera access in the system settings, or choose a photo of the code instead.',
  photosDenied:
    'Tacendum doesn’t have access to your photos. You can turn it on in the system settings.',
  photoTooBig: 'That photo is too large to read. Choose a smaller one.',
  photoUnreadable: 'Tacendum couldn’t read that photo. Choose another one.',
  photoNoCode:
    'There’s no QR code in that photo. Choose the picture the new device is showing, or scan it with the camera instead.',
  qrMultiple:
    'That photo has more than one QR code. Tacendum won’t guess which one is the new device’s — choose a photo with a single code.',
  /** The waiting phase: the offer's own clock, what a mismatch on the other
   * screen means, and the honest shape of stopping — the server has no
   * withdrawal route, so stopping is said as what it is. */
  expiresIn: (clock: string) => `Expires in ${clock}`,
  mismatchHint:
    'If the new device says the codes don’t match, this request will simply expire.',
  stopWaiting: 'Stop waiting',
  stopWaitingHint:
    'Stopping here does not withdraw the request — it expires on its own. If the new device confirms before then, it appears in Settings › Linked devices, where you can unlink it.',
  /** No verification code could be derived: the
   * ceremony refuses rather than rendering a blank code region. */
  noCode:
    'A verification code could not be built for these two devices. Nothing was confirmed and nothing linked — start again from the other device.',
  /** Scan side: the slot the offer declares for the new device (the
   * offering device declares; in v1 the only slot a link can occupy is the
   * one this device is not). `slot` interpolates via `slotLabel` — the
   * invariant: slot words are never spelled outside deviceNoun.ts. */
  newDeviceSlot: (slot: string) =>
    `The new device will join as the account's ${slot}. An account can have one phone and one tablet.`,
  /** New-device side, above the confirm: what the acceptance signature
   * asserts about THIS device (a signed slot assertion the
   * signer cannot read is not consent). */
  slotAssertion: (slot: string) => `This ${DEVICE_NOUN} will join as the account's ${slot}.`,
  /** New-device side: the offer names a slot class this device is not — in
   * v1 that means both devices occupy the same class, and the ceremony is
   * refused honestly instead of signing a falsehood. */
  classMismatch: `This ${DEVICE_NOUN} is the same kind of device as the one that sent the request. An account can have one phone and one tablet.`,
  /** The one chokepoint for slot words that reach glass: a
   * ROSTER row names a remote device of unknown platform, so the slot value
   * itself — spelled only in deviceNoun.ts — is the
   * never-wrong generic; every sentence about THIS device speaks the idiom
   * noun above. */
  slotLabel: (slot: DeviceSlotClass | 'desktop'): string => slot,
  /** The ONE Settings row that opens the roster. Lives in the
   * deck, not in SettingsScreen's COPY, so the label rides the same
   * chokepoint as every other linking sentence: "devices" is the generic
   * plural the deck already speaks — no idiom noun, deliberately, because
   * the row names the ACCOUNT's devices, never this one. */
  settingsRow: 'Linked devices',

  /* ── the unlinked second device (2026-10-08 follow-up): an unverified
   *    device that is its own account, whose owner already has an account
   *    with a verified email on ANOTHER device. The Email and handle screens'
   *    needs-verification states render these beside "verify an email
   *    first", which cannot work when the address is linked to the other
   *    account (the code is sent, the verify is refused with the uniform
   *    403). No idiom noun on purpose — "this device" throughout: the handle
   *    deck's screen admits no DEVICE_NOUN, and the Android token census
   *    keeps its count. Detection is LOCAL (db.loadLinkGroup() null and
   *    db.pristineForLink()), never a wire call. ── */
  /** The notice on a FRESH install (pristineForLink true): what can still
   * be done, and from where. "Can join … if", never "will": this device
   * cannot know the other device's kind. */
  joinExistingAccount:
    'Already using Tacendum with a verified email on another device? This device can join that account instead of verifying an email here — if it is a different kind of device, and the link is started from the other device. See how below.',
  /** The notice on a LIVED-IN device (pristineForLink false — rooms or
   * other history of its own; never a group row, which the
   * screens rule out before choosing this): the door is closed, said
   * plainly, with the one thing that is still true. */
  joinExistingAccountLivedIn:
    'Already using Tacendum with a verified email on another device? This device already has chats or other history, so it can’t join that account. Only a freshly set up device can join. It stays its own account, and an email that is linked to the other account cannot be verified here as well.',
  /** The ⓘ label. */
  joinExistingAccountInfoLabel: 'How linking this device works',
  /** The ⓘ lines, shared by both states; the screen appends `historyStance`
   * after them (by reference — that sentence's bytes are pinned) and,
   * on a lived-in device, `joinExistingAccountStartOver`. */
  joinExistingAccountInfo: [
    SHOW_QR,
    '2. On the existing device, open Settings › Linked devices › Link a device and scan the QR code.',
    '3. On the existing device, tap Send link request.',
    FIND_REQUEST,
    COMPARE,
    CONFIRM,
    'An account can have one phone and one tablet. This device must be a different kind from the one you already use and must be freshly set up, with no chats or other history.',
    'A linked device shares the account: the email verified on the other device counts for this device too, though the address itself stays readable only there, and what is set on the account can be changed or removed from either device.',
    'Verifying the same email here instead does not work: an email can be linked to one account only, so the code is refused after it arrives. Verifying a different email here keeps this device a separate account.',
  ],
  /** Appended on a lived-in device only: the one way the door reopens, its
   * cost said first (Delete account empties every local table, so the
   * device set up again is a fresh install). */
  joinExistingAccountStartOver:
    'To start over on this device, open Settings › Account › Delete account, then set up this device again. This deletes the chats on this device. It still needs to be a different kind from the one you already use to join the other account.',
} as const;
