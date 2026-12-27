package com.chicory

import android.app.AlertDialog
import android.content.Context
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.uimanager.ViewManager
import java.lang.ref.WeakReference
import java.util.UUID
import org.unifiedpush.android.connector.UnifiedPush

class ReceiptPushModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    override fun getName() = "ChicoryReceiptAlerts"
    private val prefs get() = ReceiptAlerts.prefs(context)
    private var selection: AlertDialog? = null
    private var selecting: String? = null

    override fun initialize() {
        super.initialize()
        runtime = WeakReference(context)
    }

    override fun invalidate() {
        if (runtime?.get() === context) runtime = null
        super.invalidate()
    }

    companion object {
        @Volatile private var runtime: WeakReference<ReactApplicationContext>? = null

        // The service persists changes even when React is absent. Wake only an existing listener.
        fun changed() {
            runtime?.get()?.takeIf { it.hasActiveReactInstance() }?.emitDeviceEvent("ChicoryReceiptChanged")
        }

        fun removeLocal(context: Context, scope: String, pending: Boolean) = synchronized(ReceiptAlerts) {
            val prefs = ReceiptAlerts.prefs(context)
            val edit = prefs.edit()
            if (prefs.getString("scope", null) == scope) {
                listOf("scope", "instance", "vapid", "endpoint", "auth", "p256dh", "tap", "error", "showDetails").forEach { edit.remove(it) }
                ReceiptAlerts.manager(context).cancel(ReceiptAlerts.ALERT_ID)
                edit.putBoolean("remove:$scope", pending)
            }
            if (!pending) edit.remove("remove:$scope")
            edit.apply()
            changed()
        }
    }

    private fun run(promise: Promise, block: () -> Unit) {
        UiThreadUtil.runOnUiThread {
            try { block() } catch (e: Exception) { promise.reject("PUSH", "Could not update the notification distributor.", e) }
        }
    }

    @ReactMethod fun read(scope: String, promise: Promise) = run(promise) {
        val enabled = prefs.getString("scope", null) == scope
        val result = Arguments.createMap()
        result.putBoolean("enabled", enabled)
        result.putBoolean("removePending", prefs.getBoolean("remove:$scope", false))
        if (enabled) {
            val showDetails = prefs.getBoolean("showDetails", false)
            result.putBoolean("showDetails", showDetails)
            val tap = prefs.getString("tap", null)
            result.putBoolean("tap", tap != null && tap == prefs.getString("instance", null))
            if (tap != null) prefs.edit().remove("tap").apply()
            result.putString("error", prefs.getString("error", null))
            val url = prefs.getString("endpoint", null)
            if (url != null) {
                val keys = Arguments.createMap()
                keys.putString("p256dh", prefs.getString("p256dh", null))
                keys.putString("auth", prefs.getString("auth", null))
                val subscription = Arguments.createMap()
                subscription.putString("provider", "unifiedpush")
                subscription.putString("endpoint", url)
                subscription.putMap("keys", keys)
                if (showDetails) subscription.putBoolean("showDetails", true)
                result.putMap("subscription", subscription)
            }
        }
        promise.resolve(result)
    }

    @ReactMethod fun setShowDetails(scope: String, show: Boolean, promise: Promise) = run(promise) {
        if (!ReceiptAlerts.setShowDetails(context, scope, show)) {
            promise.reject("SESSION", "Enable notifications for this paired wallet first.")
            return@run
        }
        changed()
        promise.resolve(null)
    }

    @ReactMethod fun enable(scope: String, vapid: String?, promise: Promise) = run(promise) {
        if (vapid == null) {
            promise.reject("NO_PROVIDER", "Configure web push on Umbrel to enable Android notifications.")
            return@run
        }
        val activity = context.currentActivity
        val active = prefs.getString("scope", null)
        if (active != null && active != scope) {
            promise.reject("SESSION", "Turn off payment notifications in your other paired wallet first.")
            return@run
        }
        if (activity == null || selection != null) {
            promise.reject("SESSION", "Finish the current notification setup first.")
            return@run
        }
        ReceiptAlerts.createChannel(context)
        if (!ReceiptAlerts.permitted(context)) {
            promise.reject("PERMISSION", "Allow Chicory notifications in Android Settings.")
            return@run
        }
        val packages = UnifiedPush.getDistributors(context).sorted()
        if (packages.isEmpty()) {
            promise.reject("NO_DISTRIBUTOR", "Install a UnifiedPush distributor, then try again.")
            return@run
        }
        val pm = context.packageManager
        val labels = packages.map { pkg ->
            val name = runCatching { pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString() }.getOrDefault(pkg)
            if (name == pkg) pkg else "$name\n$pkg"
        }
        selecting = scope
        selection = AlertDialog.Builder(activity).setTitle("Choose a push distributor")
            .setItems(labels.toTypedArray()) { _, index ->
                try {
                    UnifiedPush.saveDistributor(context, packages[index])
                    val instance = UUID.randomUUID().toString()
                    prefs.edit().putString("scope", scope).putString("instance", instance)
                        .putString("vapid", vapid).remove("remove:$scope").remove("error").apply()
                    UnifiedPush.register(context, instance, "Chicory", vapid)
                    promise.resolve(null)
                } catch (e: Exception) {
                    removeLocal(context, scope, true)
                    promise.reject("REGISTER", "The distributor could not register Chicory.", e)
                }
            }
            .setOnCancelListener { promise.reject("CANCELLED", "Notification setup cancelled.") }
            .setOnDismissListener { selecting = null; selection = null }.show()
    }

    @ReactMethod fun resume(scope: String, vapid: String?, promise: Promise) = run(promise) {
        if (prefs.getString("scope", null) == scope) {
            val instance = prefs.getString("instance", null)
            if (instance != null && ReceiptAlerts.permitted(context)) {
                val previous = prefs.getString("vapid", null)
                if (vapid != null && previous != vapid) {
                    // A restricted endpoint must be replaced if the host rotates its VAPID identity.
                    val replacement = UUID.randomUUID().toString()
                    prefs.edit().putString("instance", replacement).putString("vapid", vapid)
                        .remove("endpoint").remove("p256dh").remove("auth").remove("tap").apply()
                    UnifiedPush.register(context, replacement, "Chicory", vapid)
                    UnifiedPush.unregister(context, instance)
                } else {
                    UnifiedPush.register(context, instance, "Chicory", previous)
                }
            } else {
                removeLocal(context, scope, true)
                if (instance != null) UnifiedPush.unregister(context, instance)
            }
        }
        promise.resolve(null)
    }

    @ReactMethod fun disable(scope: String, pending: Boolean, promise: Promise) = run(promise) {
        if (selecting == scope) selection?.cancel()
        val instance = if (prefs.getString("scope", null) == scope) prefs.getString("instance", null) else null
        removeLocal(context, scope, pending)
        if (instance != null) UnifiedPush.unregister(context, instance)
        promise.resolve(null)
    }

    @ReactMethod fun acknowledge(scope: String, promise: Promise) = run(promise) {
        prefs.edit().remove("remove:$scope").apply()
        promise.resolve(null)
    }
}

class ReceiptPushPackage : ReactPackage {
    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(ReceiptPushModule(context))
    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
