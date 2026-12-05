package com.miranatechnologies.tacendum.call

import java.util.IdentityHashMap

/** The app joins Telecom and the audio beacon without a library dependency. */
object CallConnectionPresence {
  private val lock = Any()
  private val connections = IdentityHashMap<Any, Unit>()
  private var entered: () -> Unit = {}
  private var exited: () -> Unit = {}

  fun install(onEnter: () -> Unit, onExit: () -> Unit) = synchronized(lock) {
    repeat(connections.size) { exited() }
    entered = onEnter
    exited = onExit
    repeat(connections.size) { entered() }
  }

  internal fun enter(connection: Any): Unit = synchronized(lock) {
    if (connections.put(connection, Unit) == null) entered()
  }

  internal fun exit(connection: Any): Unit = synchronized(lock) {
    if (connections.remove(connection) != null) exited()
  }
}
