package com.miranatechnologies.tacendum.crypto

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Which appearance the navigation bar takes for a stored choice.
 *
 * The bar is painted natively (MainActivity, and every Settings change
 * through `setAppearance`) while the screen is painted by JS, so the two
 * resolve the same stored value independently. If they disagree, the bar
 * frames the screen in the other palette. These cases are App.tsx's
 * resolution and appearance.ts's default, restated: "dark" is dark,
 * "light" is light, and "system", "" (never stored) and anything
 * unrecognised follow the phone. The bar's ground then follows the stored
 * colour theme: "green" takes the green grounds, and "blue", "" and
 * anything unrecognised take the blue ones, appearance.ts's default.
 */
class AppearanceNavigationBarTest {

  @Test
  fun `light is light whatever the phone says`() {
    assertEquals(false, AppearancePrefsModule.drawsDark("light", false))
    assertEquals(false, AppearancePrefsModule.drawsDark("light", true))
  }

  @Test
  fun `dark is dark whatever the phone says`() {
    assertEquals(true, AppearancePrefsModule.drawsDark("dark", false))
    assertEquals(true, AppearancePrefsModule.drawsDark("dark", true))
  }

  @Test
  fun `system, never stored and unrecognised follow the phone`() {
    for (choice in listOf("system", "", "blue", "Dark")) {
      for (systemNight in listOf(false, true)) {
        assertEquals(
            "choice '$choice' with the phone at night=$systemNight",
            systemNight,
            AppearancePrefsModule.drawsDark(choice, systemNight),
        )
      }
    }
  }

  @Test
  fun `green takes the green grounds, light and dark`() {
    assertEquals(
        AppearancePrefsModule.NAVIGATION_BAR_GREEN_LIGHT,
        AppearancePrefsModule.navigationBarColor("green", false),
    )
    assertEquals(
        AppearancePrefsModule.NAVIGATION_BAR_GREEN_DARK,
        AppearancePrefsModule.navigationBarColor("green", true),
    )
  }

  @Test
  fun `blue, never stored and unrecognised take the blue grounds`() {
    for (look in listOf("blue", "", "Green", "dark")) {
      assertEquals(
          "look '$look' in light",
          AppearancePrefsModule.NAVIGATION_BAR_LIGHT,
          AppearancePrefsModule.navigationBarColor(look, false),
      )
      assertEquals(
          "look '$look' in dark",
          AppearancePrefsModule.NAVIGATION_BAR_DARK,
          AppearancePrefsModule.navigationBarColor(look, true),
      )
    }
  }
}
