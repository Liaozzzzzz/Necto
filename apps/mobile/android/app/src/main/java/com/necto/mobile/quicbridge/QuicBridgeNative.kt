package com.necto.mobile.quicbridge

/**
 * JNI boundary for cmd/quicbridge (Go c-shared). It only carries QUIC
 * primitives: connections, streams, reads/writes, exporter secrets. The necto
 * protocol, handshake and all cryptography live in packages/core-ts.
 */
object QuicBridgeNative {
    init {
        System.loadLibrary("quicbridge")
    }

    @JvmStatic external fun nativeListen(addr: String, alpn: String): String
    @JvmStatic external fun nativeAccept(listener: Long, timeoutMs: Int): Long
    @JvmStatic external fun nativeDial(addr: String, alpn: String, timeoutMs: Int): Long
    @JvmStatic external fun nativeOpenStream(conn: Long): Long
    @JvmStatic external fun nativeAcceptStream(conn: Long, timeoutMs: Int): Long
    @JvmStatic external fun nativeRead(stream: Long, maxLen: Int): ByteArray
    @JvmStatic external fun nativeWrite(stream: Long, data: ByteArray)
    @JvmStatic external fun nativeExportKeyingMaterial(conn: Long, label: String, length: Int): ByteArray
    @JvmStatic external fun nativeClose(handle: Long)
}
