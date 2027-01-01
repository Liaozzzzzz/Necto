import type {
  NativeBlobChunkOutcome,
  NativeFrameReadResult,
  NativeIncomingChunkProgress,
  QuicBridgePort,
} from './quic_client';
import { decodeBase64, encodeBase64 } from './base64';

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
    fileHandle: number,
    stream: number,
    sendKeyBase64: string,
    direction: number,
  ): Promise<{ chunkCount: number; uploadedBytes: number }>;
  cancelPreparedFileUpload?(fileHandle: number): Promise<void>;
  /** Optional Android fast path: decrypt and verify one received file chunk. */
  openPreparedFileChunk?(
    fileKeyBase64: string,
    contentIdBase64: string,
    index: number,
    offset: number,
    ciphertextBase64: string,
    cidBase64: string,
    plainLen: number,
  ): Promise<string>;
  /** Optional Android fast path: decrypt one session-sealed BLOB_CHUNK frame. */
  openBlobChunkPayload?(
    keyBase64: string,
    direction: number,
    type: number,
    flags: number,
    payloadBase64: string,
  ): Promise<string>;
  openIncomingFile?(
    manifestBase64: string,
    fileKeyBase64: string,
    contentIdBase64: string,
    transferIDBase64: string,
  ): Promise<string>;
  consumeIncomingFileChunk?(chunkFrameBase64: string): Promise<string | null>;
  closeIncomingFile?(handle: number): Promise<void>;
  receiveBlobChunkFrame?(
    keyBase64: string,
    direction: number,
    type: number,
    flags: number,
    payloadBase64: string,
  ): Promise<string>;
  initNativeFrameReader?(stream: number, initialBase64: string): Promise<void>;
  readNativeFrame?(stream: number, keyBase64: string, direction: number): Promise<string>;
  closeNativeFrameReader?(stream: number): Promise<void>;
  /** Native persistent transfer ledger/spool bridge (JSON method dispatch). */
  transferRequest?(method: string, payload: string): Promise<string>;
  /** Optional Android helper that opens the app-private transfers directory. */
  openTransferStore?(): Promise<string>;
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
    close: async (handle) => {
      await module.close(handle);
    },
    ...(module.uploadPreparedFile
      ? {
          uploadPreparedFile: (fileHandle: number, stream: number, sendKey: Uint8Array, direction: number) =>
            module.uploadPreparedFile!(fileHandle, stream, encodeBase64(sendKey), direction),
        }
      : {}),
    ...(module.cancelPreparedFileUpload
      ? {
          cancelPreparedFileUpload: (fileHandle: number) => module.cancelPreparedFileUpload!(fileHandle),
        }
      : {}),
    ...(module.openPreparedFileChunk
      ? {
          openPreparedChunk: async (
            fileKey: Uint8Array,
            contentId: Uint8Array,
            index: number,
            offset: number,
            ciphertext: Uint8Array,
            cid: Uint8Array,
            plainLen: number,
          ) =>
            decodeBase64(
              await module.openPreparedFileChunk!(
                encodeBase64(fileKey),
                encodeBase64(contentId),
                index,
                offset,
                encodeBase64(ciphertext),
                encodeBase64(cid),
                plainLen,
              ),
            ),
        }
      : {}),
    ...(module.openBlobChunkPayload
      ? {
          openBlobPayload: async (
            key: Uint8Array,
            direction: number,
            type: number,
            flags: number,
            payload: Uint8Array,
          ) =>
            decodeBase64(
              await module.openBlobChunkPayload!(encodeBase64(key), direction, type, flags, encodeBase64(payload)),
            ),
        }
      : {}),
    ...(module.openIncomingFile && module.consumeIncomingFileChunk && module.closeIncomingFile
      ? {
          openIncomingFile: async (
            manifest: Uint8Array,
            fileKey: Uint8Array,
            contentId: Uint8Array,
            transferId: Uint8Array,
          ) => {
            const parsed = JSON.parse(
              await module.openIncomingFile!(
                encodeBase64(manifest),
                encodeBase64(fileKey),
                encodeBase64(contentId),
                encodeBase64(transferId),
              ),
            ) as { handle: number; size: number; path: string; have?: string[]; complete?: boolean; blobId?: string };
            return {
              handle: parsed.handle,
              size: parsed.size,
              path: parsed.path,
              ...(parsed.have?.length ? { have: parsed.have.map(decodeBase64) } : {}),
              ...(parsed.complete ? { complete: true } : {}),
              ...(parsed.blobId ? { blobId: decodeBase64(parsed.blobId) } : {}),
            };
          },
          consumeIncomingFileChunk: async (chunkFrame: Uint8Array) => {
            const raw = await module.consumeIncomingFileChunk!(encodeBase64(chunkFrame));
            if (!raw) return null;
            const parsed = JSON.parse(raw) as {
              transferId: string;
              index?: number;
              receivedBytes: number;
              receivedChunks: number;
              chunkCount: number;
              complete: boolean;
              blobId?: string;
            };
            const base: NativeIncomingChunkProgress = {
              transferId: parsed.transferId,
              ...(typeof parsed.index === 'number' ? { index: parsed.index } : {}),
              receivedBytes: parsed.receivedBytes,
              receivedChunks: parsed.receivedChunks,
              chunkCount: parsed.chunkCount,
              complete: parsed.complete,
            };
            return parsed.blobId ? { ...base, blobId: decodeBase64(parsed.blobId) } : base;
          },
          closeIncomingFile: (handle: number) => module.closeIncomingFile!(handle),
        }
      : {}),
    ...(module.receiveBlobChunkFrame
      ? {
          receiveBlobChunkFrame: async (
            key: Uint8Array,
            direction: number,
            type: number,
            flags: number,
            payload: Uint8Array,
          ): Promise<NativeBlobChunkOutcome> => {
            const parsed = JSON.parse(
              await module.receiveBlobChunkFrame!(encodeBase64(key), direction, type, flags, encodeBase64(payload)),
            ) as {
              handled: boolean;
              plaintext?: string;
              progress?: {
                transferId: string;
                index?: number;
                receivedBytes: number;
                receivedChunks: number;
                chunkCount: number;
                complete: boolean;
                blobId?: string;
              };
            };
            if (!parsed.handled) {
              return { handled: false, plaintext: decodeBase64(parsed.plaintext ?? '') };
            }
            const progress = parsed.progress;
            if (!progress) throw new Error('quicbridge: missing receive chunk progress');
            const base: NativeIncomingChunkProgress = {
              transferId: progress.transferId,
              ...(typeof progress.index === 'number' ? { index: progress.index } : {}),
              receivedBytes: progress.receivedBytes,
              receivedChunks: progress.receivedChunks,
              chunkCount: progress.chunkCount,
              complete: progress.complete,
            };
            return {
              handled: true,
              progress: progress.blobId ? { ...base, blobId: decodeBase64(progress.blobId) } : base,
            };
          },
        }
      : {}),
    ...(module.initNativeFrameReader && module.readNativeFrame && module.closeNativeFrameReader
      ? {
          initNativeFrameReader: (stream: number, initialBytes: Uint8Array) =>
            module.initNativeFrameReader!(stream, encodeBase64(initialBytes)),
          readNativeFrame: async (
            stream: number,
            key: Uint8Array,
            direction: number,
          ): Promise<NativeFrameReadResult> => {
            const parsed = JSON.parse(await module.readNativeFrame!(stream, encodeBase64(key), direction)) as {
              kind: string;
              type?: number;
              flags?: number;
              payload?: string;
              chunkFrame?: string;
              progress?: {
                transferId: string;
                index?: number;
                receivedBytes: number;
                receivedChunks: number;
                chunkCount: number;
                complete: boolean;
                blobId?: string;
              };
            };
            if (parsed.kind === 'frame') {
              return {
                kind: 'frame',
                type: parsed.type ?? 0,
                flags: parsed.flags ?? 0,
                payload: decodeBase64(parsed.payload ?? ''),
              };
            }
            if (parsed.kind === 'blob') {
              return { kind: 'blob', chunkFrame: decodeBase64(parsed.chunkFrame ?? '') };
            }
            const progress = parsed.progress;
            if (parsed.kind !== 'progress' || !progress) {
              throw new Error('quicbridge: invalid native frame reader result');
            }
            const base: NativeIncomingChunkProgress = {
              transferId: progress.transferId,
              ...(typeof progress.index === 'number' ? { index: progress.index } : {}),
              receivedBytes: progress.receivedBytes,
              receivedChunks: progress.receivedChunks,
              chunkCount: progress.chunkCount,
              complete: progress.complete,
            };
            return {
              kind: 'progress',
              progress: progress.blobId ? { ...base, blobId: decodeBase64(progress.blobId) } : base,
            };
          },
          closeNativeFrameReader: (stream: number) => module.closeNativeFrameReader!(stream),
        }
      : {}),
    ...(module.transferRequest
      ? {
          transferRequest: async (method: string, payload: string) =>
            JSON.parse(await module.transferRequest!(method, payload)) as unknown,
        }
      : {}),
    ...(module.openTransferStore
      ? {
          openTransferStore: async () => JSON.parse(await module.openTransferStore!()) as unknown,
        }
      : {}),
  };
}
