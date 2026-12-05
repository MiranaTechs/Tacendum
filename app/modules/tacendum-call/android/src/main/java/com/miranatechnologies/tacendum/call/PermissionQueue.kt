package com.miranatechnologies.tacendum.call

import java.util.ArrayDeque

/**
 * The permission requests waiting for a dialog, and the one whose dialog is
 * showing. Kept apart from Android so the bookkeeping can be tested on the JVM;
 * every call happens on the main thread.
 *
 * However a request settles — its own answer, its time-out, a refusal to show,
 * a change of account — it gives up the slot if it holds it, so the next
 * request can ask. An answer that arrives for a request that no longer holds
 * the slot is ignored: it can never settle a newer request.
 */
internal class PermissionQueue<R : Any> {
  private val waiting = ArrayDeque<R>()
  private var showing: R? = null

  fun add(request: R) = waiting.addLast(request)

  fun first(): R? = waiting.peekFirst()

  fun contains(request: R): Boolean = waiting.contains(request)

  /** True while a request's dialog is showing. */
  fun busy(): Boolean = showing != null

  fun begin(request: R) {
    showing = request
  }

  /** The system answered `request`: true, and the slot is free, only if it still held it. */
  fun answered(request: R): Boolean {
    if (showing !== request) return false
    showing = null
    return true
  }

  /** Remove a request however it settled; true if it was still waiting. */
  fun settle(request: R): Boolean {
    if (!waiting.remove(request)) return false
    if (showing === request) showing = null
    return true
  }

  /** Every request still waiting, removed, with the slot freed. */
  fun drain(): List<R> {
    showing = null
    val all = waiting.toList()
    waiting.clear()
    return all
  }
}
