package localstore

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/ids"
)

// metaPendingAdmits stores MemberAdmit payloads for devices that were paired
// while the hub was unreachable (for example over a LAN pairing session).
// MemberAdmit is idempotent on the hub, so retrying it after a restart is
// safe. The record contains only public keys and profile fields.
const metaPendingAdmits = "pairing.pending_admits.v1"

// PendingAdmit is one MemberAdmit waiting to be delivered to the hub.
type PendingAdmit struct {
	DeviceID     []byte `json:"device_id"`
	IDPub        []byte `json:"id_pub"`
	XPub         []byte `json:"x_pub"`
	Name         string `json:"name"`
	Platform     uint8  `json:"platform"`
	Capabilities uint64 `json:"capabilities"`
	JoinedAtMs   int64  `json:"joined_at_ms"`
}

// Validate checks the member fields and that device_id derives from id_pub.
func (p PendingAdmit) Validate() error {
	if len(p.DeviceID) != ids.DeviceIDSize || len(p.IDPub) != 32 || len(p.XPub) != 32 {
		return errors.New("localstore: pending admit has malformed device keys")
	}
	derived, err := ids.DeviceID(p.IDPub)
	if err != nil || !bytes.Equal(derived, p.DeviceID) {
		return errors.New("localstore: pending admit device_id does not derive from id_pub")
	}
	return nil
}

// ListPendingAdmits returns the queued MemberAdmit payloads in the order they
// were added.
func (s *Store) ListPendingAdmits(ctx context.Context) ([]PendingAdmit, error) {
	raw, ok, err := s.GetMeta(ctx, metaPendingAdmits)
	if err != nil || !ok {
		return nil, err
	}
	var out []PendingAdmit
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil, fmt.Errorf("localstore: decode pending admits: %w", err)
	}
	for _, item := range out {
		if err := item.Validate(); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// PutPendingAdmit adds or replaces one queued admission by device id.
func (s *Store) PutPendingAdmit(ctx context.Context, item PendingAdmit) error {
	if err := item.Validate(); err != nil {
		return err
	}
	items, err := s.ListPendingAdmits(ctx)
	if err != nil {
		return err
	}
	replaced := false
	for i := range items {
		if bytes.Equal(items[i].DeviceID, item.DeviceID) {
			items[i] = item
			replaced = true
			break
		}
	}
	if !replaced {
		items = append(items, item)
	}
	raw, err := json.Marshal(items)
	if err != nil {
		return fmt.Errorf("localstore: encode pending admits: %w", err)
	}
	return s.SetMeta(ctx, metaPendingAdmits, string(raw))
}

// RemovePendingAdmit drops one queued admission. A missing entry is not an
// error: the hub may have admitted the member through another path.
func (s *Store) RemovePendingAdmit(ctx context.Context, deviceID []byte) error {
	items, err := s.ListPendingAdmits(ctx)
	if err != nil {
		return err
	}
	kept := items[:0]
	for _, item := range items {
		if !bytes.Equal(item.DeviceID, deviceID) {
			kept = append(kept, item)
		}
	}
	raw, err := json.Marshal(kept)
	if err != nil {
		return fmt.Errorf("localstore: encode pending admits: %w", err)
	}
	return s.SetMeta(ctx, metaPendingAdmits, string(raw))
}
