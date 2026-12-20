import { describe, expect, it } from "vitest";
import {
  decodeBase64, encodeBase64, nativeQuicBridge,
  type NativeQuicBridgeModule,
} from "../src";

describe("base64 for the React Native bridge", () => {
  it("matches Node's base64 for standard vectors and arbitrary bytes", () => {
    const vectors = ["", "f", "fo", "foo", "foob", "fooba", "foobar", "hello necto ✓"];
    for (const text of vectors) {
      const bytes = new TextEncoder().encode(text);
      expect(encodeBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
      expect(decodeBase64(encodeBase64(bytes))).toEqual(bytes);
    }
    const bytes = Uint8Array.from({ length: 257 }, (_, i) => (i * 73 + 19) & 0xff);
    expect(encodeBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
    expect(decodeBase64(Buffer.from(bytes).toString("base64"))).toEqual(bytes);
  });

  it("rejects malformed input", () => {
    expect(() => decodeBase64("a")).toThrow(/invalid length/);
    expect(() => decodeBase64("!!!!")).toThrow(/invalid character/);
  });
});

describe("nativeQuicBridge", () => {
  it("converts base64 byte strings at the native boundary", async () => {
    const calls: string[] = [];
    const native: NativeQuicBridgeModule = {
      async listen(addr, alpn) { calls.push(`listen:${addr}:${alpn}`); return { handle: 1, address: addr }; },
      async accept(listener, timeoutMs) { calls.push(`accept:${listener}:${timeoutMs}`); return 2; },
      async dial(addr, alpn, timeoutMs) { calls.push(`dial:${addr}:${alpn}:${timeoutMs}`); return 3; },
      async openStream(conn) { calls.push(`open:${conn}`); return 4; },
      async acceptStream(conn, timeoutMs) { calls.push(`acceptStream:${conn}:${timeoutMs}`); return 5; },
      async read(stream, maxLen) { calls.push(`read:${stream}:${maxLen}`); return encodeBase64(Uint8Array.from([1, 2, 3])); },
      async write(stream, data) { calls.push(`write:${stream}:${data}`); },
      async exportKeyingMaterial(conn, label, length) {
        calls.push(`exporter:${conn}:${label}:${length}`);
        return encodeBase64(Uint8Array.from({ length }, (_, i) => i));
      },
      async close(handle) { calls.push(`close:${handle}`); },
    };
    const bridge = nativeQuicBridge(native);
    expect((await bridge.listen("hub:4433", "necto/1")).handle).toBe(1);
    expect(await bridge.accept(1)).toBe(2);
    expect(await bridge.dial("hub:4433", "necto/1", 5000)).toBe(3);
    expect(await bridge.openStream(3)).toBe(4);
    expect(await bridge.acceptStream(3, 100)).toBe(5);
    expect(await bridge.read(4, 64)).toEqual(Uint8Array.from([1, 2, 3]));
    await bridge.write(4, Uint8Array.from([9, 8, 7]));
    expect(await bridge.exportKeyingMaterial(3, "necto/1/bind", 4)).toEqual(Uint8Array.from([0, 1, 2, 3]));
    await bridge.close(4);
    expect(calls).toEqual([
      "listen:hub:4433:necto/1", "accept:1:0", "dial:hub:4433:necto/1:5000", "open:3",
      "acceptStream:3:100", "read:4:64", "write:4:CQgH", "exporter:3:necto/1/bind:4", "close:4",
    ]);
  });

  it("exposes the optional prepared-file upload fast path", async () => {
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
    expect(await bridge.uploadPreparedFile!(7, 9, Uint8Array.from([1, 2, 3]), 0))
      .toEqual({ chunkCount: 2, uploadedBytes: 123 });
    await bridge.cancelPreparedFileUpload!(7);
    expect(calls).toEqual(["upload:7:9:AQID:0", "cancel:7"]);
  });
});
