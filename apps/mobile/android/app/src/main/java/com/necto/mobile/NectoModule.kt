package com.necto.mobile

import android.app.Activity
import android.content.ClipData
import android.content.ClipDescription
import android.content.ContentValues
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.net.ConnectivityManager
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import androidx.core.content.FileProvider
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.necto.mobile.quicbridge.QuicBridgeNative
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.integration.android.IntentIntegrator
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.io.RandomAccessFile
import java.util.concurrent.Executors
import java.net.NetworkInterface
import java.util.Collections

/**
 * Small React Native boundary for Android system integration only: clipboard,
 * Android Keystore sealing, share inbox hand-off, foreground service and
 * battery-optimization settings. Heavy shared-file chunking/sealing is
 * delegated to the Go bridge, not implemented in Kotlin or JS.
 */
class NectoModule(reactApplicationContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactApplicationContext) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val nsdDiscovery = NsdHubDiscovery(reactApplicationContext)
    private val nsdBrowser = NsdLanBrowser(reactApplicationContext)
    private val nsdAdvertiser = NsdLanAdvertiser(reactApplicationContext)
    private val historyStore by lazy { HistoryStore(reactApplicationContext) }
    private var scanPromise: Promise? = null

    private val scanListener = object : ActivityEventListener {
        override fun onActivityResult(activity: Activity?, requestCode: Int, resultCode: Int, data: Intent?) {
            if (requestCode != SCAN_REQUEST) return
            val promise = scanPromise ?: return
            scanPromise = null
            try {
                // The request code is custom (set below); this overload parses
                // the result without rejecting it against IntentIntegrator's default code.
                val result = IntentIntegrator.parseActivityResult(resultCode, data)
                promise.resolve(result?.contents)
            } catch (error: Throwable) {
                promise.reject("E_QR_SCAN", error.message ?: "无法读取二维码", error)
            }
        }

        override fun onNewIntent(intent: Intent?) {}
    }

    init {
        reactApplicationContext.addActivityEventListener(scanListener)
        NectoService.bindReactContext(reactApplicationContext)
    }

    override fun getName(): String = "Necto"

    private fun onMain(promise: Promise, block: () -> Any?) {
        mainHandler.post {
            try {
                promise.resolve(block())
            } catch (error: Throwable) {
                promise.reject("E_NECTO", error.message ?: "操作失败，请稍后重试。", error)
            }
        }
    }

    private fun onIo(promise: Promise, block: () -> Any?) {
        ioExecutor.execute {
            try {
                promise.resolve(block())
            } catch (error: Throwable) {
                promise.reject("E_NECTO", error.message ?: "操作失败，请稍后重试。", error)
            }
        }
    }

    @ReactMethod
    fun readClipboard(promise: Promise) = onMain(promise) {
        val manager = reactApplicationContext.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clip = manager.primaryClip
        if (clip == null || clip.itemCount == 0) return@onMain null
        val item = clip.getItemAt(0)
        val text = item?.text?.toString()
        val html = item?.htmlText
        val sensitive = clip.description?.extras
            ?.getBoolean("android.content.extra.IS_SENSITIVE", false) ?: false
        val mime = clip.description?.getMimeType(0)?.lowercase()
        val rtf = if (!sensitive && mime == "text/rtf") text else null
        var pngBase64: String? = null
        if (!sensitive && mime?.startsWith("image/") == true && item?.uri != null) {
            try {
                val bytes = readClipboardUri(item.uri, 262144)
                if (bytes != null && isPng(bytes)) {
                    pngBase64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                }
            } catch (_: Throwable) { /* inaccessible or non-PNG image: fall back */ }
        }
        Arguments.createMap().apply {
            putBoolean("sensitive", sensitive)
            putString("text", if (sensitive) null else text)
            putBoolean("hasText", text != null)
            putString("html", if (sensitive) null else html)
            putString("rtf", rtf)
            putString("pngBase64", pngBase64)
        }
    }

    private fun readClipboardUri(uri: android.net.Uri, maxBytes: Int): ByteArray? {
        val input = reactApplicationContext.contentResolver.openInputStream(uri) ?: return null
        input.use { source ->
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            while (true) {
                val read = source.read(buffer)
                if (read < 0) break
                if (output.size() + read > maxBytes) return null
                output.write(buffer, 0, read)
            }
            return output.toByteArray()
        }
    }

    private fun isPng(bytes: ByteArray): Boolean {
        val signature = byteArrayOf(
            0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        )
        if (bytes.size < signature.size) return false
        for (i in signature.indices) if (bytes[i] != signature[i]) return false
        return true
    }

    @ReactMethod
    fun writeClipboard(text: String, promise: Promise) = onMain(promise) {
        val manager = reactApplicationContext.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        manager.setPrimaryClip(ClipData.newPlainText("Necto", text))
        true
    }

    @ReactMethod
    fun writeClipboardRich(kind: String, base64: String, preview: String?, promise: Promise) = onMain(promise) {
        val manager = reactApplicationContext.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        when (kind.lowercase()) {
            "html" -> {
                val html = String(Base64.decode(base64, Base64.DEFAULT), Charsets.UTF_8)
                if (html.isEmpty()) throw IllegalArgumentException("HTML 剪贴板内容为空")
                val plain = preview?.takeIf { it.isNotBlank() }
                    ?: html.replace(Regex("<[^>]*>"), " ").replace(Regex("\\s+"), " ").trim()
                manager.setPrimaryClip(ClipData.newHtmlText("Necto", plain, html))
            }
            "png" -> {
                val bytes = Base64.decode(base64, Base64.DEFAULT)
                if (bytes.isEmpty()) throw IllegalArgumentException("PNG 剪贴板内容为空")
                val directory = File(reactApplicationContext.cacheDir, "necto-clipboard")
                directory.mkdirs()
                directory.listFiles()?.forEach { it.delete() }
                val file = File(directory, "clipboard-${System.currentTimeMillis()}.png")
                file.writeBytes(bytes)
                val uri = FileProvider.getUriForFile(
                    reactApplicationContext,
                    "${reactApplicationContext.packageName}.necto.fileprovider",
                    file,
                )
                manager.setPrimaryClip(ClipData.newUri(reactApplicationContext.contentResolver, "Necto 图片", uri))
            }
            "rtf" -> {
                val rtf = String(Base64.decode(base64, Base64.DEFAULT), Charsets.UTF_8)
                if (rtf.isEmpty()) throw IllegalArgumentException("RTF 剪贴板内容为空")
                val description = ClipDescription("Necto RTF", arrayOf("text/rtf"))
                manager.setPrimaryClip(ClipData(description, ClipData.Item(rtf)))
            }
            else -> throw IllegalArgumentException("Android 剪贴板不支持该富文本类型")
        }
        true
    }

    @ReactMethod
    fun sealSecret(plain: String, promise: Promise) = onIo(promise) { SecureStore.seal(plain) }

    @ReactMethod
    fun unsealSecret(blob: String, promise: Promise) = onIo(promise) { SecureStore.unseal(blob) }

    @ReactMethod
    fun sealFileKey(plain: String, scope: String, promise: Promise) = onIo(promise) {
        SecureStore.sealFileKey(plain, scope)
    }

    @ReactMethod
    fun unsealFileKey(blob: String, scope: String, promise: Promise) = onIo(promise) {
        SecureStore.unsealFileKey(blob, scope)
    }

    @ReactMethod
    fun historyReplaceAll(entriesJson: String, promise: Promise) = onIo(promise) {
        historyStore.replaceAll(entriesJson)
    }

    @ReactMethod
    fun historyLoad(promise: Promise) = onIo(promise) {
        val array = Arguments.createArray()
        historyStore.loadAll().forEach { array.pushString(it) }
        array
    }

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
    fun requeuePendingShare(item: ReadableMap, promise: Promise) = onIo(promise) {
        val id = item.getString("id") ?: throw IllegalArgumentException("分享记录缺少标识。")
        val kind = item.getString("kind") ?: "text"
        ShareInbox.requeue(reactApplicationContext, ShareInbox.Item(
            id = id,
            kind = kind,
            text = if (item.hasKey("text") && !item.isNull("text")) item.getString("text") else null,
            name = if (item.hasKey("name") && !item.isNull("name")) item.getString("name") else null,
            mime = if (item.hasKey("mime") && !item.isNull("mime")) item.getString("mime") else null,
            size = if (item.hasKey("size") && !item.isNull("size")) item.getDouble("size").toLong() else 0L,
        ))
        null
    }

    @ReactMethod
    fun readSharedFile(id: String, promise: Promise) = onIo(promise) {
        val file = ShareInbox.fileFor(reactApplicationContext, id)
        if (!file.exists()) throw IllegalStateException("shared file no longer exists")
        Base64.encodeToString(file.readBytes(), Base64.NO_WRAP)
    }

    /**
     * Read one bounded slice of a shared file. Large videos cannot cross the
     * React Native bridge as one base64 string without risking an OOM, so the
     * JS sender pulls them in chunks and streams them through the file channel.
     */
    @ReactMethod
    fun readSharedFileChunk(id: String, offset: Double, length: Double, promise: Promise) = onIo(promise) {
        if (offset < 0 || length <= 0 || offset % 1.0 != 0.0 || length % 1.0 != 0.0) {
            throw IllegalArgumentException("无效的分享文件读取范围。")
        }
        val file = ShareInbox.fileFor(reactApplicationContext, id)
        if (!file.exists()) throw IllegalStateException("shared file no longer exists")
        val start = offset.toLong()
        if (start >= file.length()) return@onIo ""
        val remaining = file.length() - start
        val count = minOf(length.toLong(), remaining, MAX_SHARED_FILE_CHUNK.toLong()).toInt()
        val bytes = ByteArray(count)
        RandomAccessFile(file, "r").use { source ->
            source.seek(start)
            source.readFully(bytes)
        }
        Base64.encodeToString(bytes, Base64.NO_WRAP)
    }

    /**
     * Compute the full-plaintext BLAKE3 content id in the Go core. Doing this
     * in JS requires moving the whole file across the bridge and hashing it in
     * Hermes, which takes tens of seconds for a 100 MB shared video.
     */
    @ReactMethod
    fun hashSharedFile(id: String, promise: Promise) = onIo(promise) {
        val file = ShareInbox.fileFor(reactApplicationContext, id)
        if (!file.exists()) throw IllegalStateException("shared file no longer exists")
        val result = QuicBridgeNative.nativeFileHash(file.absolutePath)
        val parts = result.split("\n", limit = 2)
        Arguments.createMap().apply {
            putString("contentId", parts[0])
            putDouble("size", parts.getOrElse(1) { "0" }.toDouble())
        }
    }

    /**
     * Prepare already-sealed file chunks in the Go core. Chunk scanning and
     * XChaCha20 encryption stay off the React Native JS thread; only sealed
     * ChunkFrame JSON crosses the bridge one chunk at a time.
     */
    @ReactMethod
    fun prepareSharedFile(
        id: String,
        fileKeyBase64: String,
        contentIdBase64: String,
        transferIDBase64: String,
        promise: Promise,
    ) = onIo(promise) {
        val file = ShareInbox.fileFor(reactApplicationContext, id)
        if (!file.exists()) throw IllegalStateException("shared file no longer exists")
        val result = QuicBridgeNative.nativeFileOpen(
            file.absolutePath, fileKeyBase64, contentIdBase64, transferIDBase64,
        )
        val parts = result.split("\n", limit = 2)
        Arguments.createMap().apply {
            putDouble("handle", parts[0].toDouble())
            putDouble("size", parts.getOrElse(1) { "0" }.toDouble())
        }
    }

    @ReactMethod
    fun nextPreparedFileFrame(handle: Double, promise: Promise) = onIo(promise) {
        QuicBridgeNative.nativeFileNext(handle.toLong())
    }

    @ReactMethod
    fun finishPreparedFile(handle: Double, name: String, mime: String, epoch: Double, createdAtMs: Double, promise: Promise) = onIo(promise) {
        QuicBridgeNative.nativeFileFinish(handle.toLong(), name, mime, epoch.toInt(), createdAtMs.toLong())
    }

    /**
     * Chunk and seal a shared file only far enough to obtain its manifest.
     * Direct LAN sends must know the manifest before the receiver accepts the
     * offer; keeping the pass native avoids blocking Hermes for large files.
     * The source handle used for the later upload remains untouched.
     */
    @ReactMethod
    fun prepareSharedFileManifest(
        id: String,
        fileKeyBase64: String,
        contentIdBase64: String,
        transferIDBase64: String,
        name: String,
        mime: String,
        epoch: Double,
        createdAtMs: Double,
        promise: Promise,
    ) = onIo(promise) {
        val file = ShareInbox.fileFor(reactApplicationContext, id)
        if (!file.exists()) throw IllegalStateException("shared file no longer exists")
        val result = QuicBridgeNative.nativeFileOpen(
            file.absolutePath, fileKeyBase64, contentIdBase64, transferIDBase64,
        )
        val handle = result.split("\n", limit = 2)[0].toLong()
        try {
            while (QuicBridgeNative.nativeFileNext(handle) != null) {
                // Consume the sealed frames only to advance the native chunker.
            }
            QuicBridgeNative.nativeFileFinish(handle, name, mime, epoch.toInt(), createdAtMs.toLong())
        } finally {
            QuicBridgeNative.nativeFileClose(handle)
        }
    }

    @ReactMethod
    fun closePreparedFile(handle: Double, promise: Promise) = onIo(promise) {
        QuicBridgeNative.nativeFileClose(handle.toLong())
        null
    }

    /**
     * Lock-free progress query for a prepared file whose chunks are currently
     * being uploaded by QuicBridgeModule on a different worker thread.
     */
    @ReactMethod
    fun preparedFileUploadProgress(handle: Double, promise: Promise) = onIo(promise) {
        val result = QuicBridgeNative.nativeFileUploadProgress(handle.toLong())
        val parts = result.split("\n", limit = 2)
        Arguments.createMap().apply {
            putDouble("chunkCount", parts[0].toDouble())
            putDouble("uploadedBytes", parts.getOrElse(1) { "0" }.toDouble())
        }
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
    fun setShareAvailable(available: Boolean, promise: Promise) = onIo(promise) {
        ShareInbox.setReady(reactApplicationContext, available)
        null
    }

    @ReactMethod
    fun takeSharePairingPrompt(promise: Promise) = onIo(promise) {
        ShareInbox.takePairingPrompt(reactApplicationContext)
    }

    @ReactMethod
    fun getDeviceModel(promise: Promise) = onIo(promise) {
        "${Build.MANUFACTURER} ${Build.MODEL}".trim()
    }

    @ReactMethod
    fun getAppVersion(promise: Promise) = onIo(promise) {
        BuildConfig.VERSION_NAME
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
                // IntentIntegrator defaults to its own request code, which the
                // listener above would ignore and leave scanQrCode pending.
                integrator.setRequestCode(SCAN_REQUEST)
                // The bundled CaptureActivity is sensor-landscape and has no
                // visible back control. Use Necto's portrait, centred scanner.
                integrator.setCaptureActivity(NectoScanActivity::class.java)
                integrator.setPrompt("对准 Necto 配对二维码")
                integrator.setBeepEnabled(false)
                integrator.setOrientationLocked(true)
                integrator.initiateScan()
            } catch (error: Throwable) {
                if (scanPromise === promise) scanPromise = null
                promise.reject("E_QR_SCAN", error.message ?: "无法打开扫码界面", error)
            }
        }
    }

    /**
     * Render a pairing label as a QR PNG (base64) for the inviter dialog.
     * Uses the ZXing core that the scanner already bundles; no new native
     * dependency is required.
     */
    @ReactMethod
    fun encodeQr(text: String, size: Double, promise: Promise) = onIo(promise) {
        if (text.isEmpty() || text.length > 8192) throw IllegalArgumentException("二维码内容无效。")
        val pixels = size.toInt().coerceIn(160, 1024)
        val matrix = QRCodeWriter().encode(
            text, BarcodeFormat.QR_CODE, pixels, pixels,
            mapOf(EncodeHintType.MARGIN to 2, EncodeHintType.CHARACTER_SET to "UTF-8"),
        )
        val width = matrix.width
        val height = matrix.height
        val argb = IntArray(width * height)
        for (y in 0 until height) {
            val row = y * width
            for (x in 0 until width) {
                argb[row + x] = if (matrix[x, y]) Color.BLACK else Color.WHITE
            }
        }
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        bitmap.setPixels(argb, 0, width, 0, 0, width, height)
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
        bitmap.recycle()
        Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }

    @ReactMethod
    fun discoverHubQuic(deviceIdHex: String, timeoutMs: Double, promise: Promise) {
        if (!Regex("^[0-9a-fA-F]{32}$").matches(deviceIdHex)) {
            promise.reject("E_NSD", "设备 ID 格式不正确。")
            return
        }
        mainHandler.post {
            val started = nsdDiscovery.discover(deviceIdHex.lowercase(), timeoutMs.toLong()) { result ->
                if (result == null) {
                    promise.resolve(null)
                } else {
                    Arguments.createMap().apply {
                        putString("address", result["address"] as String)
                        putString("host", result["host"] as String)
                        putDouble("port", (result["port"] as Int).toDouble())
                        putString("deviceId", result["deviceId"] as String)
                    }.let { promise.resolve(it) }
                }
            }
            if (!started) promise.reject("E_NSD", "本地网络发现已在进行中。")
        }
    }

    @ReactMethod
    fun discoverLanDevices(timeoutMs: Double, promise: Promise) {
        mainHandler.post {
            val started = nsdBrowser.scan(timeoutMs.toLong()) { results ->
                try {
                    val devices = Arguments.createArray()
                    for (item in results) {
                        devices.pushMap(Arguments.createMap().apply {
                            putString("address", item["address"] as String)
                            putString("host", item["host"] as String)
                            putDouble("port", (item["port"] as Int).toDouble())
                            putString("deviceId", item["deviceId"] as String)
                            putString("name", item["name"] as? String ?: "")
                        })
                    }
                    promise.resolve(devices)
                } catch (error: Throwable) {
                    promise.reject("E_NSD", error.message ?: "读取局域网设备失败。", error)
                }
            }
            if (!started) promise.reject("E_NSD", "本地网络扫描已在进行中，请稍后重试。")
        }
    }

    @ReactMethod
    fun advertiseQuic(deviceIdHex: String, port: Double, fingerprintHex: String, deviceName: String, promise: Promise) {
        if (!Regex("^[0-9a-fA-F]{32}$").matches(deviceIdHex) || !Regex("^[0-9a-fA-F]{16}$").matches(fingerprintHex)) {
            promise.reject("E_NSD", "本地网络广播参数无效。")
            return
        }
        val portValue = port.toInt()
        if (port <= 0.0 || portValue > 65535 || port != portValue.toDouble()) {
            promise.reject("E_NSD", "本地网络广播端口无效。")
            return
        }
        mainHandler.post {
            val started = nsdAdvertiser.advertise(deviceIdHex, portValue, fingerprintHex, deviceName) { ok, reason ->
                if (ok) promise.resolve(true) else promise.reject("E_NSD", reason ?: "本地网络广播失败。")
            }
            if (!started) promise.reject("E_NSD", "本地网络广播已在进行中。")
        }
    }

    @ReactMethod
    fun stopAdvertiseQuic(promise: Promise) {
        mainHandler.post {
            nsdAdvertiser.stop()
            promise.resolve(true)
        }
    }

    /**
     * Enumerate local interfaces for the LAN mode allow-list. Android exposes
     * one active default network at a time; `active` tells the settings UI
     * which selected interface will actually be used for the QUIC listener.
     */
    @ReactMethod
    fun listLanInterfaces(promise: Promise) {
        try {
            val connectivity = reactApplicationContext
                .getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val activeName = connectivity.activeNetwork?.let { network ->
                connectivity.getLinkProperties(network)?.interfaceName
            }
            val result = Arguments.createArray()
            for (iface in Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!iface.isUp || iface.isLoopback) continue
                val addresses = Arguments.createArray()
                for (address in Collections.list(iface.inetAddresses)) {
                    if (address.isLoopbackAddress || address.isLinkLocalAddress) continue
                    address.hostAddress?.let { addresses.pushString(it) }
                }
                if (addresses.size() == 0) continue
                val item = Arguments.createMap()
                item.putString("id", iface.name)
                item.putString("name", iface.displayName ?: iface.name)
                item.putArray("addresses", addresses)
                item.putBoolean("up", iface.isUp)
                item.putBoolean("active", iface.name == activeName)
                result.pushMap(item)
            }
            promise.resolve(result)
        } catch (error: Throwable) {
            promise.reject("E_LAN_INTERFACES", error.message ?: "无法读取网络接口", error)
        }
    }

    private fun saveReceivedFileToDownloads(
        name: String,
        mime: String?,
        write: (OutputStream) -> Unit,
    ): String {
        val safeName = safeReceiveName(name)
        val mediaMime = mime?.takeIf { it.isNotBlank() } ?: "application/octet-stream"
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                put(MediaStore.Downloads.MIME_TYPE, mediaMime)
                put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Necto")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val resolver = reactApplicationContext.contentResolver
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("无法创建下载文件")
            try {
                resolver.openOutputStream(uri)?.use(write)
                    ?: throw IllegalStateException("无法打开下载文件")
                values.clear()
                values.put(MediaStore.Downloads.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            } catch (error: Throwable) {
                resolver.delete(uri, null, null)
                throw error
            }
            "Downloads/Necto/$safeName"
        } else {
            val root = reactApplicationContext.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                ?: reactApplicationContext.filesDir
            val directory = File(root, "Necto").apply { mkdirs() }
            var target = File(directory, safeName)
            var counter = 1
            while (target.exists()) {
                val dot = safeName.lastIndexOf('.')
                val base = if (dot > 0) safeName.substring(0, dot) else safeName
                val ext = if (dot > 0) safeName.substring(dot) else ""
                target = File(directory, "$base ($counter)$ext")
                counter++
            }
            target.outputStream().use(write)
            target.absolutePath
        }
    }

    @ReactMethod
    fun saveReceivedFile(name: String, base64: String, mime: String?, promise: Promise) = onIo(promise) {
        val bytes = Base64.decode(base64, Base64.DEFAULT)
        saveReceivedFileToDownloads(name, mime) { stream -> stream.write(bytes) }
    }

    /**
     * Save a native-staged receive file without moving its plaintext through
     * JS/RN as one large base64 string. The Go receive session still owns and
     * deletes the cache file after this callback returns.
     */
    @ReactMethod
    fun saveReceivedFileFromPath(name: String, mime: String?, path: String, promise: Promise) = onIo(promise) {
        val source = File(path)
        if (!source.isFile) throw IllegalStateException("接收文件已不存在")
        saveReceivedFileToDownloads(name, mime) { stream ->
            source.inputStream().use { input -> input.copyTo(stream) }
        }
    }

    /**
     * Open Android's system share chooser for a file saved in history. Files
     * are exposed through the already configured Necto FileProvider so the
     * receiving app only gets temporary read access to this one file.
     */
    @ReactMethod
    fun shareFile(path: String, chooserTitle: String?, promise: Promise) = onMain(promise) {
        val file = resolveShareFile(path)
        val uri = if (file != null) {
            FileProvider.getUriForFile(
                reactApplicationContext,
                "${reactApplicationContext.packageName}.necto.fileprovider",
                file,
            )
        } else {
            resolveMediaStoreShareUri(path)
                ?: throw IllegalStateException("文件已不在本机保存位置。")
        }
        val subject = file?.name
            ?: path.trim().substringAfterLast('/').substringAfterLast('\\').ifBlank { "file" }
        val mime = reactApplicationContext.contentResolver.getType(uri)
            ?: "application/octet-stream"
        val send = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, subject)
            clipData = ClipData.newRawUri(subject, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val chooser = Intent.createChooser(
            send,
            chooserTitle?.takeIf { it.isNotBlank() } ?: subject,
        ).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val activity = reactApplicationContext.currentActivity
        if (activity != null) {
            activity.startActivity(chooser)
        } else {
            reactApplicationContext.startActivity(chooser)
        }
        true
    }

    /**
     * Resolve a saved history path into a URI that React Native's Image can
     * read. Android 10+ downloads may only be reachable through their
     * MediaStore content URI, so the share resolver is used before falling
     * back from a directly readable file to MediaStore.
     */
    @ReactMethod
    fun resolveLocalFileUri(path: String, promise: Promise) = onIo(promise) {
        val clean = path.trim()
        if (clean.isEmpty()) return@onIo null
        if (clean.startsWith("content://") || clean.startsWith("file://")) return@onIo clean

        val file = try {
            resolveShareFile(clean)
        } catch (_: IllegalArgumentException) {
            null
        }
        file?.let { return@onIo Uri.fromFile(it).toString() }
        resolveMediaStoreShareUri(clean)?.toString()
    }

    private fun resolveShareFile(path: String): File? {
        val clean = path.trim()
        if (clean.isEmpty()) throw IllegalArgumentException("文件保存位置为空")
        val filename = clean.substringAfterLast('/').substringAfterLast('\\')
        if (filename.isEmpty()) throw IllegalArgumentException("文件保存位置无效")

        val candidates = mutableListOf<File>()
        val direct = File(clean)
        if (direct.isAbsolute) candidates += direct
        val withoutSlash = clean.trimStart('/')
        candidates += File(Environment.getExternalStorageDirectory(), withoutSlash)
        val relative = withoutSlash
            .removePrefix("Download/")
            .removePrefix("Downloads/")
        val publicDownloads = Environment.getExternalStoragePublicDirectory(
            Environment.DIRECTORY_DOWNLOADS,
        )
        candidates += File(publicDownloads, relative)
        candidates += File(publicDownloads, "Necto/$filename")
        val externalDownloads = reactApplicationContext.getExternalFilesDir(
            Environment.DIRECTORY_DOWNLOADS,
        )
        if (externalDownloads != null) {
            candidates += File(externalDownloads, relative)
            candidates += File(externalDownloads, "Necto/$filename")
            candidates += File(externalDownloads, withoutSlash)
        }
        candidates += File(reactApplicationContext.filesDir, "Download/Necto/$filename")
        candidates += File(reactApplicationContext.filesDir, "Downloads/Necto/$filename")
        candidates += File(reactApplicationContext.filesDir, relative)
        return candidates.firstOrNull { it.isFile && it.canRead() }
    }

    /**
     * MediaStore Downloads written on Android 10+ may only be reachable via
     * their content URI from the app UID, not through a direct filesystem
     * path. Sharing falls back to the exact Necto download entry when needed.
     */
    private fun resolveMediaStoreShareUri(path: String): Uri? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
        val filename = path.trim().substringAfterLast('/').substringAfterLast('\\')
        if (filename.isEmpty()) return null
        val collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI
        val projection = arrayOf(MediaStore.Downloads._ID)
        val selection = "${MediaStore.Downloads.DISPLAY_NAME} = ? AND " +
            "${MediaStore.Downloads.RELATIVE_PATH} LIKE ?"
        val relative = "${Environment.DIRECTORY_DOWNLOADS}/Necto/%"
        return try {
            reactApplicationContext.contentResolver.query(
                collection,
                projection,
                selection,
                arrayOf(filename, relative),
                "${MediaStore.Downloads.DATE_ADDED} DESC",
            )?.use { cursor ->
                if (!cursor.moveToFirst()) return@use null
                val id = cursor.getLong(0)
                Uri.withAppendedPath(collection, id.toString())
            }
        } catch (_: Throwable) {
            null
        }
    }

    private fun safeReceiveName(name: String): String {
        val cleaned = name.replace('\\', '/').substringAfterLast('/').replace("\u0000", "").trim().trimEnd('.')
        if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") return "received-file"
        return cleaned.take(180)
    }

    override fun invalidate() {
        nsdDiscovery.close()
        // A JS reload replaces this module (and its React context) while the
        // process, mDNS registrations and Go bridge listeners survive. Tear
        // down everything the old JS runtime owned; otherwise later reloads
        // register the same service name again ("… (2)", "… (3)", …), those
        // stale records keep pointing at QUIC listeners whose accept loop no
        // longer exists, and peers time out waiting for HelloAck.
        nsdBrowser.close()
        nsdAdvertiser.stop()
        QuicBridgeNative.nativeCloseAll()
        reactApplicationContext.removeActivityEventListener(scanListener)
        ioExecutor.shutdownNow()
        super.invalidate()
    }

    companion object {
        private const val MAX_SHARED_FILE_CHUNK = 1024 * 1024
        private const val SCAN_REQUEST = 0x4e43
    }
}
