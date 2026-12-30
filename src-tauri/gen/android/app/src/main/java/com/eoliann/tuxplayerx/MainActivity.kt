package com.eoliann.tuxplayerx

import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  private var webView: WebView? = null

  /** Camera cutout sizes in CSS pixels; the web interface keeps lists and buttons clear of it. */
  @Volatile private var cutoutJson = """{"top":0,"right":0,"bottom":0,"left":0}"""

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // A TV player: keep the screen on while the app is in front.
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    // Draw under the camera cutout on the short edges (the left/right side in landscape).
    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
      window.attributes = window.attributes.apply {
        layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      }
    }
    // The status and navigation bars are kept clear natively (they are hidden in landscape, so the content
    // then fills the screen). The camera cutout is not padded here: the video should run under it, so its
    // size goes to the web interface instead (see SafeArea below).
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val cutout = insets.getInsets(WindowInsetsCompat.Type.displayCutout())
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      val density = resources.displayMetrics.density
      fun css(cut: Int, bar: Int) = (maxOf(0, cut - bar) / density).toInt()
      cutoutJson = """{"top":${css(cutout.top, bars.top)},"right":${css(cutout.right, bars.right)},""" +
        """"bottom":${css(cutout.bottom, bars.bottom)},"left":${css(cutout.left, bars.left)}}"""
      webView?.post { webView?.evaluateJavascript("window.dispatchEvent(new Event('tux-safe-area'))", null) }
      WindowInsetsCompat.CONSUMED
    }
    applySystemBars(resources.configuration)
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    webView.addJavascriptInterface(SafeArea(), "TuxSafeArea")
    webView.addJavascriptInterface(ExternalLinks(), "TuxExternal")
    webView.addJavascriptInterface(ScreenOrientation(), "TuxScreen")
    webView.addJavascriptInterface(DeviceKind(), "TuxDevice")
  }

  inner class SafeArea {
    @JavascriptInterface
    fun insets(): String = cutoutJson
  }

  /** Opens https:// links (release pages, APK downloads) in the system browser; the desktop opener does not work on Android. */
  inner class ExternalLinks {
    @JavascriptInterface
    fun open(url: String): Boolean {
      val uri = Uri.parse(url.trim())
      if (uri.scheme != "https" || uri.host.isNullOrEmpty()) return false
      return try {
        startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
      } catch (e: ActivityNotFoundException) {
        false
      }
    }
  }

  /** TVs and TV boxes (no touchscreen) get a QR code instead of a web link. */
  inner class DeviceKind {
    @JavascriptInterface
    fun isTv(): Boolean =
      packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK) ||
        !packageManager.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN)
  }

  /** The player's fullscreen button: turns the screen to landscape (even with auto-rotate off), then releases it. */
  inner class ScreenOrientation {
    @JavascriptInterface
    fun setLandscape(landscape: Boolean) {
      runOnUiThread {
        requestedOrientation = if (landscape) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
      }
    }
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    applySystemBars(newConfig)
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) applySystemBars(resources.configuration)
  }

  /** Landscape (phone turned sideways, tablets, TVs): immersive full screen; a swipe shows the bars briefly. */
  private fun applySystemBars(config: Configuration) {
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    if (config.orientation == Configuration.ORIENTATION_LANDSCAPE) {
      controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(WindowInsetsCompat.Type.systemBars())
    } else {
      controller.show(WindowInsetsCompat.Type.systemBars())
    }
  }
}
