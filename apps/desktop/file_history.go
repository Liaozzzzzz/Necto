//go:build windows || darwin

package main

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/liaozzzzzz/necto/core/localstore"
)

// GetFileHistory returns filtered local file-transfer metadata. It includes
// both outgoing and incoming rows, so callers can answer both "what did I
// send?" and "what did I receive, and where did it go?".
func (a *DesktopApp) GetFileHistory(q FileHistoryQuery) (FileHistoryResult, error) {
	ctx := context.Background()
	filter, err := a.fileHistoryFilter(q)
	if err != nil {
		return FileHistoryResult{}, err
	}
	page, err := a.store.QueryTransfers(context.Background(), filter)
	if err != nil {
		return FileHistoryResult{}, err
	}
	summary, err := a.store.SummarizeTransfers(context.Background())
	if err != nil {
		return FileHistoryResult{}, err
	}
	peers, err := a.store.ListPeers(context.Background(), true)
	if err != nil {
		return FileHistoryResult{}, err
	}
	names := make(map[string]string, len(peers))
	for _, peer := range peers {
		names[hex.EncodeToString(peer.DeviceID)] = strings.TrimSpace(peer.Name)
	}
	a.mu.RLock()
	localName := a.cfg.Device.Name
	a.mu.RUnlock()

	out := FileHistoryResult{
		Items:   make([]FileHistoryItem, 0, len(page.Transfers)),
		Total:   page.Total,
		HasMore: filter.Offset+len(page.Transfers) < page.Total,
		Summary: FileHistorySummary{
			Sent: summary.Sent, Received: summary.Received,
			Active: summary.Active, Failed: summary.Failed,
		},
	}
	for _, row := range page.Transfers {
		pinned := false
		if len(row.OriginDevice) == 16 && len(row.OriginID) == 16 {
			if state, stateErr := a.store.GetItemState(ctx, row.OriginDevice, row.OriginID); stateErr == nil {
				pinned = state.Pinned
			}
		}
		sender := hex.EncodeToString(row.Sender)
		senderName := localName
		if row.Direction == localstore.TransferIn {
			senderName = names[sender]
			if senderName == "" {
				senderName = "未知设备"
			}
		}
		mime := ""
		if row.Mime != nil {
			mime = *row.Mime
		}
		out.Items = append(out.Items, FileHistoryItem{
			TransferID:  hex.EncodeToString(row.TransferID),
			Direction:   transferDirectionName(row.Direction),
			State:       transferStateName(row.State),
			Name:        row.Name,
			SizeBytes:   int64(row.Size),
			Mime:        mime,
			BytesDone:   row.BytesDone,
			LocalPath:   row.LocalPath,
			Sender:      sender,
			SenderName:  senderName,
			Error:       row.Error,
			Pinned:      pinned,
			CreatedAtMs: row.CreatedAtMs,
			UpdatedAtMs: row.UpdatedAtMs,
		})
	}
	return out, nil
}

func (a *DesktopApp) fileHistoryFilter(q FileHistoryQuery) (localstore.TransferQuery, error) {
	f := localstore.TransferQuery{
		Query:  strings.TrimSpace(q.Query),
		Limit:  q.Limit,
		Offset: q.Offset,
	}
	if f.Limit <= 0 {
		f.Limit = 100
	}
	if f.Limit > 500 {
		f.Limit = 500
	}
	if f.Offset < 0 {
		f.Offset = 0
	}
	switch strings.ToLower(strings.TrimSpace(q.Direction)) {
	case "", "all":
	case "in":
		v := localstore.TransferIn
		f.Direction = &v
	case "out":
		v := localstore.TransferOut
		f.Direction = &v
	default:
		return f, fmt.Errorf("未知的文件方向 %q", q.Direction)
	}
	switch strings.ToLower(strings.TrimSpace(q.Status)) {
	case "", "all":
	case "active":
		f.States = []localstore.TransferState{localstore.TransferOffer, localstore.TransferActive}
	case "done":
		f.States = []localstore.TransferState{localstore.TransferDone}
	case "failed":
		f.States = []localstore.TransferState{localstore.TransferFailed}
	case "rejected":
		f.States = []localstore.TransferState{localstore.TransferRejected}
	case "cancelled":
		f.States = []localstore.TransferState{localstore.TransferCancelled}
	default:
		return f, fmt.Errorf("未知的文件状态 %q", q.Status)
	}
	now := a.now()
	switch strings.ToLower(strings.TrimSpace(q.TimeRange)) {
	case "", "all":
	case "today":
		local := now.In(time.Local)
		f.SinceMs = time.Date(local.Year(), local.Month(), local.Day(),
			0, 0, 0, 0, local.Location()).UnixMilli()
	case "7d":
		f.SinceMs = now.AddDate(0, 0, -7).UnixMilli()
	case "30d":
		f.SinceMs = now.AddDate(0, 0, -30).UnixMilli()
	default:
		return f, fmt.Errorf("未知的时间范围 %q", q.TimeRange)
	}
	return f, nil
}

// SetFilePinned updates the shared item-level pin flag for one file history
// row. The active sync service broadcasts the ItemState to every item group.
func (a *DesktopApp) SetFilePinned(transferID string, pinned bool) error {
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return errors.New("尚未配对，无法修改文件状态。")
	}
	if err := rt.service.SetFilePinned(context.Background(), transferID, pinned); err != nil {
		return err
	}
	a.notifyTransferChanged()
	return nil
}

// DeleteFileItem removes one logical file item from the file-history view and
// tombstones it for every group. The saved file and active wire transfer stay
// untouched.
func (a *DesktopApp) DeleteFileItem(transferID string) error {
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return errors.New("尚未配对，无法删除文件记录。")
	}
	if err := rt.service.DeleteFileItem(context.Background(), transferID); err != nil {
		return err
	}
	a.notifyTransferChanged()
	return nil
}

func transferDirectionName(direction localstore.TransferDirection) string {
	if direction == localstore.TransferOut {
		return "out"
	}
	return "in"
}

func transferStateName(state localstore.TransferState) string {
	switch state {
	case localstore.TransferOffer:
		return "waiting"
	case localstore.TransferActive:
		return "active"
	case localstore.TransferDone:
		return "done"
	case localstore.TransferFailed:
		return "failed"
	case localstore.TransferCancelled:
		return "cancelled"
	case localstore.TransferRejected:
		return "rejected"
	default:
		return "unknown"
	}
}
