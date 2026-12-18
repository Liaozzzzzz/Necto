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
  XChaCha20-Poly1305 convergence encryption;
- frame (`src/frame.ts`) — 13-byte header, frame validation, SEALED payloads with
  direction-bound AAD and deterministic nonce for golden vectors;
- message/control (`src/message.ts`) — SEALED Message and Control wrappers;
- handshake (`src/handshake.ts`, `src/handshake_messages.ts`) — transcript hash,
  HKDF session-key derivation, Hello/HelloAck/Auth/AuthOk/Error codecs and the
  client four-message state machine;
- identity (`src/identity.ts`) — independent Ed25519 seed and X25519 key,
  DeviceId derivation, signatures and ECDH;
- session (`src/session.ts`) — directional SEALED/BLOB_CHUNK seal/open and needs_pairing policy;
- wss client (`src/wss_client.ts`) — browser/Node WebSocket transport, four-message WSS handshake, control/envelope/chunk send and receive;
- envelope (`src/envelope.ts`) — canonical Header AAD, signed BodyWrapper,
  XChaCha20-Poly1305 body seal/open and sender identity checks;
- clipboard (`src/clipboard.ts`) — ClipPut/PayloadRef codec, inline content-id
  validation and envelope-open helper;
- pairing URI (`src/pairing_uri.ts`) — strict necto://pair QR parser/encoder
  (base32 ids, canonical base64url token, optional host/web-port/fingerprint);
- pairing (`src/pairing.ts`) — PairHello/PairAccept/PairConfirm codecs, join-token
  hash, transcript/SAS and Ed25519 confirmations;
- pairing wrap (`src/pairwrap.ts`) — key_material CBOR, PairWrap key_epochs,
  X25519/HKDF wrap key, XChaCha20-Poly1305 wrap_C seal/open;
- pairing state (`src/pairing_state.ts`) — one-time Invitation with TTL/token hash,
  PairingClient and PairingServer state machines returning PairingResult;
- chunker/manifest (`src/chunker.ts`, `src/manifest.ts`) — normalized FastCDC
  (Go length/SHA-256 golden) and validated plaintext manifest codec;
- transfer messages (`src/transfer.ts`) — FileOffer/FileAccept/FileDone/FileCancel,
  ChunkFetch and ChunkFrame codecs;
- key grant (`src/keygrant.ts`) — KeyGrant/KeyAck codec, grant_id, X25519
  wrapping and key_material open;
- pairing session (`src/pairing_session.ts`) — PairHello/PairAccept/PairConfirm over a WSS transport, SAS callback, hub/join result assembly;
- member session (`src/member_session.ts`) — connected paired-member read loop, queued KeyGrant install/KeyAck, Ping/Pong sync, signed ClipPut send and eager FastCDC/FileOffer file upload.

Tests replay the Go golden vectors in `../../tests/vectors` (CBOR, ContentId,
SAS, 64 KiB CID/ciphertext, frame-sealed-01, both handshake transcript/key vectors,
a first-time handshake driven through the client state machine,
envelope-01, ClipPut cbor-01, the pairing-uri-01 QR vector, pairing-01 hello/transcript/SAS/confirmation, pairwrap-01, keygrant-01, pairing-uri-01 invitation state, and FastCDC cut lengths). Cryptographic dependencies are limited to
`@noble/hashes`, `@noble/ciphers` and `@noble/curves`.

Still pending: server handshake state, manifest/transfer message codecs, browser
IndexedDB identity, and admin-web unlock/send UI.
