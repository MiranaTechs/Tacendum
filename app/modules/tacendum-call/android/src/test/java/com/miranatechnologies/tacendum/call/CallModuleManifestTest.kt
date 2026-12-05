package com.miranatechnologies.tacendum.call

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element

/**
 * What the call module's manifest declares.
 *
 * `CallAudioGate.applyRoute` routes through the Telecom connection when it has
 * an audio state; otherwise, on Android 12 and later, it selects the first
 * available communication device by type.
 * It uses neither Bluetooth APIs nor headset MAC addresses, so the manifest
 * does not declare `BLUETOOTH_CONNECT`.
 *
 * The manifest declares `USE_FULL_SCREEN_INTENT` because a full-screen
 * incoming call needs both the declaration and runtime authorization.
 *
 * Read as a file, deliberately — the merged manifest is a build output. The
 * path is module-relative because Gradle runs unit tests with the module
 * directory as the working directory. */
class CallModuleManifestTest {

  private val manifest = File("src/main/AndroidManifest.xml")

  private fun declaredPermissions(): Set<String> {
    assertTrue("manifest not found at ${manifest.absolutePath}", manifest.isFile)
    val factory = DocumentBuilderFactory.newInstance()
    factory.isNamespaceAware = true
    val document = factory.newDocumentBuilder().parse(manifest)
    val nodes = document.getElementsByTagName("uses-permission")
    val names = HashSet<String>()
    for (i in 0 until nodes.length) {
      names.add((nodes.item(i) as Element).getAttributeNS(ANDROID_NS, "name"))
    }
    return names
  }

  @Test
  fun bluetoothConnectIsNotDeclared() {
    assertFalse(
        "BLUETOOTH_CONNECT is declared but nothing requests or needs it",
        declaredPermissions().contains("android.permission.BLUETOOTH_CONNECT"),
    )
  }

  @Test
  fun theFullScreenIntentPermissionIsDeclared() {
    assertTrue(declaredPermissions().contains("android.permission.USE_FULL_SCREEN_INTENT"))
  }

  private companion object {
    const val ANDROID_NS = "http://schemas.android.com/apk/res/android"
  }
}
