# @necto/core-ts

TypeScript implementation of the necto/1 protocol core, shared by the mobile
app and the admin web sender. It is intentionally independent from the Go core
and must match the same golden vectors byte-for-byte.

Current slice (2026-12-18):

- canonical CBOR (`src/cbor.ts`) — Go `codec` profile: integer keys 1..255,
  shortest integers, no floats/tags/indefinite lengths, strict map ordering;
- ids (`src/ids.ts`) — BLAKE3 DeviceId/ContentId/CID/ChunkID/BlobID/ManifestId,
  UUIDv7;
- crypto (`src/crypto.ts`) — HKDF-SHA256 subkeys, SAS, chunk AAD, deterministic
  XChaCha20-Poly1305 convergence encryption.

Tests replay the Go golden vectors in `../../tests/vectors` (CBOR, ContentId,
SAS, 64 KiB CID/ciphertext). Cryptographic dependencies are limited to
`@noble/hashes`, `@noble/ciphers` and `@noble/curves`.

Still pending: frame/session, handshake, envelope, clipboard/manifest/transfer
message codecs, browser WSS client + IndexedDB identity, and admin-web send.
