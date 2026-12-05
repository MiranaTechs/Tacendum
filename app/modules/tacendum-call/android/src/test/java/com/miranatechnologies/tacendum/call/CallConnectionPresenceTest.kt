package com.miranatechnologies.tacendum.call

import org.junit.Assert.assertEquals
import org.junit.Test

class CallConnectionPresenceTest {
  @Test fun endingAnOldConnectionDoesNotDisarmTheReplacement() {
    var count = 0
    val first = Any()
    val replacement = Any()
    CallConnectionPresence.install({ count += 1 }, { count -= 1 })
    try {
      CallConnectionPresence.enter(first)
      CallConnectionPresence.enter(first)
      assertEquals(1, count)
      CallConnectionPresence.enter(replacement)
      CallConnectionPresence.exit(first)
      CallConnectionPresence.exit(first)
      assertEquals(1, count)
      CallConnectionPresence.exit(replacement)
      assertEquals(0, count)
    } finally {
      CallConnectionPresence.exit(first)
      CallConnectionPresence.exit(replacement)
      CallConnectionPresence.install({}, {})
    }
  }
}
