# necto/1 golden vectors (Go core)

These files freeze the byte-level output of the shared Go core. They are
consumed by `vectors_test.go` here and are intended to be replayed by
`packages/core-ts` once it exists.

All binary data is represented as lowercase hex, except `frame-sealed-01.bin`
which is the raw wire frame. `*.json` inputs are still authoritative: a future
implementation should derive the expected bytes from the inputs, not copy them.

Files in this first slice:

| File | Covers |
|---|---|
| `content-id-01.txt` | `ContentId(kind=0, payload)` for text payloads |
| `handshake-01.json` | canonical Hello/HelloAck bodies, QUIC transcript, session keys |
| `handshake-firsttime-01.json` | v0.12 first-time handshake: Hello/HelloAck `id_pub`, needs_pairing, transcript and session keys |
| `frame-sealed-01.json` + `.bin` | SEALED frame header, nonce placement and AAD-bound AEAD |
| `sas-01.txt` | six-digit SAS for two fixed transcripts |
| `cbor-01.json` + `.bin` + `.hex` | canonical ClipPut message body, `body_type = 0x0010` |
| `clip-html-01.json` + `.bin` + `.hex` | canonical inline HTML ClipPut (kind=1), content_id and preview/MIME |
| `clip-png-01.json` + `.bin` + `.hex` | canonical inline PNG ClipPut (kind=3) |
| `clip-rtf-01.json` + `.bin` + `.hex` | canonical inline RTF ClipPut (kind=2) |
| `clipack-01.json` + `.bin` + `.hex` | canonical ClipAck (skipped, reason, applied_at_ms) |
| `relay-open-01.json` + `.bin` + `.hex` | RELAY_OPEN frame payload: target device + stream id |
| `relay-opened-01.json` + `.bin` + `.hex` | RELAY_OPENED frame payload: rejected with reason |
| `envelope-01.json` + `.bin` + `.hex` | complete signed/encrypted Envelope carrying the cbor-01 ClipPut |
| `pairing-01.json` | identities, join token hash, pairing transcript, SAS, confirmations, PairHello/PairConfirm bodies |
| `cid-01.json` + `.bin` + `.hex` | 64 KiB chunk: cid, chunk key, AAD, deterministic ciphertext and chunk_id |
| `keygrant-01.json` | KeyGrant sealing to a fixed recipient: key material, random reader, envelope bytes, KEM/nonce |
| `pairwrap-01.json` | PairAccept.wrap_C: static-X25519 wrap bytes for fixed identities and key epochs |
| `rotation-01.json` | P1 KeyRotate / Revoke Control bodies (epoch=previous+1, reasons) |
| `pairing-uri-01.json` | v0.14 `necto://pair` URI: base32 IDs, base64url token, optional h/w/q/fp |
| `notify-01.json` | P1 notification mirror: NotifyPut / NotifyReply canonical CBOR |

Planned by docs/testing.md §4 and to be added with the corresponding packages:
the complete `frame-01` vector (SEALED frame with a fixed session key) and the
manifest vector. They are intentionally not fabricated before those encoders
exist.
