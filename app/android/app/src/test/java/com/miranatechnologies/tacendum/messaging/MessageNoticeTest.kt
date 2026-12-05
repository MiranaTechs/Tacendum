package com.miranatechnologies.tacendum.messaging

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MessageNoticeTest {
  @Test fun slotUsesTheEntireWirePair() {
    assertEquals("Aa".hashCode(), "BB".hashCode())
    assertNotEquals(MessageNotifier.messageTag("sender", "Aa"), MessageNotifier.messageTag("sender", "BB"))
    assertNotEquals(MessageNotifier.messageTag("one", "Aa"), MessageNotifier.messageTag("two", "Aa"))
    assertNotEquals(MessageNotifier.messageTag("ab", "c:d"), MessageNotifier.messageTag("a", "bc:d"))
  }

  @Test fun aNameNeedsALiveVersionTwoLeaseASenderOrFullLevelAndASelfId() {
    val now = 100L
    val v2 = PreviewPolicy.liveDeadline(2, 101, now)
    val v1 = PreviewPolicy.liveDeadline(1, 101, now)
    val none = PreviewPolicy.leaseIsLive(null, now)
    assertFalse(PreviewPolicy.grants(v2, false, PreviewPolicy.Level.NONE, "self"))
    assertFalse(PreviewPolicy.grants(none, false, PreviewPolicy.Level.FULL, "self"))
    assertFalse(PreviewPolicy.grants(v1, false, PreviewPolicy.Level.FULL, "self"))
    assertFalse(PreviewPolicy.grants(v2, false, PreviewPolicy.Level.FULL, null))
    assertFalse(PreviewPolicy.grants(v2, true, PreviewPolicy.Level.FULL, "self"))
    assertTrue(PreviewPolicy.grants(v2, false, PreviewPolicy.Level.SENDER, "self"))
    assertTrue(PreviewPolicy.grants(v2, false, PreviewPolicy.Level.FULL, "self"))
  }

  @Test fun onlyNumericVersionTwoAndAFutureBoundedDeadlineAllowPreviews() {
    val now = 100L
    assertTrue(PreviewPolicy.liveDeadline(2, 101, now))
    assertFalse(PreviewPolicy.liveDeadline(1, 101, now))
    assertFalse(PreviewPolicy.liveDeadline("2", 101, now))
    assertFalse(PreviewPolicy.liveDeadline(2.1, 101, now))
    assertFalse(PreviewPolicy.liveDeadline(2, "101", now))
    assertFalse(PreviewPolicy.liveDeadline(2, 100, now))
    assertFalse(PreviewPolicy.liveDeadline(2, now + 8L * 24 * 60 * 60 * 1000, now))
  }
}
