package com.chicory

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

internal object ReceiptAlerts {
    const val CHANNEL = "paired_wallet_activity"
    const val ALERT_ID = 2710
    const val TAP = "com.chicory.OPEN_RECEIPT"
    fun prefs(context: Context) = context.getSharedPreferences("paired_receipt_alerts", Context.MODE_PRIVATE)

    fun manager(context: Context): NotificationManager = context.getSystemService(NotificationManager::class.java)

    fun createChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL, "Paired wallet activity", NotificationManager.IMPORTANCE_DEFAULT)
            channel.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            manager(context).createNotificationChannel(channel)
        }
    }

    fun permitted(context: Context): Boolean {
        val manager = manager(context)
        return manager.areNotificationsEnabled() && (Build.VERSION.SDK_INT < 26 ||
            manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE)
    }

    fun handleTap(context: Context, intent: Intent) {
        if (intent.action != TAP) return
        val instance = intent.getStringExtra("receiptInstance") ?: return
        intent.removeExtra("receiptInstance")
        val prefs = prefs(context)
        if (prefs.getString("instance", null) == instance) {
            prefs.edit().putString("tap", instance).apply()
            ReceiptPushModule.changed()
        }
    }
}

class ReceiptPushService : PushService() {
    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
        val prefs = ReceiptAlerts.prefs(this)
        if (prefs.getString("instance", null) != instance) return
        val keys = endpoint.pubKeySet
        if (keys == null || !endpoint.url.startsWith("https://") || endpoint.url.length > 1000) {
            registrationError(instance)
            return
        }
        prefs.edit().putString("endpoint", endpoint.url).putString("p256dh", keys.pubKey)
            .putString("auth", keys.auth).remove("error").apply()
        ReceiptPushModule.changed()
    }

    override fun onMessage(message: PushMessage, instance: String) {
        if (ReceiptAlerts.prefs(this).getString("instance", null) != instance ||
            !message.decrypted || message.content.size !in 1..4096) return
        val type = runCatching { JSONObject(message.content.toString(Charsets.UTF_8)).optString("type") }.getOrNull()
        if (type != "chicory.receipt.v1" || !ReceiptAlerts.permitted(this)) return

        ReceiptAlerts.createChannel(this)
        val intent = Intent(this, MainActivity::class.java).setAction(ReceiptAlerts.TAP)
            .putExtra("receiptInstance", instance).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val open = PendingIntent.getActivity(this, instance.hashCode(), intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        @Suppress("DEPRECATION")
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, ReceiptAlerts.CHANNEL)
            else Notification.Builder(this)
        val alert = builder.setSmallIcon(R.drawable.ic_receipt_alert).setContentTitle("Chicory")
            .setContentText("Open Chicory to check Activity.").setVisibility(Notification.VISIBILITY_PRIVATE)
            .setAutoCancel(true).setContentIntent(open).build()
        ReceiptAlerts.manager(this).notify(ReceiptAlerts.ALERT_ID, alert)
    }

    private fun registrationError(instance: String) {
        val prefs = ReceiptAlerts.prefs(this)
        if (prefs.getString("instance", null) == instance) {
            prefs.edit().putString("error", "The push distributor could not register this phone.").apply()
            ReceiptPushModule.changed()
        }
    }

    override fun onRegistrationFailed(reason: FailedReason, instance: String) = registrationError(instance)

    override fun onUnregistered(instance: String) {
        val prefs = ReceiptAlerts.prefs(this)
        if (prefs.getString("instance", null) != instance) return
        val scope = prefs.getString("scope", null) ?: return
        ReceiptPushModule.removeLocal(this, scope, true)
    }
}
