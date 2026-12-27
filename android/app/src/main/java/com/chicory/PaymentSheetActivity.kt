package com.chicory

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import androidx.lifecycle.Lifecycle
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.ReactApplication
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.uimanager.ViewManager
import java.lang.ref.WeakReference

/**
 * The payment sheet (docs/PAYMENT-SHEET.md): a tapped `bitcoin:` or `lightning:` link opens over
 * the browser, or whichever app it was in, as a sheet to review and pay it, and that app is there
 * again as the sheet goes.
 *
 * It is a see-through activity in a task of its own, so what is behind it is the app the link was
 * tapped in and never the wallet, which may be open in its own task. Both activities draw from one
 * React Native, where src/sheet shares the one wallet between them.
 */
class PaymentSheetActivity : ReactActivity() {
  /** The link to pay, once checked. Null for a sheet with nothing to show, which goes at once. */
  private var request: String? = null
  private var sheet: PaymentSheetView? = null

  /** A payment is on its way, or the phone is asking for a fingerprint: off the screen, stay. */
  private var running = false

  /** A payment has just gone out: a stray touch must not take its answer away. */
  private var fixed = false

  /** JavaScript has drawn the sheet, and answers Back. */
  private var drawn = false

  override fun onCreate(savedInstanceState: Bundle?) {
    val fromRecents = intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
    // One Android builds again held a request from a moment its owner may not remember. The link is
    // still where it was, to tap again.
    if (savedInstanceState == null && !fromRecents) request = paymentLink(intent)
    // In split screen the wallet may be in view already, and takes the link itself.
    if (request != null && MainActivity.open()?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) == true) {
      openWallet(request)
      request = null
    }
    // React Native reads the launch link off whichever activity is in front. This one's goes to the
    // sheet alone (`getLaunchOptions`), or the wallet behind would open Send on it as well.
    setIntent(Intent(intent).setData(null))
    super.onCreate(savedInstanceState)
    still()
    if (request == null) {
      finishAndRemoveTask()
      return
    }
    current = WeakReference(this)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) setRecentsScreenshotEnabled(false)
  }

  /** React Native hands over its view here, which the sheet holds. */
  override fun setContentView(view: View?) {
    if (view == null) return
    val holder = PaymentSheetView(this) { if (fixed) sheet?.enter() else dismiss() }
    holder.draw(view)
    sheet = holder
    super.setContentView(holder)
  }

  /** Another link, tapped while the sheet is off the screen with a payment on its way. */
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(Intent(intent).setData(null))
    val next = paymentLink(intent) ?: return
    request = next
    tell(REQUEST, next)
  }

  override fun onStart() {
    super.onStart()
    sheet?.removeCallbacks(leaveUnseen)
    sheet?.enter()
    tell(SHOWN, true)
  }

  /**
   * Off the screen the sheet is finished with, unless it is waiting on a payment. Android 10 and
   * older cover it with a screen of their own to ask for the phone's passcode, so it waits then too.
   * It never waits longer than a payment window lasts.
   */
  override fun onStop() {
    super.onStop()
    tell(SHOWN, false)
    if (isChangingConfigurations) return
    if (running) sheet?.postDelayed(leaveUnseen, LONGEST_MS) else leaveUnseen.run()
  }

  private val leaveUnseen = Runnable {
    if (!shown() && !isFinishing) finishAndRemoveTask()
  }

  private fun shown() = lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

  /** Slides away, back to the app behind. With a payment on its way the sheet only leaves the screen. */
  fun dismiss() {
    val gone = {
      if (running) moveTaskToBack(true) else finishAndRemoveTask()
      still()
    }
    if (shown()) sheet?.leave(gone) ?: gone() else gone()
  }

  /** What JavaScript needs of the sheet for now (`running` and `fixed`). */
  fun hold(running: Boolean, fixed: Boolean) {
    drawn = true
    this.running = running
    this.fixed = fixed
    if (!running) leaveUnseen.run()
  }

  /** The whole wallet, in its own task, with `link` to open Send on if there is one. */
  fun openWallet(link: String?) {
    val wallet = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    if (link == null) wallet.setAction(Intent.ACTION_MAIN)
    else wallet.setAction(Intent.ACTION_VIEW).setData(Uri.parse(link))
    startActivity(wallet)
  }

  /** The sheet moves itself, so Android adds no movement of its own. */
  @Suppress("DEPRECATION")
  private fun still() = overridePendingTransition(0, 0)

  private fun tell(event: String, value: Any) {
    (application as ReactApplication).reactHost?.currentReactContext?.emitDeviceEvent(event, value)
  }

  override fun getMainComponentName(): String = "chicoryPaymentSheet"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
    object : WalletActivityDelegate(this, mainComponentName) {
      override fun getMainComponentName(): String? = if (request == null) null else super.getMainComponentName()

      override fun getLaunchOptions(): Bundle = Bundle().apply { putString("request", request) }

      // Not passed on: React Native would tell the wallet behind of the link too.
      override fun onNewIntent(intent: Intent?): Boolean = true

      // Told to the sheet alone, since React Native would offer it to the wallet behind as well.
      override fun onBackPressed(): Boolean {
        if (drawn) tell(BACK, true) else dismiss()
        return true
      }

      // The wallet behind goes on running as the sheet goes, so only the sheet is taken down.
      override fun onDestroy() {
        if (MainActivity.open() == null) super.onDestroy() else reactDelegate?.unloadApp()
      }
    }

  companion object {
    /** The events src/sheet/native.ts listens for. */
    const val REQUEST = "ChicoryPaymentSheetRequest"
    const val SHOWN = "ChicoryPaymentSheetShown"
    const val BACK = "ChicoryPaymentSheetBack"

    private const val LONGEST_MS = 180_000L

    private var current: WeakReference<PaymentSheetActivity>? = null

    fun open(): PaymentSheetActivity? = current?.get()?.takeUnless { it.isFinishing || it.isDestroyed }

    private fun paymentLink(intent: Intent): String? {
      val uri = intent.data ?: return null
      val payment = uri.scheme.equals("bitcoin", ignoreCase = true) || uri.scheme.equals("lightning", ignoreCase = true)
      return if (intent.action == Intent.ACTION_VIEW && payment) uri.toString() else null
    }
  }
}

/** What JavaScript asks of the sheet on the screen. With none, each call does nothing. */
class PaymentSheetModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "ChicoryPaymentSheet"

  // Block bodies on purpose: runOnUiThread returns a Boolean, and React Native refuses the whole
  // module if a method without a promise returns anything.

  @ReactMethod fun close() {
    UiThreadUtil.runOnUiThread { PaymentSheetActivity.open()?.dismiss() }
  }

  @ReactMethod fun hold(running: Boolean, fixed: Boolean) {
    UiThreadUtil.runOnUiThread { PaymentSheetActivity.open()?.hold(running, fixed) }
  }

  @ReactMethod fun openWallet(link: String?) {
    UiThreadUtil.runOnUiThread { PaymentSheetActivity.open()?.openWallet(link) }
  }
}

class PaymentSheetPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
    listOf(PaymentSheetModule(context))
  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
