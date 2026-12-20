# cmd/quicbridge

A thin QUIC transport bridge for the Android app: Go `c-shared` + a small
hand-written JNI/C ABI wrapper. QUIC transport stays primitive; the file
preparation helper below calls the shared Go core (`chunk`, `manifest`,
`transfer`, `frame`) so large outgoing shares can be chunked, sealed, and
written to the QUIC stream off the React Native JS thread. The file-offer/
ack/cancel state machine still lives in `packages/core-ts`.

The native side owns the TLS certificate (self-signed, ephemeral) and the
QUIC connection. Application-layer authentication is still the necto four
message handshake: the bridge only hands the `necto/1/bind` TLS exporter back
to TypeScript, which feeds it into the existing QUIC binding transcript.

## C ABI

QUIC transport functions (see the generated `libquicbridge.h`):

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

File preparation functions (outgoing shared files):

| Function | Purpose |
|---|---|
| `nectoFileOpen(path, keyB64, transferIDB64, &handle, &size, &err)` | open a file for native FastCDC scanning and convergent chunk sealing |
| `nectoFileNext(handle, &json, &err)` | return `{frame,plainLen}` where `frame` is a base64 canonical ChunkFrame body, or no JSON at EOF |
| `nectoFileFinish(handle, name, mime, epoch, createdAtMs, &json, &err)` | build `{manifest,chunkCount,size}` after EOF; `manifest` is base64 canonical CBOR |
| `nectoFileUpload(handle, stream, sendKeyB64, direction, &chunks, &bytes, &err)` | seal each remaining ChunkFrame in the session layer and write complete length-prefixed BLOB_CHUNK records directly on `stream` |
| `nectoFileCancelUpload(handle)` | ask a running upload to stop at the next chunk boundary |
| `nectoFileUploadProgress(handle, &chunks, &bytes, &err)` | lock-free chunk/byte progress while an upload holds the preparation handle |
| `nectoFileClose(handle)` | wipe the key copy and release the file handle |

The frame JSON is returned in the same `nectoQuicFreeString` ownership
convention as other output strings.

All functions return `0` on success and `-1` on failure except
`nectoQuicRead`/`nectoQuicExportKeyingMaterial`, which return the byte count.
Error strings are newly allocated C strings and must be freed with
`nectoQuicFreeString`. Handles are opaque, globally unique, and `0` is never
valid. The Kotlin/JNI wrapper is added with `apps/mobile`; it only converts
strings/byte arrays and bridges callbacks, and contains no protocol logic.

Streams carry the same 4-byte big-endian length-prefixed necto frames as the
desktop QUIC binding (`core/quic`). `nectoQuicWrite` takes raw stream bytes;
`nectoFileUpload` writes complete frame records itself so the per-chunk
session sealing never returns to JS. Both paths take the same per-stream write
lock, so records cannot interleave at the byte level.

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
