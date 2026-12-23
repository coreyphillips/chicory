package com.chicory

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.util.Base64
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.uimanager.ViewManager
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

private const val SAVE_BACKUP_FILE = 0x43B1
private const val PICK_BACKUP_FILE = 0x43B2
private const val MAX_BACKUP_BYTES = 64 * 1024 * 1024

/**
 * OS Storage Access Framework document picker for passphrase-encrypted
 * .chicory backups. Grants temporary access only to the single file the user
 * picks and requires no broad storage permissions or Google Play Services.
 */
class BackupFileModule(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {
    override fun getName() = "ChicoryBackupFile"

    private val io = Executors.newSingleThreadExecutor()
    private var pendingSave: Pair<Promise, ByteArray>? = null
    private var pendingPick: Promise? = null

    private val listener = object : BaseActivityEventListener() {
        override fun onActivityResult(
            activity: Activity,
            requestCode: Int,
            resultCode: Int,
            data: Intent?,
        ) {
            if (requestCode == SAVE_BACKUP_FILE) {
                val item = pendingSave ?: return
                pendingSave = null
                val (promise, bytes) = item
                val uri = data?.data
                if (resultCode != Activity.RESULT_OK || uri == null) {
                    bytes.fill(0)
                    promise.resolve(false)
                    return
                }
                io.execute { writeBytes(uri, bytes, promise) }
                return
            }
            if (requestCode == PICK_BACKUP_FILE) {
                val promise = pendingPick ?: return
                pendingPick = null
                val uri = data?.data
                if (resultCode != Activity.RESULT_OK || uri == null) {
                    promise.resolve(null)
                    return
                }
                io.execute { readBytes(uri, promise) }
            }
        }
    }

    init {
        context.addActivityEventListener(listener)
    }

    @ReactMethod
    fun save(filename: String, base64: String, promise: Promise) {
        UiThreadUtil.runOnUiThread {
            val activity = context.currentActivity
            if (activity == null || activity.isFinishing || pendingSave != null || pendingPick != null) {
                promise.reject("PICKER_UNAVAILABLE", "Could not open the file saver.")
                return@runOnUiThread
            }
            val bytes = try {
                Base64.decode(base64, Base64.DEFAULT)
            } catch (error: Exception) {
                promise.reject("BAD_ARCHIVE", "Backup data could not be encoded.")
                return@runOnUiThread
            }
            if (bytes.size > MAX_BACKUP_BYTES) {
                bytes.fill(0)
                promise.reject("BACKUP_TOO_LARGE", "Backup exceeds the maximum file size.")
                return@runOnUiThread
            }
            try {
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "application/octet-stream"
                    putExtra(Intent.EXTRA_TITLE, filename)
                }
                pendingSave = Pair(promise, bytes)
                activity.startActivityForResult(intent, SAVE_BACKUP_FILE)
            } catch (error: Exception) {
                bytes.fill(0)
                pendingSave = null
                promise.reject("PICKER_UNAVAILABLE", "Could not open the file saver.")
            }
        }
    }

    @ReactMethod
    fun pick(promise: Promise) {
        UiThreadUtil.runOnUiThread {
            val activity = context.currentActivity
            if (activity == null || activity.isFinishing || pendingSave != null || pendingPick != null) {
                promise.reject("PICKER_UNAVAILABLE", "Could not open the file picker.")
                return@runOnUiThread
            }
            try {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                }
                pendingPick = promise
                activity.startActivityForResult(intent, PICK_BACKUP_FILE)
            } catch (error: Exception) {
                pendingPick = null
                promise.reject("PICKER_UNAVAILABLE", "Could not open the file picker.")
            }
        }
    }

    private fun writeBytes(uri: Uri, bytes: ByteArray, promise: Promise) {
        try {
            val stream = context.contentResolver.openOutputStream(uri, "wt")
                ?: throw IllegalStateException("Could not open destination file.")
            stream.use { output ->
                output.write(bytes)
                output.flush()
            }
            promise.resolve(true)
        } catch (error: Exception) {
            promise.reject("WRITE_FAILED", error.message ?: "Could not save the backup file.")
        } finally {
            bytes.fill(0)
        }
    }

    private fun readBytes(uri: Uri, promise: Promise) {
        try {
            val stream = context.contentResolver.openInputStream(uri)
                ?: throw IllegalStateException("Could not open the selected file.")
            val out = ByteArrayOutputStream()
            stream.use { input ->
                val buf = ByteArray(16 * 1024)
                var total = 0
                while (true) {
                    val read = input.read(buf)
                    if (read < 0) break
                    total += read
                    if (total > MAX_BACKUP_BYTES) {
                        promise.reject("BACKUP_TOO_LARGE", "Choose a backup file smaller than 64 MiB.")
                        return
                    }
                    out.write(buf, 0, read)
                }
            }
            promise.resolve(Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP))
        } catch (error: Exception) {
            promise.reject("READ_FAILED", error.message ?: "Could not read the backup file.")
        }
    }
}

class BackupFilePackage : ReactPackage {
    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
        listOf(BackupFileModule(context))

    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> =
        emptyList()
}
