package com.chicory

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.provider.Settings

/**
 * Whether an activity is made with a request already dealt with (docs/TAP-TO-PAY.md). Android keeps
 * the intent an activity was first made with, and hands it over each time it makes that activity
 * again.
 *
 * Mostly it says so: it brings the state the activity had saved, or marks the intent as one from
 * Recents. After an update of the app Android 17 puts an open one back with neither. So the phone
 * keeps which request an activity was last made with, and in which task. A new tap of the same link
 * goes to the activity that is there (`onNewIntent`) or gets a task of its own. Tasks are counted
 * anew each time the phone starts, so that is part of it, and of the request itself only a hash is.
 *
 * In an app that is running, an activity is only ever made for something new.
 */
internal object LaunchRequest {
  private val made = mutableSetOf<String>()

  fun isOld(activity: Context, intent: Intent, task: Int, state: Bundle?): Boolean {
    val name = activity.javaClass.name
    val first = made.add(name)
    if (state != null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return true
    if (intent.data == null && intent.action != ReceiptAlerts.TAP) return false
    val boot = Settings.Global.getInt(activity.contentResolver, Settings.Global.BOOT_COUNT, 0)
    val request = "$boot $task ${intent.filterHashCode()}"
    val kept = activity.getSharedPreferences("launch_requests", Context.MODE_PRIVATE)
    if (first && kept.getString(name, null) == request) return true
    // On disk before the request is handed on: the app can end at any moment after that.
    kept.edit().putString(name, request).commit()
    return false
  }

  /** As if the app had ended, for a test. */
  internal fun forget() = made.clear()
}
