import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { encodePairingURI, parsePairingURI, webPortOrDefault, type PairingURI } from '../src/pairing_uri';

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

describe('pairing QR URI golden vector', () => {
  const v = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../../tests/vectors/pairing-uri-01.json', import.meta.url)), 'utf8'),
  );
  it('encodes and parses the canonical vector URI', () => {
    const uri: PairingURI = {
      groupId: fromHex(v.group_id_hex),
      inviterDeviceId: fromHex(v.inviter_device_id_hex),
      token: fromHex(v.token_hex),
      expiresAtMs: v.expires_at_ms,
      host: v.uri_options.host,
      webPort: v.uri_options.web_port,
      quicPort: v.uri_options.quic_port,
      fingerprint: fromHex(v.uri_options.fingerprint_hex),
    };
    expect(encodePairingURI(uri)).toBe(v.uri);
    const parsed = parsePairingURI(v.uri);
    expect(parsed.groupId).toEqual(uri.groupId);
    expect(parsed.inviterDeviceId).toEqual(uri.inviterDeviceId);
    expect(parsed.token).toEqual(uri.token);
    expect(parsed.expiresAtMs).toBe(uri.expiresAtMs);
    expect(parsed.host).toBe(uri.host);
    expect(parsed.webPort).toBe(uri.webPort);
    expect(parsed.quicPort).toBe(uri.quicPort);
    expect(uri.quicPort).toBe(4433);
    expect(parsed.fingerprint).toEqual(uri.fingerprint);
  });

  it('defaults omitted web port and rejects duplicates/bad versions', () => {
    const u = new URL(v.uri);
    u.searchParams.delete('w');
    u.searchParams.delete('h');
    u.searchParams.delete('q');
    u.searchParams.delete('fp');
    const parsed = parsePairingURI(u.toString());
    expect(parsed.webPort).toBeUndefined();
    expect(webPortOrDefault(parsed)).toBe(8080);
    expect(parsed.host).toBeUndefined();
    expect(parsed.quicPort).toBeUndefined();
    expect(() => parsePairingURI(v.uri + '&v=1')).toThrow();
    expect(() => parsePairingURI(v.uri.replace('v=1', 'v=2'))).toThrow();
  });

  it("does not depend on React Native's unimplemented URL API", () => {
    const uri: PairingURI = {
      groupId: new Uint8Array(16).fill(1),
      inviterDeviceId: new Uint8Array(16).fill(2),
      token: new Uint8Array(32).fill(3),
      expiresAtMs: 1760000000000,
      host: '127.0.0.1:53707',
      webPort: 53707,
      quicPort: 4433,
      fingerprint: new Uint8Array(8).fill(4),
    };
    const originalURL = globalThis.URL;
    const originalURLSearchParams = globalThis.URLSearchParams;
    try {
      (globalThis as any).URL = class {
        constructor() {
          throw new Error('URL.protocol is not implemented');
        }
      };
      (globalThis as any).URLSearchParams = class {
        constructor() {
          throw new Error('URLSearchParams.set is not implemented');
        }
      };
      const encoded = encodePairingURI(uri);
      const parsed = parsePairingURI(encoded);
      expect(parsed.groupId).toEqual(uri.groupId);
      expect(parsed.inviterDeviceId).toEqual(uri.inviterDeviceId);
      expect(parsed.token).toEqual(uri.token);
      expect(parsed.host).toBe(uri.host);
      expect(parsed.webPort).toBe(uri.webPort);
      expect(parsed.quicPort).toBe(uri.quicPort);
      expect(parsed.fingerprint).toEqual(uri.fingerprint);
    } finally {
      (globalThis as any).URL = originalURL;
      (globalThis as any).URLSearchParams = originalURLSearchParams;
    }
  });
});
