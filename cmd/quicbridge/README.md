# cmd/quicbridge

A thin QUIC transport bridge for the Android app: Go `c-shared` + a small
hand-written JNI/C ABI wrapper around **quic-go primitives only**. It does not
know about necto frames, the necto handshake, envelopes, clipboard content or
keys. All protocol and cryptography stays in `packages/core-ts`.

The native side owns the TLS certificate (self-signed, ephemeral) and the
QUIC connection. Application-layer authentication is still the necto four
message handshake: the bridge only hands the `necto/1/bind` TLS exporter back
to TypeScript, which feeds it into the existing QUIC binding transcript.

## C ABI

Exactly ten exported functions (see the generated `libquicbridge.h`):

| Function | Purpose |
|---|---|
| `nectoQuicListen(addr, alpn, &listener, &boundAddr, &err)` | open a UDP listener; returns the actual `host:port` (port may be 0) |
| `nectoQuicAccept(listener, timeoutMs, &conn, &err)` | accept one connection and wait for its TLS/QUIC handshake |
| `nectoQuicDial(addr, alpn, timeoutMs, &conn, &err)` | dial and wait for the handshake |
| `nectoQuicOpenStream(conn, &stream, &err)` | open a bidirectional stream |
| `nectoQuicAcceptStream(conn, timeoutMs, &stream, &err)` | accept a peer-opened bidirectional stream |
| `nectoQuicRead(stream, buf, maxLen, &err)` | `io.Reader` semantics: `>0` bytes, `0` = EOF, `-1` = error |
| `nectoQuicWrite(stream, buf, length, &err)` | write all bytes (loops over short writes) |
| `nectoQuicExportKeyingMaterial(conn, label, length, outBuf, &err)` | derive a secret from this exact QUIC connection |
| `nectoQuicClose(handle)` | close a listener, connection or stream; idempotent |
| `nectoQuicFreeString(p)` | release an error/bound-address string allocated by the bridge |

All functions return `0` on success and `-1` on failure except
`nectoQuicRead`/`nectoQuicExportKeyingMaterial`, which return the byte count.
Error strings are newly allocated C strings and must be freed with
`nectoQuicFreeString`. Handles are opaque, globally unique, and `0` is never
valid. The Kotlin/JNI wrapper is added with `apps/mobile`; it only converts
strings/byte arrays and bridges callbacks, and contains no protocol logic.

Streams carry the same 4-byte big-endian length-prefixed necto frames as the
desktop QUIC binding (`core/quic`). The bridge does not frame; `core-ts`
reads and writes the length prefix.

## Build

Host test and c-shared smoke build:

```sh
go test ./cmd/quicbridge
go build -buildmode=c-shared -o /tmp/libquicbridge.dylib ./cmd/quicbridge
```

Android arm64 example (NDK r26):

```sh
NDK=$HOME/Library/Android/sdk/ndk/26.1.10909125/toolchains/llvm/prebuilt/darwin-x86_64/bin
CGO_ENABLED=1 GOOS=android GOARCH=arm64 \
  CC=$NDK/aarch64-linux-android24-clang \
  go build -buildmode=c-shared -o libquicbridge.so ./cmd/quicbridge
```

The `.so` files are build products and are not committed.
