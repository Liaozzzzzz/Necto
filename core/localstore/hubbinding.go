package localstore

import (
	"context"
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

// AsGroup projects the binding fields onto a shared Group row. Callers that
// persist a shared group use SaveSharedGroup instead of a binding-specific
// store method: the groups registry is the source of truth.
func (b HubBinding) AsGroup() Group {
	return Group{
		GroupID: append([]byte(nil), b.GroupID...), Kind: GroupShared, State: GroupActive,
		HubURL: b.URL, HubQUICURL: b.QUICURL, HubDeviceID: append([]byte(nil), b.DeviceID...),
		HubIDPub: append([]byte(nil), b.IDPub...),
	}
}

// DeleteSharedGroups removes every shared-group row (and its group-scoped
// ledgers). Local-pair groups are unaffected.
func (s *Store) DeleteSharedGroups(ctx context.Context) error {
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
