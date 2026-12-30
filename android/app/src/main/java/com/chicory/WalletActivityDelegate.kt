package com.chicory

import com.facebook.react.ReactActivity
import com.facebook.react.defaults.DefaultReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled

/**
 * One React Native runs both of the app's activities, the wallet and the payment sheet, and takes
 * whichever resumed last as its own. In split screen the two can be on screen together, and the one
 * left behind pauses after the other has resumed. React Native calls that a mistake and stops the
 * app, so a pause is passed on only by the activity it holds.
 */
open class WalletActivityDelegate(private val host: ReactActivity, component: String) :
  DefaultReactActivityDelegate(host, component, fabricEnabled) {

  override fun onPause() {
    val held = reactHost?.currentReactContext?.currentActivity
    if (held == null || held === host) super.onPause()
  }
}
