package com.chicory

import android.app.Application
import android.app.Notification
import java.text.NumberFormat
import java.util.Locale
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
        assertEquals("Payment received", notice.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("Your Umbrel wallet received a payment.", notice.extras.getString(Notification.EXTRA_TEXT))
        assertEquals(Notification.VISIBILITY_PRIVATE, notice.visibility)
        val open = shadowOf(notice.contentIntent).savedIntent
        assertEquals(MainActivity::class.java.name, open.component?.className)
        assertNull(open.data)
        ReceiptAlerts.handleTap(service, open)
        assertEquals(instance, ReceiptAlerts.prefs(service).getString("tap", null))
        assertFalse(open.hasExtra("receiptInstance"))
    }

    private fun deliver(details: String): Notification {
        val data = """{"type":"chicory.receipt.v1","receipt":$details}""".toByteArray()
        service.onMessage(PushMessage(data, true), instance)
        return ReceiptAlerts.manager(service).activeNotifications.single().notification
    }

    @Test fun optedInPhoneShowsAScopedAmountAndRailWithGenericPublicText() {
        val details = """{"count":1,"method":"lightning","amountSats":2100}"""
        assertEquals("Payment received", deliver(details).extras.getString(Notification.EXTRA_TITLE))
        assertFalse(ReceiptAlerts.setShowDetails(service, "unpaired", true))
        assertTrue(ReceiptAlerts.setShowDetails(service, scope, true))
        val notice = deliver(details)
        assertEquals("Lightning payment received", notice.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("${NumberFormat.getIntegerInstance().format(2100)} sats received.", notice.extras.getString(Notification.EXTRA_TEXT))
        assertEquals("Payment received", notice.publicVersion.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("Your Umbrel wallet received a payment.", notice.publicVersion.extras.getString(Notification.EXTRA_TEXT))
        assertTrue(ReceiptAlerts.setShowDetails(service, scope, false))
        assertTrue(ReceiptAlerts.manager(service).activeNotifications.isEmpty())
        assertEquals("Your Umbrel wallet received a payment.", deliver(details).extras.getString(Notification.EXTRA_TEXT))
    }

    @Test fun batchesAndMissingOrMalformedAmountsUseOnlyValidatedFields() {
        ReceiptAlerts.setShowDetails(service, scope, true)
        val mixed = deliver("""{"count":3,"amountSats":12}""")
        assertEquals("3 payments received", mixed.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("12 sats received in total.", mixed.extras.getString(Notification.EXTRA_TEXT))
        val single = deliver("""{"count":1,"method":"direct-funding","amountSats":1}""")
        assertEquals("Direct funding received", single.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("1 sat received.", single.extras.getString(Notification.EXTRA_TEXT))
        val partial = deliver("""{"count":2,"method":"bitcoin","amountSats":"wallet name"}""")
        assertEquals("2 Bitcoin payments confirmed", partial.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("Open Activity to see the individual payments.", partial.extras.getString(Notification.EXTRA_TEXT))
        for (count in listOf("0", "-1", "1.1", "9007199254740992", "\"1\"")) {
            val malformed = deliver("""{"count":$count,"method":"untrusted","amountSats":99}""")
            assertEquals("Payment received", malformed.extras.getString(Notification.EXTRA_TITLE))
            assertEquals("Your Umbrel wallet received a payment.", malformed.extras.getString(Notification.EXTRA_TEXT))
        }
        val unsafe = deliver("""{"count":1,"method":"untrusted","amountSats":9007199254740992}""")
        assertEquals("Payment received", unsafe.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("Your Umbrel wallet received a payment.", unsafe.extras.getString(Notification.EXTRA_TEXT))
        ReceiptPushModule.removeLocal(service, scope, false)
        assertFalse(ReceiptAlerts.prefs(service).getBoolean("showDetails", false))
    }

    @Test fun receiptAmountsFollowUmbrelFormattingEvenWhenThePhoneUsesOtherSeparators() {
        ReceiptAlerts.setShowDetails(service, scope, true)
        val previous = Locale.getDefault()
        Locale.setDefault(Locale.GERMANY)
        try {
            fun text(amount: Long, format: String, count: Int = 1): String? =
                deliver("""{"count":$count,"amountSats":$amount,"amountFormat":"$format"}""")
                    .extras.getString(Notification.EXTRA_TEXT)
            assertEquals("₿1,000 received.", text(1000, "symbol"))
            assertEquals("1,000 sats received in total.", text(1000, "sats", 2))
            assertEquals("1 sats received.", text(1, "sats"))
            assertEquals("0.00001 BTC received.", text(1000, "btc"))
            assertEquals("0.00000001 BTC received.", text(1, "btc"))
            assertEquals("1 BTC received in total.", text(100000000, "btc", 2))
            assertEquals("90071992.54740991 BTC received.", text(9007199254740991L, "btc"))
            assertEquals("1.000 sats received.", text(1000, "unsupported"))
            val noAmount = deliver("""{"count":1,"amountFormat":"btc"}""")
            assertEquals("Your Umbrel wallet received a payment.", noAmount.extras.getString(Notification.EXTRA_TEXT))
            val details = """{"count":1,"amountSats":1000,"amountFormat":"btc"}"""
            assertEquals("Your Umbrel wallet received a payment.", deliver(details).publicVersion.extras.getString(Notification.EXTRA_TEXT))
            ReceiptAlerts.setShowDetails(service, scope, false)
            assertEquals("Your Umbrel wallet received a payment.", deliver(details).extras.getString(Notification.EXTRA_TEXT))
        } finally {
            Locale.setDefault(previous)
        }
    }

    @Test fun unitsOfAnAssetAreShownAsTheUmbrelWroteThem() {
        ReceiptAlerts.setShowDetails(service, scope, true)
        fun text(details: String): String? = deliver(details).extras.getString(Notification.EXTRA_TEXT)
        val units = """{"count":1,"method":"lightning","amountText":"32.10 USDT"}"""
        assertEquals("\u206832.10 USDT\u2069 received.", text(units))
        assertEquals("\u206864.20 USDT\u2069 received in total.", text("""{"count":2,"amountText":"64.20 USDT"}"""))
        assertEquals("12 sats received.", text("""{"count":1,"amountSats":12,"amountText":"32.10 USDT"}"""))
        for (amount in listOf("7", "\"\"", "\" \"", "\"${"9".repeat(41)}\"", "\"1\\nUSDT\"", "\"1 \\u202eTDSU\"", "\"1\\u2069 USDT\"")) {
            assertEquals(amount, "Your Umbrel wallet received a payment.", text("""{"count":1,"amountText":$amount}"""))
        }
        assertEquals("Your Umbrel wallet received a payment.", deliver(units).publicVersion.extras.getString(Notification.EXTRA_TEXT))
        ReceiptAlerts.setShowDetails(service, scope, false)
        assertEquals("Your Umbrel wallet received a payment.", text(units))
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
