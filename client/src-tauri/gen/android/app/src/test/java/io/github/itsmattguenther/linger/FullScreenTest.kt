package io.github.itsmattguenther.linger

import android.webkit.WebChromeClient
import java.io.File
import java.lang.reflect.Modifier
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A video in a conversation goes full screen on Android and comes back
 * (#1050). wry's chrome client ended every ask the moment it came, so the
 * player's button did nothing.
 */
class FullScreenTest {
  private class Screen {
    val put = mutableListOf<String>()
    val taken = mutableListOf<String>()
    val full = FullScreenView<String>(put = { put.add(it) }, take = { taken.add(it) })
  }

  @Test
  fun anAskIsShownNotEndedTheMomentItComes() {
    val screen = Screen()
    var ended = 0
    screen.full.show("video") { ended++ }
    assertEquals(listOf("video"), screen.put)
    assertEquals("the web view isn't told it's over before anybody sees it", 0, ended)
    assertTrue(screen.full.up)
  }

  @Test
  fun leavingTakesItOffAndTellsTheWebViewOnce() {
    val screen = Screen()
    var ended = 0
    // The web view answers being told by saying it's over itself
    // (onHideCustomView), which comes back here.
    screen.full.show("video") {
      ended++
      screen.full.leave()
    }
    screen.full.leave()
    screen.full.leave()
    assertEquals(listOf("video"), screen.taken)
    assertEquals(1, ended)
    assertFalse(screen.full.up)
  }

  @Test
  fun aSecondAskWhileOneIsUpIsTurnedDown() {
    val screen = Screen()
    var firstEnded = 0
    var secondEnded = 0
    screen.full.show("first") { firstEnded++ }
    screen.full.show("second") { secondEnded++ }
    assertEquals(listOf("first"), screen.put)
    assertEquals(1, secondEnded)
    assertEquals(0, firstEnded)
    screen.full.leave()
    assertEquals(listOf("first"), screen.taken)
    assertEquals(1, firstEnded)
  }

  @Test
  fun itCanGoFullScreenAgainAfterLeaving() {
    val screen = Screen()
    screen.full.show("video") {}
    screen.full.leave()
    screen.full.show("video") {}
    assertEquals(listOf("video", "video"), screen.put)
    assertTrue(screen.full.up)
  }

  /**
   * wry's chrome client does the microphone ask, the file picker and more:
   * one the wrapper doesn't pass on is lost without a word. Every method a
   * chrome client can have is the wrapper's own, so nothing falls back to
   * WebChromeClient's do-nothing default instead of reaching wry's.
   */
  @Test
  fun everyChromeClientMethodIsTheWrappersOwn() {
    val missing = WebChromeClient::class.java.declaredMethods
      .filter { Modifier.isPublic(it.modifiers) && !Modifier.isStatic(it.modifiers) && !Modifier.isFinal(it.modifiers) }
      .filter { method ->
        runCatching { FullScreenChromeClient::class.java.getDeclaredMethod(method.name, *method.parameterTypes) }.isFailure
      }
      .map { method -> "${method.name}(${method.parameterTypes.joinToString { it.simpleName }})" }
    assertEquals("WebChromeClient methods FullScreenChromeClient doesn't pass on", emptyList<String>(), missing)
  }

  /**
   * Over a video's black the bars' icons are light, even on Daylight, whose
   * dark ones would be lost there; leaving puts the page's back (#1050).
   */
  @Test
  fun overAVideoTheIconsAreLightAndLeavingPutsThePagesBack() {
    val icons = BarIcons()
    assertTrue(icons.page(true))
    assertFalse(icons.video(true))
    assertTrue(icons.video(false))
    assertFalse(icons.page(false))
    assertFalse(icons.video(true))
    assertFalse(icons.video(false))
  }

  /** A theme the page says while a video is up waits for the video to leave. */
  @Test
  fun aThemeSaidDuringAVideoWaitsForItToLeave() {
    val icons = BarIcons()
    assertFalse(icons.video(true))
    assertFalse(icons.page(true))
    assertTrue(icons.video(false))
  }

  /**
   * What comes in from outside (a share, a tapped notification, an invite
   * link) opens something in the page, which a video left full screen would
   * hide. onNewIntent is the screen's own call, which a plain test can't
   * make, so this reads it, as theme.rs reads MainActivity for the bars.
   */
  @Test
  fun anythingFromOutsideLeavesFullScreen() {
    val activity = File("src/main/java/io/github/itsmattguenther/linger/MainActivity.kt").readText()
    val arriving = activity.substringAfter("override fun onNewIntent(intent: Intent) {").substringBefore("\n  }")
    assertTrue("onNewIntent leaves full screen", arriving.lines().any { it.trim() == "fullScreen.leave()" })
  }
}
