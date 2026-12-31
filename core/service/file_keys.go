package service

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/transfer"
)

// rememberFileKey stores the per-item content key in the KEK-backed key store.
// When an embedded caller did not configure a key store, the key stays only in
// this process's memory: it is never serialized into necto.db.
func (s *Service) rememberFileKey(ctx context.Context, transferID, key []byte) error {
	if len(key) != 32 {
		return fmt.Errorf("service: file_key is %d bytes, want 32", len(key))
	}
	if s.keyStore != nil {
		if err := s.keyStore.StoreFileKey(ctx, keystore.FileKeyScopeTransfer, transferID, key); err != nil {
			return fmt.Errorf("service: persist file key: %w", err)
		}
	}
	s.filesMu.Lock()
	if s.memoryFileKeys == nil {
		s.memoryFileKeys = make(map[string][]byte)
	}
	s.memoryFileKeys[hex.EncodeToString(transferID)] = append([]byte(nil), key...)
	s.filesMu.Unlock()
	return nil
}

func (s *Service) loadFileKey(ctx context.Context, transferID []byte) ([]byte, error) {
	if s.keyStore != nil {
		key, err := s.keyStore.LoadFileKey(ctx, keystore.FileKeyScopeTransfer, transferID)
		if err == nil {
			return key, nil
		}
		if !errors.Is(err, keystore.ErrFileKeyNotFound) {
			return nil, err
		}
	}
	s.filesMu.Lock()
	key := append([]byte(nil), s.memoryFileKeys[hex.EncodeToString(transferID)]...)
	s.filesMu.Unlock()
	if len(key) == 0 {
		return nil, keystore.ErrFileKeyNotFound
	}
	return key, nil
}

// persistedOfferBody removes field 21 before a FileOffer body is written to
// the plaintext transfers row. The in-memory/send copy keeps the key; durable
// recovery reloads it from the protected key store.
func persistedOfferBody(offer transfer.FileOffer) ([]byte, error) {
	offer.FileKey = nil
	return offer.Encode()
}

// withStoredFileKey adds the protected key back to an offer decoded from the
// plaintext transfer ledger.
func (s *Service) withStoredFileKey(ctx context.Context, transferID []byte, offer transfer.FileOffer) (transfer.FileOffer, error) {
	key, err := s.loadFileKey(ctx, transferID)
	if err != nil {
		return offer, err
	}
	offer.FileKey = key
	return offer, nil
}

func (s *Service) decodeStoredOffer(ctx context.Context, transferID, body []byte) (transfer.FileOffer, error) {
	offer, err := transfer.DecodeFileOffer(body)
	if err != nil {
		return offer, err
	}
	if offer.Mode != transfer.ModeDrop || len(offer.FileKey) == 32 {
		return offer, nil
	}
	return s.withStoredFileKey(ctx, transferID, offer)
}
