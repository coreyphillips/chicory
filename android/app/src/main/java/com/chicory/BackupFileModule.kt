package com.chicory

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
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
private const val PICK_CLOUD_DESTINATION = 0x43B3
private const val MAX_BACKUP_BYTES = 64 * 1024 * 1024

/**
 * OS Storage Access Framework document picker for passphrase-encrypted
 * .chicory backups and opt-in automatic cloud sync (Google Drive, Nextcloud,
 * Proton Drive, Syncthing, or local Files). Grants access only to the single
 * file the user chooses and requires no storage permissions or Play Services.
 */
class BackupFileModule(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {
    override fun getName() = "ChicoryBackupFile"

    private val io = Executors.newSingleThreadExecutor()
    private var pendingSave: Pair<Promise, ByteArray>? = null
    private var pendingCloudPick: Pair<Promise, ByteArray>? = null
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
            if (requestCode == PICK_CLOUD_DESTINATION) {
                val item = pendingCloudPick ?: return
                pendingCloudPick = null
                val (promise, bytes) = item
                val uri = data?.data
                if (resultCode != Activity.RESULT_OK || uri == null) {
                    bytes.fill(0)
                    promise.resolve(null)
                    return
                }
                val takeFlags = (data.flags) and
                    (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                try {
                    context.contentResolver.takePersistableUriPermission(
                        uri,
                        if (takeFlags != 0) takeFlags else (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION),
                    )
                } catch (_: Exception) {
                    // Some providers grant write without persistable permission; still try initial write.
                }
                io.execute { writeAndReturnHandle(uri, bytes, promise) }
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

    private fun isBusy(): Boolean =
        pendingSave != null || pendingPick != null || pendingCloudPick != null

    @ReactMethod
    fun save(filename: String, base64: String, promise: Promise) {
        UiThreadUtil.runOnUiThread {
            val activity = context.currentActivity
            if (activity == null || activity.isFinishing || isBusy()) {
                promise.reject("PICKER_UNAVAILABLE", "Could not open the file saver.")
                return@runOnUiThread
            }
            val bytes = decodeArchive(base64, promise) ?: return@runOnUiThread
            try {
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "application/octet-stream"
                    putExtra(Intent.EXTRA_TITLE, filename)
                }
                pendingSave = Pair(promise, bytes)
                activity.startActivityForResult(intent, SAVE_BACKUP_FILE)
            } catch (_: Exception) {
                bytes.fill(0)
                pendingSave = null
                promise.reject("PICKER_UNAVAILABLE", "Could not open the file saver.")
            }
        }
    }

    @ReactMethod
    fun pickCloudDestination(filename: String, base64: String, promise: Promise) {
        UiThreadUtil.runOnUiThread {
            val activity = context.currentActivity
            if (activity == null || activity.isFinishing || isBusy()) {
                promise.reject("PICKER_UNAVAILABLE", "Could not open the cloud file picker.")
                return@runOnUiThread
            }
            val bytes = decodeArchive(base64, promise) ?: return@runOnUiThread
            try {
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "application/octet-stream"
                    putExtra(Intent.EXTRA_TITLE, filename)
                    addFlags(
                        Intent.FLAG_GRANT_READ_URI_PERMISSION or
                            Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
                    )
                }
                pendingCloudPick = Pair(promise, bytes)
                activity.startActivityForResult(intent, PICK_CLOUD_DESTINATION)
            } catch (_: Exception) {
                bytes.fill(0)
                pendingCloudPick = null
                promise.reject("PICKER_UNAVAILABLE", "Could not open the cloud file picker.")
            }
        }
    }

    @ReactMethod
    fun writePersisted(handle: String, base64: String, promise: Promise) {
        val bytes = decodeArchive(base64, promise) ?: return
        val uri = try {
            Uri.parse(handle)
        } catch (_: Exception) {
            bytes.fill(0)
            promise.reject("BAD_HANDLE", "Saved cloud backup destination is invalid.")
            return
        }
        io.execute { writeBytes(uri, bytes, promise) }
    }

    @ReactMethod
    fun readPersisted(handle: String, promise: Promise) {
        val uri = try {
            Uri.parse(handle)
        } catch (_: Exception) {
            promise.reject("BAD_HANDLE", "Saved cloud backup destination is invalid.")
            return
        }
        io.execute { readBytes(uri, promise) }
    }

    @ReactMethod
    fun pick(promise: Promise) {
        UiThreadUtil.runOnUiThread {
            val activity = context.currentActivity
            if (activity == null || activity.isFinishing || isBusy()) {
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
            } catch (_: Exception) {
                pendingPick = null
                promise.reject("PICKER_UNAVAILABLE", "Could not open the file picker.")
            }
        }
    }

    private fun decodeArchive(base64: String, promise: Promise): ByteArray? {
        val bytes = try {
            Base64.decode(base64, Base64.DEFAULT)
        } catch (_: Exception) {
            promise.reject("BAD_ARCHIVE", "Backup data could not be encoded.")
            return null
        }
        if (bytes.size > MAX_BACKUP_BYTES) {
            bytes.fill(0)
            promise.reject("BACKUP_TOO_LARGE", "Backup exceeds the maximum file size.")
            return null
        }
        return bytes
    }

    private fun displayName(uri: Uri): String {
        try {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val name = cursor.getString(0)
                        if (!name.isNullOrBlank()) return name
                    }
                }
        } catch (_: Exception) {}
        return uri.lastPathSegment?.substringAfterLast('/') ?: "chicory-cloud-backup.chicory"
    }

    private fun writeAndReturnHandle(uri: Uri, bytes: ByteArray, promise: Promise) {
        try {
            val stream = context.contentResolver.openOutputStream(uri, "wt")
                ?: throw IllegalStateException("Could not open destination file.")
            stream.use { output ->
                output.write(bytes)
                output.flush()
            }
            val result = Arguments.createMap().apply {
                putString("handle", uri.toString())
                putString("label", displayName(uri))
            }
            promise.resolve(result)
        } catch (error: Exception) {
            promise.reject("WRITE_FAILED", error.message ?: "Could not save the backup file.")
        } finally {
            bytes.fill(0)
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
