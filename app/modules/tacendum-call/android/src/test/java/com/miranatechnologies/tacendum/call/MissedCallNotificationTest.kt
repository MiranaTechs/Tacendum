package com.miranatechnologies.tacendum.call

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
}
