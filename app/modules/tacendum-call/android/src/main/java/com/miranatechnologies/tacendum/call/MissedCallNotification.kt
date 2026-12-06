package com.miranatechnologies.tacendum.call

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/** Missed calls are separate from both the live ring and the ongoing service. */
object MissedCallNotification {

  private const val LEGACY_CHANNEL = "tacendum-call-missed"
  private const val CHANNEL = "tacendum-call-missed-private"
  private const val NOTIFICATION_ID = 4303
  private const val TAG_PREFIX = "missed-call:"
  private const val TITLE = "Missed call"
  private const val GENERIC_BODY = "Tap to see who called."
  private const val EXTRA_PEER = "tacendum.call.missed.peer"
  private const val EXTRA_PRIVATE = "tacendum.call.missed.private"

  private val lock = Any()
  @Volatile private var allGeneration = 0L
  @Volatile private var privateGeneration = 0L
  @Volatile private var capturePreview: ((Context) -> (() -> Boolean)?)? = null

  /** The application owns the shared policy; a standalone call module shows less. */
  fun initialize(context: Context, capture: (Context) -> (() -> Boolean)?) {
    capturePreview = capture
    synchronized(lock) {
      runCatching { ensureChannel(context) }
    }
  }

  /**
   * The permission a named notice needs, captured now: null when no name may
   * be shown, otherwise a recheck that stays true only while the same lease,
   * level and self id are in place. Shared with the ring's stored-name read.
   */
  internal fun namePermission(context: Context): (() -> Boolean)? =
      runCatching { capturePreview?.invoke(context) }.getOrNull()

  private fun ensureChannel(context: Context): Boolean {
    val manager = context.getSystemService(NotificationManager::class.java) ?: return false
    val old = manager.getNotificationChannel(LEGACY_CHANNEL)
    if (manager.getNotificationChannel(CHANNEL) == null) {
      val settings = replacementSettings(old?.let {
        ChannelSettings(
            it.importance, it.lockscreenVisibility, it.canShowBadge(), it.shouldVibrate(), it.shouldShowLights())
      })
      val channel = NotificationChannel(CHANNEL, "Missed calls", settings.importance)
      channel.description = "Tells you about calls you did not answer."
      channel.setShowBadge(settings.badge)
      channel.lockscreenVisibility = settings.lockscreenVisibility
      if (old != null) {
        // An app sets a channel's alerts only when it creates it, so these start as the old one's.
        channel.setSound(old.sound, old.audioAttributes)
        channel.enableVibration(settings.vibrate)
        channel.enableLights(settings.lights)
      }
      manager.createNotificationChannel(channel)
    }
    val replacement = manager.getNotificationChannel(CHANNEL) ?: return false
    if (old == null) return true
    if (old.importance == NotificationManager.IMPORTANCE_NONE &&
        replacement.importance != NotificationManager.IMPORTANCE_NONE) return false
    val notices = active(manager) ?: return true
    for (posted in notices) {
      if (posted.notification.channelId == LEGACY_CHANNEL && isMissed(posted)) {
        manager.cancel(posted.tag, posted.id)
      }
    }
    if (notices.none { it.notification.channelId == LEGACY_CHANNEL && !isMissed(it) }) {
      manager.deleteNotificationChannel(LEGACY_CHANNEL)
    }
    return true
  }

  /** What a person can set on a missed-call channel, as plain values. */
  internal data class ChannelSettings(
      val importance: Int,
      val lockscreenVisibility: Int,
      val badge: Boolean,
      val vibrate: Boolean,
      val lights: Boolean,
  )

  /**
   * How the replacement channel is created, given the channel it replaces. With
   * no old channel, the defaults. Otherwise the old one's settings as the person
   * left them: a channel switched off stays off, a quiet one stays quiet, and its
   * vibration, lights and dot carry over. On the lock screen it is private, or
   * hidden where the person hid the old one there.
   */
  internal fun replacementSettings(old: ChannelSettings?): ChannelSettings {
    if (old == null) {
      return ChannelSettings(
          NotificationManager.IMPORTANCE_DEFAULT, NotificationCompat.VISIBILITY_PRIVATE,
          badge = true, vibrate = false, lights = false)
    }
    val levels = NotificationManager.IMPORTANCE_NONE..NotificationManager.IMPORTANCE_HIGH
    val importance = if (old.importance in levels) old.importance else NotificationManager.IMPORTANCE_DEFAULT
    val hidden = old.lockscreenVisibility == NotificationCompat.VISIBILITY_SECRET
    val visibility = if (hidden) NotificationCompat.VISIBILITY_SECRET else NotificationCompat.VISIBILITY_PRIVATE
    return ChannelSettings(importance, visibility, old.badge, old.vibrate, old.lights)
  }

  internal fun post(context: Context, peerId: String, displayName: String) {
    if (peerId.isEmpty()) return
    val allAtEntry = allGeneration
    val privateAtEntry = privateGeneration
    try {
      val lease = AccountCallOwnership.currentLease(context) ?: return
      val recheck = if (displayName.isEmpty()) null else capturePreview?.invoke(context)
      synchronized(lock) {
        if (allAtEntry != allGeneration || !AccountCallOwnership.isCurrent(lease)) return
        if (!ensureChannel(context)) return
        val generic = build(context, peerId, "")
        val named =
            if (recheck != null && privateAtEntry == privateGeneration) build(context, peerId, displayName)
            else null
        val manager = NotificationManagerCompat.from(context)
        if (!AccountCallOwnership.isCurrent(lease)) return
        val tag = TAG_PREFIX + peerId
        manager.notify(tag, NOTIFICATION_ID, if (named != null && recheck?.invoke() == true) named else generic)
        // If ownership moved during handoff, only this exact notice can be ours.
        if (!AccountCallOwnership.isCurrent(lease)) manager.cancel(tag, NOTIFICATION_ID)
      }
    } catch (denied: RuntimeException) {
      // A refused post costs the notice, never the missed-call row.
    }
  }

  private fun build(context: Context, peerId: String, displayName: String): Notification {
    val publicVersion =
        NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.sym_call_missed)
            .setContentTitle(TITLE)
            .setContentText(GENERIC_BODY)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .build()
    return NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(android.R.drawable.sym_call_missed)
        .setContentTitle(TITLE)
        .setContentText(displayName.ifEmpty { GENERIC_BODY })
        .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
        .setPriority(NotificationCompat.PRIORITY_DEFAULT)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setPublicVersion(publicVersion)
        .setAutoCancel(true)
        .setContentIntent(launchIntent(context))
        .setExtras(Bundle().apply {
          putString(EXTRA_PEER, peerId)
          putBoolean(EXTRA_PRIVATE, displayName.isNotEmpty())
        })
        .build()
  }

  /**
   * An empty peer matches all missed calls, never a ring or a service. False
   * when the active notices could not be read or a cancel was refused, so the
   * caller can report the clear as unconfirmed; nothing to clear is true.
   */
  fun clear(context: Context, peerId: String, privateOnly: Boolean = false): Boolean = synchronized(lock) {
    if (privateOnly) privateGeneration += 1
    else if (peerId.isEmpty()) allGeneration += 1
    val manager = context.getSystemService(NotificationManager::class.java) ?: return@synchronized false
    val notices = active(manager) ?: return@synchronized false
    var cleared = true
    for (posted in notices) {
      if (!isMissed(posted)) continue
      if (peerId.isNotEmpty() && posted.tag != TAG_PREFIX + peerId) continue
      if (!privateOnly || isPrivate(posted.notification)) {
        if (runCatching { manager.cancel(posted.tag, posted.id) }.isFailure) cleared = false
      }
    }
    cleared
  }

  private fun active(manager: NotificationManager): Array<StatusBarNotification>? =
      try {
        manager.activeNotifications
      } catch (unavailable: RuntimeException) {
        null
      }

  internal fun isMissed(tag: String?, id: Int, channel: String?): Boolean =
      id == NOTIFICATION_ID && tag?.startsWith(TAG_PREFIX) == true &&
          (channel == CHANNEL || channel == LEGACY_CHANNEL)

  private fun isMissed(posted: StatusBarNotification): Boolean =
      isMissed(posted.tag, posted.id, posted.notification.channelId)

  private fun isPrivate(notification: Notification): Boolean {
    val extras = notification.extras
    if (extras.containsKey(EXTRA_PRIVATE)) return extras.getBoolean(EXTRA_PRIVATE)
    return extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() != TITLE ||
        extras.getCharSequence(Notification.EXTRA_TEXT)?.toString() != GENERIC_BODY
  }

  private fun launchIntent(context: Context): PendingIntent? {
    val launch =
        context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(
        context,
        NOTIFICATION_ID,
        launch,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }
}
