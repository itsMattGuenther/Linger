package io.github.itsmattguenther.linger

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.lang.ref.WeakReference

class MainActivity : TauriActivity() {
  private var webView: WebView? = null

  // A video in a conversation, full screen (#1050, FullScreen.kt): over the
  // whole app on black, with the phone's bars hidden until a swipe brings
  // them back for a moment. Turning the phone needs nothing more: the
  // manifest keeps the screen through it. Back leaves full screen instead
  // of going back in the page.
  private var fullScreenFrame: FrameLayout? = null
  private val leaveFullScreen: OnBackPressedCallback = object : OnBackPressedCallback(true) {
    override fun handleOnBackPressed() {
      fullScreen.leave()
    }
  }
  private val fullScreen: FullScreenView<View> = FullScreenView(
    put = { view ->
      val frame = FrameLayout(this).apply {
        setBackgroundColor(Color.BLACK)
        addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
      }
      (window.decorView as ViewGroup).addView(
        frame,
        FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
      )
      fullScreenFrame = frame
      // Light icons over the black, whatever the page's theme: Daylight's
      // dark ones would be lost there when a swipe brings the bars back.
      SystemBars.video(this, true)
      bars().apply {
        systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        hide(WindowInsetsCompat.Type.systemBars())
      }
      // Added last, so it comes before wry's, which goes back in the page.
      onBackPressedDispatcher.addCallback(this, leaveFullScreen)
    },
    take = { view ->
      leaveFullScreen.remove()
      fullScreenFrame?.let { frame ->
        (window.decorView as ViewGroup).removeView(frame)
        frame.removeView(view)
      }
      fullScreenFrame = null
      bars().show(WindowInsetsCompat.Type.systemBars())
      SystemBars.video(this, false)
    },
  )

  private fun bars() = WindowCompat.getInsetsController(window, window.decorView)

  // The call bar's Mute, Unmute and Leave (#429, VoiceCallService): to the
  // page, which acts on them as on its own buttons (app/list/ListWindow.tsx).
  private val callBar = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      val what = when (intent.action) {
        VoiceCallService.MUTE -> "mute"
        VoiceCallService.UNMUTE -> "unmute"
        VoiceCallService.LEAVE -> "leave"
        else -> return
      }
      webView?.evaluateJavascript("window.dispatchEvent(new CustomEvent('linger:callbar', { detail: '$what' }))", null)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // Drawn under the phone's bars, with light icons on the navy Linger
    // opens on (#965, themes.xml), whatever the phone's own dark mode says;
    // the page turns them dark on Daylight's paper when it says (SystemBars).
    // Every page starts on that navy, a screen Android rebuilt included:
    // wry builds its web view afresh then (`CreateWebView` in its android
    // mod.rs), so the page loads again and says its theme again.
    SystemBars.draw(this, false)
    // Sign-ins are kept in the Android Keystore (src-tauri/src/secrets.rs),
    // which needs the app's context set up for Rust. tao does that in
    // super.onCreate; setting it up a second time aborted the app as it
    // opened, from Tauri 2.12 (#850, scripts/android-jni.test.mjs).
    super.onCreate(savedInstanceState)
    VoiceCallService.activity = WeakReference(this)
    PushBridge.activity = WeakReference(this)
    AgeCheck.activity = WeakReference(this)
    LocalNetwork.activity = WeakReference(this)
    SystemBars.activity = WeakReference(this)
    val actions = IntentFilter().apply {
      addAction(VoiceCallService.MUTE)
      addAction(VoiceCallService.UNMUTE)
      addAction(VoiceCallService.LEAVE)
    }
    ContextCompat.registerReceiver(this, callBar, actions, ContextCompat.RECEIVER_NOT_EXPORTED)
    // A share that started Linger (#785). Not again when Android rebuilds the
    // screen (a turn of the phone), which hands back the same intent.
    if (savedInstanceState == null) {
      takeShare(intent)
      if (PushBridge.tapped(intent)) pushOpened()
    }
  }

  // A share to Linger while it's running (#785): the activity is `singleTask`,
  // so the share comes here instead of starting another copy of the app.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    val tapped = PushBridge.tapped(intent)
    // A share or a tapped notification opens something in the page: a video
    // left full screen would hide it (#1050).
    if (tapped || SharedInbox.isShare(intent)) fullScreen.leave()
    takeShare(intent)
    if (tapped) pushOpened()
  }

  // A tapped notification (#830, LingerMessagingService): the page asks which
  // conversation (push_opened) and opens it. A page still loading asks when it
  // starts, so nothing is lost if this arrives first.
  private fun pushOpened() {
    webView?.evaluateJavascript("window.dispatchEvent(new Event('linger:push-opened'))", null)
  }

  // On screen, the app shows what arrives itself; a notification then would
  // say it twice (PushBridge.inFront).
  override fun onResume() {
    super.onResume()
    PushBridge.inFront = true
  }

  override fun onPause() {
    PushBridge.inFront = false
    super.onPause()
  }

  // The answers to the asks the page waits on: notifications (#830,
  // PushBridge.ask), and reaching a server on the phone's own network (#842,
  // LocalNetwork.state).
  override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
    when (requestCode) {
      PushBridge.ASK -> {
        if (granted) LingerMessagingService.channels(this)
        val state = if (granted) "granted" else "denied"
        webView?.evaluateJavascript("window.dispatchEvent(new CustomEvent('linger:push-permission', { detail: '$state' }))", null)
      }
      LocalNetwork.ASK -> {
        LocalNetwork.answered()
        // No answer at all is Android dropping the ask (another was up), not
        // the person saying no: the page asks again next time.
        val state = if (granted) "granted" else if (grantResults.isEmpty()) "unanswered" else "denied"
        webView?.evaluateJavascript("window.dispatchEvent(new CustomEvent('linger:local-network', { detail: '$state' }))", null)
      }
    }
  }

  // Into the inbox (SharedInbox), then the page is told to look
  // (core/shareInbox.ts, ANDROID_SHARED). A page still loading looks when it
  // starts, so nothing is lost if this arrives first.
  private fun takeShare(intent: Intent?) {
    if (intent == null || !SharedInbox.isShare(intent)) return
    SharedInbox.take(this, intent) {
      webView?.evaluateJavascript("window.dispatchEvent(new Event('linger:shared'))", null)
    }
  }

  // Linger sizes its own text, lines and rows by the phone's Font size
  // (src-tauri/src/phone_text.rs, core/phone.ts). Left on, the web view would
  // enlarge fonts and line spacing by itself and nothing around them, and cut
  // the words in half. Pinch and double-tap zoom are off too (#689): a zoomed
  // screen is wider than the phone and drags sideways. next.html's viewport
  // says the same; this holds whatever the web view makes of the viewport.
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.settings.textZoom = 100
    webView.settings.setSupportZoom(false)
    // A new web view: whatever the old one had full screen goes.
    fullScreen.leave()
    this.webView = webView
    // Full screen for its videos (#1050). wry sets its chrome client after
    // this, in the same turn of the main thread (`CreateWebView` in its
    // android main_pipe.rs), so ours goes around it on the next turn. A web
    // view too old to hand wry's back keeps wry's as it is.
    Handler(Looper.getMainLooper()).post {
      if (this.webView !== webView) return@post
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.GET_WEB_CHROME_CLIENT)) return@post
      val wry = WebViewCompat.getWebChromeClient(webView) ?: return@post
      if (wry !is FullScreenChromeClient) webView.webChromeClient = FullScreenChromeClient(wry, fullScreen)
    }
  }

  // The page, and any call in it, ends with the app's one screen: the bar
  // goes too.
  override fun onDestroy() {
    fullScreen.leave()
    unregisterReceiver(callBar)
    VoiceCallService.update(applicationContext, null, false, false)
    webView = null
    super.onDestroy()
  }
}
