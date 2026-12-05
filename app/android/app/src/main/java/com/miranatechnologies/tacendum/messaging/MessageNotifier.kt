package com.miranatechnologies.tacendum.messaging

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.service.notification.StatusBarNotification
import com.miranatechnologies.tacendum.call.MissedCallNotification

/**
 * The handler that plays the notification-service extension's role, in-process
 * — the Android twin of the iOS notification service extension.
 *
 * app/ios/TacendumNSE/NotificationService.swift is the oracle for every rule
 * below. What is IDENTICAL is the permission model and the order the gates are
 * consulted in:
 *
 *   1. THE BLOCK, before anything happens on a blocked sender's behalf — no
 *      badge, no banner. A blocked sender can still put bytes on the wire, so
 *      their message still arrives; the block mirror is what keeps it off the
 *      screen. (The app also drops it from the conversation. Two layers,
 *      because this one reads a FILE, which a relock leaves standing, and the
 *      other reads a database, which a relock closes.)
 *   2. THE BADGE, before any preview gate, because it is not a preview: a
 *      locked phone still counts its mail, it just does not display any of it.
 *   3. THE LEASE and THE LEVEL — armed AND provably revocable, a published
 *      self-id, and a level that is not `none`. Anything else shows the
 *      generic body.
 *   4. THE RENDER, from mirrors only.
 *
 * What is DIFFERENT, and why: iOS decides before decrypting, because deciding
 * after would consume a ratchet key the app still needs. Android delivers over
 * the socket into the app that owns the ratchet, so the plaintext exists
 * before this is called and the decision is only about what may be SHOWN. The
 * app therefore hands in a preview line it has already computed with
 * `previewFor` — the same function that writes `chats.lastMessageText`, whose
 * own comments record that it is "what a notification would show" and that it
 * must never carry a vault title, a filename, or coordinates. This side never
 * parses an envelope and never sees a raw payload byte.
 *
 * NOTHING HERE LOGS — no `Log`, no `println`, at any level. Every value that
 * crosses this file is a name, an id, or a message preview, and an audit
 * script scans this tree to keep it that way.
 */
internal object MessageNotifier {

  /** What was actually shown. Returned to JS for the device gate and the dev
   * hook; it names a RULE, never a value. */
  const val VERDICT_BLOCKED = "blocked"
  const val VERDICT_GENERIC = "generic"
  const val VERDICT_SENDER = "sender"
  const val VERDICT_FULL = "full"

  /** The intent extra a tapped banner carries; the module turns it into the
   * `pending-nav` line (PendingNav). */
  const val EXTRA_THREAD = "com.miranatechnologies.tacendum.messaging.THREAD"

  /** The body every degraded path shows. The server's generic push says
   * exactly this on iOS; here the app composes it, so it is written down
   * once. */
  private const val GENERIC_BODY = "New message"

  private const val MESSAGE_SLOT_ID = 0x4A00
  private const val LEGACY_LAST_ID = MESSAGE_SLOT_ID + 0xFFFF
  private const val TAG_PREFIX = "message:"
  private const val EXTRA_WAKE = "tacendum.message.wake"
  private const val EXTRA_PRIVATE = "tacendum.message.private"
  private const val EXTRA_CONVERSATION = "tacendum.message.conversation"
  private const val EXTRA_MESSAGE = "tacendum.message.id"
  private const val VERDICT_SKIPPED = "skipped"

  private val lock = Any()
  @Volatile private var sweepGeneration = 0L
  @Volatile private var wakesPaused = false

  fun generation(): Long = sweepGeneration

  fun admitsWakes(): Boolean = !wakesPaused

  fun resumeWakes(context: Context) = synchronized(lock) {
    MessagingChannels.ensure(context)
    wakesPaused = false
  }

  internal fun messageTag(from: String, msgId: String): String =
      "${TAG_PREFIX}${from.length}:$from${msgId.length}:$msgId"

  fun show(
      context: Context,
      from: String,
      msgId: String,
      roomId: String,
      preview: String,
      structured: Boolean,
      conversationId: String = "",
      messageId: String = "",
      wake: Boolean = false,
      replaceOnly: Boolean = false,
      generation: Long = sweepGeneration,
  ): String = synchronized(lock) {
    if (generation != sweepGeneration || wakesPaused) return@synchronized VERDICT_SKIPPED
    if (from.isEmpty() || msgId.isEmpty()) return@synchronized VERDICT_SKIPPED
    val manager = context.getSystemService(NotificationManager::class.java)
        ?: return@synchronized VERDICT_SKIPPED
    val tag = messageTag(from, msgId)
    val active = active(manager) ?: return@synchronized VERDICT_SKIPPED
    val posted = active.firstOrNull { isMessage(it) && it.tag == tag && it.id == MESSAGE_SLOT_ID }
    if (replaceOnly && (posted == null || !isWake(posted))) return@synchronized VERDICT_SKIPPED
    if (wake && posted != null) return@synchronized VERDICT_SKIPPED
    if (PreviewPolicy.blocked(context).contains(from)) return@synchronized VERDICT_BLOCKED

    MessagingChannels.ensure(context)
    val badge =
        if (posted != null) posted.notification.number
        else BadgeCounter.incrementedBadge(context)
    val permission = PreviewPolicy.capture(context)
    val level = permission?.level
    var title = appLabel(context)
    var body = GENERIC_BODY
    var verdict = VERDICT_GENERIC
    var thread = ""

    if (level != null && !wake) {
      if (roomId.isEmpty()) {
        title = PreviewPolicy.senderTitle(context, from)
        thread = from
        verdict = VERDICT_SENDER
        if (level == PreviewPolicy.Level.FULL && preview.isNotEmpty()) {
          body = preview
          verdict = VERDICT_FULL
        }
      } else if (level == PreviewPolicy.Level.FULL) {
        val roomName = PreviewPolicy.groupName(context, roomId)
        if (roomName != null) {
          title = roomName
          thread = "g/$roomId"
          verdict = VERDICT_FULL
          if (structured && preview.isNotEmpty()) body = preview
        }
      } else {
        title = PreviewPolicy.senderTitle(context, from)
        thread = "g/$roomId"
        verdict = VERDICT_SENDER
      }
    } else if (level != null && wake) {
      // The wake can name a sender, but it does not know the conversation.
      title = PreviewPolicy.senderTitle(context, from)
      verdict = VERDICT_SENDER
    }

    fun build(title: String, body: String, thread: String, privateContent: Boolean): Notification {
      val builder =
          Notification.Builder(context, MessagingChannels.MESSAGES)
              .setSmallIcon(android.R.drawable.stat_notify_chat)
              .setContentTitle(title)
              .setContentText(body)
              .setCategory(Notification.CATEGORY_MESSAGE)
              .setAutoCancel(true)
              .setOnlyAlertOnce(posted != null)
              .setVisibility(Notification.VISIBILITY_PRIVATE)
              .setPublicVersion(genericPublicVersion(context))
              .setExtras(Bundle().apply {
                putBoolean(EXTRA_WAKE, wake)
                putBoolean(EXTRA_PRIVATE, privateContent)
                if (!wake && conversationId.isNotEmpty() && messageId.isNotEmpty()) {
                  putString(EXTRA_CONVERSATION, conversationId)
                  putString(EXTRA_MESSAGE, messageId)
                }
              })
      tapIntent(context, thread)?.let { builder.setContentIntent(it) }
      if (badge != null) builder.setNumber(badge)
      if (thread.isNotEmpty()) builder.setGroup(thread)
      return builder.build()
    }

    val generic = build(appLabel(context), GENERIC_BODY, "", false)
    val rendered = if (verdict == VERDICT_GENERIC) generic else build(title, body, thread, true)
    try {
      if (permission != null && verdict != VERDICT_GENERIC &&
          PreviewPolicy.isCurrent(context, permission)) {
        manager.notify(tag, MESSAGE_SLOT_ID, rendered)
      } else {
        manager.notify(tag, MESSAGE_SLOT_ID, generic)
        verdict = VERDICT_GENERIC
      }
    } catch (denied: RuntimeException) {
      // A refused notification does not affect the stored message.
      verdict = VERDICT_GENERIC
    }
    verdict
  }

  private fun active(manager: NotificationManager): Array<StatusBarNotification>? =
      try {
        manager.activeNotifications
      } catch (unavailable: RuntimeException) {
        null
      }

  private fun isMessage(posted: StatusBarNotification): Boolean =
      posted.notification.channelId == MessagingChannels.MESSAGES &&
          if (posted.tag == null) posted.id in MESSAGE_SLOT_ID..LEGACY_LAST_ID
          else posted.id == MESSAGE_SLOT_ID && posted.tag?.startsWith(TAG_PREFIX) == true

  private fun isWake(posted: StatusBarNotification): Boolean =
      posted.notification.extras.getBoolean(EXTRA_WAKE)

  private fun isPrivate(context: Context, posted: StatusBarNotification): Boolean {
    val extras = posted.notification.extras
    if (extras.containsKey(EXTRA_PRIVATE)) return extras.getBoolean(EXTRA_PRIVATE)
    return extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() != appLabel(context) ||
        extras.getCharSequence(Notification.EXTRA_TEXT)?.toString() != GENERIC_BODY ||
        posted.notification.group != null
  }

  // Each removal returns whether it could do its whole job. A list of active
  // notices that cannot be read, or a cancel the system refused, is false, never
  // "nothing to remove": the caller reports it so the removal is asked for again.
  // A notice that is simply not there is a success.

  fun removeWake(context: Context, from: String, msgId: String): Boolean = synchronized(lock) {
    if (from.isEmpty() || msgId.isEmpty()) return@synchronized true
    val manager = context.getSystemService(NotificationManager::class.java) ?: return@synchronized false
    val tag = messageTag(from, msgId)
    val notices = active(manager) ?: return@synchronized false
    val posted = notices.firstOrNull {
      isMessage(it) && it.tag == tag && it.id == MESSAGE_SLOT_ID
    } ?: return@synchronized true
    if (isWake(posted)) manager.cancel(tag, posted.id)
    true
  }

  fun removeMessage(context: Context, conversationId: String, messageId: String): Boolean = synchronized(lock) {
    if (conversationId.isEmpty() || messageId.isEmpty()) return@synchronized true
    removeMatching(context) {
      val extras = it.notification.extras
      extras.getString(EXTRA_CONVERSATION) == conversationId &&
          extras.getString(EXTRA_MESSAGE) == messageId
    }
  }

  fun removeConversation(context: Context, conversationId: String): Boolean = synchronized(lock) {
    if (conversationId.isEmpty()) return@synchronized true
    val messages = removeMatching(context) { it.notification.extras.getString(EXTRA_CONVERSATION) == conversationId }
    val missed = MissedCallNotification.clear(context, conversationId)
    messages && missed
  }

  fun removePrivate(context: Context): Boolean = synchronized(lock) {
    sweepGeneration += 1
    PreviewPolicy.withdraw(context)
    val messages = removeMatching(context) { isPrivate(context, it) }
    val missed = MissedCallNotification.clear(context, "", privateOnly = true)
    messages && missed
  }

  fun removeAll(context: Context): Boolean = synchronized(lock) {
    sweepGeneration += 1
    wakesPaused = true
    PreviewPolicy.withdraw(context)
    val messages = removeMatching(context) { true }
    val missed = MissedCallNotification.clear(context, "")
    messages && missed
  }

  private fun removeMatching(context: Context, matches: (StatusBarNotification) -> Boolean): Boolean {
    val manager = context.getSystemService(NotificationManager::class.java) ?: return false
    val notices = active(manager) ?: return false
    var removed = true
    for (posted in notices) {
      // Legacy messages have an exact null tag. Still use the tag-and-id overload.
      if (isMessage(posted) && matches(posted)) {
        if (runCatching { manager.cancel(posted.tag, posted.id) }.isFailure) removed = false
      }
    }
    return removed
  }

  private fun appLabel(context: Context): String =
      context.applicationInfo.loadLabel(context.packageManager).toString()

  private fun genericPublicVersion(context: Context): Notification =
      Notification.Builder(context, MessagingChannels.MESSAGES)
          .setSmallIcon(android.R.drawable.stat_notify_chat)
          .setContentTitle(appLabel(context))
          .setContentText(GENERIC_BODY)
          .setVisibility(Notification.VISIBILITY_PUBLIC)
          .build()

  /**
   * The tap: the app's own launcher intent, carrying the thread key when there
   * is one.
   *
   * The launcher intent rather than a trampoline of our own, for two reasons.
   * A person tapping a message notification expects the app they would have
   * opened anyway; and Android 12 forbids a notification from bouncing through
   * a receiver or a service to reach an activity, so a trampoline would have to
   * be an activity — one more surface, for a navigation nicety.
   *
   * The extra is consumed by TacendumMessagingModule, which writes the
   * `pending-nav` line in the app's own process (PendingNav) — the same
   * one-line format AppDelegate.swift writes, read by app/src/pushnav.ts under
   * the same 10-minute TTL.
   */
  private fun tapIntent(context: Context, thread: String): PendingIntent? {
    val intent =
        context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    if (thread.isNotEmpty()) {
      // Identity only: the data keeps each thread's PendingIntent distinct on
      // this explicit, immutable intent, and the scheme is never registered.
      intent.data = Uri.Builder().scheme("tacendum-notice").appendPath(thread).build()
      intent.putExtra(EXTRA_THREAD, thread)
    }
    return PendingIntent.getActivity(
        context,
        0,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }
}
