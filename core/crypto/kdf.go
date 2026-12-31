package crypto

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"io"

	"golang.org/x/crypto/hkdf"
)

// hkdfExpand implements the HKDF-Expand step with group_key as the PRK. The
// necto/1 subkey formulas explicitly say "HKDF-Expand(group_key, ...)" and do
// not use an extract step.
func hkdfExpand(prk, info []byte) ([]byte, error) {
	if len(prk) != KeySize {
		return nil, fmt.Errorf("crypto: HKDF PRK is %d bytes, want %d", len(prk), KeySize)
	}
	out := make([]byte, KeySize)
	if _, err := io.ReadFull(hkdf.Expand(sha256.New, prk, info), out); err != nil {
		return nil, fmt.Errorf("crypto: HKDF expand: %w", err)
	}
	return out, nil
}

// DeriveEnvKey returns k_env[epoch] = HKDF-Expand(group_key, "necto/1/env", 32).
func DeriveEnvKey(groupKey []byte) ([]byte, error) {
	return hkdfExpand(groupKey, []byte("necto/1/env"))
}

// DeriveManifestKey returns HKDF-Expand(group_key, "necto/1/manifest", 32).
func DeriveManifestKey(groupKey []byte) ([]byte, error) {
	return hkdfExpand(groupKey, []byte("necto/1/manifest"))
}

// DeriveMetaKey returns HKDF-Expand(group_key, "necto/1/meta", 32).
func DeriveMetaKey(groupKey []byte) ([]byte, error) {
	return hkdfExpand(groupKey, []byte("necto/1/meta"))
}

// DeriveChunkKey returns HKDF-Expand(file_key, "necto/2/chunk" ‖ cid, 32).
// The key belongs to one file item and is shared by every group copy; group
// keys protect control envelopes, not the ciphertext at rest.
func DeriveChunkKey(fileKey, cid []byte) ([]byte, error) {
	if len(cid) != 32 {
		return nil, fmt.Errorf("crypto: chunk cid is %d bytes, want 32", len(cid))
	}
	info := make([]byte, 0, len("necto/2/chunk")+len(cid))
	info = append(info, "necto/2/chunk"...)
	info = append(info, cid...)
	return hkdfExpand(fileKey, info)
}

// DeriveContentChunkKey is the folder-sync chunk key. Folder sync is outside
// the unified drop-transfer scope and deliberately keeps its positional,
// group-key-derived format.
func DeriveContentChunkKey(groupKey, cid []byte) ([]byte, error) {
	if len(cid) != 32 {
		return nil, fmt.Errorf("crypto: chunk cid is %d bytes, want 32", len(cid))
	}
	info := make([]byte, 0, len("necto/1/chunk")+len(cid))
	info = append(info, "necto/1/chunk"...)
	info = append(info, cid...)
	return hkdfExpand(groupKey, info)
}

// DeriveBlobClipFileKey derives the file key for the legacy large-clipboard
// blob carrier. That carrier embeds only a filelist manifest in ClipPut (no
// FileOffer), so the receiver has no other channel for the key. It is scoped
// to the group key and transfer id and is NOT used for user file shares.
func DeriveBlobClipFileKey(groupKey, transferID []byte) ([]byte, error) {
	if len(groupKey) != KeySize {
		return nil, fmt.Errorf("crypto: group_key is %d bytes, want %d", len(groupKey), KeySize)
	}
	if len(transferID) != 16 {
		return nil, fmt.Errorf("crypto: transfer_id is %d bytes, want 16", len(transferID))
	}
	info := append([]byte("necto/2/blob-clip-file-key"), transferID...)
	return hkdfExpand(groupKey, info)
}

// DeriveSessionKeys derives the directional session keys for one connection.
//
//	prk   = HKDF-Extract(salt = transcript, ikm = ikm)
//	k_c2s = HKDF-Expand(prk, "necto/1/session/c2s" ‖ nonceC ‖ nonceS, 32)
//	k_s2c = HKDF-Expand(prk, "necto/1/session/s2c" ‖ nonceC ‖ nonceS, 32)
//
// ikm is the TLS exporter (QUIC) or the ephemeral X25519 shared secret (WSS);
// transcript is the 32-byte transcript hash from handshake.TranscriptHash.
func DeriveSessionKeys(ikm, transcript, nonceC, nonceS []byte) (c2s, s2c []byte, err error) {
	if len(ikm) != 32 {
		return nil, nil, fmt.Errorf("crypto: session IKM is %d bytes, want 32", len(ikm))
	}
	if len(transcript) != 32 {
		return nil, nil, fmt.Errorf("crypto: transcript is %d bytes, want 32", len(transcript))
	}
	if len(nonceC) != 32 || len(nonceS) != 32 {
		return nil, nil, fmt.Errorf("crypto: handshake nonces must be 32 bytes (got %d/%d)", len(nonceC), len(nonceS))
	}
	prk := hkdf.Extract(sha256.New, ikm, transcript)
	defer Wipe(prk)

	infoC := make([]byte, 0, len("necto/1/session/c2s")+64)
	infoC = append(infoC, "necto/1/session/c2s"...)
	infoC = append(infoC, nonceC...)
	infoC = append(infoC, nonceS...)
	infoS := make([]byte, 0, len("necto/1/session/s2c")+64)
	infoS = append(infoS, "necto/1/session/s2c"...)
	infoS = append(infoS, nonceC...)
	infoS = append(infoS, nonceS...)

	if c2s, err = readKey(prk, infoC); err != nil {
		return nil, nil, err
	}
	if s2c, err = readKey(prk, infoS); err != nil {
		Wipe(c2s)
		return nil, nil, err
	}
	return c2s, s2c, nil
}

func readKey(prk, info []byte) ([]byte, error) {
	out := make([]byte, KeySize)
	if _, err := io.ReadFull(hkdf.Expand(sha256.New, prk, info), out); err != nil {
		return nil, fmt.Errorf("crypto: HKDF expand: %w", err)
	}
	return out, nil
}

// DeriveWrapKey derives the KeyGrant wrapping key from the X25519 shared
// secret:
//
//	HKDF(shared, info = "necto/1/wrap" ‖ group_id ‖ epoch(u32 BE) ‖ recipient.device_id, 32)
//
// "HKDF" here is the full extract-then-expand function (empty salt), matching
// the plain "HKDF(...)" notation in protocol.md §7.9, unlike the explicit
// HKDF-Expand formulas above.
func DeriveWrapKey(shared, groupID []byte, epoch uint32, recipientDeviceID []byte) ([]byte, error) {
	if len(shared) != 32 {
		return nil, fmt.Errorf("crypto: wrap shared secret is %d bytes, want 32", len(shared))
	}
	if len(groupID) != 16 {
		return nil, fmt.Errorf("crypto: group_id is %d bytes, want 16", len(groupID))
	}
	if len(recipientDeviceID) != 16 {
		return nil, fmt.Errorf("crypto: recipient device_id is %d bytes, want 16", len(recipientDeviceID))
	}
	info := make([]byte, 0, len("necto/1/wrap")+16+4+16)
	info = append(info, "necto/1/wrap"...)
	info = append(info, groupID...)
	var epochBuf [4]byte
	binary.BigEndian.PutUint32(epochBuf[:], epoch)
	info = append(info, epochBuf[:]...)
	info = append(info, recipientDeviceID...)
	out := make([]byte, KeySize)
	if _, err := io.ReadFull(hkdf.New(sha256.New, shared, nil, info), out); err != nil {
		return nil, fmt.Errorf("crypto: derive wrap key: %w", err)
	}
	return out, nil
}
