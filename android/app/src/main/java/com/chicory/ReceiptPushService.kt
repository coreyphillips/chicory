package com.chicory

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import java.math.BigDecimal
import java.text.NumberFormat
import java.util.Locale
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

    // A delayed distributor callback may run on a different thread from the Settings toggle.
    @Synchronized fun setShowDetails(context: Context, scope: String, show: Boolean): Boolean {
        val prefs = prefs(context)
        if (prefs.getString("scope", null) != scope) return false
        prefs.edit().putBoolean("showDetails", show).apply()
        if (!show) manager(context).cancel(ALERT_ID)
        return true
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

private data class ReceiptText(val title: String, val body: String)
private val genericReceipt = ReceiptText("Payment received", "Your Umbrel wallet received a payment.")

private fun JSONObject.positiveInteger(key: String): Long? = when (val number = opt(key)) {
    is Int -> number.toLong()
    is Long -> number
    else -> null
}?.takeIf { it in 1L..9_007_199_254_740_991L }

// Match the Umbrel wallet's formatSats and satsToBtcString without starting the wallet.
private fun receiptAmount(sats: Long, format: Any?): String {
    if (format == "btc") return "${BigDecimal.valueOf(sats, 8).stripTrailingZeros().toPlainString()} BTC"
    if (format == "sats" || format == "symbol") {
        val number = NumberFormat.getIntegerInstance(Locale.US).format(sats)
        return if (format == "symbol") "₿$number" else "$number sats"
    }
    // Older hosts send the amount without a display preference.
    val unit = if (sats == 1L) "sat" else "sats"
    return "${NumberFormat.getIntegerInstance().format(sats)} $unit"
}

// Units of an asset come as the Umbrel has written them, with the asset's own name for
// them: one short line, which cannot turn the words after it around.
private val unwritable = setOf(CharCategory.CONTROL, CharCategory.FORMAT,
    CharCategory.LINE_SEPARATOR, CharCategory.PARAGRAPH_SEPARATOR)
private fun JSONObject.unitsReceived(): String? = (opt("amountText") as? String)?.trim()
    ?.takeIf { text -> text.length in 1..40 && text.none { it.category in unwritable } }
    ?.let { "\u2068$it\u2069" }

private fun receiptText(details: JSONObject?): ReceiptText {
    val count = details?.positiveInteger("count") ?: return genericReceipt
    val method = details.opt("method")
    val title = if (count == 1L) {
        when (method) {
            "lightning" -> "Lightning payment received"
            "bitcoin" -> "Bitcoin payment confirmed"
            "direct-funding" -> "Direct funding received"
            else -> genericReceipt.title
        }
    } else {
        val label = when (method) {
            "lightning" -> "Lightning payments received"
            "bitcoin" -> "Bitcoin payments confirmed"
            "direct-funding" -> "direct funding payments received"
            else -> "payments received"
        }
        "${NumberFormat.getIntegerInstance().format(count)} $label"
    }
    val amount = details.positiveInteger("amountSats")?.let { receiptAmount(it, details.opt("amountFormat")) }
        ?: details.unitsReceived()
    val body = if (amount == null) {
        if (count == 1L) genericReceipt.body else "Open Activity to see the individual payments."
    } else {
        val suffix = if (count == 1L) "received." else "received in total."
        "$amount $suffix"
    }
    return ReceiptText(title, body)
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

    override fun onMessage(message: PushMessage, instance: String) = synchronized(ReceiptAlerts) {
        val prefs = ReceiptAlerts.prefs(this)
        if (prefs.getString("instance", null) != instance ||
            !message.decrypted || message.content.size !in 1..4096) return@synchronized
        val payload = runCatching { JSONObject(message.content.toString(Charsets.UTF_8)) }.getOrNull() ?: return@synchronized
        if (payload.opt("type") != "chicory.receipt.v1" || !ReceiptAlerts.permitted(this)) return@synchronized
        val text = if (prefs.getBoolean("showDetails", false)) receiptText(payload.optJSONObject("receipt")) else genericReceipt

        ReceiptAlerts.createChannel(this)
        val intent = Intent(this, MainActivity::class.java).setAction(ReceiptAlerts.TAP)
            .putExtra("receiptInstance", instance).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val open = PendingIntent.getActivity(this, instance.hashCode(), intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        fun notification(words: ReceiptText): Notification.Builder {
            @Suppress("DEPRECATION")
            val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, ReceiptAlerts.CHANNEL)
                else Notification.Builder(this)
            return builder.setSmallIcon(R.drawable.ic_receipt_alert).setContentTitle(words.title)
                .setContentText(words.body).setAutoCancel(true).setContentIntent(open)
        }
        val alert = notification(text).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(notification(genericReceipt).build()).build()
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
