package com.moleculeforge.lite

import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.rules.ActivityScenarioRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import org.junit.Rule
import org.junit.Test
import org.junit.rules.Timeout
import org.junit.runner.RunWith

/**
 * Launches the app with no network access and checks that the bundled web app loads, the
 * WebAssembly engine starts in its worker, and a template can be drawn and validated; and that the
 * game opens and the system's Back moves inside it.
 *
 * The page is read and driven through the WebView's own evaluateJavascript rather than
 * Espresso-Web, which waits for the window to have input focus: on CI emulators a lock screen or a
 * system dialog can hold focus for the whole run although the app works.
 */
@RunWith(AndroidJUnit4::class)
class LaunchTest {
    /** Waiting for the main thread to come to rest, as the activity's scenario does, has no limit of its own. */
    @get:Rule(order = 0)
    val limit: Timeout = Timeout.seconds(600)

    @get:Rule(order = 1)
    val activity = ActivityScenarioRule(MainActivity::class.java)

    /** Runs JavaScript in the app's page and returns its JSON-encoded result. */
    private fun js(script: String): String {
        val done = CountDownLatch(1)
        val result = AtomicReference("null")
        activity.scenario.onActivity { app ->
            app.evaluateForTest(script) { value ->
                result.set(value)
                done.countDown()
            }
        }
        check(done.await(30, TimeUnit.SECONDS)) { "the page did not answer within 30 s" }
        return result.get()
    }

    private fun text(testId: String): String =
        js("(function () { var e = document.querySelector(\"[data-testid='$testId']\"); return e ? e.textContent : ''; })()")

    private fun pageState(): String = runCatching {
        js(
            "JSON.stringify({href: location.href, ready: document.readyState," +
                " status: (document.querySelector(\"[data-testid='engine-status']\") || {}).textContent," +
                " detail: (document.querySelector(\"[data-testid='engine-status']\") || {}).title," +
                " text: document.body ? document.body.innerText.slice(0, 400) : null})",
        )
    }.getOrElse { "unavailable ($it)" }

    /** Waits for [condition]; a failure says what the page was showing. An engine error fails at once. */
    private fun waitFor(what: String, timeoutMs: Long = 120_000, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (!condition()) {
            if (text("engine-status").contains("error", ignoreCase = true)) throw AssertionError("The engine reported an error while waiting for $what. Page: ${pageState()}")
            if (System.currentTimeMillis() > deadline) throw AssertionError("Timed out waiting for $what. Page: ${pageState()}")
            Thread.sleep(500)
        }
    }

    @Test
    fun engineStartsAndValidatesADrawing() {
        waitFor("the app page") { js("location.href.indexOf('/assets/index.html') >= 0") == "true" }
        waitFor("the engine") { text("engine-status").contains("runs on this device") }
        js("document.querySelector(\"[data-testid='template-benzene']\").click()")
        waitFor("the drawn template", 30_000) { text("phone-formula").contains("C6H6") }
    }

    /** The page of the game on screen, or nothing. */
    private fun page(): String =
        js("(function () { var e = document.querySelector(\"[data-testid='game']\"); return e ? e.dataset.screen : ''; })()").trim('"')

    private fun webView(view: View): WebView? = when (view) {
        is WebView -> view
        is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { webView(view.getChildAt(it)) }
        else -> null
    }

    /**
     * Puts a finger on the middle of an element until [arrived]. Unlike click() in JavaScript this is the player's own
     * doing: Back passes over whatever a page adds to its history without that.
     */
    private fun tap(testId: String, what: String, arrived: () -> Boolean) = waitFor(what) {
        val place = js(
            "(function () { var e = document.querySelector(\"[data-testid='$testId']\"); if (!e) return ''; var b = e.getBoundingClientRect();" +
                " return (b.left + b.width / 2) / innerWidth + ' ' + (b.top + b.height / 2) / innerHeight; })()",
        ).trim('"').split(' ').mapNotNull { it.toFloatOrNull() }
        if (place.size == 2 && !arrived()) {
            activity.scenario.onActivity { app ->
                val view = webView(app.window.decorView)!!
                val up = SystemClock.uptimeMillis()
                val down = up - 50
                for ((action, time) in listOf(MotionEvent.ACTION_DOWN to down, MotionEvent.ACTION_UP to up)) {
                    val event = MotionEvent.obtain(down, time, action, place[0] * view.width, place[1] * view.height, 0)
                    event.source = InputDevice.SOURCE_TOUCHSCREEN
                    view.dispatchTouchEvent(event)
                    event.recycle()
                }
            }
            Thread.sleep(2_000)
        }
        arrived()
    }

    private fun back() = activity.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }

    @Test
    fun theGameOpensAndBackMovesInsideIt() {
        waitFor("the way to the game") { js("document.querySelector(\"[data-testid='nav-play']\") !== null") == "true" }
        val drawing = InstrumentationRegistry.getArguments().getString("drawing", "plain")
        if (drawing == "software") activity.scenario.onActivity { app -> webView(app.window.decorView)!!.setLayerType(View.LAYER_TYPE_SOFTWARE, null) }
        // An emulator without graphics and sound cards has only stand-ins for them, and crashes a few seconds into the game's
        // 3D and music. The game goes on without either, as it does on a device that lacks them; browsers test both.
        if (drawing != "full") js(
            "(function (make) { delete window.AudioContext;" +
                " HTMLCanvasElement.prototype.getContext = function (kind) { return kind.indexOf('webgl') === 0 ? null : make.apply(this, arguments); }; })" +
                "(HTMLCanvasElement.prototype.getContext)",
        )
        js("document.querySelector(\"[data-testid='nav-play']\").click()")
        waitFor("the game") { page() == "portal" }
        tap("enter-lab", "the bench of a first visit") { page() == "studio" }
        back()
        waitFor("the lab, one step back", 30_000) { page() == "hub" }
        tap("game-nav-codex", "the Codex") { page() == "codex" }
        back()
        waitFor("the lab again", 30_000) { page() == "hub" }
        // Nothing is left to step back from, so this one leaves the app.
        back()
        val deadline = SystemClock.uptimeMillis() + 30_000
        while (activity.scenario.state != Lifecycle.State.DESTROYED) {
            check(SystemClock.uptimeMillis() < deadline) { "Back in the lab did not leave the app. Page: ${pageState()}" }
            Thread.sleep(200)
        }
    }
}
