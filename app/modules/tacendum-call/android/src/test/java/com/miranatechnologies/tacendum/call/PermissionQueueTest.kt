package com.miranatechnologies.tacendum.call

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PermissionQueueTest {
  @Test fun aRequestThatTimesOutWhileShowingFreesTheSlotForTheNext() {
    val queue = PermissionQueue<String>()
    queue.add("first")
    queue.begin("first")
    queue.add("second")
    assertTrue(queue.busy())

    // The first dialog's answer never comes: its time-out settles it.
    assertTrue(queue.settle("first"))
    assertFalse(queue.busy())
    assertEquals("second", queue.first())

    queue.begin("second")
    // A late answer for the first request is ignored and leaves the second showing.
    assertFalse(queue.answered("first"))
    assertTrue(queue.busy())
    assertTrue(queue.answered("second"))
    assertTrue(queue.settle("second"))
    assertFalse(queue.busy())
    assertNull(queue.first())
  }

  @Test fun settlingAWaitingRequestLeavesTheShowingOneAlone() {
    val queue = PermissionQueue<String>()
    queue.add("showing")
    queue.add("waiting")
    queue.begin("showing")
    assertTrue(queue.settle("waiting"))
    assertTrue(queue.busy())
    assertFalse(queue.settle("waiting"))
    assertEquals(listOf("showing"), queue.drain())
    assertFalse(queue.busy())
  }
}
