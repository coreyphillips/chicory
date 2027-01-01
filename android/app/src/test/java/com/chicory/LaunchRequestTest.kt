package com.chicory

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// The rule alone. What Android hands over, and when, was read off an emulator (docs/TAP-TO-PAY.md).
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [28], manifest = Config.NONE)
class LaunchRequestTest {
    class Wallet : Activity()
    class Sheet : Activity()

    private val wallet = Robolectric.buildActivity(Wallet::class.java).get()
    private val sheet = Robolectric.buildActivity(Sheet::class.java).get()
    private val invoice = "lnbcrt15u1p4ntgnpp5p0lwvm3y9w6mntxw2sp36ewtu"
    private fun link(uri: String = "lightning:$invoice") = Intent(Intent.ACTION_VIEW, Uri.parse(uri))
    private val tap = Intent("android.nfc.action.NDEF_DISCOVERED", Uri.parse("lightning:$invoice"))
        .setClassName("com.chicory", "com.chicory.NfcPayment")
    private val notice = Intent(ReceiptAlerts.TAP).putExtra("receiptInstance", "paired-phone")

    /** As Android 17 puts an open task back after an update: its first intent, without what came along. */
    private fun putBack(request: Intent) = Intent(request).replaceExtras(null as Bundle?)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)

    private fun old(intent: Intent, task: Int = 7, on: Context = wallet, state: Bundle? = null) =
        LaunchRequest.isOld(on, intent, task, state)
    private fun boots(count: Int) = Settings.Global.putInt(wallet.contentResolver, Settings.Global.BOOT_COUNT, count)

    @Before fun start() {
        LaunchRequest.forget()
        boots(3)
    }

    @Test fun aRequestIsNewOnceAlsoWhereAnUpdatePutsItsTaskBack() {
        for (request in listOf(link(), tap, notice)) {
            assertFalse("$request", old(request))
            repeat(3) {
                LaunchRequest.forget()
                assertTrue("$request", old(putBack(request)))
            }
        }
    }

    @Test fun theSameRequestIsNewAgainWhereItWasAskedForAgain() {
        assertFalse(old(link()))
        LaunchRequest.forget()
        // Its activity had gone with the app, so the next tap gets a task of its own.
        assertFalse(old(link(), task = 8))
        LaunchRequest.forget()
        assertTrue(old(link(), task = 8))
        LaunchRequest.forget()
        // A phone that was started again may give a number of before.
        boots(4)
        assertFalse(old(link(), task = 8))
        // With the app running, only a new request makes a new activity.
        assertFalse(old(link(), task = 8))
    }

    @Test fun anotherRequestInTheSamePlaceIsNew() {
        assertFalse(old(link()))
        LaunchRequest.forget()
        assertFalse(old(link("bitcoin:?lightning=$invoice")))
        LaunchRequest.forget()
        assertFalse(old(tap))
    }

    @Test fun whatAndroidSaysIsOldStaysSoAndTakesNothing() {
        assertFalse(old(link()))
        assertTrue(old(link("lightning:other"), state = Bundle()))
        assertTrue(old(link("lightning:other").addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)))
        LaunchRequest.forget()
        assertTrue(old(link()))
    }

    @Test fun theWalletAndThePaymentSheetAreToldApart() {
        assertFalse(old(link(), on = sheet))
        assertFalse(old(link()))
        LaunchRequest.forget()
        assertTrue(old(link(), on = sheet))
        // The sheet has started the app again. The wallet behind it is still made for the first time since.
        assertTrue(old(link()))
    }

    @Test fun aStartThatAsksForNothingIsNeverOldAndKeepsNothing() {
        val icon = Intent(Intent.ACTION_MAIN)
        repeat(2) {
            assertFalse(old(icon))
            LaunchRequest.forget()
        }
        assertTrue(wallet.getSharedPreferences("launch_requests", Context.MODE_PRIVATE).all.isEmpty())
    }

    @Test fun nothingOfARequestIsKept() {
        old(link())
        val kept = wallet.getSharedPreferences("launch_requests", Context.MODE_PRIVATE).all.values.joinToString()
        assertTrue(kept.isNotEmpty())
        assertFalse(kept.contains("lnbc") || kept.contains(invoice.take(12)))
    }
}
