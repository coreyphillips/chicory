package com.chicory

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.uimanager.ViewManager

/**
 * The payment window (docs/BACKGROUND-PAYMENTS.md): a few minutes in which the wallet stays
 * connected after the app leaves the front, while a payment is on its way or a request is waiting
 * to be paid.
 *
 * Without it Android stops the wallet twice over. React Native pauses its timers as the activity
 * pauses, and from Android 15 the system cuts the app's network five seconds after it leaves the
 * screen (`dumpsys netpolicy` shows the uid blocked by APP_BACKGROUND), so the link to the primary
 * dies with the payment on it (#68). A foreground service keeps the network, and a headless task
 * inside it keeps the timers.
 *
 * JavaScript decides when there is something to wait for (src/services/paymentWindow.ts). It asks
 * for the window as the app pauses, and the service starts once the activity has really stopped,
 * so a permission prompt or the share sheet over the app starts nothing.
 */
internal object PaymentWindow {
    /** The headless task src/services/paymentWindow.ts registers. */
    const val TASK = "ChicoryPaymentWindow"

    /**
     * Android gives a short service about three minutes, then calls onTimeout and, if it is still
     * running, treats the app as hung. The task is ended here first, on every Android version.
     */
    const val LIMIT_MS = 170_000L

    const val WAITING_CHANNEL = "payment_window"
    const val RECEIVED_CHANNEL = "payment_received"
    const val WAITING_ID = 2711
    const val RECEIVED_ID = 2712
    const val TITLE = "title"
    const val BODY = "body"

    fun manager(context: Context): NotificationManager =
        context.getSystemService(NotificationManager::class.java)

    fun builder(context: Context, channel: String): Notification.Builder {
        @Suppress("DEPRECATION")
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(context, channel)
            else Notification.Builder(context)
        // The launcher's own intent, so a tap brings the wallet back as it was left.
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
        if (launch != null) builder.setContentIntent(
            PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        return builder.setSmallIcon(R.drawable.ic_receipt_alert)
    }

    fun createChannel(context: Context, id: String, name: String, importance: Int) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(id, name, importance)
        channel.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        if (importance <= NotificationManager.IMPORTANCE_LOW) channel.setShowBadge(false)
        manager(context).createNotificationChannel(channel)
    }
}

/**
 * Holds the window open. It runs only beside a wallet that is already running: it never starts
 * React Native by itself, is never restarted, and goes with the app when it is swiped away
 * (`stopWithTask`).
 */
class PaymentWindowService : HeadlessJsTaskService() {
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            PaymentWindow.createChannel(this, PaymentWindow.WAITING_CHANNEL, "Payments in progress",
                NotificationManager.IMPORTANCE_LOW)
            val notification = PaymentWindow.builder(this, PaymentWindow.WAITING_CHANNEL)
                .setContentTitle(intent?.getStringExtra(PaymentWindow.TITLE))
                .setContentText(intent?.getStringExtra(PaymentWindow.BODY))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(true)
                .setWhen(System.currentTimeMillis() + PaymentWindow.LIMIT_MS)
                .setUsesChronometer(true)
                .setChronometerCountDown(true)
                .build()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
                startForeground(PaymentWindow.WAITING_ID, notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE)
            else startForeground(PaymentWindow.WAITING_ID, notification)
        } catch (_: RuntimeException) {
            // Android refuses a foreground service once the app has been away a while. The wallet
            // then waits for the app to come back, as it does without a window.
            stopSelf()
            return START_NOT_STICKY
        }
        if (reactContext == null) stopSelf()
        else startTask(HeadlessJsTaskConfig(PaymentWindow.TASK, Arguments.createMap(), PaymentWindow.LIMIT_MS, true))
        return START_NOT_STICKY
    }

    // Android 14, then Android 15 and later. The task has ended by now unless the phone was busy.
    override fun onTimeout(startId: Int) = stopSelf()
    override fun onTimeout(startId: Int, fgsType: Int) = stopSelf()
}

class PaymentWindowModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    // Both are touched on the main thread alone.
    private var watched: LifecycleOwner? = null
    private var watcher: DefaultLifecycleObserver? = null

    override fun getName() = "ChicoryPaymentWindow"

    // Each method has a block body on purpose: runOnUiThread returns a Boolean, and React Native
    // refuses the whole module if a method without a promise returns anything.

    /** Opens the window once the app is off the screen, or now if it already is. */
    @ReactMethod fun open(title: String, body: String) {
        UiThreadUtil.runOnUiThread {
            forget()
            val activity = context.currentActivity ?: MainActivity.open()
            val owner = activity as? LifecycleOwner ?: return@runOnUiThread
            when {
                // Back in front before the request got here.
                owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) -> Unit
                owner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) -> watch(owner, title, body)
                else -> start(activity, title, body)
            }
        }
    }

    /** Nothing is left to wait for before the app went off the screen. */
    @ReactMethod fun cancel() {
        UiThreadUtil.runOnUiThread { forget() }
    }

    /**
     * A payment that arrived while the app was away. The amount is for the phone's owner alone:
     * a locked phone shows only the title.
     */
    @ReactMethod fun received(title: String, body: String) {
        UiThreadUtil.runOnUiThread {
            val manager = PaymentWindow.manager(context)
            if (!manager.areNotificationsEnabled()) return@runOnUiThread
            PaymentWindow.createChannel(context, PaymentWindow.RECEIVED_CHANNEL, "Payments received",
                NotificationManager.IMPORTANCE_DEFAULT)
            fun words() = PaymentWindow.builder(context, PaymentWindow.RECEIVED_CHANNEL)
                .setContentTitle(title).setAutoCancel(true)
            val notification = words().setContentText(body).setVisibility(Notification.VISIBILITY_PRIVATE)
                .setPublicVersion(words().build()).build()
            manager.notify(PaymentWindow.RECEIVED_ID, notification)
        }
    }

    /** The app is in front, where the wallet says it itself. */
    @ReactMethod fun clearReceived() {
        UiThreadUtil.runOnUiThread { PaymentWindow.manager(context).cancel(PaymentWindow.RECEIVED_ID) }
    }

    private fun watch(owner: LifecycleOwner, title: String, body: String) {
        val observer = object : DefaultLifecycleObserver {
            override fun onResume(owner: LifecycleOwner) = forget()
            override fun onStop(owner: LifecycleOwner) {
                forget()
                (owner as? Activity)?.let { start(it, title, body) }
            }
        }
        watched = owner
        watcher = observer
        owner.lifecycle.addObserver(observer)
    }

    private fun forget() {
        watcher?.let { watched?.lifecycle?.removeObserver(it) }
        watched = null
        watcher = null
    }

    private fun start(activity: Activity, title: String, body: String) {
        // An activity on its way out takes the wallet with it, unless it is the payment sheet
        // leaving a wallet that is open behind it.
        if (activity.isFinishing && MainActivity.open() == null) return
        try {
            // A plain start, which Android allows for a moment after the app leaves the screen. It
            // carries no promise to be in the foreground by a deadline, so a window that turns out
            // not to be needed can stop without Android calling that a crash.
            context.startService(Intent(context, PaymentWindowService::class.java)
                .putExtra(PaymentWindow.TITLE, title).putExtra(PaymentWindow.BODY, body))
        } catch (_: IllegalStateException) {
            // Too late to start one. The wallet waits for the app to come back.
        }
    }

    override fun invalidate() {
        UiThreadUtil.runOnUiThread { forget() }
        super.invalidate()
    }
}

class PaymentWindowPackage : ReactPackage {
    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
        listOf(PaymentWindowModule(context))
    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
