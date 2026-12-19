package com.necto.mobile

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.util.Base64
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.google.zxing.integration.android.IntentIntegrator
import java.util.concurrent.Executors

/**
 * Small React Native boundary for Android system integration only: clipboard,
 * Android Keystore sealing, share inbox hand-off, foreground service and
 * battery-optimization settings. It contains no necto protocol or crypto.
 */
class NectoModule(reactApplicationContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactApplicationContext) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private var scanPromise: Promise? = null

    private val scanListener = object : ActivityEventListener {
        override fun onActivityResult(activity: Activity?, requestCode: Int, resultCode: Int, data: Intent?) {
            if (requestCode != SCAN_REQUEST) return
            val promise = scanPromise ?: return
            scanPromise = null
            try {
                val result = IntentIntegrator.parseActivityResult(requestCode, resultCode, data)
                promise.resolve(result?.contents)
            } catch (error: Throwable) {
                promise.reject("E_QR_SCAN", error.message ?: "无法读取二维码", error)
            }
        }

        override fun onNewIntent(intent: Intent?) {}
    }

    init {
        reactApplicationContext.addActivityEventListener(scanListener)
    }

    override fun getName(): String = "Necto"

    private fun onMain(promise: Promise, block: () -> Any?) {
        mainHandler.post {
            try {
                promise.resolve(block())
            } catch (error: Throwable) {
                promise.reject("E_NECTO", error.message ?: "Necto native failure", error)
            }
        }
    }

    private fun onIo(promise: Promise, block: () -> Any?) {
        ioExecutor.execute {
            try {
                promise.resolve(block())
            } catch (error: Throwable) {
                promise.reject("E_NECTO", error.message ?: "Necto native failure", error)
            }
        }
    }

    @ReactMethod
    fun readClipboard(promise: Promise) = onMain(promise) {
        val manager = reactApplicationContext.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clip = manager.primaryClip
        if (clip == null || clip.itemCount == 0) return@onMain null
        val text = clip.getItemAt(0)?.text?.toString()
        val sensitive = clip.description?.extras
            ?.getBoolean("android.content.extra.IS_SENSITIVE", false) ?: false
        Arguments.createMap().apply {
            putBoolean("sensitive", sensitive)
            putString("text", if (sensitive) null else text)
            putBoolean("hasText", text != null)
        }
    }

    @ReactMethod
    fun writeClipboard(text: String, promise: Promise) = onMain(promise) {
        val manager = reactApplicationContext.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        manager.setPrimaryClip(ClipData.newPlainText("Necto", text))
        true
    }

    @ReactMethod
    fun sealSecret(plain: String, promise: Promise) = onIo(promise) { SecureStore.seal(plain) }

    @ReactMethod
    fun unsealSecret(blob: String, promise: Promise) = onIo(promise) { SecureStore.unseal(blob) }

    @ReactMethod
    fun takePendingShare(promise: Promise) = onIo(promise) {
        val item = ShareInbox.take(reactApplicationContext) ?: return@onIo null
        Arguments.createMap().apply {
            putString("id", item.id)
            putString("kind", item.kind)
            if (item.text != null) putString("text", item.text)
            if (item.name != null) putString("name", item.name)
            if (item.mime != null) putString("mime", item.mime)
            putDouble("size", item.size.toDouble())
        }
    }

    @ReactMethod
    fun readSharedFile(id: String, promise: Promise) = onIo(promise) {
        val file = ShareInbox.fileFor(reactApplicationContext, id)
        if (!file.exists()) throw IllegalStateException("shared file no longer exists")
        Base64.encodeToString(file.readBytes(), Base64.NO_WRAP)
    }

    @ReactMethod
    fun deleteSharedFile(id: String, promise: Promise) = onIo(promise) {
        ShareInbox.deleteFile(reactApplicationContext, id)
        null
    }

    @ReactMethod
    fun startService(promise: Promise) = onIo(promise) {
        NectoService.start(reactApplicationContext)
        true
    }

    @ReactMethod
    fun stopService(promise: Promise) = onIo(promise) {
        NectoService.stop(reactApplicationContext)
        true
    }

    @ReactMethod
    fun updateStatus(label: String, active: Boolean, promise: Promise) = onIo(promise) {
        NectoStatus.update(reactApplicationContext, label, active)
        null
    }

    @ReactMethod
    fun getDeviceModel(promise: Promise) = onIo(promise) {
        "${Build.MANUFACTURER} ${Build.MODEL}".trim()
    }

    @ReactMethod
    fun isNotificationListenerEnabled(promise: Promise) = onIo(promise) {
        val enabled = Settings.Secure.getString(
            reactApplicationContext.contentResolver, "enabled_notification_listeners",
        ) ?: ""
        enabled.split(':').any { it.contains(reactApplicationContext.packageName) }
    }

    @ReactMethod
    fun openNotificationListenerSettings(promise: Promise) = onMain(promise) {
        val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        reactApplicationContext.startActivity(intent)
        true
    }

    @ReactMethod
    fun takePendingNotification(promise: Promise) = onIo(promise) {
        val item = NotificationInbox.take(reactApplicationContext) ?: return@onIo null
        Arguments.createMap().apply {
            putString("id", item.id)
            putString("appName", item.appName)
            putString("package", item.packageName)
            if (item.title != null) putString("title", item.title)
            if (item.text != null) putString("text", item.text)
            putDouble("postedAtMs", item.postedAtMs.toDouble())
            putBoolean("replyable", item.replyable)
        }
    }

    @ReactMethod
    fun replyNotification(notificationId: String, text: String, promise: Promise) = onIo(promise) {
        NectoNotificationListener.reply(reactApplicationContext, notificationId, text)
    }

    @ReactMethod
    fun isIgnoringBatteryOptimizations(promise: Promise) = onIo(promise) {
        val power = reactApplicationContext.getSystemService(Context.POWER_SERVICE) as PowerManager
        power.isIgnoringBatteryOptimizations(reactApplicationContext.packageName)
    }

    @ReactMethod
    fun openBatteryOptimizationSettings(promise: Promise) = onMain(promise) {
        val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
            .setData(Uri.parse("package:${reactApplicationContext.packageName}"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        reactApplicationContext.startActivity(intent)
        true
    }

    @ReactMethod
    fun scanQrCode(promise: Promise) {
        if (scanPromise != null) {
            promise.reject("E_QR_SCAN", "扫码已在进行中")
            return
        }
        val activity = currentActivity
        if (activity == null) {
            promise.reject("E_QR_SCAN", "当前没有可用的界面，无法打开扫码")
            return
        }
        scanPromise = promise
        mainHandler.post {
            try {
                val integrator = IntentIntegrator(activity)
                integrator.setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
                integrator.setPrompt("对准 Necto 配对二维码")
                integrator.setBeepEnabled(false)
                integrator.setOrientationLocked(false)
                integrator.initiateScan()
            } catch (error: Throwable) {
                if (scanPromise === promise) scanPromise = null
                promise.reject("E_QR_SCAN", error.message ?: "无法打开扫码界面", error)
            }
        }
    }

    override fun invalidate() {
        reactApplicationContext.removeActivityEventListener(scanListener)
        ioExecutor.shutdownNow()
        super.invalidate()
    }

    companion object {
        private const val SCAN_REQUEST = 0x4e43
    }
}
