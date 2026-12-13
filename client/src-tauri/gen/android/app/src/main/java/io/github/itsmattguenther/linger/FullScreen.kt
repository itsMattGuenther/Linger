package io.github.itsmattguenther.linger

import android.graphics.Bitmap
import android.net.Uri
import android.os.Message
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebStorage
import android.webkit.WebView

/**
 * What's over the whole screen (#1050): a video in a conversation the person
 * sent full screen, and the web view's word to say when that's over. Only one
 * at a time. No Android in it, so the unit test runs it (FullScreenTest):
 * [put] puts a view over the app and [take] takes it off again.
 */
class FullScreenView<V>(private val put: (V) -> Unit, private val take: (V) -> Unit) {
  private var showing: Pair<V, () -> Unit>? = null

  /** Whether something is full screen now. */
  val up: Boolean
    get() = showing != null

  /**
   * The web view asks for [view] over everything, and [ended] tells it when
   * that's over. A second ask while one is up is turned down at once, which
   * is what the web view expects of a screen that can't show it.
   */
  fun show(view: V, ended: () -> Unit) {
    if (showing != null) {
      ended()
      return
    }
    showing = view to ended
    put(view)
  }

  /**
   * Back to the conversation: the player's own button or the page (the web
   * view's onHideCustomView), Back, or a new web view. Whichever comes first;
   * the web view hears it once, even when hearing it makes it say so again.
   */
  fun leave() {
    val (view, ended) = showing ?: return
    showing = null
    take(view)
    ended()
  }
}

/**
 * wry's chrome client with full screen turned on (#1050). wry's own
 * (generated/RustWebChromeClient.kt) ends every ask for full screen the moment
 * it comes, so a video's full screen button did nothing on Android. It's a
 * final class and wry sets it after MainActivity.onWebViewCreate, so
 * MainActivity puts this around it once it's set.
 *
 * Everything else goes to wry's: the microphone and camera asks (voice and
 * screen sharing), the file picker (attachments), alerts, the console and the
 * page's title. Every method WebChromeClient has is passed on, so a wry that
 * starts handling one more keeps working (FullScreenTest checks the list).
 */
@Suppress("OVERRIDE_DEPRECATION", "DEPRECATION")
class FullScreenChromeClient(
  private val wry: WebChromeClient,
  private val full: FullScreenView<View>,
) : WebChromeClient() {
  override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
    if (view == null) {
      callback?.onCustomViewHidden()
      return
    }
    full.show(view) { callback?.onCustomViewHidden() }
  }

  override fun onShowCustomView(view: View?, requestedOrientation: Int, callback: CustomViewCallback?) {
    onShowCustomView(view, callback)
  }

  override fun onHideCustomView() {
    full.leave()
  }

  override fun onProgressChanged(view: WebView?, newProgress: Int) =
    wry.onProgressChanged(view, newProgress)

  override fun onReceivedTitle(view: WebView?, title: String?) =
    wry.onReceivedTitle(view, title)

  override fun onReceivedIcon(view: WebView?, icon: Bitmap?) =
    wry.onReceivedIcon(view, icon)

  override fun onReceivedTouchIconUrl(view: WebView?, url: String?, precomposed: Boolean) =
    wry.onReceivedTouchIconUrl(view, url, precomposed)

  override fun onCreateWindow(view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message?): Boolean =
    wry.onCreateWindow(view, isDialog, isUserGesture, resultMsg)

  override fun onRequestFocus(view: WebView?) =
    wry.onRequestFocus(view)

  override fun onCloseWindow(window: WebView?) =
    wry.onCloseWindow(window)

  override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean =
    wry.onJsAlert(view, url, message, result)

  override fun onJsConfirm(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean =
    wry.onJsConfirm(view, url, message, result)

  override fun onJsPrompt(view: WebView?, url: String?, message: String?, defaultValue: String?, result: JsPromptResult?): Boolean =
    wry.onJsPrompt(view, url, message, defaultValue, result)

  override fun onJsBeforeUnload(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean =
    wry.onJsBeforeUnload(view, url, message, result)

  override fun onExceededDatabaseQuota(
    url: String?,
    databaseIdentifier: String?,
    quota: Long,
    estimatedDatabaseSize: Long,
    totalQuota: Long,
    quotaUpdater: WebStorage.QuotaUpdater?,
  ) = wry.onExceededDatabaseQuota(url, databaseIdentifier, quota, estimatedDatabaseSize, totalQuota, quotaUpdater)

  override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback?) =
    wry.onGeolocationPermissionsShowPrompt(origin, callback)

  override fun onGeolocationPermissionsHidePrompt() =
    wry.onGeolocationPermissionsHidePrompt()

  override fun onPermissionRequest(request: PermissionRequest?) =
    wry.onPermissionRequest(request)

  override fun onPermissionRequestCanceled(request: PermissionRequest?) =
    wry.onPermissionRequestCanceled(request)

  override fun onJsTimeout(): Boolean =
    wry.onJsTimeout()

  override fun onConsoleMessage(message: String?, lineNumber: Int, sourceID: String?) =
    wry.onConsoleMessage(message, lineNumber, sourceID)

  override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean =
    wry.onConsoleMessage(consoleMessage)

  override fun getDefaultVideoPoster(): Bitmap? =
    wry.defaultVideoPoster

  override fun getVideoLoadingProgressView(): View? =
    wry.videoLoadingProgressView

  override fun getVisitedHistory(callback: ValueCallback<Array<String>>?) =
    wry.getVisitedHistory(callback)

  override fun onShowFileChooser(
    webView: WebView?,
    filePathCallback: ValueCallback<Array<Uri>>?,
    fileChooserParams: FileChooserParams?,
  ): Boolean = wry.onShowFileChooser(webView, filePathCallback, fileChooserParams)
}
