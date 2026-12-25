package service

import (
	"context"
	"encoding/hex"
	"errors"
	"strings"

	"github.com/liaozzzzzz/necto/core/itemstate"
	"github.com/liaozzzzzz/necto/core/localstore"
)

func (s *Service) fileTransferForControl(ctx context.Context, transferID string) (localstore.Transfer, error) {
	raw, err := hex.DecodeString(strings.TrimSpace(transferID))
	if err != nil || len(raw) != 16 {
		return localstore.Transfer{}, errors.New("service: invalid file transfer id")
	}
	transfer, err := s.store.GetTransfer(ctx, raw)
	if err != nil {
		return localstore.Transfer{}, err
	}
	if len(transfer.OriginDevice) != 16 || len(transfer.OriginID) != 16 {
		return localstore.Transfer{}, errors.New("service: file record has no item identity")
	}
	return transfer, nil
}

// SetFilePinned updates one file item's shared pin state for every group copy.
// The file-history row stays visible; only the item-level metadata changes.
func (s *Service) SetFilePinned(ctx context.Context, transferID string, pinned bool) error {
	transfer, err := s.fileTransferForControl(ctx, transferID)
	if err != nil {
		return err
	}
	op := itemstate.OpUnpin
	if pinned {
		op = itemstate.OpPin
	}
	if err := s.itemStateLocalActionForItem(ctx, transfer.OriginDevice, transfer.OriginID, op); err != nil {
		return err
	}
	if s.onTransferChanged != nil {
		s.onTransferChanged()
	}
	return nil
}

// DeleteFileItem tombstones one logical file item and hides its history view.
// It never deletes the actual file from disk and never cancels an active wire
// transfer.
func (s *Service) DeleteFileItem(ctx context.Context, transferID string) error {
	transfer, err := s.fileTransferForControl(ctx, transferID)
	if err != nil {
		return err
	}
	if err := s.itemStateLocalActionForItem(ctx, transfer.OriginDevice, transfer.OriginID, itemstate.OpDelete); err != nil {
		return err
	}
	if s.onTransferChanged != nil {
		s.onTransferChanged()
	}
	return nil
}
