// necto://pair QR URI parser/encoder (docs/protocol.md §4.6, v0.14).

export const DEFAULT_WEB_PORT = 8080;

export class PairingURIError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PairingURIError";
  }
}

export interface PairingURI {
  knotId: Uint8Array;
  inviterDeviceId: Uint8Array;
  token: Uint8Array;
  expiresAtMs: number;
  host?: string;
  webPort?: number;
  quicPort?: number;
  fingerprint?: Uint8Array;
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(text: string): Uint8Array {
  const upper = text.toUpperCase();
  if (!/^[A-Z2-7]+$/.test(upper)) throw new PairingURIError("pairing URI: invalid base32");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of upper) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new PairingURIError("pairing URI: invalid base64url token");
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  let binary: string;
  try { binary = atob(padded); } catch { throw new PairingURIError("pairing URI: invalid base64url token"); }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  if (text.length % 4 === 1) throw new PairingURIError("pairing URI: invalid base64url token");
  if (base64UrlEncode(out) !== text) throw new PairingURIError("pairing URI: non-canonical base64url token");
  return out;
}

function validateHostPort(s: string): void {
  if (s.trim() !== s || /[\r\n\t]/.test(s)) throw new PairingURIError("pairing URI: h contains whitespace");
  let host: string;
  let portText: string;
  if (s.startsWith("[")) {
    const end = s.indexOf("]");
    if (end < 0 || s[end + 1] !== ":") throw new PairingURIError("pairing URI: h must be host:port");
    host = s.slice(1, end);
    portText = s.slice(end + 2);
  } else {
    const idx = s.lastIndexOf(":");
    if (idx <= 0) throw new PairingURIError("pairing URI: h must be host:port");
    host = s.slice(0, idx);
    portText = s.slice(idx + 1);
    if (host.includes(":")) throw new PairingURIError("pairing URI: h must be host:port");
  }
  if (host === "" || /\s/.test(host)) throw new PairingURIError("pairing URI: h has an invalid host");
  if (!/^\d+$/.test(portText)) throw new PairingURIError("pairing URI: h has an invalid port");
  const port = Number(portText);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new PairingURIError("pairing URI: h has an invalid port");
}

export function validatePairingURI(u: PairingURI): void {
  if (u.knotId.length !== 16) throw new PairingURIError("pairing URI: knot_id must be 16 bytes");
  if (u.inviterDeviceId.length !== 16) throw new PairingURIError("pairing URI: inviter device_id must be 16 bytes");
  if (u.token.length !== 32) throw new PairingURIError("pairing URI: join token must be 32 bytes");
  if (!Number.isSafeInteger(u.expiresAtMs) || u.expiresAtMs <= 0) throw new PairingURIError("pairing URI: exp must be a positive ms timestamp");
  if (u.host !== undefined) validateHostPort(u.host);
  if (u.webPort !== undefined && (!Number.isInteger(u.webPort) || u.webPort <= 0 || u.webPort > 65535)) {
    throw new PairingURIError("pairing URI: w is not a valid TCP port");
  }
  if (u.quicPort !== undefined && (!Number.isInteger(u.quicPort) || u.quicPort <= 0 || u.quicPort > 65535)) {
    throw new PairingURIError("pairing URI: q is not a valid UDP port");
  }
  if (u.fingerprint !== undefined && u.fingerprint.length !== 8) throw new PairingURIError("pairing URI: fingerprint must be 8 bytes");
}

export function encodePairingURI(u: PairingURI): string {
  validatePairingURI(u);
  const q = new URLSearchParams();
  q.set("v", "1");
  q.set("knot", base32Encode(u.knotId).toLowerCase());
  q.set("inv", base32Encode(u.inviterDeviceId).toLowerCase());
  q.set("t", base64UrlEncode(u.token));
  q.set("exp", String(u.expiresAtMs));
  if (u.host !== undefined) q.set("h", u.host);
  if (u.webPort !== undefined) q.set("w", String(u.webPort));
  if (u.quicPort !== undefined) q.set("q", String(u.quicPort));
  if (u.fingerprint !== undefined) q.set("fp", [...u.fingerprint].map((b) => b.toString(16).padStart(2, "0")).join(""));
  const sorted = new URLSearchParams();
  for (const [k, v] of [...q.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) sorted.append(k, v);
  return `necto://pair?${sorted.toString()}`;
}

function decodeBase32Exact(text: string, want: number): Uint8Array {
  const bytes = base32Decode(text);
  if (bytes.length !== want) throw new PairingURIError(`pairing URI: decoded ${bytes.length} bytes, want ${want}`);
  if (base32Encode(bytes).toLowerCase() !== text.toLowerCase()) throw new PairingURIError("pairing URI: non-canonical base32");
  return bytes;
}

export function parsePairingURI(raw: string): PairingURI {
  let url: URL;
  try { url = new URL(raw); } catch { throw new PairingURIError("pairing URI: malformed URL"); }
  if (url.protocol !== "necto:" || url.hostname !== "pair" || url.username !== "" || url.password !== "" ||
      url.hash !== "" || (url.pathname !== "" && url.pathname !== "/") || url.port !== "") {
    throw new PairingURIError("pairing URI: expected necto://pair");
  }
  for (const key of ["v", "knot", "inv", "t", "exp", "h", "w", "q", "fp"]) {
    if (url.searchParams.getAll(key).length > 1) throw new PairingURIError(`pairing URI: duplicate ${key} parameter`);
  }
  if (url.searchParams.get("v") !== "1") throw new PairingURIError("pairing URI: unsupported version");
  for (const key of ["knot", "inv", "t", "exp"]) {
    if (!url.searchParams.get(key)) throw new PairingURIError(`pairing URI: missing ${key} parameter`);
  }
  const knotId = decodeBase32Exact(url.searchParams.get("knot")!, 16);
  const inviterDeviceId = decodeBase32Exact(url.searchParams.get("inv")!, 16);
  const token = base64UrlDecode(url.searchParams.get("t")!);
  if (token.length !== 32) throw new PairingURIError("pairing URI: join token must be 32 bytes");
  const expText = url.searchParams.get("exp")!;
  if (!/^\d+$/.test(expText)) throw new PairingURIError("pairing URI: exp is not an integer");
  const expiresAtMs = Number(expText);
  if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= 0) throw new PairingURIError("pairing URI: exp must be a positive ms timestamp");

  const out: PairingURI = { knotId, inviterDeviceId, token, expiresAtMs };
  if (url.searchParams.has("h")) {
    const host = url.searchParams.get("h")!;
    if (host === "") throw new PairingURIError("pairing URI: h must not be empty");
    validateHostPort(host);
    out.host = host;
  }
  if (url.searchParams.has("w")) {
    const text = url.searchParams.get("w")!;
    if (!/^\d+$/.test(text)) throw new PairingURIError("pairing URI: w is not a valid TCP port");
    const port = Number(text);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new PairingURIError("pairing URI: w is not a valid TCP port");
    out.webPort = port;
  }
  if (url.searchParams.has("q")) {
    const text = url.searchParams.get("q")!;
    if (!/^\d+$/.test(text)) throw new PairingURIError("pairing URI: q is not a valid UDP port");
    const port = Number(text);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new PairingURIError("pairing URI: q is not a valid UDP port");
    out.quicPort = port;
  }
  if (url.searchParams.has("fp")) {
    const text = url.searchParams.get("fp")!;
    if (!/^[0-9a-fA-F]{16}$/.test(text)) throw new PairingURIError("pairing URI: fp must be 8 bytes of hex");
    const fp = new Uint8Array(8);
    for (let i = 0; i < 8; i++) fp[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
    out.fingerprint = fp;
  }
  validatePairingURI(out);
  return out;
}

export function webPortOrDefault(u: PairingURI): number { return u.webPort ?? DEFAULT_WEB_PORT; }
export function pairingURIExpired(u: PairingURI, nowMs: number): boolean { return nowMs >= u.expiresAtMs; }

