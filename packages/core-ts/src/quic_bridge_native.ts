import type { QuicBridgePort } from "./quic_client";
import { decodeBase64, encodeBase64 } from "./base64";

/**
 * The Promise-based shape of the React Native module registered by
 * apps/mobile/android/.../quicbridge/QuicBridgeModule.kt. Byte arrays cross the
 * React Native bridge as base64 strings; this adapter restores Uint8Array for
 * QuicClient without leaking the base64 detail into the protocol code.
 */
export interface NativeQuicBridgeModule {
  listen(addr: string, alpn: string): Promise<{ handle: number; address: string }>;
  accept(listener: number, timeoutMs: number): Promise<number>;
  dial(addr: string, alpn: string, timeoutMs: number): Promise<number>;
  openStream(conn: number): Promise<number>;
  acceptStream(conn: number, timeoutMs: number): Promise<number>;
  read(stream: number, maxLen: number): Promise<string>;
  write(stream: number, data: string): Promise<void>;
  exportKeyingMaterial(conn: number, label: string, length: number): Promise<string>;
  close(handle: number): Promise<void>;
  /** Optional Android fast path: upload a Go-core prepared file to one stream. */
  uploadPreparedFile?(
    fileHandle: number, stream: number, sendKeyBase64: string, direction: number,
  ): Promise<{ chunkCount: number; uploadedBytes: number }>;
  cancelPreparedFileUpload?(fileHandle: number): Promise<void>;
}

export function nativeQuicBridge(module: NativeQuicBridgeModule): QuicBridgePort {
  return {
    listen: (addr, alpn) => module.listen(addr, alpn),
    accept: (listener, timeoutMs = 0) => module.accept(listener, timeoutMs),
    dial: (addr, alpn, timeoutMs = 0) => module.dial(addr, alpn, timeoutMs),
    openStream: (conn) => module.openStream(conn),
    acceptStream: (conn, timeoutMs = 0) => module.acceptStream(conn, timeoutMs),
    read: async (stream, maxLen) => decodeBase64(await module.read(stream, maxLen)),
    write: async (stream, data) => {
      await module.write(stream, encodeBase64(data));
    },
    exportKeyingMaterial: async (conn, label, length) =>
      decodeBase64(await module.exportKeyingMaterial(conn, label, length)),
    close: async (handle) => { await module.close(handle); },
    ...(module.uploadPreparedFile ? {
      uploadPreparedFile: (fileHandle: number, stream: number, sendKey: Uint8Array, direction: number) =>
        module.uploadPreparedFile!(fileHandle, stream, encodeBase64(sendKey), direction),
    } : {}),
    ...(module.cancelPreparedFileUpload ? {
      cancelPreparedFileUpload: (fileHandle: number) => module.cancelPreparedFileUpload!(fileHandle),
    } : {}),
  };
}
