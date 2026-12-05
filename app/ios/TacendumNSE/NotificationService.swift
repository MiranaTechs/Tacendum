import LibSignalClient
import UserNotifications

/**
 * The notification-service extension.
 *
 * iOS hands it a push carrying `mutable-content: 1` and the ciphertext the
 * server queued but cannot read, and gives it roughly 30 seconds and roughly
 * 24 MB of dirty memory to turn that into something worth showing.
 *
 * THE ORDER OF OPERATIONS IS THE WHOLE DESIGN:
 *
 *   1. Decide what may be shown, BEFORE decrypting. If previews are disarmed
 *      or the level is `none`, nothing is decrypted at all — which also means
 *      no message key is consumed, so the app gets the ciphertext intact over
 *      the socket exactly as it did before this extension existed.
 *
 *   2. Decrypt under the cross-process lock, so the app cannot be advancing
 *      the same ratchet at the same moment.
 *
 *   3. PERSIST BEFORE RENDERING. Decrypting CONSUMES a Double Ratchet message
 *      key: that ciphertext can never be decrypted again by anyone. If the
 *      plaintext is not written down first, a message can arrive, be
 *      decrypted, flash on the lock screen, and be permanently gone. So a
 *      failed spool write is treated as a failed decryption — the generic
 *      body is shown and the message stays whole.
 *
 *   4. Render.
 *
 * WHAT IT DELIBERATELY DOES NOT DO. No SQLite: op-sqlite is a JSI HostObject
 * and touching it would boot a JavaScript runtime in a process with 24 MB to
 * spend. No Keychain: reaching it needs a shared access group, and adding one
 * rewrites the access group of items that already exist — including the lock
 * passcode. No network. No migration: the store's lifecycle belongs to the
 * app, and an extension running a migration under a 30-second budget with
 * nowhere to report failure is a bad trade.
 *
 * LIMITS WORTH STATING, because each one otherwise reads as a bug: nothing is
 * previewed before the first unlock since boot (the files are not readable
 * yet), nothing while the app is locked or after a duress entry has opened
 * the decoy (there is no separate duress code — the user picks exactly one,
 * and how a duress entry is recognized is deliberately written down only in
 * app/src/lock.ts), and nothing if this process is killed for time or memory
 * — in every case the server's generic body is what appears.
 */
final class NotificationService: UNNotificationServiceExtension {
  private let deliveryLock = NSLock()
  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var fallback: UNNotificationContent?
  private var noticeStartedAt: Double = 0

  private struct NoticeCoordinates {
    let conversationId: String
    let messageId: String
  }

  private struct PreviewGrant {
    let lease: String
    let level: PreviewPolicy.Level
    let selfId: String
  }

  /// What the server sends outside `aps`, which it cannot read.
  private struct Payload: Decodable {
    let from: String
    let ts: Double
    let msgId: String
    let msgType: String
    let payload: String
  }

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    deliveryLock.lock()
    self.contentHandler = contentHandler
    fallback = request.content
    noticeStartedAt = Date().timeIntervalSince1970
    deliveryLock.unlock()
    let mutable = request.content.mutableCopy() as? UNMutableNotificationContent

    // Decoded from the REQUEST's own userInfo, before — and independent of —
    // the copy guard below: the blocked check must not be skippable by a
    // copy failure. The server stamps `t` on every alert push it sends
    // (packages/server/src/push/apns.ts), so a sender cannot arrange its
    // absence.
    let push: Payload? = {
      guard let raw = request.content.userInfo["t"],
            let json = try? JSONSerialization.data(withJSONObject: raw),
            let decoded = try? JSONDecoder().decode(Payload.self, from: json)
      else { return nil }
      return decoded
    }()

    // A blocked sender can still put bytes on the wire — blocking is enforced
    // on receipt and is deliberately undetectable to them — so the push still
    // arrives. Checked before ANYTHING happens on their behalf: no badge, no
    // preview, below no ratchet advance, and no banner either. Empty content
    // — no title, no body, no sound — is the platform's one sanctioned way
    // for this extension to DROP an alert rather than rewrite it, under the
    // filtering entitlement declared in TacendumNSE.entitlements; never "just
    // don't call the handler", which makes the system show the ORIGINAL push.
    // Until Apple grants that capability to the provisioning profile, the
    // system presents the empty content instead: a soundless, textless
    // banner — still strictly less than the generic body and default sound
    // that used to announce every message a blocked sender cared to fire.
    // The expiry fallback is replaced FIRST, so a timeout racing this branch
    // cannot resurrect the banner. What remains is the platform's own floor,
    // the same one a crash has: an extension killed before this line shows
    // the server's generic body. So does a reboot no one has unlocked since —
    // the mirror is unreadable before first unlock, and an unreadable mirror
    // reads as empty, the same fail-closed-for-previews direction every other
    // mirror takes. Both windows end at the app, which drops blocked mail on
    // receipt.
    if let push, PreviewPolicy.blocked().contains(push.from) {
      let nothing = UNMutableNotificationContent()
      nothing.userInfo = request.content.userInfo
      deliveryLock.lock()
      fallback = nothing
      deliveryLock.unlock()
      deliver()
      return
    }

    guard let content = mutable else {
      deliver()
      return
    }

    // The generic fallback keeps the sound choice and badge, regardless
    // of whether previews are permitted. Sound Off can only subtract.
    if !PreviewPolicy.messageSound() {
      content.sound = nil
    }
    if push != nil, let badge = BadgeCounter.incrementedBadge() {
      content.badge = NSNumber(value: badge)
    }
    if let generic = content.mutableCopy() as? UNMutableNotificationContent {
      keepFallback(generic)
    }

    // A push that carries no readable payload badges nothing and previews
    // nothing — there is no sender to attribute either to.
    guard let push else {
      deliver()
      return
    }

    // THE CONTINUATION COUNT, beside the badge and in
    // its trust class: the server folds this sender's banners into one on the
    // device (`apns-collapse-id` = the sender, minted in packages/server/src/
    // push/apns.ts on the alert arm), so of a burst only the LAST banner
    // survives — and a survivor showing only the last message under-reports
    // the burst. This counts extension launches per sender so the `.full`
    // render below can say "N new messages" instead. A plain `let`, never a
    // guard: an unknowable count renders as a first message, and nothing
    // about the counter may gate the spool — every run still spools its
    // message whatever this returns.
    //
    // VERSION SKEW, stated honestly (there is no wire dependency in either
    // direction): an app without this change under the new server gets
    // replacing banners WITHOUT counts — the survivor shows only the last
    // message. This app under an old server (no collapse id) gets today's
    // stacking, every banner its own — the later banners of a burst then
    // carry the count as their body, redundant beside the stack but never
    // false.
    let coalesced = CollapseCounter.incrementedCount(for: push.from)

    // Step 1 of the PREVIEW decision. Everything below is skipped when the
    // answer is "show nothing", and skipping it is what leaves the ciphertext
    // intact for the app. A shared-state container that cannot be written
    // cannot reliably revoke permission either.
    let level = PreviewPolicy.level()
    guard let lease = PreviewPolicy.liveLease(), PreviewPolicy.armedAndWritable(),
          PreviewPolicy.liveLease() == lease, level != .none,
          let selfId = PreviewPolicy.selfUserId() else {
      deliver()
      return
    }

    guard let body = decryptAndSpool(push, selfId: selfId) else {
      deliver()
      return
    }

    let rendered = Self.classify(body, selfId: selfId)

    // Transport never becomes a banner. The closest honest rendering is the
    // fallback content untouched: no preview, no attribution, no thread —
    // for a reaction, an edit, a read receipt, `call.` and `x.`, in a room
    // exactly as 1:1. Deliberately NOT the blocked branch's empty-content
    // drop: that suppression exists for a sender the owner refused, and
    // whether a misbehaving client's carrier should vanish entirely under
    // the same entitlement is its own decision, not a side effect to
    // inherit here.
    guard !rendered.silent else {
      deliver()
      return
    }

    let preview = PreviewGrant(lease: lease, level: level, selfId: selfId)
    let coordinates = Self.noticeCoordinates(body: body, rendered: rendered, push: push)

    // Step 4, a room. The name comes from the app's
    // mirror and NOWHERE else — a `grp.msg` cannot carry one, and nothing
    // sender-controlled may title a banner.
    //   .full    the room's name, plus a fixed constant when there is one —
    //            and for a mention of this device's owner, the mirror's own
    //            name for who did it ("Ana mentioned you"): mirror bytes
    //            composed with a constant, never a payload byte
    //   .sender  who wrote — never what, and never which room: the room's
    //            name is content about the owner's life, which is exactly
    //            what `.sender` promises to withhold. A mention renders
    //            HERE exactly as any other message, deliberately: "you were
    //            mentioned" is a fact about what was written — this level
    //            does not even say "Photo" — so surfacing mentions at
    //            `.sender` needs the level's promise amended first, not an
    //            implementation that quietly stretches it.
    // A room the mirror cannot name (an invitation not yet accepted, a
    // mirror lost to a relock) renders the generic body: titling it with the
    // sender would dress a room message as a 1:1 — misattribution —
    // and showing less than the app is the permitted direction.
    if let g = rendered.roomId {
      if level == .full, let name = PreviewPolicy.groupName(g) {
        content.title = name
        if let shown = rendered.shown {
          // Who mentioned them, when the app's mirror can say:
          // the same source and trust class as the title one
          // line up — app-written, deleted on relock and duress, never a
          // byte of this payload. `push.from` is the address the decrypt
          // above succeeded against, so the ratchet vouches for it. A peer
          // the mirror cannot name keeps the bare constant: showing less.
          if rendered.mentioned, let who = PreviewPolicy.peerName(push.from) {
            content.body = "\(who) mentioned you"
          } else {
            content.body = shown
          }
        }
        // The continuation: the room's name still titles it, a
        // mention of the owner still wins the body — the count replaces only
        // an ordinary body — and the burst buzzes once, not N times.
        // `level == .full` is restated in the condition, redundantly, so the
        // full-only jail is a fact of this LINE that the contract test pins, not of
        // surrounding context.
        if level == .full, let n = coalesced, n > 1 {
          if !rendered.mentioned { content.body = Self.continuationBody(n) }
          content.sound = nil
        }
        // Prefixed so a room id minted to collide with a peer's id cannot
        // merge its banners into that peer's 1:1 thread. Not rendered text —
        // the group id itself never appears on screen.
        content.threadIdentifier = "g/\(g)"
        deliver(content, preview: preview, coordinates: coordinates)
        return
      }
      if level == .sender {
        content.title = Self.senderTitle(push.from)
        content.threadIdentifier = push.from
      }
      deliver(content, preview: preview, coordinates: coordinates)
      return
    }

    // Declared room traffic that earned no room above — a `grp.msg` the
    // strict guard refused, an admin envelope whose `g` would not shape —
    // must not take the 1:1 sender title below: the same misattribution, by
    // prefix this time. The generic banner shows less, the permitted
    // direction.
    if body.hasPrefix("{\"tcm\":\"grp.") {
      deliver()
      return
    }

    // Step 4, 1:1. `sender` shows who, never what.
    content.title = Self.senderTitle(push.from)
    if level == .full, let shown = rendered.shown {
      content.body = shown
    }
    // The continuation, at `.full` ONLY: `.sender` and every
    // degraded level keep today's exact rendering, pinned byte-for-byte in
    // nse.preview.contract.test.ts. A mention of the owner still wins the
    // body; the burst buzzes once, not N times.
    if level == .full, let n = coalesced, n > 1 {
      if !rendered.mentioned { content.body = Self.continuationBody(n) }
      content.sound = nil
    }
    content.threadIdentifier = push.from
    deliver(content, preview: preview, coordinates: coordinates)
  }

  private static func noticeCoordinates(body: String, rendered: Rendered,
                                        push: Payload) -> NoticeCoordinates? {
    if let room = rendered.roomId, isNoticeId(room) {
      if let roomMessageId = rendered.roomMessageId {
        guard isNoticeId(roomMessageId) else { return nil }
        return NoticeCoordinates(conversationId: room, messageId: "\(push.from).\(roomMessageId)")
      }
      return NoticeCoordinates(conversationId: room, messageId: push.msgId)
    }
    // A device leg needs the app's anchor mapping. Leave opaque or
    // unrecognized wrappers to the app's authenticated link as well.
    guard !body.hasPrefix("{\"tcm\":") else { return nil }
    return NoticeCoordinates(conversationId: push.from, messageId: push.msgId)
  }

  private static func isNoticeId(_ id: String) -> Bool {
    id.utf8.count == 26 && id.utf8.allSatisfy { "0123456789ABCDEFGHJKMNPQRSTVWXYZ".utf8.contains($0) }
  }

  /**
   * The banner's WHO: the app's mirror name for the sender — the same
   * source, trust class and lifecycle as the mention body above and the
   * room title (app-written under `personName`'s precedence, deleted on
   * relock and duress, never a payload byte) — else the app's shortId
   * convention (person.ts): the TAIL of the id the decrypt succeeded
   * against, never the full ULID.
   *
   * The fragment fallback is deliberate where the mirror fails closed: an
   * account id is not sender-chosen display text — it is the authenticated
   * address this banner is already threaded by — and every app surface
   * degrades to exactly this fragment for a peer who shared no name
   * (person.ts's opening rule). A generic title instead would leave a
   * `.full` body unattributed and make two unnamed senders' banners
   * indistinguishable.
   */
  static func senderTitle(_ from: String) -> String {
    if let name = PreviewPolicy.peerName(from) { return name }
    return from.count <= 8 ? from : "…" + String(from.suffix(8))
  }

  /**
   * The coalesced banner's WHAT: a fixed constant composed with the
   * count and nothing else. The signature takes an Int so a payload byte
   * cannot even be OFFERED — the one-directional rule, enforced by the type.
   * The number is arithmetic on extension launches (CollapseCounter), never a
   * byte of any payload; the contract test pins this line literally.
   */
  static func continuationBody(_ n: Int) -> String { "\(n) new messages" }

  /**
   * Decrypt under the store lock and write the plaintext down before returning.
   *
   * Returns nil on any failure, and nil means "show the generic body". That is
   * the honest answer for every case here: a store that will not open, a
   * ciphertext this device cannot decrypt (a message for a session that has
   * moved on, or one the app already took), or a spool write that failed.
   *
   * The spool write is INSIDE the lock and before the return, so the window in
   * which a message key has been consumed but the plaintext is not on disk is
   * as small as it can be made.
   */
  private func decryptAndSpool(_ push: Payload, selfId: String) -> String? {
    guard let root = SharedContainer.protocolStoreRoot(),
          let lockFile = SharedContainer.storeLockFile(),
          let ciphertext = Data(base64Encoded: push.payload)
    else { return nil }

    return try? StoreLock.shared.withLock(at: lockFile) { () -> String? in
      let stores = try TacendumFileStores(root: root)
      guard stores.hasIdentity else { return nil }

      let sender = try ProtocolAddress(name: push.from, deviceId: 1)
      let localAddress = try ProtocolAddress(name: selfId, deviceId: 1)
      let context = TacendumStoreContext()
      let plaintext: Data
      switch push.msgType {
      case "prekey":
        plaintext = try signalDecryptPreKey(
          message: try PreKeySignalMessage(bytes: ciphertext),
          from: sender,
          localAddress: localAddress,
          sessionStore: stores,
          identityStore: stores,
          preKeyStore: stores,
          signedPreKeyStore: stores,
          kyberPreKeyStore: stores,
          context: context
        )
      default:
        plaintext = try signalDecrypt(
          message: try SignalMessage(bytes: ciphertext),
          from: sender,
          to: localAddress,
          sessionStore: stores,
          identityStore: stores,
          context: context
        )
      }

      let body = String(decoding: plaintext, as: UTF8.self)
      // BEFORE returning, and before anything is rendered. See the class note.
      try InboxSpool.write(
        InboxSpool.Entry(msgId: push.msgId, from: push.from, ts: push.ts, body: body)
      )
      return body
    } ?? nil
  }

  /**
   * What one decrypted body may put on the lock screen.
   *
   * `shown` is text that may appear at level `.full` — a plain 1:1 text, or a
   * FIXED constant — and nil means "the generic body". `roomId` is the `g` of
   * a well-shaped `grp.msg`, so the render step can title the banner from the
   * app's name mirror. `silent` marks transport — a carrier, `call.`, `x.` —
   * which must not become a banner at all: "silent" renders as the server's
   * fallback content untouched, with no attribution and no thread — kept
   * distinct from the blocked branch's empty-content drop on purpose (see
   * the render step).
   */
  struct Rendered {
    let roomId: String?
    let roomMessageId: String?
    let shown: String?
    let silent: Bool
    /// The decrypted body mentions THIS device's owner — a `mention` whose
    /// `who` contains the published self id. The one
    /// content-derived bit `.full` may spend words on; `.sender` deliberately
    /// ignores it, because "you were mentioned" is a fact about WHAT was
    /// written and `.sender` promises who, never what.
    let mentioned: Bool

    init(roomId: String?, shown: String?, silent: Bool, mentioned: Bool = false,
         roomMessageId: String? = nil) {
      self.roomId = roomId
      self.roomMessageId = roomMessageId
      self.shown = shown
      self.silent = silent
      self.mentioned = mentioned
    }
  }

  /**
   * Classify a decrypted body, mirroring the app's `envelope.ts` in the one
   * direction that is safe to mirror: THE EXTENSION MAY ONLY EVER SHOW LESS.
   *
   * **This exists because the decrypted body is NOT always a message.** Most
   * of what travels through the ratchet is a structured envelope — a vault
   * entry, an image, a reply, an edit — and the first version of this file
   * assigned the raw string straight to `content.body`. For a vault envelope
   * that puts the secret's title AND the secret itself on the lock screen as
   * raw JSON; for an image it puts the attachment id and its AES key there.
   * `envelope.ts` states plainly that vault contents must never appear outside
   * the thread, and this was the one place that broke it.
   *
   * The rule is deliberately crude and one-directional: anything that
   * announces itself as structure shows a fixed constant or nothing. A plain
   * text is shown. The app renders structured bodies properly through
   * `previewFor`, which is TypeScript and several hundred lines of envelope
   * handling — reimplementing it here would be a second parser to keep in
   * sync, and every disagreement between them would resolve as "too much on
   * the lock screen". The jest contract suite
   * (app/__tests__/nse.preview.contract.test.ts) pins `previewFor` to every
   * constant and classification this switch relies on, so an app-side change
   * that would strand this file is at least named in a failing test; the
   * Swift half runs on the host (tests/main.swift), which compiles this file
   * and replays the same transcript and the shared reserved-carrier vectors
   * through this switch.
   *
   * The cost is that a reply — whose body IS an envelope carrying its text —
   * shows only the sender until this grows a real parser. That is the correct
   * direction to be wrong in.
   *
   * Rooms: a `grp.msg` is unwrapped by the EXACT
   * JSON discriminator — never a substring, so a text that merely quotes the
   * format stays a text — and classified as whatever it wraps, one level
   * deep. A carrier stays a carrier inside a room: a reaction sent into a
   * room raises no banner, exactly as it raises none 1:1.
   */
  /// `selfId` is the id this device decrypts as (`PreviewPolicy.selfUserId`),
  /// taken as a parameter so the switch stays a pure function of its inputs.
  /// It decides exactly one thing: whether a `mention`'s `who` names the
  /// owner. Nil — never the case on the live path, which needed the id to
  /// decrypt at all — reads as "not mentioned", the direction that shows less.
  static func classify(_ body: String, depth: Int = 0, selfId: String? = nil) -> Rendered {
    // `ENVELOPE_SENTINEL` in app/src/envelope.ts. Anything not starting with
    // it is ordinary text, by design.
    guard body.hasPrefix("{\"tcm\":") else {
      return Rendered(roomId: nil, shown: body, silent: false)
    }
    // Transport namespaces are routed BEFORE parsing, exactly as
    // `isCarrierEnvelope` routes them: `call.` signalling stays silent on its
    // prefix even in a shape this build has never seen — truncated,
    // oversized, or minted by a future version.
    if body.hasPrefix("{\"tcm\":\"call.") {
      return Rendered(roomId: nil, shown: nil, silent: true)
    }
    // A control signal in the reserved `x.` namespace, however it is written:
    // spaced after the colon, cut off inside its kind, its kind escaped, or
    // wrapped in a room message or a device leg. The app drops every such
    // body before it stores, previews or shares it, so no `x.` body names
    // anything on the lock screen, with no exception for any kind.
    if Self.isReservedCarrier(body) {
      return Rendered(roomId: nil, shown: nil, silent: true)
    }
    // The exact JSON discriminator, never a lexical prefix: a prefix test
    // would label malformed or crafted text as a real attachment. And only
    // FIXED constants are shown: never the filename, never coordinates,
    // never any sender-controlled byte.
    guard let data = body.data(using: .utf8),
          let object = try? JSONSerialization.jsonObject(with: data),
          let map = object as? [String: Any],
          let kind = map["tcm"] as? String
    else { return Rendered(roomId: nil, shown: nil, silent: false) }
    switch kind {
    // The carrier set, kept in step with `isCarrierEnvelope`: transport
    // that rewrites existing rows and must never raise a banner. Honest
    // traffic never even lands here — carriers ride `notify: false` and the
    // server queues them without a push — so this is defence against a
    // client that sets the bit anyway.
    case "react", "profile", "edit", "del", "read":
      return Rendered(roomId: nil, shown: nil, silent: true)
    case "image": return Rendered(roomId: nil, shown: "Photo", silent: false)
    case "file": return Rendered(roomId: nil, shown: "Document", silent: false)
    case "loc": return Rendered(roomId: nil, shown: "Location", silent: false)
    case "msg":
      // The agent's bare words in the attested-agent wrapper (`AgentTextEnvelope`,
      // packages/shared/src/ai-origin.ts): CONVERSATION, shown at `.full`
      // exactly as an unwrapped text is — the owner who attested `--marker`
      // must not lose the lock-screen words the un-attested posture shows.
      // The guard approximates the schema's strict
      // half on the mention arm's exact terms: `text` a non-empty
      // non-envelope string within MAX_AGENT_TEXT (20 000, the mirror of
      // MAX_GROUP_BODY) — an envelope the app's parser refuses reads in the
      // thread and the chat list as the retired-feature line ("This message
      // came from a feature Tacendum no longer has."), never as its words,
      // so a banner that showed them would say MORE than the app. Depth 0
      // only: in a room the fixed-constants rule holds, so a `msg` inside a
      // `grp.msg` previews as the generic body exactly as bare words in a
      // room do — the `constant` line below never sees a `shown` from this
      // arm.
      guard depth == 0,
            let text = map["text"] as? String, !text.isEmpty,
            !text.hasPrefix("{\"tcm\":"),
            text.count <= 20_000
      else { return Rendered(roomId: nil, shown: nil, silent: false) }
      return Rendered(roomId: nil, shown: text, silent: false)
    case "mention":
      // A mention IS conversation: its `text` and its
      // `who` are sender-controlled bytes and ids, so neither may reach a
      // banner. The one fact worth a constant is the reason the kind exists:
      // this device's owner is in `who`. The guard approximates the strict
      // half of the app's `MentionEnvelope` exactly as the `grp.msg` guard
      // below approximates its schema — `who` is 1–12 26-character ids
      // (GROUP_MAX_MEMBERS, packages/shared/src/group-fold.ts), `text` is a
      // non-empty non-envelope string — because an envelope the app's parser
      // refuses renders "Unsupported message" in the thread, and a lock
      // screen that said "Mentioned you" about it would say more than the
      // app. Same residual as below, stated plainly: ULID character classes
      // are not re-run, so a crafted envelope can pass here and fail there —
      // it then shows this fixed constant, never a sender byte.
      guard let who = map["who"] as? [String],
            (1...12).contains(who.count),
            who.allSatisfy({ $0.count == 26 }),
            let text = map["text"] as? String, !text.isEmpty,
            !text.hasPrefix("{\"tcm\":")
      else { return Rendered(roomId: nil, shown: nil, silent: false) }
      guard let selfId, who.contains(selfId) else {
        // A real mention of somebody else: conversation, previewed as the
        // generic body — the same "less than the app" a reply gets.
        return Rendered(roomId: nil, shown: nil, silent: false)
      }
      return Rendered(roomId: nil, shown: "Mentioned you", silent: false, mentioned: true)
    case "grp.msg":
      // One level only, exactly the schema's refusal: an inner
      // `grp.*` cannot be parsed by the app at all, so nothing is attributed
      // to it — not even the room. The depth guard is the same rule stated
      // twice, so removing either check alone cannot open unbounded
      // recursion.
      //
      // The other bounds are the wire schema's strict half, approximated:
      // `g` and `m` are 26-character ULIDs, `b` is 1–20 000 characters
      // (MAX_GROUP_BODY), `sq` when present is a nonnegative integer — each
      // of these refuses the WHOLE envelope at the app's parser, so an
      // envelope failing one must not earn a room title here that the
      // thread will render as "Unsupported message". Not a validator: zod's
      // character classes are not re-run, so a crafted envelope can still
      // pass here and fail there — it then shows a fixed constant or the
      // generic body, never a sender byte. `rd` is deliberately NOT checked,
      // in either direction, because the app's parser never refuses over it
      // (the clamp rule: the digest is worth losing, the message is not).
      guard depth == 0,
            let g = map["g"] as? String, g.count == 26,
            let b = map["b"] as? String, !b.isEmpty,
            !b.hasPrefix("{\"tcm\":\"grp."),
            let m = map["m"] as? String, m.count == 26,
            b.count <= 20_000,
            Self.plausibleSq(map["sq"])
      else { return Rendered(roomId: nil, shown: nil, silent: false) }
      let inner = classify(b, depth: 1, selfId: selfId)
      if inner.silent {
        // A reaction, edit or read receipt inside a room: no banner, no
        // room, no sender — as close to "nothing happened" as the platform
        // allows, and the same answer the app gives.
        return Rendered(roomId: nil, shown: nil, silent: true)
      }
      // FIXED CONSTANTS ONLY IN A ROOM — never the wrapped text
      // ("never the body"). The app runs the full schema over this envelope
      // (`rd`'s alphabet, `m`'s, `sq`) and renders "Unsupported message" for
      // whatever fails it; this file cannot re-run that schema, so any
      // sender-written byte it showed could be a byte the app will refuse to
      // show, and the lock screen would then say MORE than the thread. A
      // constant cannot disagree in that direction. The cost is that a plain
      // text in a room previews as the generic body where the app's chat
      // list shows its words — more conservative than the app, deliberately.
      let constant = b.hasPrefix("{\"tcm\":") ? inner.shown : nil
      // `mentioned` survives the unwrap: a mention in a room is the shape
      // the feature exists for, and it is still only a bit — the words and
      // the ids stayed behind in the inner classification.
      return Rendered(roomId: g, shown: constant, silent: false, mentioned: inner.mentioned,
                      roomMessageId: m)
    // Room ADMINISTRATION is room traffic: an invitation or a
    // membership change titled with the WRITER would dress itself as a 1:1
    // from them — a banner the person taps into an empty thread. The app
    // previews each as a fixed constant ("New room", "Members changed", …);
    // this side shows the generic body under the room's own title, which is
    // less. An envelope whose `g` cannot even be shaped is room traffic
    // without a room — the render step's prefix guard keeps the 1:1 sender
    // title off it.
    case "grp.new", "grp.roster", "grp.del", "grp.set":
      guard let g = map["g"] as? String, g.count == 26
      else { return Rendered(roomId: nil, shown: nil, silent: false) }
      return Rendered(roomId: g, shown: nil, silent: false)
    default: return Rendered(roomId: nil, shown: nil, silent: false)
    }
  }

  // MARK: - The reserved-carrier rule

  /// How many wrappers a body may sit inside: `RESERVED_CARRIER_MAX_WRAPPERS`
  /// in app/src/envelope.ts. No build nests a wrapper inside another, so a
  /// wrapper found deeper than this is not conversation and counts as a
  /// carrier.
  static let reservedCarrierMaxWrappers = 1

  /// The sentinel, the namespace and the two wrapper kinds, as UTF-16 code
  /// units: the units the app's own comparisons read.
  private static let sentinelUnits = Array("{\"tcm\":".utf16)
  private static let reservedNamespaceUnits = Array("x.".utf16)
  private static let bodyWrapperKinds = [Array("grp.msg".utf16), Array("dev.msg".utf16)]

  /**
   * THE RESERVED-CARRIER RULE: whether a decrypted body is a control signal in
   * the reserved `x.` namespace, or wraps one. This is the extension's reading
   * of `isReservedCarrierBody` in app/src/envelope.ts, which the app applies
   * before it stores, previews or shares a body, and a body the app drops
   * there must never be previewed or attributed here. Both readings are held
   * to one set of bodies, app/__tests__/fixtures/reserved-carrier-vectors.json,
   * which the app's tests and this extension's host check (tests/main.swift)
   * each run.
   *
   *  - The kind is read by `readDeclaredKind`: the exact, case-sensitive
   *    sentinel `{"tcm":`, JSON whitespace allowed after its colon (builds up
   *    to 34 parsed such a body), and the kind need not arrive whole: a body
   *    cut off inside `"x.appr` still declares the namespace.
   *  - Through wrappers: a room message or device leg whose `b` is a reserved
   *    carrier is one, and so is a wrapper found deeper than
   *    `reservedCarrierMaxWrappers`. A wrapper whose JSON does not parse
   *    cannot be looked into, and is decided by its own kind.
   *
   * Read as UTF-16 code units, the units JavaScript strings are made of, and
   * never as Swift Characters: a Character is a grapheme cluster, so `\r\n` is
   * one Character and a combining mark joins the character before it, and
   * either would make a prefix test answer differently from the app's.
   */
  static func isReservedCarrier(_ body: String) -> Bool {
    // Most bodies are words, and those are answered without a copy.
    guard body.utf16.starts(with: sentinelUnits) else { return false }
    return reservedThroughWrappers(Array(body.utf16), wrappers: 0)
  }

  private static func reservedThroughWrappers(_ body: [UInt16], wrappers: Int) -> Bool {
    guard let declared = readDeclaredKind(body) else { return false }
    if declared.kind.starts(with: reservedNamespaceUnits) { return true }
    guard bodyWrapperKinds.contains(declared.kind), let inner = declared.b else { return false }
    if wrappers + 1 > reservedCarrierMaxWrappers { return true }
    return reservedThroughWrappers(inner, wrappers: wrappers + 1)
  }

  /// What `readDeclaredKind` found: the kind, and the body a wrapper carries.
  struct DeclaredKind {
    let kind: [UInt16]
    /// The parsed object's `b`, when the whole body parsed and `b` is a string.
    let b: [UInt16]?
  }

  /**
   * The kind a structured body declares, read as `readDeclaredKind` in
   * app/src/envelope.ts reads it.
   *
   *  - When the whole body is one JSON object, the kind is its `tcm` exactly
   *    as JavaScript's `JSON.parse` reads it: escapes decoded, and the last of
   *    two equal keys winning. A `tcm` that is not a string declares no kind.
   *  - Otherwise the kind is whatever arrived of it: the units after its
   *    opening quote up to the closing quote, a backslash, or the end.
   *
   * Nil when the body does not start with the sentinel, any JSON whitespace
   * and a quote. Deliberately not `JSONSerialization`, which refuses JSON
   * that `JSON.parse` accepts (a lone surrogate escape, a number beyond a
   * Double's range) and keeps the first of two equal keys: it would read some
   * bodies differently from the app.
   */
  static func readDeclaredKind(_ body: [UInt16]) -> DeclaredKind? {
    guard body.starts(with: sentinelUnits) else { return nil }
    if let members = JSONCodeUnits.objectMembers(body, named: ["tcm", "b"]) {
      guard case .string(let kind)? = members.value(of: "tcm") else { return nil }
      if case .string(let inner)? = members.value(of: "b") {
        return DeclaredKind(kind: kind, b: inner)
      }
      return DeclaredKind(kind: kind, b: nil)
    }
    var at = sentinelUnits.count
    while at < body.count, JSONCodeUnits.isWhitespace(body[at]) { at += 1 }
    guard at < body.count, body[at] == 0x22 else { return nil }
    at += 1
    var end = at
    while end < body.count, body[end] != 0x22, body[end] != 0x5C { end += 1 }
    return DeclaredKind(kind: Array(body[at..<end]), b: nil)
  }

  /// `sq` as the schema takes it: absent, or a nonnegative integer. A JSON
  /// boolean arrives as an NSNumber too, and zod refuses it, so it is told
  /// apart explicitly.
  private static func plausibleSq(_ value: Any?) -> Bool {
    guard let value else { return true }
    guard !(value is Bool), let number = value as? NSNumber else { return false }
    let sq = number.doubleValue
    return sq >= 0 && sq.rounded() == sq
  }

  private func keepFallback(_ content: UNNotificationContent) {
    deliveryLock.lock()
    fallback = content
    deliveryLock.unlock()
  }

  /// Claim the handler once. Timeout never sees the copy being rendered.
  private func deliver(_ content: UNMutableNotificationContent? = nil, preview: PreviewGrant? = nil,
                       coordinates: NoticeCoordinates? = nil) {
    deliveryLock.lock()
    guard let handler = contentHandler, let fallback else {
      deliveryLock.unlock()
      return
    }
    contentHandler = nil
    var selected = fallback
    let index = NoticeDeliveryFence.read()
    let wire = fallback.userInfo["t"] as? [String: Any]
    if let senderId = wire?["from"] as? String,
       let wireMessageId = wire?["msgId"] as? String,
       NoticeDeliveryFence.hides(index, startedAt: noticeStartedAt,
                                 senderId: senderId, wireMessageId: wireMessageId,
                                 conversationId: coordinates?.conversationId, messageId: coordinates?.messageId) {
      let empty = UNMutableNotificationContent()
      empty.userInfo = fallback.userInfo
      selected = empty
    } else if let index, noticeStartedAt > (index.privateSweptAt ?? 0), let content, let preview {
      var info = content.userInfo
      info["tacendum-notice-private"] = content.title != fallback.title || content.body != fallback.body
      if let coordinates {
        info["tacendum-notice-conversation"] = coordinates.conversationId
        info["tacendum-notice-message"] = coordinates.messageId
      }
      content.userInfo = info
      if PreviewPolicy.armedAndWritable(),
         PreviewPolicy.selfUserId() == preview.selfId,
         PreviewPolicy.level() == preview.level,
         PreviewPolicy.liveLease() == preview.lease {
        selected = content
      }
    }
    deliveryLock.unlock()
    handler(selected)
  }

  override func serviceExtensionTimeWillExpire() {
    deliver()
  }
}

/// App-written coordinates and removal fences, with no preview content.
private struct NoticeDeliveryFence: Decodable {
  struct Entry: Decodable {
    let senderId: String?
    let wireMessageId: String?
    let conversationId: String
    let messageId: String?
    let removed: Bool
    let recordedAt: Double
  }

  var privateSweptAt: Double? = nil
  var entries: [Entry] = []

  static func read() -> NoticeDeliveryFence? {
    guard let root = SharedContainer.sharedStateRoot() else { return nil }
    do {
      let data = try Data(contentsOf: root.appendingPathComponent("message-notice-index"))
      return try JSONDecoder().decode(NoticeDeliveryFence.self, from: data)
    } catch CocoaError.fileReadNoSuchFile {
      return NoticeDeliveryFence()
    } catch {
      return nil
    }
  }

  static func hides(_ index: NoticeDeliveryFence?, startedAt: Double,
                    senderId: String, wireMessageId: String,
                    conversationId: String?, messageId: String?) -> Bool {
    if let root = SharedContainer.root(),
       let raw = try? String(contentsOf: root.appendingPathComponent("message-notice-sweep"),
                            encoding: .utf8),
       let sweptAt = Double(raw), startedAt <= sweptAt { return true }
    guard let index else { return false }
    let oldest = Date().timeIntervalSince1970 - 7 * 24 * 3600
    let linked = index.entries.first {
      $0.recordedAt >= oldest && $0.senderId == senderId && $0.wireMessageId == wireMessageId
    }
    if linked?.removed == true { return true }
    let conversation: String
    let message: String
    if let linked, let linkedMessageId = linked.messageId {
      conversation = linked.conversationId
      message = linkedMessageId
    } else if let conversationId, let messageId {
      conversation = conversationId
      message = messageId
    } else {
      return false
    }
    return index.entries.contains { entry in
      entry.removed && entry.recordedAt >= oldest && entry.conversationId == conversation &&
        (entry.messageId == message || (entry.messageId == nil && startedAt <= entry.recordedAt))
    }
  }
}

/**
 * JSON text read the way JavaScript's `JSON.parse` reads it, over UTF-16 code
 * units, for the one question the reserved-carrier rule asks of a whole body:
 * the last value of a named key of the object the text holds.
 *
 * The same grammar (RFC 8259, nothing added and nothing missing), the last of
 * two equal keys winning, and escapes decoded to code units with a lone
 * surrogate kept as itself, as a JavaScript string keeps it. Nesting depth is
 * limited only by the text, never by the call stack: the text is a sender's,
 * and a recursive reader would let a deep enough body end this process.
 */
enum JSONCodeUnits {
  enum Member {
    case string([UInt16])
    /// A value of any other type: a key whose last value is not a string.
    case other
  }

  struct Members {
    fileprivate var values: [[UInt16]: Member] = [:]

    func value(of name: String) -> Member? { values[Array(name.utf16)] }
  }

  /// JSON's whitespace: space, tab, line feed and carriage return, and
  /// nothing else.
  static func isWhitespace(_ unit: UInt16) -> Bool {
    unit == 0x20 || unit == 0x09 || unit == 0x0A || unit == 0x0D
  }

  /// The last value of each named key of the object `text` holds, or nil when
  /// `text` is not exactly one JSON object.
  static func objectMembers(_ text: [UInt16], named names: Set<String>) -> Members? {
    let wanted = Set(names.map { Array($0.utf16) })
    var reader = Reader(units: text)
    reader.skipWhitespace()
    guard reader.take(0x7B) else { return nil }
    var members = Members()
    reader.skipWhitespace()
    if !reader.take(0x7D) {
      while true {
        reader.skipWhitespace()
        guard let key = reader.string(keep: true) else { return nil }
        reader.skipWhitespace()
        guard reader.take(0x3A) else { return nil }
        reader.skipWhitespace()
        if wanted.contains(key) {
          if reader.peek == 0x22 {
            guard let value = reader.string(keep: true) else { return nil }
            members.values[key] = .string(value)
          } else {
            guard reader.skipValue() else { return nil }
            members.values[key] = .other
          }
        } else {
          guard reader.skipValue() else { return nil }
        }
        reader.skipWhitespace()
        if reader.take(0x2C) { continue }
        guard reader.take(0x7D) else { return nil }
        break
      }
    }
    reader.skipWhitespace()
    return reader.atEnd ? members : nil
  }

  struct Reader {
    let units: [UInt16]
    var at = 0

    init(units: [UInt16]) { self.units = units }

    var atEnd: Bool { at >= units.count }
    var peek: UInt16? { at < units.count ? units[at] : nil }

    mutating func take(_ unit: UInt16) -> Bool {
      guard peek == unit else { return false }
      at += 1
      return true
    }

    mutating func skipWhitespace() {
      while let unit = peek, JSONCodeUnits.isWhitespace(unit) { at += 1 }
    }

    /// The string at the cursor, its escapes decoded when `keep` is set (an
    /// empty array otherwise); nil when the text there is not a string.
    mutating func string(keep: Bool) -> [UInt16]? {
      guard take(0x22) else { return nil }
      var out: [UInt16] = []
      while let unit = peek {
        at += 1
        switch unit {
        case 0x22:
          return out
        case 0x5C:
          guard let escape = peek else { return nil }
          at += 1
          let decoded: UInt16
          switch escape {
          case 0x22, 0x5C, 0x2F: decoded = escape
          case 0x62: decoded = 0x08
          case 0x66: decoded = 0x0C
          case 0x6E: decoded = 0x0A
          case 0x72: decoded = 0x0D
          case 0x74: decoded = 0x09
          case 0x75:
            var value: UInt16 = 0
            for _ in 0..<4 {
              guard let digit = peek.flatMap(Self.hexValue) else { return nil }
              value = value << 4 | digit
              at += 1
            }
            decoded = value
          default:
            return nil
          }
          if keep { out.append(decoded) }
        default:
          // A control character must arrive escaped.
          guard unit >= 0x20 else { return nil }
          if keep { out.append(unit) }
        }
      }
      return nil
    }

    static func hexValue(_ unit: UInt16) -> UInt16? {
      switch unit {
      case 0x30...0x39: return unit - 0x30
      case 0x41...0x46: return unit - 0x41 + 10
      case 0x61...0x66: return unit - 0x61 + 10
      default: return nil
      }
    }

    mutating func digits() -> Bool {
      guard let unit = peek, (0x30...0x39).contains(unit) else { return false }
      while let unit = peek, (0x30...0x39).contains(unit) { at += 1 }
      return true
    }

    /// A number in JSON's grammar; its value is never needed, so any magnitude
    /// is accepted, as `JSON.parse` accepts it.
    mutating func number() -> Bool {
      _ = take(0x2D)
      if take(0x30) {
        // A leading zero stands alone.
      } else if let unit = peek, (0x31...0x39).contains(unit) {
        _ = digits()
      } else {
        return false
      }
      if take(0x2E) {
        guard digits() else { return false }
      }
      if take(0x65) || take(0x45) {
        if !take(0x2B) { _ = take(0x2D) }
        guard digits() else { return false }
      }
      return true
    }

    mutating func word(_ text: String) -> Bool {
      for unit in text.utf16 {
        guard take(unit) else { return false }
      }
      return true
    }

    /// One whole JSON value at the cursor, at any depth, read without
    /// recursion: the open containers are a stack of flags.
    mutating func skipValue() -> Bool {
      var open: [Bool] = []  // true for an object, false for an array
      while true {
        skipWhitespace()
        guard let unit = peek else { return false }
        var complete = true
        switch unit {
        case 0x7B:
          at += 1
          skipWhitespace()
          if !take(0x7D) {
            guard string(keep: false) != nil else { return false }
            skipWhitespace()
            guard take(0x3A) else { return false }
            open.append(true)
            complete = false
          }
        case 0x5B:
          at += 1
          skipWhitespace()
          if !take(0x5D) {
            open.append(false)
            complete = false
          }
        case 0x22:
          guard string(keep: false) != nil else { return false }
        case 0x74:
          guard word("true") else { return false }
        case 0x66:
          guard word("false") else { return false }
        case 0x6E:
          guard word("null") else { return false }
        case 0x2D, 0x30...0x39:
          guard number() else { return false }
        default:
          return false
        }
        // A value just ended: close every container it completes, and stop
        // at the next one that holds another value.
        while complete {
          guard let isObject = open.last else { return true }
          skipWhitespace()
          if take(0x2C) {
            if isObject {
              skipWhitespace()
              guard string(keep: false) != nil else { return false }
              skipWhitespace()
              guard take(0x3A) else { return false }
            }
            complete = false
          } else if take(isObject ? 0x7D : 0x5D) {
            open.removeLast()
          } else {
            return false
          }
        }
      }
    }
  }
}
