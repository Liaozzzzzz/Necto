package localstore

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"

	"github.com/liaozzzzzz/necto/core/ids"
)

const metaHubBinding = "hub.binding"

// HubBinding is the non-secret trust and addressing information for one hub.
// It is populated by pairing and used by the device sync service to pin the
// hub's Ed25519 identity. Secrets (group_key) stay in keys.db.
type HubBinding struct {
	URL string `json:"url"`
	// QUICURL is the preferred device/relay QUIC endpoint. URL remains the
	// WSS fallback (and is still required for compatibility with old rows).
	QUICURL  string `json:"quic_url,omitempty"`
	DeviceID []byte `json:"device_id"`
	IDPub    []byte `json:"id_pub"`
	GroupID   []byte `json:"group_id"`
}

// Validate checks field lengths and that DeviceID derives from IDPub.
func (b HubBinding) Validate() error {
	if b.URL == "" {
		return errors.New("localstore: hub binding needs a URL")
	}
	if b.QUICURL != "" {
		u, err := url.Parse(b.QUICURL)
		if err != nil || u.Scheme != "quic" || u.Host == "" {
			return errors.New("localstore: hub binding quic_url must be a quic://host:port endpoint")
		}
	}
	if len(b.DeviceID) != ids.DeviceIDSize {
		return fmt.Errorf("localstore: hub device_id is %d bytes", len(b.DeviceID))
	}
	if len(b.IDPub) != 32 {
		return fmt.Errorf("localstore: hub id_pub is %d bytes, want 32", len(b.IDPub))
	}
	if len(b.GroupID) != ids.GroupIDSize {
		return fmt.Errorf("localstore: hub group_id is %d bytes", len(b.GroupID))
	}
	derived, err := ids.DeviceID(b.IDPub)
	if err != nil {
		return err
	}
	if string(derived) != string(b.DeviceID) {
		return errors.New("localstore: hub device_id does not derive from id_pub")
	}
	return nil
}

// SaveHubBinding stores or replaces the one hub binding for this device. The
// fields are public keys/identifiers, so they live in the local meta table,
// not in the encrypted keystore.
func (s *Store) SaveHubBinding(ctx context.Context, b HubBinding) error {
	if err := b.Validate(); err != nil {
		return err
	}
	raw, err := json.Marshal(b)
	if err != nil {
		return fmt.Errorf("localstore: encode hub binding: %w", err)
	}
	return s.SetMeta(ctx, metaHubBinding, string(raw))
}

// GetHubBinding returns the stored binding, if any. A malformed value is an
// error rather than silently returning "not configured".
func (s *Store) GetHubBinding(ctx context.Context) (HubBinding, bool, error) {
	var b HubBinding
	raw, ok, err := s.GetMeta(ctx, metaHubBinding)
	if err != nil || !ok {
		return b, false, err
	}
	if err := json.Unmarshal([]byte(raw), &b); err != nil {
		return b, false, fmt.Errorf("localstore: decode hub binding: %w", err)
	}
	if err := b.Validate(); err != nil {
		return b, false, err
	}
	return b, true, nil
}

// DeleteHubBinding removes the persisted hub binding. The desktop calls this
// when the hub revokes this device, so a restart stays in the unpaired state.
func (s *Store) DeleteHubBinding(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.db.ExecContext(ctx, `DELETE FROM meta WHERE key = ?`, metaHubBinding); err != nil {
		return fmt.Errorf("localstore: delete hub binding: %w", err)
	}
	return nil
}
