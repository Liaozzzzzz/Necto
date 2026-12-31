package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/cas"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/spool"
)

// mobileTransferBridge is the process-wide native side of the
// LedgerBridge/SpoolBridge contract. It owns an independent
// necto-transfers.db and a transfer-only CAS spool under an app-private
// directory supplied by JS (normally filesDir/transfers). The TS coordinator
// remains the state-machine authority; this bridge only commits its commands
// and exposes durable reads.
type mobileTransferBridge struct {
	mu      sync.Mutex
	baseDir string
	ledger  *localstore.Store
	chunks  *cas.Store
	spool   *spool.Manager
}

var mobileTransfers = &mobileTransferBridge{}

func (b *mobileTransferBridge) closeLocked() {
	if b.ledger != nil {
		_ = b.ledger.Close()
	}
	b.ledger, b.chunks, b.spool = nil, nil, nil
	b.baseDir = ""
}

func (b *mobileTransferBridge) open(baseDir string) error {
	if baseDir == "" {
		return errors.New("quicbridge: transfers base directory is empty")
	}
	abs, err := filepath.Abs(baseDir)
	if err != nil {
		return fmt.Errorf("quicbridge: resolve transfers directory: %w", err)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.ledger != nil && b.baseDir == abs {
		return nil
	}
	b.closeLocked()
	ctx := context.Background()
	if err := os.MkdirAll(abs, 0o700); err != nil {
		return fmt.Errorf("quicbridge: create transfers directory: %w", err)
	}
	_ = os.Chmod(abs, 0o700)
	ledger, err := localstore.Open(ctx, filepath.Join(abs, "necto-transfers.db"))
	if err != nil {
		return fmt.Errorf("quicbridge: open transfer ledger: %w", err)
	}
	chunks, err := cas.Open(filepath.Join(abs, "chunks"))
	if err != nil {
		_ = ledger.Close()
		return fmt.Errorf("quicbridge: open transfer spool: %w", err)
	}
	manager, err := spool.New(chunks, ledger)
	if err != nil {
		_ = ledger.Close()
		return err
	}
	b.baseDir, b.ledger, b.chunks, b.spool = abs, ledger, chunks, manager
	return nil
}

func (b *mobileTransferBridge) close() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.closeLocked()
}

func (b *mobileTransferBridge) withLedger() (*localstore.Store, *spool.Manager, error) {
	b.mu.Lock()
	ledger, manager := b.ledger, b.spool
	b.mu.Unlock()
	if ledger == nil || manager == nil {
		return nil, nil, errors.New("quicbridge: transfer store is not open")
	}
	return ledger, manager, nil
}

// readSpoolChunk returns verified ciphertext from the transfer-owned CAS. It
// is used by the native direct receiver to rebuild its received-chunk set.
func (b *mobileTransferBridge) readSpoolChunk(chunkID []byte) ([]byte, error) {
	b.mu.Lock()
	chunks := b.chunks
	b.mu.Unlock()
	if chunks == nil {
		return nil, cas.ErrNotFound
	}
	return chunks.Get(chunkID)
}

// persistIncomingChunk stores a verified incoming ciphertext and its
// transfer-owned chunk reference. If the ledger bridge is not open this is a
// no-op so the direct receiver can still function in unsupported embeddings.
func (b *mobileTransferBridge) persistIncomingChunk(transferID, chunkID, ciphertext []byte) error {
	b.mu.Lock()
	chunks, ledger := b.chunks, b.ledger
	b.mu.Unlock()
	if chunks == nil || ledger == nil {
		return nil
	}
	if err := chunks.Put(chunkID, ciphertext); err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	return ledger.AddChunkRefs(context.Background(), []localstore.ChunkRef{{
		TransferID: append([]byte(nil), transferID...), ChunkID: append([]byte(nil), chunkID...),
		SizeBytes: int64(len(ciphertext)), CreatedAtMs: now, LastProgressAtMs: now,
	}})
}

func transferStateName(s localstore.TransferState) string {
	switch s {
	case localstore.TransferOffer:
		return "offer"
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

func transferStateValue(name string) (localstore.TransferState, error) {
	switch name {
	case "offer":
		return localstore.TransferOffer, nil
	case "active":
		return localstore.TransferActive, nil
	case "done":
		return localstore.TransferDone, nil
	case "failed":
		return localstore.TransferFailed, nil
	case "cancelled":
		return localstore.TransferCancelled, nil
	case "rejected":
		return localstore.TransferRejected, nil
	default:
		return 0, fmt.Errorf("quicbridge: unknown transfer state %q", name)
	}
}

func targetStateName(s localstore.FileTargetState) string {
	switch s {
	case localstore.FileTargetPending:
		return "pending"
	case localstore.FileTargetSending:
		return "sending"
	case localstore.FileTargetDelivered:
		return "delivered"
	case localstore.FileTargetRejected:
		return "rejected"
	case localstore.FileTargetFailed:
		return "failed"
	case localstore.FileTargetCancelled:
		return "cancelled"
	default:
		return "unknown"
	}
}

func targetStateValue(name string) (localstore.FileTargetState, error) {
	switch name {
	case "pending":
		return localstore.FileTargetPending, nil
	case "sending":
		return localstore.FileTargetSending, nil
	case "delivered":
		return localstore.FileTargetDelivered, nil
	case "rejected":
		return localstore.FileTargetRejected, nil
	case "failed":
		return localstore.FileTargetFailed, nil
	case "cancelled":
		return localstore.FileTargetCancelled, nil
	default:
		return 0, fmt.Errorf("quicbridge: unknown target state %q", name)
	}
}

// transferWire is the JSON/base64 representation used across JNI. []byte
// fields use Go's standard base64 JSON encoding, matching the rest of the
// quicbridge ABI.
type transferWire struct {
	TransferID     []byte  `json:"transferId"`
	Direction      string  `json:"direction"`
	State          string  `json:"state"`
	Name           string  `json:"name"`
	Size           uint64  `json:"size"`
	Mime           *string `json:"mime,omitempty"`
	BlobID         []byte  `json:"blobId,omitempty"`
	ManifestDigest []byte  `json:"manifestDigest,omitempty"`
	Manifest       []byte  `json:"manifest,omitempty"`
	Offer          []byte  `json:"offer"`
	Sender         []byte  `json:"sender,omitempty"`
	LocalPath      string  `json:"localPath,omitempty"`
	CreatedAtMs    int64   `json:"createdAtMs"`
	UpdatedAtMs    int64   `json:"updatedAtMs"`
	BytesDone      int64   `json:"bytesDone"`
	Error          string  `json:"error,omitempty"`
	AcceptedAtMs   int64   `json:"acceptedAtMs"`
	UploadPolicy   string  `json:"uploadPolicy,omitempty"`
	GroupID        []byte  `json:"groupId,omitempty"`
	OriginDevice   []byte  `json:"originDevice,omitempty"`
	OriginID       []byte  `json:"originId,omitempty"`
}

func encodeTransfer(t localstore.Transfer) transferWire {
	dir := "in"
	if t.Direction == localstore.TransferOut {
		dir = "out"
	}
	return transferWire{
		TransferID: t.TransferID, Direction: dir, State: transferStateName(t.State),
		Name: t.Name, Size: t.Size, Mime: t.Mime, BlobID: t.BlobID,
		ManifestDigest: t.ManifestDigest, Manifest: t.Manifest, Offer: t.Offer,
		Sender: t.Sender, LocalPath: t.LocalPath, CreatedAtMs: t.CreatedAtMs,
		UpdatedAtMs: t.UpdatedAtMs, BytesDone: t.BytesDone, Error: t.Error,
		AcceptedAtMs: t.AcceptedAtMs, UploadPolicy: t.UploadPolicy,
		GroupID: t.GroupID, OriginDevice: t.OriginDevice, OriginID: t.OriginID,
	}
}

func decodeTransfer(w transferWire) (localstore.Transfer, error) {
	state, err := transferStateValue(w.State)
	if err != nil {
		return localstore.Transfer{}, err
	}
	dir := localstore.TransferIn
	switch w.Direction {
	case "in", "":
	case "out":
		dir = localstore.TransferOut
	default:
		return localstore.Transfer{}, fmt.Errorf("quicbridge: unknown transfer direction %q", w.Direction)
	}
	return localstore.Transfer{
		TransferID: w.TransferID, Direction: dir, State: state, Name: w.Name,
		Size: w.Size, Mime: w.Mime, BlobID: w.BlobID, ManifestDigest: w.ManifestDigest,
		Manifest: w.Manifest, Offer: w.Offer, Sender: w.Sender, LocalPath: w.LocalPath,
		CreatedAtMs: w.CreatedAtMs, UpdatedAtMs: w.UpdatedAtMs, BytesDone: w.BytesDone,
		Error: w.Error, AcceptedAtMs: w.AcceptedAtMs, UploadPolicy: w.UploadPolicy,
		GroupID: w.GroupID, OriginDevice: w.OriginDevice, OriginID: w.OriginID,
	}, nil
}

type targetWire struct {
	TransferID       []byte `json:"transferId"`
	PeerID           []byte `json:"peerId"`
	State            string `json:"state"`
	RetryCount       int    `json:"retryCount"`
	RetryBudget      int    `json:"retryBudget"`
	Reason           string `json:"reason,omitempty"`
	UpdatedAtMs      int64  `json:"updatedAtMs"`
	Route            string `json:"route"`
	RouteEpoch       uint32 `json:"routeEpoch"`
	NextTryMs        int64  `json:"nextTryMs"`
	LastError        string `json:"lastError,omitempty"`
	LastProgressAtMs int64  `json:"lastProgressAtMs,omitempty"`
	BytesDone        int64  `json:"bytesDone"`
}

func encodeTarget(t localstore.FileTarget) targetWire {
	return targetWire{
		TransferID: t.TransferID, PeerID: t.PeerID, State: targetStateName(t.State),
		RetryCount: t.RetryCount, RetryBudget: t.RetryBudget, Reason: t.Reason,
		UpdatedAtMs: t.UpdatedAtMs, Route: t.Route, RouteEpoch: t.RouteEpoch,
		NextTryMs: t.NextTryMs, LastError: t.LastError, LastProgressAtMs: t.LastProgressAtMs,
		BytesDone: t.BytesDone,
	}
}

type chunkRefWire struct {
	TransferID       []byte `json:"transferId"`
	ChunkID          []byte `json:"chunkId"`
	SizeBytes        int64  `json:"sizeBytes"`
	CreatedAtMs      int64  `json:"createdAtMs"`
	LastProgressAtMs int64  `json:"lastProgressAtMs"`
}

func encodeChunkRef(r localstore.ChunkRef) chunkRefWire {
	return chunkRefWire{
		TransferID: r.TransferID, ChunkID: r.ChunkID, SizeBytes: r.SizeBytes,
		CreatedAtMs: r.CreatedAtMs, LastProgressAtMs: r.LastProgressAtMs,
	}
}

type spoolRefWire struct {
	ChunkID          []byte `json:"chunkId"`
	SizeBytes        int64  `json:"sizeBytes"`
	LastProgressAtMs int64  `json:"lastProgressAtMs"`
	TransferID       []byte `json:"transferId"`
	Terminal         bool   `json:"terminal"`
	TransferFound    bool   `json:"transferFound"`
}

func requireNow(nowMs int64) int64 {
	if nowMs <= 0 {
		return time.Now().UnixMilli()
	}
	return nowMs
}

// request dispatches one narrow bridge command. Method names are stable and
// mirror the LedgerBridge/SpoolBridge contract in packages/core-ts.
func (b *mobileTransferBridge) request(method string, payload []byte) (any, error) {
	ctx := context.Background()
	switch method {
	case "open":
		var p struct {
			BaseDir string `json:"baseDir"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		if err := b.open(p.BaseDir); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	case "close":
		b.close()
		return map[string]any{"ok": true}, nil
	}
	ledger, manager, err := b.withLedger()
	if err != nil {
		return nil, err
	}
	switch method {
	case "saveTransfer":
		var p struct {
			Transfer transferWire `json:"transfer"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		tr, err := decodeTransfer(p.Transfer)
		if err != nil {
			return nil, err
		}
		if err := ledger.SaveTransfer(ctx, tr); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	case "getTransfer":
		var p struct {
			TransferID []byte `json:"transferId"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		tr, err := ledger.GetTransfer(ctx, p.TransferID)
		if err != nil {
			return nil, err
		}
		return encodeTransfer(tr), nil
	case "listTransfers":
		var p struct {
			ActiveOnly bool `json:"activeOnly"`
			Limit      int  `json:"limit"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		rows, err := ledger.ListTransfers(ctx, p.ActiveOnly, p.Limit)
		if err != nil {
			return nil, err
		}
		out := make([]transferWire, 0, len(rows))
		for _, row := range rows {
			out = append(out, encodeTransfer(row))
		}
		return map[string]any{"transfers": out}, nil
	case "markTransferAccepted":
		var p struct {
			TransferID []byte `json:"transferId"`
			NowMs      int64  `json:"nowMs"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		changed, err := ledger.MarkTransferAccepted(ctx, p.TransferID, requireNow(p.NowMs))
		return map[string]any{"changed": changed}, err
	case "updateTransferProgress":
		var p struct {
			TransferID []byte `json:"transferId"`
			BytesDone  int64  `json:"bytesDone"`
			NowMs      int64  `json:"nowMs"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		changed, err := ledger.UpdateTransferProgress(ctx, p.TransferID, p.BytesDone, requireNow(p.NowMs))
		return map[string]any{"changed": changed}, err
	case "touchTransferProgress":
		// Same sliding-TTL anchor refresh as the desktop setOutgoingProgress:
		// a real progress write also refreshes this transfer's chunk refs and
		// every non-terminal target, so a resumed transfer is not expired (or
		// reclaimed as terminal residue) while it is still moving bytes.
		var p struct {
			TransferID []byte `json:"transferId"`
			NowMs      int64  `json:"nowMs"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		now := requireNow(p.NowMs)
		if err := ledger.TouchChunkRefsForTransfer(ctx, p.TransferID, now); err != nil {
			return nil, err
		}
		touched, err := ledger.TouchAllFileTargetsProgress(ctx, p.TransferID, now)
		if err != nil {
			return nil, err
		}
		return map[string]any{"touched": touched}, nil
	case "addTargets":
		var p struct {
			TransferID []byte   `json:"transferId"`
			Peers      [][]byte `json:"peers"`
			NowMs      int64    `json:"nowMs"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		if err := ledger.AddFileTargets(ctx, p.TransferID, p.Peers, requireNow(p.NowMs)); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	case "listTargets":
		var p struct {
			TransferID []byte `json:"transferId"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		rows, err := ledger.ListFileTargets(ctx, p.TransferID)
		if err != nil {
			return nil, err
		}
		out := make([]targetWire, 0, len(rows))
		for _, row := range rows {
			out = append(out, encodeTarget(row))
		}
		return map[string]any{"targets": out}, nil
	case "getTarget":
		var p struct {
			TransferID []byte `json:"transferId"`
			PeerID     []byte `json:"peerId"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		row, err := ledger.GetFileTarget(ctx, p.TransferID, p.PeerID)
		if err != nil {
			return nil, err
		}
		return encodeTarget(row), nil
	case "setTargetState":
		var p struct {
			TransferID []byte `json:"transferId"`
			PeerID     []byte `json:"peerId"`
			State      string `json:"state"`
			Reason     string `json:"reason"`
			NowMs      int64  `json:"nowMs"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		state, err := targetStateValue(p.State)
		if err != nil {
			return nil, err
		}
		changed, err := ledger.SetFileTargetState(ctx, p.TransferID, p.PeerID, state, p.Reason, requireNow(p.NowMs))
		return map[string]any{"changed": changed}, err
	case "setTargetRoute":
		var p struct {
			TransferID []byte `json:"transferId"`
			PeerID     []byte `json:"peerId"`
			Route      string `json:"route"`
			RouteEpoch uint32 `json:"routeEpoch"`
			NextTryMs  int64  `json:"nextTryMs"`
			LastError  string `json:"lastError"`
			NowMs      int64  `json:"nowMs"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		changed, err := ledger.SetFileTargetRoute(ctx, p.TransferID, p.PeerID, p.Route, p.RouteEpoch,
			p.NextTryMs, p.LastError, requireNow(p.NowMs))
		return map[string]any{"changed": changed}, err
	case "targetProgress":
		var p struct {
			TransferID []byte `json:"transferId"`
			PeerID     []byte `json:"peerId"`
			BytesDone  int64  `json:"bytesDone"`
			NowMs      int64  `json:"nowMs"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		changed, err := ledger.SetFileTargetProgress(ctx, p.TransferID, p.PeerID,
			p.BytesDone, requireNow(p.NowMs))
		return map[string]any{"changed": changed}, err
	case "recordRetry":
		var p struct {
			TransferID []byte `json:"transferId"`
			PeerID     []byte `json:"peerId"`
			Retries    int    `json:"retryBudget"`
			NextTryMs  int64  `json:"nextTryMs"`
			Reason     string `json:"reason"`
			NowMs      int64  `json:"nowMs"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		count, exhausted, err := ledger.RecordFileTargetRetry(ctx, p.TransferID, p.PeerID,
			p.Retries, p.NextTryMs, p.Reason, requireNow(p.NowMs))
		return map[string]any{"retryCount": count, "exhausted": exhausted}, err
	case "setTargetRetryBudget":
		var p struct {
			TransferID []byte `json:"transferId"`
			PeerID     []byte `json:"peerId"`
			Budget     int    `json:"retryBudget"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		if err := ledger.SetFileTargetRetryBudget(ctx, p.TransferID, p.PeerID, p.Budget); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	case "listDueTargets":
		var p struct {
			NowMs   int64 `json:"nowMs"`
			DueOnly bool  `json:"dueOnly"`
			Limit   int   `json:"limit"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		rows, err := ledger.ListDueFileTargets(ctx, requireNow(p.NowMs), p.DueOnly, p.Limit)
		if err != nil {
			return nil, err
		}
		out := make([]targetWire, 0, len(rows))
		for _, row := range rows {
			out = append(out, encodeTarget(row))
		}
		return map[string]any{"targets": out}, nil
	case "touchTargetProgress":
		var p struct {
			TransferID []byte `json:"transferId"`
			PeerID     []byte `json:"peerId"`
			NowMs      int64  `json:"nowMs"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		changed, err := ledger.TouchFileTargetProgress(ctx, p.TransferID, p.PeerID, requireNow(p.NowMs))
		return map[string]any{"changed": changed}, err
	case "expireTargets":
		var p struct {
			CutoffMs int64 `json:"cutoffMs"`
			NowMs    int64 `json:"nowMs"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		count, err := ledger.ExpireFileTargets(ctx, p.CutoffMs, requireNow(p.NowMs))
		return map[string]any{"expired": count}, err
	case "resetTargetManual":
		var p struct {
			TransferID []byte `json:"transferId"`
			PeerID     []byte `json:"peerId"`
			NowMs      int64  `json:"nowMs"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		changed, err := ledger.ResetFileTargetForManualRetry(ctx, p.TransferID, p.PeerID, requireNow(p.NowMs))
		return map[string]any{"changed": changed}, err
	case "addChunkRefs":
		var p struct {
			Refs []chunkRefWire `json:"refs"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		refs := make([]localstore.ChunkRef, 0, len(p.Refs))
		for _, ref := range p.Refs {
			refs = append(refs, localstore.ChunkRef{
				TransferID: ref.TransferID, ChunkID: ref.ChunkID,
				SizeBytes: ref.SizeBytes, CreatedAtMs: ref.CreatedAtMs,
				LastProgressAtMs: ref.LastProgressAtMs,
			})
		}
		if err := ledger.AddChunkRefs(ctx, refs); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	case "touchChunkRefs":
		var p struct {
			TransferID []byte   `json:"transferId"`
			ChunkIDs   [][]byte `json:"chunkIds"`
			NowMs      int64    `json:"nowMs"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		if err := ledger.TouchChunkRefs(ctx, p.TransferID, p.ChunkIDs, requireNow(p.NowMs)); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	case "listChunkRefs":
		var p struct {
			TransferID []byte `json:"transferId"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		refs, err := ledger.ListChunkRefs(ctx, p.TransferID)
		if err != nil {
			return nil, err
		}
		out := make([]chunkRefWire, 0, len(refs))
		for _, ref := range refs {
			out = append(out, encodeChunkRef(ref))
		}
		return map[string]any{"refs": out}, nil
	case "listSpoolRefs":
		refs, err := ledger.ListChunkSpoolRefs(ctx)
		if err != nil {
			return nil, err
		}
		out := make([]spoolRefWire, 0, len(refs))
		for _, ref := range refs {
			out = append(out, spoolRefWire{
				ChunkID: ref.ChunkID, SizeBytes: ref.SizeBytes,
				LastProgressAtMs: ref.LastProgressAtMs, TransferID: ref.TransferID,
				Terminal: ref.Terminal, TransferFound: ref.TransferFound,
			})
		}
		return map[string]any{"refs": out}, nil
	case "protectedChunkIds":
		ids, err := ledger.ProtectedChunkIDs(ctx)
		if err != nil {
			return nil, err
		}
		out := make([][]byte, 0, len(ids))
		for id := range ids {
			out = append(out, []byte(id))
		}
		return map[string]any{"chunkIds": out}, nil
	case "deleteChunkRefs":
		var p struct {
			ChunkID []byte `json:"chunkId"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		count, err := ledger.DeleteChunkRefs(ctx, p.ChunkID)
		return map[string]any{"deleted": count}, err
	case "spoolPut":
		var p struct {
			ChunkID    []byte `json:"chunkId"`
			Ciphertext []byte `json:"ciphertext"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		b.mu.Lock()
		chunks := b.chunks
		b.mu.Unlock()
		if chunks == nil {
			return nil, errors.New("quicbridge: transfer spool is not open")
		}
		if err := chunks.Put(p.ChunkID, p.Ciphertext); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	case "spoolGet":
		var p struct {
			ChunkID []byte `json:"chunkId"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		b.mu.Lock()
		chunks := b.chunks
		b.mu.Unlock()
		if chunks == nil {
			return nil, errors.New("quicbridge: transfer spool is not open")
		}
		ciphertext, err := chunks.Get(p.ChunkID)
		if errors.Is(err, cas.ErrNotFound) {
			return map[string]any{"found": false}, nil
		}
		if err != nil {
			return nil, err
		}
		return map[string]any{"found": true, "ciphertext": ciphertext}, nil
	case "spoolStats", "spoolSweep":
		var p struct {
			NowMs       int64 `json:"nowMs"`
			MaxBytes    int64 `json:"maxBytes"`
			TTLHours    int   `json:"ttlHours"`
			OrphanGrace int64 `json:"orphanGraceMs"`
		}
		if err := json.Unmarshal(payload, &p); err != nil {
			return nil, err
		}
		settings := spool.Settings{MaxBytes: p.MaxBytes, TTLHours: p.TTLHours}
		if p.OrphanGrace > 0 {
			settings.OrphanGrace = time.Duration(p.OrphanGrace) * time.Millisecond
		}
		now := time.UnixMilli(requireNow(p.NowMs))
		if method == "spoolSweep" {
			return manager.Sweep(ctx, now, settings)
		}
		return manager.Stats(ctx, now, settings)
	default:
		return nil, fmt.Errorf("quicbridge: unknown transfer request %q", method)
	}
}

// marshalRequest converts the native bridge's JSON payload. It is shared by
// the C ABI and tests so both exercise identical semantics.
func (b *mobileTransferBridge) requestJSON(method string, payload []byte) ([]byte, error) {
	result, err := b.request(method, payload)
	if err != nil {
		return nil, err
	}
	return json.Marshal(result)
}
