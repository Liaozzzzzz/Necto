package com.necto.mobile.quicbridge

/**
 * JNI boundary for cmd/quicbridge (Go c-shared). It carries QUIC primitives
 * and the Go-core file chunking/sealing helper used by large outgoing shares.
 * The necto session state machine remains in packages/core-ts.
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
    @JvmStatic external fun nativeFileOpen(path: String, groupKeyBase64: String, transferIDBase64: String): String
    @JvmStatic external fun nativeFileNext(handle: Long): String?
    @JvmStatic external fun nativeFileFinish(handle: Long, name: String, mime: String, epoch: Int, createdAtMs: Long): String
    @JvmStatic external fun nativeFileClose(handle: Long)
    @JvmStatic external fun nativeFileUpload(handle: Long, stream: Long, sendKeyBase64: String, direction: Int): String
    @JvmStatic external fun nativeFileCancelUpload(handle: Long)
    @JvmStatic external fun nativeFileUploadProgress(handle: Long): String
}
