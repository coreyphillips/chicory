package com.chicory

import android.app.Application
import android.app.Notification
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.unifiedpush.android.connector.data.PublicKeySet
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

// Start only the native service, with no React runtime, Activity, iroh session or wallet.
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [28], manifest = Config.NONE)
class ReceiptPushServiceTest {
    private lateinit var service: ReceiptPushService
    private val scope = "selected-wallet"
    private val instance = "paired-phone"
    private val receipt = """{"type":"chicory.receipt.v1","amount":"untrusted text"}""".toByteArray()

    @Before fun start() {
        service = Robolectric.buildService(ReceiptPushService::class.java).create().get()
        ReceiptAlerts.prefs(service).edit().clear().putString("scope", scope).putString("instance", instance).commit()
    }

    @Test fun coldServicePostsOnlyFixedTextAndAOneTimeScopedTap() {
        service.onMessage(PushMessage(receipt, true), instance)
        val notice = ReceiptAlerts.manager(service).activeNotifications.single().notification
        assertEquals("Chicory", notice.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("Open Chicory to check Activity.", notice.extras.getString(Notification.EXTRA_TEXT))
        assertEquals(Notification.VISIBILITY_PRIVATE, notice.visibility)
        val open = shadowOf(notice.contentIntent).savedIntent
        assertEquals(MainActivity::class.java.name, open.component?.className)
        assertNull(open.data)
        ReceiptAlerts.handleTap(service, open)
        assertEquals(instance, ReceiptAlerts.prefs(service).getString("tap", null))
        assertFalse(open.hasExtra("receiptInstance"))
    }

    @Test fun plaintextMalformedAndRetiredSubscriptionsAreIgnored() {
        service.onMessage(PushMessage(receipt, false), instance)
        service.onMessage(PushMessage(byteArrayOf(), true), instance)
        service.onMessage(PushMessage(receipt, true), "old-instance")
        assertTrue(ReceiptAlerts.manager(service).activeNotifications.isEmpty())
        ReceiptPushModule.removeLocal(service, scope, true)
        service.onMessage(PushMessage(receipt, true), instance)
        assertTrue(ReceiptAlerts.manager(service).activeNotifications.isEmpty())
        assertTrue(ReceiptAlerts.prefs(service).getBoolean("remove:$scope", false))
    }

    @Test fun onlyPairedDistributorCallbacksCanRotateOrRemoveTheEndpoint() {
        val prefs = ReceiptAlerts.prefs(service)
        fun rotate(url: String, id: String) =
            service.onNewEndpoint(PushEndpoint("https://example.test/$url", PublicKeySet("public", "auth-$url"), false), id)
        rotate("first", instance)
        rotate("stale", "unpaired")
        assertEquals("auth-first", prefs.getString("auth", null))
        rotate("rotated", instance)
        assertEquals("https://example.test/rotated", prefs.getString("endpoint", null))
        assertEquals("auth-rotated", prefs.getString("auth", null))
        service.onUnregistered("unpaired")
        assertEquals(scope, prefs.getString("scope", null))
        service.onUnregistered(instance)
        assertTrue(prefs.getBoolean("remove:$scope", false))
        assertFalse(prefs.contains("auth"))
        assertFalse(prefs.contains("scope"))
    }
}
