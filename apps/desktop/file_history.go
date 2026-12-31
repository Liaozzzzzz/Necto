//go:build windows || darwin

package main

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/service"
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
	summary, err := a.summarizeFileHistory(ctx)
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

	offset, limit := filter.Offset, filter.Limit
	allRows, err := a.queryAllTransfers(ctx, filter)
	if err != nil {
		return FileHistoryResult{}, err
	}

	// Group by logical item (origin_device + origin_id), matching the App's
	// HistoryEntry model. Rows without an origin identity remain one item each.
	grouped := make(map[string][]localstore.Transfer)
	order := make([]string, 0, len(allRows))
	for _, row := range allRows {
		key := fileHistoryGroupKey(row)
		if _, ok := grouped[key]; !ok {
			order = append(order, key)
		}
		grouped[key] = append(grouped[key], row)
	}
	items := make([]FileHistoryItem, 0, len(order))
	for _, key := range order {
		rows := grouped[key]
		first := rows[0]
		if len(first.OriginDevice) == 16 && len(first.OriginID) == 16 {
			// The filter selects the item once; aggregate its delivery view
			// from every group copy, not only copies matched by the filter.
			if all, listErr := a.store.ListTransfersByOrigin(ctx, first.OriginDevice, first.OriginID); listErr == nil && len(all) > 0 {
				rows = all
			}
		}
		items = append(items, a.buildFileHistoryItem(ctx, rows, names, localName))
	}
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].UpdatedAtMs != items[j].UpdatedAtMs {
			return items[i].UpdatedAtMs > items[j].UpdatedAtMs
		}
		return items[i].TransferID > items[j].TransferID
	})

	total := len(items)
	if offset > total {
		offset = total
	}
	end := offset + limit
	if end > total {
		end = total
	}
	pageItems := make([]FileHistoryItem, 0, end-offset)
	pageItems = append(pageItems, items[offset:end]...)

	out := FileHistoryResult{
		Items:   pageItems,
		Total:   total,
		HasMore: end < total,
		Summary: FileHistorySummary{
			Sent: summary.Sent, Received: summary.Received,
			Active: summary.Active, Failed: summary.Failed,
		},
	}
	return out, nil
}

func (a *DesktopApp) queryAllTransfers(ctx context.Context, filter localstore.TransferQuery) ([]localstore.Transfer, error) {
	rows := make([]localstore.Transfer, 0)
	query := filter
	query.Offset = 0
	query.Limit = 500
	for {
		page, err := a.store.QueryTransfers(ctx, query)
		if err != nil {
			return nil, err
		}
		rows = append(rows, page.Transfers...)
		query.Offset = len(rows)
		if len(page.Transfers) == 0 || len(rows) >= page.Total {
			return rows, nil
		}
	}
}

// summarizeFileHistory mirrors the item-level list: one sent/received item
// counts once even when it has copies in multiple groups.
func (a *DesktopApp) summarizeFileHistory(ctx context.Context) (FileHistorySummary, error) {
	rows, err := a.queryAllTransfers(ctx, localstore.TransferQuery{})
	if err != nil {
		return FileHistorySummary{}, err
	}
	grouped := make(map[string][]localstore.Transfer)
	for _, row := range rows {
		grouped[fileHistoryGroupKey(row)] = append(grouped[fileHistoryGroupKey(row)], row)
	}
	var out FileHistorySummary
	for _, copies := range grouped {
		if len(copies) == 0 {
			continue
		}
		if copies[0].Direction == localstore.TransferOut {
			out.Sent++
		} else {
			out.Received++
		}
		switch aggregateFileTransferState(copies) {
		case "active", "waiting":
			out.Active++
		case "failed":
			out.Failed++
		}
	}
	return out, nil
}

func fileHistoryGroupKey(row localstore.Transfer) string {
	if len(row.OriginDevice) == 16 && len(row.OriginID) == 16 {
		return "origin:" + hex.EncodeToString(row.OriginDevice) + ":" + hex.EncodeToString(row.OriginID)
	}
	return "transfer:" + hex.EncodeToString(row.TransferID)
}

// buildFileHistoryItem merges every group copy of one logical file item into
// the App-shaped item view: aggregate transfer state, per-recipient targets
// (with all copy transfer ids for cancellation) and deliveryPeers/copies.
func (a *DesktopApp) buildFileHistoryItem(ctx context.Context, rows []localstore.Transfer, names map[string]string, localName string) FileHistoryItem {
	rep := rows[0]
	pinned := false
	if len(rep.OriginDevice) == 16 && len(rep.OriginID) == 16 {
		if state, err := a.store.GetItemState(ctx, rep.OriginDevice, rep.OriginID); err == nil {
			pinned = state.Pinned
		}
	}
	sender := hex.EncodeToString(rep.Sender)
	senderName := localName
	if rep.Direction == localstore.TransferIn {
		senderName = names[sender]
		if senderName == "" {
			senderName = "未知设备"
		}
	}
	mime := ""
	if rep.Mime != nil {
		mime = *rep.Mime
	}
	transferIDs := make([]string, 0, len(rows))
	latest := rep.UpdatedAtMs
	for _, row := range rows {
		transferIDs = append(transferIDs, hex.EncodeToString(row.TransferID))
		if row.UpdatedAtMs > latest {
			latest = row.UpdatedAtMs
		}
	}

	deliveryPeers := make(map[string]DesktopDeliveryPeer)
	targetsByPeer := make(map[string]*DesktopFileTarget)
	for _, row := range rows {
		if row.Direction != localstore.TransferOut {
			continue
		}
		targets, err := a.store.ListFileTargets(ctx, row.TransferID)
		if err != nil {
			continue
		}
		groupKey := hex.EncodeToString(row.GroupID)
		for _, target := range targets {
			peerKey := hex.EncodeToString(target.PeerID)
			entry := deliveryPeers[peerKey]
			if entry.Copies == nil {
				entry.Copies = make(map[string]DesktopDeliveryCopy)
			}
			copyState := DesktopDeliveryCopy{
				State:       fileTargetOutcome(target.State, target.Reason),
				Reason:      target.Reason,
				UpdatedAtMs: target.UpdatedAtMs,
				RetryCount:  target.RetryCount,
			}
			entry.Copies[groupKey] = copyState
			deliveryPeers[peerKey] = entry

			targetView := targetsByPeer[peerKey]
			if targetView == nil {
				peerName := names[peerKey]
				if peerName == "" {
					peerName = "未知设备"
				}
				targetView = &DesktopFileTarget{PeerID: peerKey, PeerName: peerName}
				targetsByPeer[peerKey] = targetView
			}
			if target.BytesDone > targetView.BytesDone {
				targetView.BytesDone = target.BytesDone
			}
			idHex := hex.EncodeToString(row.TransferID)
			seen := false
			for _, existing := range targetView.TransferIDs {
				if existing == idHex {
					seen = true
					break
				}
			}
			if !seen {
				targetView.TransferIDs = append(targetView.TransferIDs, idHex)
			}
		}
	}
	for peerKey, entry := range deliveryPeers {
		entry = finishDeliveryPeerAggregate(entry)
		deliveryPeers[peerKey] = entry
		if targetView := targetsByPeer[peerKey]; targetView != nil {
			targetView.State = entry.State
			targetView.Reason = entry.Reason
			targetView.RetryCount = entry.RetryCount
			targetView.UpdatedAtMs = entry.UpdatedAtMs
			if entry.State == "delivered" {
				targetView.BytesDone = int64(rep.Size)
			}
		}
	}
	targets := make([]DesktopFileTarget, 0, len(targetsByPeer))
	for _, targetView := range targetsByPeer {
		targets = append(targets, *targetView)
	}
	sort.Slice(targets, func(i, j int) bool { return targets[i].PeerID < targets[j].PeerID })
	deliveryState, deliveryReason := aggregateDeliveryPeersState(deliveryPeers)
	receiveState := ""
	receiveReason := ""
	if rep.Direction == localstore.TransferIn {
		receiveState, receiveReason = aggregateFileReceiveOutcome(rows)
	}
	itemError := rep.Error
	if rep.Direction == localstore.TransferIn && receiveReason != "" {
		itemError = receiveReason
	}
	localPath := rep.LocalPath
	if rep.Direction == localstore.TransferIn && localPath == "" {
		for _, row := range rows {
			if row.LocalPath != "" {
				localPath = row.LocalPath
				break
			}
		}
	}
	return FileHistoryItem{
		TransferID:     hex.EncodeToString(rep.TransferID),
		TransferIDs:    transferIDs,
		Direction:      transferDirectionName(rep.Direction),
		ReceiveState:   receiveState,
		OriginID:       hex.EncodeToString(rep.OriginID),
		OriginDevice:   hex.EncodeToString(rep.OriginDevice),
		GroupID:        hex.EncodeToString(rep.GroupID),
		Name:           rep.Name,
		SizeBytes:      int64(rep.Size),
		Mime:           mime,
		BytesDone:      rep.BytesDone,
		LocalPath:      localPath,
		Sender:         sender,
		SenderName:     senderName,
		Error:          itemError,
		Pinned:         pinned,
		CreatedAtMs:    rep.CreatedAtMs,
		UpdatedAtMs:    latest,
		Targets:        targets,
		DeliveryState:  deliveryState,
		DeliveryReason: deliveryReason,
		DeliveryPeers:  deliveryPeers,
	}
}

func aggregateFileTransferState(rows []localstore.Transfer) string {
	var waiting, active, failed, rejected, cancelled bool
	allDone := len(rows) > 0
	for _, row := range rows {
		switch row.State {
		case localstore.TransferOffer:
			waiting = true
		case localstore.TransferActive:
			active = true
		case localstore.TransferFailed:
			failed = true
		case localstore.TransferRejected:
			rejected = true
		case localstore.TransferCancelled:
			cancelled = true
		case localstore.TransferDone:
		default:
			allDone = false
		}
		if row.State != localstore.TransferDone {
			allDone = false
		}
	}
	switch {
	case active:
		return "active"
	case waiting:
		return "waiting"
	case failed:
		return "failed"
	case rejected:
		return "rejected"
	case cancelled:
		return "cancelled"
	case allDone:
		return "done"
	default:
		return transferStateName(rows[0].State)
	}
}

// fileReceiveOutcome maps one incoming transfer row to the App's receiveState
// vocabulary. The durable transfer state alone loses the reason: a checksum
// failure is persisted as cancelled and a permission withdrawal as rejected,
// while the mobile receiver reports both as failed. Only a deliberate local
// decline is "declined", and only a peer cancellation is "cancelled".
func fileReceiveOutcome(row localstore.Transfer) (string, string) {
	switch row.State {
	case localstore.TransferDone:
		return "received", ""
	case localstore.TransferFailed:
		return "failed", row.Error
	case localstore.TransferRejected:
		if strings.Contains(strings.ToLower(row.Error), "declin") {
			return "declined", row.Error
		}
		return "failed", row.Error
	case localstore.TransferCancelled:
		switch strings.ToLower(strings.TrimSpace(row.Error)) {
		case "", "cancelled", "sender_cancelled", "recipient_cancelled":
			return "cancelled", row.Error
		default:
			return "failed", row.Error
		}
	default:
		return "", ""
	}
}

// aggregateFileReceiveOutcome aggregates every group copy of an incoming item.
// It is empty while at least one copy is in flight; terminal precedence
// matches the legacy aggregateFileReceiveState (failed > cancelled > declined >
// received).
func aggregateFileReceiveOutcome(rows []localstore.Transfer) (string, string) {
	if len(rows) == 0 {
		return "", ""
	}
	var received, failed, cancelled, declined bool
	var failedReason, cancelledReason, declinedReason string
	for _, row := range rows {
		state, reason := fileReceiveOutcome(row)
		switch state {
		case "":
			return "", ""
		case "received":
			received = true
		case "failed":
			if !failed {
				failed, failedReason = true, reason
			}
		case "cancelled":
			if !cancelled {
				cancelled, cancelledReason = true, reason
			}
		case "declined":
			if !declined {
				declined, declinedReason = true, reason
			}
		}
	}
	switch {
	case failed:
		return "failed", failedReason
	case cancelled:
		return "cancelled", cancelledReason
	case declined:
		return "declined", declinedReason
	case received:
		return "received", ""
	default:
		return "", ""
	}
}

// aggregateFileReceiveState is the state-only form used by older callers.
func aggregateFileReceiveState(rows []localstore.Transfer) string {
	state, _ := aggregateFileReceiveOutcome(rows)
	return state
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

// CancelFileTarget cancels only one recipient's copy of an outgoing file.
// Other recipients in the same transfer continue.
func (a *DesktopApp) CancelFileTarget(transferID, peerID string) (bool, error) {
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return false, errors.New("尚未连接同步服务，无法取消这个收件人。")
	}
	id, err := hex.DecodeString(strings.TrimSpace(transferID))
	if err != nil || len(id) != 16 {
		return false, errors.New("无效的文件传输 ID")
	}
	peer, err := hex.DecodeString(strings.TrimSpace(peerID))
	if err != nil || len(peer) != 16 {
		return false, errors.New("无效的设备 ID")
	}
	if err := rt.service.CancelFileTarget(context.Background(), id, peer); err != nil {
		if errors.Is(err, service.ErrTransferNotActive) {
			return false, errors.New("该收件人的文件传输已结束，无法取消。")
		}
		return false, fmt.Errorf("取消该收件人的文件传输失败：%w", err)
	}
	a.notifyTransferChanged()
	return true, nil
}

// RetryFileTarget re-offers a failed recipient once, honoring the configured
// retry budget is the caller's responsibility.
func (a *DesktopApp) RetryFileTarget(transferID, peerID string) (int, error) {
	rt := a.syncRT.Load()
	if rt == nil || rt.service == nil {
		return 0, errors.New("尚未连接同步服务，无法重试这个收件人。")
	}
	id, err := hex.DecodeString(strings.TrimSpace(transferID))
	if err != nil || len(id) != 16 {
		return 0, errors.New("无效的文件传输 ID")
	}
	peer, err := hex.DecodeString(strings.TrimSpace(peerID))
	if err != nil || len(peer) != 16 {
		return 0, errors.New("无效的设备 ID")
	}
	count, err := rt.service.RetryFileTarget(context.Background(), id, peer)
	if err != nil {
		return count, err
	}
	a.notifyTransferChanged()
	return count, nil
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
