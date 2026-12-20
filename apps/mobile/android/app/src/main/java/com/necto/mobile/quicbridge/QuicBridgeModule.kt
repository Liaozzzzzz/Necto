package com.necto.mobile.quicbridge

import android.util.Base64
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
