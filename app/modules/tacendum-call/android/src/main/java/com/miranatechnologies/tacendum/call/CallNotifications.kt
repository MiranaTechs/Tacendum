package com.miranatechnologies.tacendum.call

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.annotation.ChecksSdkIntAtLeast
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/**
 * The ring, the ongoing-call notification, and the badge.
 *
 * **A self-managed `ConnectionService` shows no UI of its own.** That is the
 * trade accepted deliberately: the app owns the in-call experience, and the price is
 * that an incoming call is INVISIBLE unless this file puts something on the
 * screen. The full-screen intent is the mechanism — the same one the dialer
 * uses — and `Connection.onShowIncomingCallUi` is the moment Telecom says now.
 *
 * The two channels are separate on purpose. A ring must be able to interrupt
 * (IMPORTANCE_HIGH, and only that importance lets a full-screen intent take
 * over a locked screen); an in-progress call must not (IMPORTANCE_LOW, no
 * sound, no vibration, ongoing). Merging them would either make every
 * in-progress call buzz or make no incoming call ring, and a person can turn
 * one off without losing the other.
 *
 * **Icons come from the framework.** `android.R.drawable.*` rather than a
 * drawable of our own: a library that ships resources into the app's merged
 * resource table is a name collision waiting for the day two modules pick the
 * same one, and a call notification's icon is not where this product's design
 * lives.
 */
internal object CallNotifications {

  const val RING_CHANNEL = "tacendum-call-ring"
  const val ONGOING_CHANNEL = "tacendum-call-ongoing"
  const val RING_NOTIFICATION_ID = 4301
  const val ONGOING_NOTIFICATION_ID = 4302

  const val ACTION_ANSWER = "com.miranatechnologies.tacendum.call.ANSWER"
  const val ACTION_DECLINE = "com.miranatechnologies.tacendum.call.DECLINE"

  /**
   * `Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT` (API 34), written out
   * so the file reads honestly on the minSdk-26 floor — the AudioPolicy idiom
   * for the API-31 modes. `FullScreenIntentGateTest` pins it to the SDK's own
   * constant, so it cannot drift.
   */
  const val ACTION_MANAGE_FULL_SCREEN_INTENT =
      "android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT"

  private const val FULL_SCREEN_SETTINGS_REQUEST = 1

  /**
   * The number the launcher should draw.
   *
   * The server raises a badge and only the device can clear one, so the rule
   * is that the server raises it and the app lowers it. On Android a badge is
   * not a property of the app — it is a property of a POSTED NOTIFICATION on a
   * channel with `setShowBadge(true)`. So this holds the number and the
   * notifications that carry it apply it; with nothing posted, the value is
   * remembered and applied to the next one. The call module posts no numbered notification
   * (a ring is not a count), so here the count is stored and the
   * message notifications are what render it — which is exactly
   * the launcher-best-effort behavior already described.
   *
   * It never rejects, in any of its layers. A badge is decoration; a failure
   * to draw one must not become an error on a path that is otherwise about
   * delivering messages.
   */
  @Volatile private var badgeCount = 0

  fun ensureChannels(context: Context) {
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    val ring =
        NotificationChannel(RING_CHANNEL, "Incoming calls", NotificationManager.IMPORTANCE_HIGH)
    ring.description = "Rings when someone calls you."
    ring.setShowBadge(false)
    ring.lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
    manager.createNotificationChannel(ring)

    val ongoing =
        NotificationChannel(ONGOING_CHANNEL, "Calls in progress", NotificationManager.IMPORTANCE_LOW)
    ongoing.description = "Shows while a call is connected."
    // Half of the badge mechanism lives on the CHANNEL: a number on a
    // notification whose channel refuses badges is silently ignored, and that
    // is the failure that looks like "the launcher does not support badges".
    ongoing.setShowBadge(true)
    ongoing.setSound(null, null)
    ongoing.enableVibration(false)
    manager.createNotificationChannel(ongoing)
  }

  fun setBadgeCount(count: Int) {
    badgeCount = if (count < 0) 0 else count
  }

  fun badgeCount(): Int = badgeCount

  // MARK: - the ring

  fun showRing(context: Context, connection: TacendumConnection) {
    ensureChannels(context)
    val name = connection.callerDisplayName ?: "Incoming call"
    val notification = buildRing(context, connection, name)
    try {
      NotificationManagerCompat.from(context).notify(ringTag(connection), RING_NOTIFICATION_ID, notification)
    } catch (denied: SecurityException) {
      // POST_NOTIFICATIONS was refused. The Telecom call still exists and the
      // in-app UI can still answer it; what is lost is the lock-screen ring.
      // Not fatal, and not something to log with a cid attached.
    }
  }

  fun clearRing(context: Context?, connection: TacendumConnection) {
    val ctx = context ?: return
    runCatching { NotificationManagerCompat.from(ctx).cancel(ringTag(connection), RING_NOTIFICATION_ID) }
  }

  private fun ringTag(connection: TacendumConnection): String = "call-ring:" + connection.actionToken

  private fun buildRing(
      context: Context,
      connection: TacendumConnection,
      name: String,
  ): android.app.Notification {
    val builder =
        NotificationCompat.Builder(context, RING_CHANNEL)
            .setSmallIcon(android.R.drawable.sym_call_incoming)
            .setContentTitle(name)
            .setContentText("Incoming call")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setSilent(connection.ringSilenced)
            // `true` for the highPriority argument: without it the full-screen
            // intent degrades to a heads-up banner, which is the difference
            // between a phone that rings from a locked screen and one that
            // shows a card nobody sees.
            .setFullScreenIntent(launchIntent(context), true)
            .setContentIntent(launchIntent(context))
    answerIntent(context, connection)?.let {
      builder.addAction(android.R.drawable.sym_call_incoming, "Answer", it)
    }
    builder.addAction(
        android.R.drawable.sym_call_missed, "Decline", declineIntent(context, connection)
    )
    if (!fullScreenIntentPermitted(context)) {
      // The app-op is revoked, so the system will drop the full-screen
      // intent above and this ring is a heads-up card. Answer and Decline
      // still work from it; the third action is the way back to a ring that
      // takes the lock screen — this app's own page under the system's
      // full-screen-intent setting. A Settings row that makes the state
      // discoverable outside a live ring is the ui-account follow-up; until
      // it lands, the ring itself is where the person learns why the phone
      // did not light up.
      builder.addAction(
          android.R.drawable.ic_menu_preferences,
          "Allow full-screen ring",
          fullScreenIntentSettingsIntent(context),
      )
    }
    return builder.build()
  }

  /**
   * From API 34 `USE_FULL_SCREEN_INTENT` is also an app-op the person (or
   * Play, for an app it does not class as a caller) can revoke, and a ring
   * posted under a revoked op degrades SILENTLY to a heads-up card: a
   * locked phone never rings and nothing says why. This asks the platform
   * before every post — the answer can change between two rings — and the
   * verdict decides whether the ring carries the Settings action in
   * [buildRing]. Nothing is logged: the call path keeps no logs at all,
   * and a verdict is not worth the first one. */
  fun fullScreenIntentPermitted(context: Context): Boolean =
      fullScreenIntentPermitted(Build.VERSION.SDK_INT) {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager?.canUseFullScreenIntent() ?: true
      }

  /**
   * The decision with its platform edges injected, in `TelecomGuard`'s shape,
   * so the JVM suite (`FullScreenIntentGateTest`) pins what no emulator run
   * demonstrates: below 34 the reader is NEVER consulted — the method does
   * not exist there and a call would be a NoSuchMethodError on a device in
   * someone's hand — and a reader that THROWS reads as permitted, so a
   * broken read can only leave the ring exactly as it always was, never add
   * a Settings action to a ring that would have taken the lock screen on its
   * own.
   */
  @ChecksSdkIntAtLeast(api = Build.VERSION_CODES.UPSIDE_DOWN_CAKE, lambda = 1)
  fun fullScreenIntentPermitted(sdkInt: Int, canUse: () -> Boolean): Boolean {
    if (sdkInt < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return true
    return try {
      canUse()
    } catch (unreadable: Exception) {
      true
    }
  }

  /**
   * This app's page under the system's full-screen-intent setting. The
   * `package:` data URI is the contract of that Settings action; NEW_TASK
   * because a notification action starts it from no activity of ours.
   */
  private fun fullScreenIntentSettingsIntent(context: Context): PendingIntent {
    val intent = Intent(ACTION_MANAGE_FULL_SCREEN_INTENT)
    intent.data = Uri.fromParts("package", context.packageName, null)
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return PendingIntent.getActivity(
        context,
        FULL_SCREEN_SETTINGS_REQUEST,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  /**
   * The app's own launcher intent, resolved from the package manager rather
   * than named as a class.
   *
   * This module must not compile against `MainActivity`: it is a library, the
   * activity belongs to the application, and a hard reference would make the
   * dependency point the wrong way. The launch intent is the same target the
   * launcher uses, which is what a person tapping a call notification expects.
   */
  private fun launchIntent(context: Context): PendingIntent? {
    val intent =
        context.packageManager.getLaunchIntentForPackage(context.packageName)
            ?: return null
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(
        context,
        0,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun answerIntent(context: Context, connection: TacendumConnection): PendingIntent? {
    // An activity PendingIntent can bring the app forward without the
    // notification-to-receiver-to-activity trampoline Android disallows.
    val intent = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    intent.action = ACTION_ANSWER
    // Identity only: the data binds this explicit, immutable intent (and the
    // Decline one below) to one connection, and the scheme is never registered.
    intent.data = Uri.Builder().scheme("tacendum-call-answer").appendPath(connection.actionToken).build()
    return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
  }

  fun takeAnswer(intent: Intent?): String? {
    if (intent == null || intent.action != ACTION_ANSWER ||
        intent.data?.scheme != "tacendum-call-answer") return null
    val token = intent.data?.lastPathSegment
    intent.data = null
    return token
  }

  fun openAnswerActivity(context: Context?) {
    val ctx = context ?: return
    // Telecom invokes this path for a headset/system answer, not for an
    // unsolicited FCM wake. The ordinary launcher retains App Lock.
    val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    runCatching { ctx.startActivity(launch) }
  }

  private fun declineIntent(context: Context, connection: TacendumConnection): PendingIntent {
    val intent = Intent(context, CallActionReceiver::class.java)
    intent.action = ACTION_DECLINE
    intent.data = Uri.Builder().scheme("tacendum-call-decline").appendPath(connection.actionToken).build()
    return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
  }

  // MARK: - the ongoing-call notification (the foreground service's)

  fun buildOngoing(context: Context, title: String): android.app.Notification {
    ensureChannels(context)
    // `stat_sys_phone_call` carries a deprecation upstream and is still the
    // framework's own in-call glyph on every API this module supports. The
    // alternative is shipping a drawable from a library into the app's merged
    // resource table, which this file's header explains is a name collision
    // waiting to happen.
    @Suppress("DEPRECATION")
    val builder =
        NotificationCompat.Builder(context, ONGOING_CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_phone_call)
            .setContentTitle(title)
            .setContentText("Tap to return to the call")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(launchIntent(context))
    val count = badgeCount
    if (count > 0) builder.setNumber(count)
    return builder.build()
  }
}

/** The Decline action never opens the host. The receiver is not exported. */
class CallActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != CallNotifications.ACTION_DECLINE ||
        intent.data?.scheme != "tacendum-call-decline") return
    val token = intent.data?.lastPathSegment ?: return
    TelecomCenter.connectionForAction(token)?.let { TelecomCenter.onRejected(it) }
  }
}
