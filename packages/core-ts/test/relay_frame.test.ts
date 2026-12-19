import { describe, expect, it } from "vitest";
import {
  decodeRelayOpen, decodeRelayOpened, encodeRelayOpen, encodeRelayOpened,
} from "../src";

describe("relay frame CBOR", () => {
  it("round-trips RELAY_OPEN", () => {
    const targetDevice = new Uint8Array(16).fill(0x5a);
    const frame = decodeRelayOpen(encodeRelayOpen({ targetDevice, streamId: 42 }));
    expect(frame.targetDevice).toEqual(targetDevice);
    expect(frame.streamId).toBe(42);
    expect(() => encodeRelayOpen({ targetDevice: new Uint8Array(15), streamId: 1 })).toThrow();
  });

  it("round-trips both accepted and rejected RELAY_OPENED", () => {
    expect(decodeRelayOpened(encodeRelayOpened({ streamId: 7, ok: true }))).toEqual({ streamId: 7, ok: true });
    expect(decodeRelayOpened(encodeRelayOpened({ streamId: 8, ok: false, reason: "no such peer" })))
      .toEqual({ streamId: 8, ok: false, reason: "no such peer" });
  });

  it("requires a reason when rejecting a relay", () => {
    expect(() => encodeRelayOpened({ streamId: 9, ok: false })).toThrow();
  });
});
