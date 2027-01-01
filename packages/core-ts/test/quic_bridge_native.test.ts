import { describe, expect, it } from 'vitest';
import { decodeBase64, encodeBase64, nativeQuicBridge, type NativeQuicBridgeModule } from '../src';

describe('base64 for the React Native bridge', () => {
  it("matches Node's base64 for standard vectors and arbitrary bytes", () => {
    const vectors = ['', 'f', 'fo', 'foo', 'foob', 'fooba', 'foobar', 'hello necto ✓'];
    for (const text of vectors) {
      const bytes = new TextEncoder().encode(text);
      expect(encodeBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
      expect(decodeBase64(encodeBase64(bytes))).toEqual(bytes);
    }
    const bytes = Uint8Array.from({ length: 257 }, (_, i) => (i * 73 + 19) & 0xff);
    expect(encodeBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    expect(decodeBase64(Buffer.from(bytes).toString('base64'))).toEqual(bytes);
    for (const length of [3 * 2048 - 1, 3 * 2048, 3 * 2048 + 1, 3 * 4096 + 2]) {
      const large = Uint8Array.from({ length }, (_, i) => (i * 29 + 7) & 0xff);
      expect(encodeBase64(large)).toBe(Buffer.from(large).toString('base64'));
      expect(decodeBase64(encodeBase64(large))).toEqual(large);
    }
  });

  it('rejects malformed input', () => {
    expect(() => decodeBase64('a')).toThrow(/invalid length/);
    expect(() => decodeBase64('!!!!')).toThrow(/invalid character/);
  });
});

describe('nativeQuicBridge', () => {
  it('converts base64 byte strings at the native boundary', async () => {
    const calls: string[] = [];
    const native: NativeQuicBridgeModule = {
      async listen(addr, alpn) {
        calls.push(`listen:${addr}:${alpn}`);
        return { handle: 1, address: addr };
      },
      async accept(listener, timeoutMs) {
        calls.push(`accept:${listener}:${timeoutMs}`);
        return 2;
      },
      async dial(addr, alpn, timeoutMs) {
        calls.push(`dial:${addr}:${alpn}:${timeoutMs}`);
        return 3;
      },
      async openStream(conn) {
        calls.push(`open:${conn}`);
        return 4;
      },
      async acceptStream(conn, timeoutMs) {
        calls.push(`acceptStream:${conn}:${timeoutMs}`);
        return 5;
      },
      async read(stream, maxLen) {
        calls.push(`read:${stream}:${maxLen}`);
        return encodeBase64(Uint8Array.from([1, 2, 3]));
      },
      async write(stream, data) {
        calls.push(`write:${stream}:${data}`);
      },
      async exportKeyingMaterial(conn, label, length) {
        calls.push(`exporter:${conn}:${label}:${length}`);
        return encodeBase64(Uint8Array.from({ length }, (_, i) => i));
      },
      async close(handle) {
        calls.push(`close:${handle}`);
      },
    };
    const bridge = nativeQuicBridge(native);
    expect((await bridge.listen('hub:4433', 'necto/1')).handle).toBe(1);
    expect(await bridge.accept(1)).toBe(2);
    expect(await bridge.dial('hub:4433', 'necto/1', 5000)).toBe(3);
    expect(await bridge.openStream(3)).toBe(4);
    expect(await bridge.acceptStream(3, 100)).toBe(5);
    expect(await bridge.read(4, 64)).toEqual(Uint8Array.from([1, 2, 3]));
    await bridge.write(4, Uint8Array.from([9, 8, 7]));
    expect(await bridge.exportKeyingMaterial(3, 'necto/1/bind', 4)).toEqual(Uint8Array.from([0, 1, 2, 3]));
    await bridge.close(4);
    expect(calls).toEqual([
      'listen:hub:4433:necto/1',
      'accept:1:0',
      'dial:hub:4433:necto/1:5000',
      'open:3',
      'acceptStream:3:100',
      'read:4:64',
      'write:4:CQgH',
      'exporter:3:necto/1/bind:4',
      'close:4',
    ]);
  });

  it('exposes the optional prepared-file upload fast path', async () => {
    const calls: string[] = [];
    const native = {
      async uploadPreparedFile(fileHandle: number, stream: number, key: string, direction: number) {
        calls.push(`upload:${fileHandle}:${stream}:${key}:${direction}`);
        return { chunkCount: 2, uploadedBytes: 123 };
      },
      async cancelPreparedFileUpload(handle: number) {
        calls.push(`cancel:${handle}`);
      },
    } as unknown as NativeQuicBridgeModule;
    const bridge = nativeQuicBridge(native);
    expect(await bridge.uploadPreparedFile!(7, 9, Uint8Array.from([1, 2, 3]), 0)).toEqual({
      chunkCount: 2,
      uploadedBytes: 123,
    });
    await bridge.cancelPreparedFileUpload!(7);
    expect(calls).toEqual(['upload:7:9:AQID:0', 'cancel:7']);
  });

  it('exposes the optional native incoming-chunk opener', async () => {
    let received: unknown[] = [];
    const native = {
      async openPreparedFileChunk(...args: unknown[]) {
        received = args;
        return encodeBase64(Uint8Array.from([4, 5, 6]));
      },
    } as unknown as NativeQuicBridgeModule;
    const bridge = nativeQuicBridge(native);
    const plain = await bridge.openPreparedChunk!(
      Uint8Array.from([1]),
      Uint8Array.from([2]),
      3,
      4,
      Uint8Array.from([5]),
      Uint8Array.from([6]),
      7,
    );
    expect(plain).toEqual(Uint8Array.from([4, 5, 6]));
    expect(received).toEqual(['AQ==', 'Ag==', 3, 4, 'BQ==', 'Bg==', 7]);
  });

  it('exposes the optional native outer payload opener', async () => {
    let received: unknown[] = [];
    const native = {
      async openBlobChunkPayload(...args: unknown[]) {
        received = args;
        return encodeBase64(Uint8Array.from([7, 8]));
      },
    } as unknown as NativeQuicBridgeModule;
    const bridge = nativeQuicBridge(native);
    const plain = await bridge.openBlobPayload!(Uint8Array.from([1]), 0, 3, 1, Uint8Array.from([5]));
    expect(plain).toEqual(Uint8Array.from([7, 8]));
    expect(received).toEqual(['AQ==', 0, 3, 1, 'BQ==']);
  });

  it('exposes the optional native receive session', async () => {
    const calls: unknown[][] = [];
    let consumeResults = 0;
    const native = {
      async openIncomingFile(...args: unknown[]) {
        calls.push(args);
        return JSON.stringify({
          handle: 5,
          size: 100,
          path: '/tmp/necto.part',
          have: [encodeBase64(Uint8Array.from([7, 8]))],
          complete: true,
          blobId: encodeBase64(Uint8Array.from([9, 9])),
        });
      },
      async consumeIncomingFileChunk(...args: unknown[]) {
        calls.push(args);
        consumeResults += 1;
        if (consumeResults === 2) return null;
        return JSON.stringify({
          transferId: 'ab'.repeat(16),
          receivedBytes: 100,
          receivedChunks: 1,
          chunkCount: 1,
          complete: true,
          blobId: encodeBase64(Uint8Array.from([9, 9])),
        });
      },
      async closeIncomingFile(...args: unknown[]) {
        calls.push(args);
      },
    } as unknown as NativeQuicBridgeModule;
    const bridge = nativeQuicBridge(native);
    expect(
      await bridge.openIncomingFile!(
        Uint8Array.from([1]),
        Uint8Array.from([2]),
        Uint8Array.from([3]),
        Uint8Array.from([6]),
      ),
    ).toEqual({
      handle: 5,
      size: 100,
      path: '/tmp/necto.part',
      have: [Uint8Array.from([7, 8])],
      complete: true,
      blobId: Uint8Array.from([9, 9]),
    });
    expect(await bridge.consumeIncomingFileChunk!(Uint8Array.from([4]))).toEqual({
      transferId: 'ab'.repeat(16),
      receivedBytes: 100,
      receivedChunks: 1,
      chunkCount: 1,
      complete: true,
      blobId: Uint8Array.from([9, 9]),
    });
    expect(await bridge.consumeIncomingFileChunk!(Uint8Array.from([5]))).toBeNull();
    await bridge.closeIncomingFile!(5);
    expect(calls).toEqual([['AQ==', 'Ag==', 'Aw==', 'Bg=='], ['BA=='], ['BQ=='], [5]]);
  });

  it('maps the combined native BLOB_CHUNK receive outcome', async () => {
    let handled = true;
    const native = {
      async receiveBlobChunkFrame() {
        return handled
          ? JSON.stringify({
              handled: true,
              progress: {
                transferId: 'ab'.repeat(16),
                receivedBytes: 4,
                receivedChunks: 1,
                chunkCount: 1,
                complete: true,
                blobId: encodeBase64(Uint8Array.from([9, 9])),
              },
            })
          : JSON.stringify({
              handled: false,
              plaintext: encodeBase64(Uint8Array.from([1, 2, 3])),
            });
      },
    } as unknown as NativeQuicBridgeModule;
    const bridge = nativeQuicBridge(native);
    expect(await bridge.receiveBlobChunkFrame!(Uint8Array.from([1]), 0, 3, 0, Uint8Array.from([2]))).toMatchObject({
      handled: true,
      progress: {
        transferId: 'ab'.repeat(16),
        complete: true,
        blobId: Uint8Array.from([9, 9]),
      },
    });
    handled = false;
    expect(await bridge.receiveBlobChunkFrame!(Uint8Array.from([1]), 0, 3, 0, Uint8Array.from([2]))).toEqual({
      handled: false,
      plaintext: Uint8Array.from([1, 2, 3]),
    });
  });

  it('maps persistent native frame reader results', async () => {
    const calls: unknown[][] = [];
    let readCount = 0;
    const native = {
      async initNativeFrameReader(...args: unknown[]) {
        calls.push(args);
      },
      async readNativeFrame(...args: unknown[]) {
        calls.push(args);
        readCount += 1;
        if (readCount === 1) {
          return JSON.stringify({
            kind: 'frame',
            type: 6,
            flags: 0,
            payload: encodeBase64(Uint8Array.from([1, 2])),
          });
        }
        return JSON.stringify({
          kind: 'progress',
          progress: {
            transferId: 'ab'.repeat(16),
            receivedBytes: 4,
            receivedChunks: 1,
            chunkCount: 1,
            complete: true,
            blobId: encodeBase64(Uint8Array.from([9, 9])),
          },
        });
      },
      async closeNativeFrameReader(...args: unknown[]) {
        calls.push(args);
      },
    } as unknown as NativeQuicBridgeModule;
    const bridge = nativeQuicBridge(native);
    await bridge.initNativeFrameReader!(5, Uint8Array.from([1, 2]));
    expect(await bridge.readNativeFrame!(5, Uint8Array.from([3]), 0)).toEqual({
      kind: 'frame',
      type: 6,
      flags: 0,
      payload: Uint8Array.from([1, 2]),
    });
    expect(await bridge.readNativeFrame!(5, Uint8Array.from([3]), 0)).toMatchObject({
      kind: 'progress',
      progress: {
        transferId: 'ab'.repeat(16),
        complete: true,
        blobId: Uint8Array.from([9, 9]),
      },
    });
    await bridge.closeNativeFrameReader!(5);
    expect(calls).toEqual([[5, 'AQI='], [5, 'Aw==', 0], [5, 'Aw==', 0], [5]]);
  });
});
