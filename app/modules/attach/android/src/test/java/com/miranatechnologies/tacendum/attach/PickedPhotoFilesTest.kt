package com.miranatechnologies.tacendum.attach

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PickedPhotoFilesTest {
  @get:Rule val temp = TemporaryFolder()

  private val picker = "rn_image_picker_lib_temp_12345678-1234-1234-1234-123456789abc.jpg"

  @Test fun releaseOnlyTouchesTheDirectRegularCacheCopy() {
    val cache = temp.newFolder("cache")
    val original = temp.newFile(picker)
    val link = File(cache, picker)
    Files.createSymbolicLink(link.toPath(), original.toPath())
    PickedPhotoFiles.release(cache, original.toURI().toString())
    PickedPhotoFiles.release(cache, link.toURI().toString())
    PickedPhotoFiles.release(cache, "content://example.com/$picker")
    assertTrue(original.exists())
    assertTrue(Files.isSymbolicLink(link.toPath()))

    Files.delete(link.toPath())
    val copy = File(cache, picker).apply { writeText("example") }
    val unrelated = File(cache, "unrelated.jpg").apply { writeText("example") }
    PickedPhotoFiles.release(cache, unrelated.toURI().toString())
    repeat(2) { PickedPhotoFiles.release(cache, copy.toURI().toString()) }
    assertFalse(copy.exists())
    assertTrue(unrelated.exists())
    assertTrue(original.exists())
  }

  @Test fun releasingAPickAlsoRemovesThePickersOtherCopies() {
    val cache = temp.newFolder("cache")
    val returned = File(cache, picker).apply { writeText("example") }
    val unreported = File(cache, picker.replace("789abc", "789fff")).apply { writeText("example") }
    val otherType = File(cache, picker.replace(".jpg", ".png").replace("789abc", "789ddd")).apply { writeText("example") }
    val wrongName = File(cache, "rn_image_picker_lib_temp_notauuid.jpg").apply { writeText("example") }
    val unrelated = File(cache, "unrelated.jpg").apply { writeText("example") }
    val nested = File(File(cache, "sub").apply { mkdir() }, picker).apply { writeText("example") }
    val target = temp.newFile("target.jpg")
    val link = File(cache, picker.replace("789abc", "789eee"))
    Files.createSymbolicLink(link.toPath(), target.toPath())

    PickedPhotoFiles.release(cache, returned.toURI().toString())
    assertFalse(returned.exists())
    assertFalse(unreported.exists())
    assertFalse(otherType.exists())
    assertTrue(wrongName.exists())
    assertTrue(unrelated.exists())
    assertTrue(nested.exists())
    assertTrue(Files.isSymbolicLink(link.toPath()))
    assertTrue(target.exists())
    // A second release has nothing left to remove and is quiet.
    PickedPhotoFiles.release(cache, returned.toURI().toString())
  }

  @Test fun startupSweepDoesNotTouchTheCurrentProcessCopies() {
    val cache = temp.newFolder("cache")
    val cutoff = System.currentTimeMillis() - 10_000
    val leftover = File(cache, picker).apply { writeText("example") }
    val current = File(cache, picker.replace("789abc", "789def")).apply { writeText("example") }
    assertTrue(leftover.setLastModified(cutoff - 1000))
    assertTrue(current.setLastModified(cutoff + 1000))
    PickedPhotoFiles.sweepPreviousProcess(cache, cutoff)
    assertFalse(leftover.exists())
    assertTrue(current.exists())
  }
}
