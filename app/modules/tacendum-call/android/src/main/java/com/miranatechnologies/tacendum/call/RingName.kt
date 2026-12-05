package com.miranatechnologies.tacendum.call

/**
 * Whether a stored name may label a ring, apart from Android so the rule can be
 * tested on the JVM.
 *
 * `permission` is the missed-call name permission captured before the read:
 * null when no name may be shown, otherwise a recheck that is true only while
 * the same lease, level and self id are still in place. The name is returned
 * only when the permission existed before the read and still holds after it.
 */
internal object RingName {

  fun fromMirror(permission: (() -> Boolean)?, read: () -> String?): String? {
    val stillPermitted = permission ?: return null
    val name = read() ?: return null
    return name.takeIf { runCatching(stillPermitted).getOrDefault(false) }
  }
}
