package com.miranatechnologies.tacendum.call

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RingNameTest {
  @Test fun aStoredNameLabelsARingOnlyWhileTheNamePermissionHolds() {
    // No permission: no name, and the mirror is not even read.
    var reads = 0
    assertNull(RingName.fromMirror(null) { reads += 1; "Alice Example" })
    assertEquals(0, reads)

    assertEquals("Alice Example", RingName.fromMirror({ true }) { "Alice Example" })
    assertNull(RingName.fromMirror({ true }) { null })

    // A lock between capture and read: the permission no longer holds after it.
    var current = true
    assertNull(RingName.fromMirror({ current }) { current = false; "Alice Example" })
    assertNull(RingName.fromMirror({ throw IllegalStateException("unreadable") }) { "Alice Example" })
  }
}
