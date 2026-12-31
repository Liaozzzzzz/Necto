package com.necto.mobile.quicbridge

import android.util.Base64
import java.io.File
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.concurrent.Executors

/**
 * React Native façade over QuicBridgeNative. Methods are blocking native calls
 * running on a cached pool; JS receives promises. Byte arrays cross the bridge
 * as base64 strings (the TS adapter converts them back to Uint8Array).
 */
class QuicBridgeModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val executor = Executors.newCachedThreadPool()

    override fun getName(): String = "QuicBridge"

    private fun run(promise: Promise, block: () -> Any?) {
        executor.execute {
            try {
                promise.resolve(block())
            } catch (error: Throwable) {
                promise.reject("E_QUIC_BRIDGE", error.message ?: "quic bridge failure", error)
            }
        }
    }

    @ReactMethod
    fun listen(addr: String, alpn: String, promise: Promise) = run(promise) {
        val result = QuicBridgeNative.nativeListen(addr, alpn)
        val parts = result.split("\n", limit = 2)
        val map = Arguments.createMap()
        map.putDouble("handle", parts[0].toDouble())
        map.putString("address", parts.getOrElse(1) { "" })
        map
    }

    @ReactMethod
    fun accept(listener: Double, timeoutMs: Double, promise: Promise) = run(promise) {
        QuicBridgeNative.nativeAccept(listener.toLong(), timeoutMs.toInt()).toDouble()
    }

    @ReactMethod
    fun dial(addr: String, alpn: String, timeoutMs: Double, promise: Promise) = run(promise) {
        QuicBridgeNative.nativeDial(addr, alpn, timeoutMs.toInt()).toDouble()
    }

    @ReactMethod
    fun openStream(conn: Double, promise: Promise) = run(promise) {
        QuicBridgeNative.nativeOpenStream(conn.toLong()).toDouble()
    }

    @ReactMethod
    fun acceptStream(conn: Double, timeoutMs: Double, promise: Promise) = run(promise) {
        QuicBridgeNative.nativeAcceptStream(conn.toLong(), timeoutMs.toInt()).toDouble()
    }

    @ReactMethod
    fun read(stream: Double, maxLen: Double, promise: Promise) = run(promise) {
        val bytes = QuicBridgeNative.nativeRead(stream.toLong(), maxLen.toInt())
        Base64.encodeToString(bytes, Base64.NO_WRAP)
    }

    @ReactMethod
    fun write(stream: Double, data: String, promise: Promise) = run(promise) {
        QuicBridgeNative.nativeWrite(stream.toLong(), Base64.decode(data, Base64.DEFAULT))
        null
    }

    /**
     * Fast path for large outgoing shares: the Go core consumes the prepared
     * file itself, seals every BLOB_CHUNK frame with the session send key and
     * writes it straight to this QUIC stream. The JS thread sees one promise
     * instead of a base64 frame round-trip per chunk.
     */
    @ReactMethod
    fun uploadPreparedFile(
        fileHandle: Double,
        stream: Double,
        sendKeyBase64: String,
        direction: Double,
        promise: Promise,
    ) = run(promise) {
        val result = QuicBridgeNative.nativeFileUpload(
            fileHandle.toLong(), stream.toLong(), sendKeyBase64, direction.toInt(),
        )
        val parts = result.split("\n", limit = 2)
        Arguments.createMap().apply {
            putDouble("chunkCount", parts[0].toDouble())
            putDouble("uploadedBytes", parts.getOrElse(1) { "0" }.toDouble())
        }
    }

    @ReactMethod
    fun cancelPreparedFileUpload(fileHandle: Double, promise: Promise) = run(promise) {
        QuicBridgeNative.nativeFileCancelUpload(fileHandle.toLong())
        null
    }

    /**
     * Decrypt and verify one received chunk in the Go core. The legacy
     * React Native bridge carries bytes as base64 strings; using the native
     * core avoids running two pure-JS AEAD operations per 256 KB on Hermes.
     */
    @ReactMethod
    fun openPreparedFileChunk(
        fileKeyBase64: String,
        contentIdBase64: String,
        index: Double,
        offset: Double,
        ciphertextBase64: String,
        cidBase64: String,
        plainLen: Double,
        promise: Promise,
    ) = run(promise) {
        QuicBridgeNative.nativeChunkOpen(
            fileKeyBase64,
            contentIdBase64,
            index.toInt(),
            offset.toLong(),
            ciphertextBase64,
            cidBase64,
            plainLen.toInt(),
        )
    }

    /**
     * Outer session-frame decryption for an incoming BLOB_CHUNK. This is the
     * second pure-JS XChaCha20-Poly1305 pass per chunk; moving it to the Go
     * core makes the whole receive path native except CBOR decoding.
     */
    @ReactMethod
    fun openBlobChunkPayload(
        keyBase64: String,
        direction: Double,
        type: Double,
        flags: Double,
        payloadBase64: String,
        promise: Promise,
    ) = run(promise) {
        QuicBridgeNative.nativeFrameOpenPayload(
            keyBase64,
            direction.toInt(),
            type.toInt(),
            flags.toInt(),
            payloadBase64,
        )
    }

    /**
     * Native receive session: decrypt, verify and write every chunk to a temp
     * file without sending the plaintext back through JS.
     */
    @ReactMethod
    fun openIncomingFile(
        manifestBase64: String,
        fileKeyBase64: String,
        contentIdBase64: String,
        transferIDBase64: String,
        promise: Promise,
    ) = run(promise) {
        QuicBridgeNative.nativeReceiveOpen(
            reactApplicationContext.cacheDir.absolutePath,
            transferIDBase64,
            fileKeyBase64,
            contentIdBase64,
            manifestBase64,
        ) ?: throw IllegalStateException("无法创建接收文件")
    }

    @ReactMethod
    fun consumeIncomingFileChunk(chunkFrameBase64: String, promise: Promise) = run(promise) {
        QuicBridgeNative.nativeReceiveChunk(chunkFrameBase64)
    }

    @ReactMethod
    fun closeIncomingFile(handle: Double, promise: Promise) = run(promise) {
        QuicBridgeNative.nativeReceiveClose(handle.toLong())
        null
    }

    /**
     * Narrow JSON bridge for the persistent mobile transfer ledger and
     * transfer-owned chunk spool (necto-transfers.db + core/cas).
     */
    @ReactMethod
    fun transferRequest(method: String, payload: String, promise: Promise) = run(promise) {
        QuicBridgeNative.nativeTransferRequest(method, payload)
    }

    /** Open the persistent transfer ledger in the app-private filesDir. */
    @ReactMethod
    fun openTransferStore(promise: Promise) = run(promise) {
        val baseDir = File(reactApplicationContext.filesDir, "transfers").absolutePath
        val payload = org.json.JSONObject().put("baseDir", baseDir).toString()
        QuicBridgeNative.nativeTransferRequest("open", payload)
    }

    /** Decrypt outer session payload and either stage the chunk natively or return its plaintext for JS. */
    @ReactMethod
    fun receiveBlobChunkFrame(
        keyBase64: String,
        direction: Double,
        type: Double,
        flags: Double,
        payloadBase64: String,
        promise: Promise,
    ) = run(promise) {
        QuicBridgeNative.nativeReceiveBlobChunk(
            keyBase64,
            direction.toInt(),
            type.toInt(),
            flags.toInt(),
            payloadBase64,
        )
    }

    @ReactMethod
    fun initNativeFrameReader(
        stream: Double,
        initialBase64: String,
        promise: Promise,
    ) = run(promise) {
        QuicBridgeNative.nativeFrameReaderInit(stream.toLong(), initialBase64)
        null
    }

    @ReactMethod
    fun readNativeFrame(
        stream: Double,
        keyBase64: String,
        direction: Double,
        promise: Promise,
    ) = run(promise) {
        QuicBridgeNative.nativeFrameReaderNext(
            stream.toLong(),
            keyBase64,
            direction.toInt(),
        )
    }

    @ReactMethod
    fun closeNativeFrameReader(stream: Double, promise: Promise) = run(promise) {
        QuicBridgeNative.nativeFrameReaderClose(stream.toLong())
        null
    }

    @ReactMethod
    fun exportKeyingMaterial(conn: Double, label: String, length: Double, promise: Promise) = run(promise) {
        val bytes = QuicBridgeNative.nativeExportKeyingMaterial(conn.toLong(), label, length.toInt())
        Base64.encodeToString(bytes, Base64.NO_WRAP)
    }

    @ReactMethod
    fun close(handle: Double, promise: Promise) = run(promise) {
        QuicBridgeNative.nativeClose(handle.toLong())
        null
    }

    override fun invalidate() {
        executor.shutdownNow()
        super.invalidate()
    }
}
