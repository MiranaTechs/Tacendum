package com.miranatechnologies.tacendum.attach

import java.io.File
import java.io.IOException
import java.net.URI
import java.nio.file.Files
import java.nio.file.LinkOption

internal object PickedPhotoFiles {
  private val pickerName = Regex(
      "rn_image_picker_lib_temp_[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\\.[A-Za-z0-9]{1,16}"
  )

  // Provenance is the name form and location, not a creation record. Never
  // translate a provider URI to a path, and never follow a leaf symlink.
  private fun ownFile(cache: File, file: File): Boolean =
      pickerName.matches(file.name) &&
          file.parentFile?.canonicalFile == cache &&
          file.absoluteFile == File(cache, file.name) &&
          Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS)

  /**
   * Release a pick: the named copy if it is the picker's, then every other
   * picker copy directly in the cache. The installed picker keeps a second,
   * full-size copy of a library photo that it never reports, so the returned
   * URI alone cannot reach it.
   *
   * Removing every picker copy here is safe because the picker serves one pick
   * at a time, and JavaScript releases only after a pick has ended and before
   * the next can begin (a photo pick awaits this release before it hands back
   * the bytes; a QR import releases after its scan), so no pick is in flight
   * when this runs.
   *
   * Throws when the cache cannot be listed or a picker copy could not be
   * removed. A URI that is not the picker's, an absent file and every file that
   * fails the checks are left alone without an error.
   */
  fun release(cacheDir: File, uri: String) {
    val cache = cacheDir.canonicalFile
    var failure: Exception? = null
    fun remove(file: File) {
      if (!runCatching { ownFile(cache, file) }.getOrDefault(false)) return
      try {
        Files.deleteIfExists(file.toPath())
      } catch (refused: Exception) {
        if (failure == null) failure = refused
      }
    }
    named(cacheDir, cache, uri)?.let(::remove)
    val listed = cache.listFiles() ?: throw IOException("the cache could not be listed")
    for (file in listed) remove(file)
    failure?.let { throw it }
  }

  private fun named(cacheDir: File, cache: File, uri: String): File? {
    val parsed = runCatching { URI(uri) }.getOrNull() ?: return null
    if (parsed.scheme != "file" || parsed.rawAuthority != null ||
        parsed.rawQuery != null || parsed.rawFragment != null) return null
    val file = runCatching { File(parsed) }.getOrNull() ?: return null
    // The app may address its cache through an alias, but never a subdirectory,
    // traversal expression, or a path that has to be resolved through a provider.
    if (file.parentFile != cacheDir && file.parentFile != cache) return null
    return File(cache, file.name)
  }

  fun sweepPreviousProcess(cacheDir: File, startedAt: Long) {
    val cache = cacheDir.canonicalFile
    for (file in cache.listFiles().orEmpty()) {
      runCatching {
        // The unmodified picker does not expose a live ownership boundary.
        // A current-process copy may still belong to a picker or QR reader.
        if (ownFile(cache, file) && file.lastModified() in 1L until startedAt) {
          Files.deleteIfExists(file.toPath())
        }
      }
    }
  }
}
