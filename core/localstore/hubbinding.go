package localstore

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"time"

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
	GroupID  []byte `json:"group_id"`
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

// SaveHubBinding stores or replaces the single active shared-group binding.
// The fields are public keys/identifiers, so they live in the local meta table
// as well as the groups registry, not in the encrypted keystore.
func (s *Store) SaveHubBinding(ctx context.Context, b HubBinding) error {
	if err := b.Validate(); err != nil {
		return err
	}
	old, _, _ := s.SharedGroup(ctx, false)
	if err := s.UpsertGroup(ctx, Group{
		GroupID: b.GroupID, Kind: GroupShared, State: GroupActive,
		CreatedAtMs: time.Now().UnixMilli(), HubURL: b.URL, HubQUICURL: b.QUICURL,
		HubDeviceID: b.DeviceID, HubIDPub: b.IDPub,
	}); err != nil {
		return err
	}
	// At most one shared group per device. Changing to a different shared group
	// leaves the old one instead of silently merging memberships.
	if old.GroupID != nil && !bytes.Equal(old.GroupID, b.GroupID) {
		_ = s.DeleteGroup(ctx, old.GroupID)
	}
	raw, err := json.Marshal(b)
	if err != nil {
		return fmt.Errorf("localstore: encode hub binding: %w", err)
	}
	return s.SetMeta(ctx, metaHubBinding, string(raw))
}

// GetHubBinding returns the active shared-group binding, if any. A malformed
// legacy meta value is reported as an error instead of silently "not
// configured"; new installations read the groups registry.
func (s *Store) GetHubBinding(ctx context.Context) (HubBinding, bool, error) {
	var b HubBinding
	g, ok, err := s.SharedGroup(ctx, false)
	if err != nil {
		return b, false, err
	}
	if ok && len(g.HubDeviceID) == 16 {
		return HubBinding{URL: g.HubURL, QUICURL: g.HubQUICURL, DeviceID: g.HubDeviceID,
			IDPub: g.HubIDPub, GroupID: g.GroupID}, true, nil
	}
	raw, metaOK, err := s.GetMeta(ctx, metaHubBinding)
	if err != nil || !metaOK {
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

// DeleteHubBinding removes the persisted shared-group binding (and its group
// rows). Local-pair groups are unaffected.
func (s *Store) DeleteHubBinding(ctx context.Context) error {
	groups, err := s.ListGroups(ctx, true)
	if err != nil {
		return err
	}
	for _, g := range groups {
		if g.Kind == GroupShared {
			if err := s.DeleteGroup(ctx, g.GroupID); err != nil {
				return err
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.db.ExecContext(ctx, `DELETE FROM meta WHERE key = ?`, metaHubBinding); err != nil {
		return fmt.Errorf("localstore: delete hub binding: %w", err)
	}
	return nil
}
