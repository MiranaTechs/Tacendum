package com.miranatechnologies.tacendum.call

import android.app.NotificationManager
import androidx.core.app.NotificationCompat
import com.miranatechnologies.tacendum.call.MissedCallNotification.ChannelSettings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MissedCallNotificationTest {
  @Test fun recognitionRequiresTagIdAndMissedChannel() {
    assertTrue(MissedCallNotification.isMissed("missed-call:peer", 4303, "tacendum-call-missed"))
    assertTrue(MissedCallNotification.isMissed("missed-call:peer", 4303, "tacendum-call-missed-private"))
    assertFalse(MissedCallNotification.isMissed("missed-call:peer", 4303, "tacendum-messages"))
    assertFalse(MissedCallNotification.isMissed("missed-call:peer", 4302, "tacendum-call-missed"))
    assertFalse(MissedCallNotification.isMissed(null, 4303, "tacendum-call-missed"))
    assertFalse(MissedCallNotification.isMissed("call:peer", 4303, "tacendum-call-missed"))
  }

  /** The old missed-call channel as the app created it, before the person changed anything. */
  private val untouched =
      ChannelSettings(
          NotificationManager.IMPORTANCE_DEFAULT, NotificationCompat.VISIBILITY_PUBLIC,
          badge = true, vibrate = false, lights = false)

  private val defaults =
      ChannelSettings(
          NotificationManager.IMPORTANCE_DEFAULT, NotificationCompat.VISIBILITY_PRIVATE,
          badge = true, vibrate = false, lights = false)

  @Test fun withNoOldChannelTheReplacementTakesTheDefaults() {
    assertEquals(defaults, MissedCallNotification.replacementSettings(null))
  }

  @Test fun anUntouchedOldChannelGivesTheDefaultsAndAPrivateLockScreen() {
    assertEquals(defaults, MissedCallNotification.replacementSettings(untouched))
  }

  @Test fun aQuietOldChannelStaysQuiet() {
    for (quiet in listOf(NotificationManager.IMPORTANCE_LOW, NotificationManager.IMPORTANCE_MIN)) {
      val replacement = MissedCallNotification.replacementSettings(untouched.copy(importance = quiet))
      assertEquals("old importance $quiet", quiet, replacement.importance)
    }
  }

  @Test fun anOldChannelSwitchedOffStaysOff() {
    val off = untouched.copy(importance = NotificationManager.IMPORTANCE_NONE)
    assertEquals(NotificationManager.IMPORTANCE_NONE, MissedCallNotification.replacementSettings(off).importance)
  }

  @Test fun anOldChannelRaisedByThePersonKeepsItsImportance() {
    val raised = untouched.copy(importance = NotificationManager.IMPORTANCE_HIGH)
    assertEquals(NotificationManager.IMPORTANCE_HIGH, MissedCallNotification.replacementSettings(raised).importance)
  }

  @Test fun anImportanceOutsideThePersonsChoicesFallsBackToTheDefault() {
    for (level in listOf(NotificationManager.IMPORTANCE_UNSPECIFIED, NotificationManager.IMPORTANCE_MAX)) {
      val replacement = MissedCallNotification.replacementSettings(untouched.copy(importance = level))
      assertEquals("old importance $level", NotificationManager.IMPORTANCE_DEFAULT, replacement.importance)
    }
  }

  @Test fun theLockScreenIsPrivateOrHiddenWhereThePersonHidTheOldChannel() {
    val hidden = untouched.copy(lockscreenVisibility = NotificationCompat.VISIBILITY_SECRET)
    assertEquals(
        NotificationCompat.VISIBILITY_SECRET,
        MissedCallNotification.replacementSettings(hidden).lockscreenVisibility,
    )
    for (shown in listOf(NotificationCompat.VISIBILITY_PUBLIC, NotificationCompat.VISIBILITY_PRIVATE)) {
      val replacement = MissedCallNotification.replacementSettings(untouched.copy(lockscreenVisibility = shown))
      assertEquals("old visibility $shown", NotificationCompat.VISIBILITY_PRIVATE, replacement.lockscreenVisibility)
    }
  }

  @Test fun vibrationLightsAndTheDotCarryOver() {
    val changed = untouched.copy(badge = false, vibrate = true, lights = true)
    val replacement = MissedCallNotification.replacementSettings(changed)
    assertFalse("dot", replacement.badge)
    assertTrue("vibration", replacement.vibrate)
    assertTrue("lights", replacement.lights)
  }
}
