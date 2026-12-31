package service

import (
	"bytes"
	"context"
	"crypto/ed25519"
	cryptorand "crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/codec"
	corecrypto "github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/foldersync"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/manifest"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/transfer"
)

var (
	// ErrTransferNotActive means CancelTransfer was called for a transfer that
	// is not currently in flight (already done, failed, cancelled or unknown).
	ErrTransferNotActive = errors.New("service: file transfer is not active")
)

type outgoingFile struct {
	prepared  transfer.PreparedDrop
	record    localstore.Transfer
	uploading bool
	// lanCancels holds the active coordinated LAN attempt for each target so
	// a FileCancel(Rejected) can stop the sender between chunks.
	lanCancels map[string]*lanAttemptHandle
	// have is the union used by the position-independent sync/backup uploader.
	have map[string]struct{}
	// haveByPeer retains each accepting hub target's Have set. A drop's hub
	// upload set is the union of chunks missing from at least one accepted
	// non-terminal hub target, not the union of their Have sets.
	haveByPeer map[string]map[string]struct{}
	uploaded   map[string]struct{}
}

type incomingFile struct {
	receiver   *transfer.Receiver
	sender     []byte
	transferID []byte
	groupID    []byte
	record     localstore.Transfer
	sync       *incomingSyncState

	// The fields below are guarded by Service.filesMu.
	// started is true once this transfer has consumed a concurrent-download
	// slot. Transfers waiting for a slot stay in incomingQueue with started
	// false and do not send ChunkFetch.
	started               bool
	lastChunkRequestAtMs  int64
	lastChunkProgressAtMs int64
	chunkRequestAttempts  int
}

func (s *Service) filesEnabled() bool {
	return s.chunks != nil && s.currentDownloadDir() != ""
}

// saveTransfer persists a file-transfer state change and notifies the UI layer
// after a successful write. Callers must not hold filesMu.
func (s *Service) saveTransfer(ctx context.Context, record localstore.Transfer) error {
	if err := s.store.SaveTransfer(ctx, record); err != nil {
		return err
	}
	if s.onTransferChanged != nil {
		s.onTransferChanged()
	}
	return nil
}

// SendFile prepares a file drop and queues a signed FileOffer. Eager mode
// uploads all encrypted chunks to the hub CAS before the offer; lazy mode
// queues the offer first and uploads only after the receiver's FileAccept.
// A live connection is required to start the transfer.
func (s *Service) SendFile(ctx context.Context, path string) ([]byte, error) {
	return s.SendFileTo(ctx, path, nil)
}

// SendFileTo is SendFile with an explicit recipient list. A nil or empty
// recipients slice keeps the broadcast drop semantics (every other member).
// Recipients are validated by the hub when the offer is enqueued; callers
// should normally resolve them from the local peer table (as the CLI does).
func (s *Service) SendFileTo(ctx context.Context, path string, recipients [][]byte) ([]byte, error) {
	return s.sendFileToWithPolicy(ctx, path, recipients, s.uploadPolicy)
}

func (s *Service) sendFileToWithPolicy(ctx context.Context, path string, recipients [][]byte, policy string) ([]byte, error) {
	allowed, blocked, err := s.contentRecipients(ctx, protocol.ContentTypeFile, recipients)
	if err != nil {
		return nil, err
	}
	if len(allowed) == 0 {
		if len(blocked) > 0 {
			for reason := range blocked {
				return nil, fmt.Errorf("service: no recipient allows this file (%s)", reason)
			}
		}
		return nil, errors.New("service: no active recipient for this file")
	}
	if err := s.refreshGroups(ctx); err != nil {
		return nil, err
	}
	allowedSet := make(map[string]struct{}, len(allowed))
	for _, id := range allowed {
		allowedSet[string(id)] = struct{}{}
	}
	type target struct {
		gc         *GroupContext
		recipients [][]byte
	}
	targets := make([]target, 0, len(s.activeGroupContexts()))
	for _, gc := range s.activeGroupContexts() {
		rs := make([][]byte, 0, len(gc.Members))
		for _, m := range gc.Members {
			if m.State != localstore.PeerActive || bytesEqual(m.DeviceID, s.identity.DeviceID) {
				continue
			}
			if _, ok := allowedSet[string(m.DeviceID)]; ok {
				rs = append(rs, append([]byte(nil), m.DeviceID...))
			}
		}
		if len(rs) > 0 {
			targets = append(targets, target{gc: gc, recipients: rs})
		}
	}
	if len(targets) == 0 {
		return nil, errors.New("service: no active recipient for this file")
	}
	originID, err := ids.RandomID(ids.GroupIDSize)
	if err != nil {
		return nil, err
	}
	var firstTID []byte
	var firstErr error
	fileKey := make([]byte, corecrypto.KeySize)
	if _, err := io.ReadFull(cryptorand.Reader, fileKey); err != nil {
		return nil, fmt.Errorf("service: generate file key: %w", err)
	}
	defer corecrypto.Wipe(fileKey)
	// Prepare the file item exactly once. Every group copy below only clones
	// the manifest metadata (epoch/transfer id); ciphertext, CID and chunk ids
	// are shared. This is the v2 replacement for per-group PrepareFile calls.
	preparedItem, err := transfer.PrepareFile(ctx, path, transfer.DropOptions{
		GroupKey: make([]byte, corecrypto.KeySize), FileKey: fileKey,
		Name: filepath.Base(path), CreatedAtMs: s.now().UnixMilli(), KeepSeed: true,
	}, s.chunks)
	if err != nil {
		return nil, err
	}
	type preparedGroupCopy struct {
		gc         *GroupContext
		recipients [][]byte
		tid        []byte
		offerBody  []byte
		record     localstore.Transfer
		out        *outgoingFile
	}
	copies := make([]preparedGroupCopy, 0, len(targets))
	// Phase 1: make every group/target durable before doing any network IO.
	// The App does the same; persisting one group and then attempting its LAN
	// send made later groups invisible until the first transfer finished.
	for _, tg := range targets {
		tid, offerBody, record, perr := s.persistPreparedFileCopyInGroup(
			ctx, preparedItem, tg.gc, tg.recipients, policy, originID,
		)
		if perr != nil {
			if firstErr == nil {
				firstErr = perr
			}
			continue
		}
		if firstTID == nil {
			firstTID = append([]byte(nil), tid...)
		}
		if err := s.recordFileItem(ctx, tg.gc.ID, originID, record.BlobID, tid); err != nil {
			return nil, err
		}
		keyID := hex.EncodeToString(tid)
		s.filesMu.Lock()
		out := s.outgoingFiles[keyID]
		s.filesMu.Unlock()
		copies = append(copies, preparedGroupCopy{
			gc: tg.gc, recipients: tg.recipients, tid: tid,
			offerBody: offerBody, record: record, out: out,
		})
	}
	// Phase 2: route already-persisted copies. The App fans out in the
	// background; here all copies are durable first, then allowed to run
	// concurrently up to the configured outgoing-file limit.
	var wg sync.WaitGroup
	for _, cp := range copies {
		wg.Add(1)
		go func(cp preparedGroupCopy) {
			defer wg.Done()
			if err := s.acquireOutgoingFileSlot(ctx); err != nil {
				return
			}
			defer s.releaseOutgoingFileSlot()
			tg, tid, offerBody, record, out := cp.gc, cp.tid, cp.offerBody, cp.record, cp.out
			keyID := hex.EncodeToString(tid)
			remaining := cp.recipients
			routeAware := s.lanFileEndpoint != nil
			if routeAware {
				remaining = s.tryPreparedFileLAN(ctx, keyID, tg, out, remaining)
				if tg.Kind != localstore.GroupShared {
					// A local-pair copy has no hub route. Targets without a LAN
					// endpoint stay pending but must be scheduled: the due-only
					// ticker skips rows with next_try_ms=0 forever. Recoverable
					// failures already carry their own backoff deadline.
					nowMs := s.now().UnixMilli()
					scheduled := false
					for _, peerID := range remaining {
						target, targetErr := s.store.GetFileTarget(ctx, tid, peerID)
						if targetErr != nil || target.State != localstore.FileTargetPending ||
							target.Route != "" || target.NextTryMs != 0 {
							continue
						}
						scheduled = s.scheduleLocalLANWait(ctx, target, nowMs) || scheduled
					}
					if scheduled && s.onTransferChanged != nil {
						s.onTransferChanged()
					}
					return
				}
			}
			if len(remaining) == 0 {
				return
			}
			var client hubClient
			if tg.Kind == localstore.GroupShared {
				client = s.currentHubClient()
			}
			if out != nil {
				nowHub := s.now().UnixMilli()
				nextTry := int64(0)
				lastError := ""
				if tg.Kind == localstore.GroupShared && client == nil {
					nextTry = nowHub + 2000
					lastError = "hub_offline"
				}
				for _, peerID := range remaining {
					target, terr := s.store.GetFileTarget(ctx, tid, peerID)
					if terr != nil || target.State.Terminal() || target.Route == "hub" {
						continue
					}
					_, _ = s.store.SetFileTargetRoute(ctx, tid, peerID, "hub",
						target.RouteEpoch+1, nextTry, lastError, nowHub)
				}
			}
			if tg.Kind == localstore.GroupShared && client == nil {
				// Hub offline is a wait state, not a terminal failure. next_try_ms
				// drives the reconnect/ticker path without consuming retry budget.
				return
			}
			if out != nil && record.UploadPolicy == "eager" && tg.Kind == localstore.GroupShared {
				if err := s.uploadOutgoing(ctx, client, keyID); err != nil {
					s.deferFailedHubAttempts(ctx, tid, remaining, "hub_upload_failed")
					s.logger.Debug("file eager upload deferred", "transfer_id", keyID, "error", err)
					return
				}
			}
			if err := s.sendFileEnvelopeToGroup(ctx, tg.ID, remaining,
				protocol.MsgFileOffer, offerBody, "file", tid); err != nil {
				s.deferFailedHubAttempts(ctx, tid, remaining, "hub_offer_failed")
				s.logger.Debug("file hub offer deferred", "transfer_id", keyID, "error", err)
				return
			}
		}(cp)
	}
	wg.Wait()
	if firstTID == nil {
		if firstErr != nil {
			return nil, firstErr
		}
		return nil, errors.New("service: no active recipient for this file")
	}
	if firstErr != nil {
		// Some groups were queued and at least one was not. Do not report a
		// clean success for a partial fan-out: callers need to know that not
		// every group in item.groups received its copy.
		return firstTID, fmt.Errorf("service: file fan-out incomplete: %w", firstErr)
	}
	return firstTID, nil
}

// persistPreparedFileCopyInGroup commits one group's transfer/target rows from
// one shared PreparedDrop. It never re-chunks or re-encrypts any ciphertext.
func (s *Service) persistPreparedFileCopyInGroup(ctx context.Context, prepared transfer.PreparedDrop,
	gc *GroupContext, recipients [][]byte, policy string, originID []byte) ([]byte, []byte, localstore.Transfer, error) {
	var none localstore.Transfer
	if gc == nil {
		return nil, nil, none, errors.New("service: nil group context")
	}
	if policy != "eager" && policy != "lazy" {
		policy = s.uploadPolicy
	}
	member := make(map[string]struct{}, len(gc.Members))
	for _, m := range gc.Members {
		if m.State == localstore.PeerActive && !bytesEqual(m.DeviceID, s.identity.DeviceID) {
			member[string(m.DeviceID)] = struct{}{}
		}
	}
	filtered := make([][]byte, 0, len(recipients))
	seen := make(map[string]struct{}, len(recipients))
	for _, recipient := range recipients {
		if len(recipient) != 16 || bytesEqual(recipient, s.identity.DeviceID) {
			return nil, nil, none, fmt.Errorf("%w: recipient is not another 16-byte member", ErrInvalidConfig)
		}
		if _, ok := member[string(recipient)]; !ok {
			continue
		}
		if _, dup := seen[string(recipient)]; dup {
			continue
		}
		seen[string(recipient)] = struct{}{}
		filtered = append(filtered, append([]byte(nil), recipient...))
	}
	if len(filtered) == 0 {
		return nil, nil, none, errors.New("service: no active recipient for this file in this group")
	}
	epoch, key, err := s.keyForGroupSend(gc)
	if err != nil {
		return nil, nil, none, err
	}
	defer corecrypto.Wipe(key)
	transferID, err := ids.NewTransferID()
	if err != nil {
		return nil, nil, none, err
	}
	copyPrepared, err := prepared.ForGroupCopy(transferID, epoch)
	if err != nil {
		return nil, nil, none, err
	}
	if len(originID) == 0 {
		originID, err = ids.RandomID(ids.GroupIDSize)
		if err != nil {
			return nil, nil, none, err
		}
	}
	copyPrepared.Offer.OriginID = append([]byte(nil), originID...)
	offerBody, err := copyPrepared.Offer.Encode()
	if err != nil {
		return nil, nil, none, err
	}
	storedOffer, err := persistedOfferBody(copyPrepared.Offer)
	if err != nil {
		return nil, nil, none, err
	}
	nowMs := s.now().UnixMilli()
	if len(copyPrepared.Offer.FileKey) > 0 {
		if err := s.rememberFileKey(ctx, transferID, copyPrepared.Offer.FileKey); err != nil {
			return nil, nil, none, err
		}
	}
	keyID := hex.EncodeToString(transferID)
	record := localstore.Transfer{
		TransferID: append([]byte(nil), transferID...), Direction: localstore.TransferOut,
		State: localstore.TransferActive, Name: copyPrepared.Offer.Name, Size: copyPrepared.Offer.Size,
		Mime: copyPrepared.Offer.Mime, BlobID: append([]byte(nil), copyPrepared.BlobID...),
		ManifestDigest: append([]byte(nil), copyPrepared.Offer.ManifestDigest...),
		Manifest:       append([]byte(nil), copyPrepared.ManifestBytes...), Offer: storedOffer,
		CreatedAtMs: nowMs, UpdatedAtMs: nowMs, UploadPolicy: policy,
		GroupID: append([]byte(nil), gc.ID...), OriginDevice: append([]byte(nil), s.identity.DeviceID...),
		OriginID: append([]byte(nil), originID...),
	}
	s.filesMu.Lock()
	if s.outgoingFiles == nil {
		s.outgoingFiles = make(map[string]*outgoingFile)
	}
	s.outgoingFiles[keyID] = &outgoingFile{prepared: copyPrepared, record: record}
	s.filesMu.Unlock()
	chunkRefs := make([]localstore.ChunkRef, 0, len(copyPrepared.Manifest.Chunks))
	for _, ref := range copyPrepared.Manifest.Chunks {
		chunkRefs = append(chunkRefs, localstore.ChunkRef{
			TransferID: transferID, ChunkID: append([]byte(nil), ref.ChunkID...),
			SizeBytes:   int64(ref.Len) + corecrypto.TagSize,
			CreatedAtMs: nowMs, LastProgressAtMs: nowMs,
		})
	}
	if err := s.store.AddChunkRefs(ctx, chunkRefs); err != nil {
		s.dropOutgoing(keyID)
		return nil, nil, none, fmt.Errorf("service: persist outgoing chunk refs: %w", err)
	}
	if err := s.saveTransfer(ctx, record); err != nil {
		s.dropOutgoing(keyID)
		return nil, nil, none, fmt.Errorf("service: persist outgoing transfer: %w", err)
	}
	if err := s.store.AddFileTargets(ctx, record.TransferID, filtered, nowMs); err != nil {
		s.dropOutgoing(keyID)
		return nil, nil, none, fmt.Errorf("service: persist outgoing file targets: %w", err)
	}
	for _, peerID := range filtered {
		if err := s.store.SetFileTargetRetryBudget(ctx, record.TransferID, peerID, s.FileRetryCount()); err != nil {
			s.dropOutgoing(keyID)
			return nil, nil, none, fmt.Errorf("service: persist file target retry budget: %w", err)
		}
	}
	return append([]byte(nil), transferID...), offerBody, record, nil
}

// recordFileItem adds the file item's delivery group to the item registry so
// later state events and duplicate group copies can find the same logical item.
func (s *Service) recordFileItem(ctx context.Context, groupID, originID, contentID, transferID []byte) error {
	_, err := s.store.GetItem(ctx, s.identity.DeviceID, originID)
	if errors.Is(err, localstore.ErrNotFound) {
		if err := s.store.CreateItem(ctx, localstore.Item{
			OriginDevice: s.identity.DeviceID, OriginID: originID, EventID: transferID,
			ContentID: contentID, CreatedAtMs: s.now().UnixMilli(),
		}); err != nil && !errors.Is(err, localstore.ErrItemExists) {
			return err
		}
	} else if err != nil {
		return err
	}
	_, err = s.store.AddItemGroup(ctx, s.identity.DeviceID, originID, groupID, s.now().UnixMilli())
	return err
}

func fileOfferContentID(offer transfer.FileOffer) []byte {
	if len(offer.ContentID) == ids.BlobIDSize {
		return offer.ContentID
	}
	return offer.ManifestDigest
}

// recordIncomingFileItem creates the receiver-side item row for a first file
// copy and unions the group for later copies.
func (s *Service) recordIncomingFileItem(ctx context.Context, sender, groupID, originID, contentID, transferID []byte) error {
	_, err := s.store.GetItem(ctx, sender, originID)
	if errors.Is(err, localstore.ErrNotFound) {
		if err := s.store.CreateItem(ctx, localstore.Item{
			OriginDevice: sender, OriginID: originID, EventID: transferID,
			ContentID: contentID, CreatedAtMs: s.now().UnixMilli(),
		}); err != nil && !errors.Is(err, localstore.ErrItemExists) {
			return err
		}
	} else if err != nil {
		return err
	}
	_, err = s.store.AddItemGroup(ctx, sender, originID, groupID, s.now().UnixMilli())
	return err
}

// prepareFileTransfer builds the manifest/chunks and durable sender row but
// leaves the FileOffer announcement to the caller. It uses this device's
// shared group (or the first active group when there is no shared group) for
// legacy callers such as folder sync and file-list clipboard.
func (s *Service) prepareFileTransfer(ctx context.Context, path string, recipients [][]byte, policy string) ([]byte, []byte, error) {
	gc, ok := s.groupContext(s.hub.GroupID)
	if !ok {
		for _, g := range s.activeGroupContexts() {
			if g.Kind == localstore.GroupShared {
				gc, ok = g, true
				break
			}
		}
	}
	if !ok {
		return nil, nil, errors.New("service: no active group for file transfer")
	}
	tid, body, _, err := s.prepareFileTransferInGroup(ctx, path, gc, recipients, policy, nil)
	return tid, body, err
}

// prepareFileTransferInGroup prepares one group's copy of a file item: unique
// transfer_id, group-scoped manifest/chunk keys, shared origin_id and a
// group-tagged durable sender row.
func (s *Service) prepareFileTransferInGroup(ctx context.Context, path string, gc *GroupContext,
	recipients [][]byte, policy string, originID []byte) ([]byte, []byte, localstore.Transfer, error) {
	var none localstore.Transfer
	if gc == nil {
		return nil, nil, none, errors.New("service: nil group context")
	}
	if policy != "eager" && policy != "lazy" {
		policy = s.uploadPolicy
	}
	if s.chunks == nil {
		return nil, nil, none, fmt.Errorf("%w: chunk store is not configured", ErrInvalidConfig)
	}
	// Only active members of this group may receive its copy.
	member := make(map[string]struct{}, len(gc.Members))
	for _, m := range gc.Members {
		if m.State == localstore.PeerActive && !bytesEqual(m.DeviceID, s.identity.DeviceID) {
			member[string(m.DeviceID)] = struct{}{}
		}
	}
	filtered := make([][]byte, 0, len(recipients))
	seen := make(map[string]struct{}, len(recipients))
	for _, recipient := range recipients {
		if len(recipient) != 16 || bytesEqual(recipient, s.identity.DeviceID) {
			return nil, nil, none, fmt.Errorf("%w: recipient is not another 16-byte member", ErrInvalidConfig)
		}
		if _, ok := member[string(recipient)]; !ok {
			continue
		}
		if _, dup := seen[string(recipient)]; dup {
			continue
		}
		seen[string(recipient)] = struct{}{}
		filtered = append(filtered, append([]byte(nil), recipient...))
	}
	if len(filtered) == 0 {
		return nil, nil, none, errors.New("service: no active recipient for this file in this group")
	}
	recipients = filtered
	var client hubClient
	if gc.Kind == localstore.GroupShared {
		s.mu.Lock()
		client = s.client
		s.mu.Unlock()
		if client == nil {
			return nil, nil, none, ErrNotConnected
		}
	}
	epoch, key, err := s.keyForGroupSend(gc)
	if err != nil {
		return nil, nil, none, err
	}
	defer corecrypto.Wipe(key)
	prepared, err := transfer.PrepareFile(ctx, path, transfer.DropOptions{
		GroupKey: key, Name: filepath.Base(path), Epoch: epoch,
		CreatedAtMs: s.now().UnixMilli(), KeepSeed: true,
	}, s.chunks)
	if err != nil {
		return nil, nil, none, err
	}
	if len(originID) == 0 {
		originID, err = ids.RandomID(ids.GroupIDSize)
		if err != nil {
			return nil, nil, none, err
		}
	}
	prepared.Offer.OriginID = append([]byte(nil), originID...)
	prepared.Offer.ContentID = append([]byte(nil), prepared.BlobID...)
	keyID := hex.EncodeToString(prepared.Offer.TransferID)
	offerBody, err := prepared.Offer.Encode()
	if err != nil {
		return nil, nil, none, err
	}
	storedOffer, err := persistedOfferBody(prepared.Offer)
	if err != nil {
		return nil, nil, none, err
	}
	nowMs := s.now().UnixMilli()
	record := localstore.Transfer{
		TransferID: append([]byte(nil), prepared.Offer.TransferID...), Direction: localstore.TransferOut,
		State: localstore.TransferActive, Name: prepared.Offer.Name, Size: prepared.Offer.Size,
		Mime: prepared.Offer.Mime, BlobID: append([]byte(nil), prepared.BlobID...),
		ManifestDigest: append([]byte(nil), prepared.Offer.ManifestDigest...),
		Manifest:       append([]byte(nil), prepared.ManifestBytes...), Offer: storedOffer,
		CreatedAtMs: nowMs, UpdatedAtMs: nowMs, UploadPolicy: policy,
		GroupID: append([]byte(nil), gc.ID...), OriginDevice: append([]byte(nil), s.identity.DeviceID...),
		OriginID: append([]byte(nil), originID...),
	}
	s.filesMu.Lock()
	if s.outgoingFiles == nil {
		s.outgoingFiles = make(map[string]*outgoingFile)
	}
	s.outgoingFiles[keyID] = &outgoingFile{prepared: prepared, record: record}
	s.filesMu.Unlock()
	if len(prepared.Offer.FileKey) > 0 {
		if err := s.rememberFileKey(ctx, record.TransferID, prepared.Offer.FileKey); err != nil {
			s.dropOutgoing(keyID)
			return nil, nil, none, err
		}
	}
	chunkRefs := make([]localstore.ChunkRef, 0, len(prepared.Manifest.Chunks))
	for _, ref := range prepared.Manifest.Chunks {
		chunkRefs = append(chunkRefs, localstore.ChunkRef{
			TransferID: record.TransferID, ChunkID: append([]byte(nil), ref.ChunkID...),
			SizeBytes:   int64(ref.Len) + corecrypto.TagSize,
			CreatedAtMs: nowMs, LastProgressAtMs: nowMs,
		})
	}
	if err := s.store.AddChunkRefs(ctx, chunkRefs); err != nil {
		s.dropOutgoing(keyID)
		return nil, nil, none, fmt.Errorf("service: persist outgoing chunk refs: %w", err)
	}
	if err := s.saveTransfer(ctx, record); err != nil {
		s.dropOutgoing(keyID)
		return nil, nil, none, fmt.Errorf("service: persist outgoing transfer: %w", err)
	}
	if err := s.store.AddFileTargets(ctx, record.TransferID, recipients, nowMs); err != nil {
		s.dropOutgoing(keyID)
		return nil, nil, none, fmt.Errorf("service: persist outgoing file targets: %w", err)
	}
	for _, peerID := range recipients {
		if err := s.store.SetFileTargetRetryBudget(ctx, record.TransferID, peerID, s.FileRetryCount()); err != nil {
			s.dropOutgoing(keyID)
			return nil, nil, none, fmt.Errorf("service: persist file target retry budget: %w", err)
		}
	}
	if record.UploadPolicy == "eager" && gc.Kind == localstore.GroupShared {
		if err := s.uploadOutgoing(ctx, client, keyID); err != nil {
			s.finishOutgoingTransfer(ctx, keyID, localstore.TransferFailed, nil, nil, err)
			return nil, nil, none, err
		}
	}
	return append([]byte(nil), prepared.Offer.TransferID...), offerBody, record, nil
}

func (s *Service) sendFileEnvelope(ctx context.Context, recipient []byte, typ protocol.MessageType, body []byte, kind string, threadID []byte) error {
	return s.sendFileEnvelopeInGroup(ctx, s.hub.GroupID, recipient, typ, body, kind, threadID)
}

// sendFileEnvelopeInGroup sends a reply inside one group. Direct-peer replies
// use the same device-level session but the envelope itself stays group-scoped.
func (s *Service) sendFileEnvelopeInGroup(ctx context.Context, groupID []byte, recipient []byte,
	typ protocol.MessageType, body []byte, kind string, threadID []byte) error {
	if len(groupID) != 16 {
		groupID = s.hub.GroupID
	}
	if client := directPeerReply(ctx); client != nil {
		return s.sendFileEnvelopeDirectInGroup(ctx, client, groupID, recipient, typ, body, threadID)
	}
	var recipients [][]byte
	if len(recipient) > 0 {
		recipients = [][]byte{append([]byte(nil), recipient...)}
	}
	return s.sendFileEnvelopeToGroup(ctx, groupID, recipients, typ, body, kind, threadID)
}

// sendFileEnvelopeDirect answers an authenticated peer session without writing
// to the NAS outbox.
func (s *Service) sendFileEnvelopeDirect(ctx context.Context, client hubClient, recipient []byte,
	typ protocol.MessageType, body []byte, threadID []byte) error {
	return s.sendFileEnvelopeDirectInGroup(ctx, client, s.hub.GroupID, recipient, typ, body, threadID)
}

func (s *Service) sendFileEnvelopeDirectInGroup(ctx context.Context, client hubClient, groupID []byte,
	recipient []byte, typ protocol.MessageType, body []byte, threadID []byte) error {
	if len(groupID) != 16 {
		groupID = s.hub.GroupID
	}
	gc, ok := s.groupContext(groupID)
	if !ok {
		return fmt.Errorf("service: unknown group %x", groupID)
	}
	var recipients [][]byte
	if len(recipient) > 0 {
		recipients = [][]byte{append([]byte(nil), recipient...)}
	}
	env, err := s.sealForGroup(gc, groupSealSpec{
		Recipients: recipients, BodyType: typ, TTLMs: uint64(clipDeliveryTTLMs),
		ThreadID: threadID, Backlog: len(recipients) == 1 && s.shouldMarkBacklog(recipients[0]),
		Body: body,
	})
	if err != nil {
		return err
	}
	payload, err := env.Encode()
	if err != nil {
		return err
	}
	return client.SendEnvelope(payload)
}

func (s *Service) sendFileEnvelopeTo(ctx context.Context, recipients [][]byte, typ protocol.MessageType,
	body []byte, kind string, threadID []byte) error {
	return s.sendFileEnvelopeToGroup(ctx, s.hub.GroupID, recipients, typ, body, kind, threadID)
}

func (s *Service) sendFileEnvelopeToGroup(ctx context.Context, groupID []byte, recipients [][]byte,
	typ protocol.MessageType, body []byte, kind string, threadID []byte) error {
	if len(groupID) != 16 {
		groupID = s.hub.GroupID
	}
	gc, ok := s.groupContext(groupID)
	if !ok {
		return fmt.Errorf("service: unknown group %x", groupID)
	}
	now := s.now().UnixMilli()
	env, err := s.sealForGroup(gc, groupSealSpec{
		Recipients: recipients, BodyType: typ, TTLMs: uint64(clipDeliveryTTLMs),
		ThreadID: threadID, SentAtMs: now, Body: body,
	})
	if err != nil {
		return err
	}
	payload, err := env.Encode()
	if err != nil {
		return err
	}
	if err := s.store.EnqueueOutbox(ctx, localstore.OutboxEntry{
		MsgID: append([]byte(nil), env.MsgID...), GroupID: append([]byte(nil), groupID...), Kind: kind, Payload: payload,
		CreatedAtMs: now, ExpiresAtMs: now + clipDeliveryTTLMs,
	}); err != nil {
		return err
	}
	if err := s.flushOutbox(ctx); err != nil {
		s.logger.Debug("file envelope queued; immediate send deferred", "error", err)
	}
	s.flushLocalOutbox(ctx)
	return nil
}

func (s *Service) handleFileEnvelope(ctx context.Context, env envelope.Envelope, key []byte, senderPub ed25519.PublicKey) error {
	body, err := env.Open(key, senderPub)
	if err != nil {
		return err
	}
	if env.BodyType == protocol.MsgFolderDelete {
		del, err := foldersync.DecodeDelete(body.MsgBytes)
		if err != nil {
			s.logger.Debug("ignoring malformed FolderDelete", "error", err)
			return nil
		}
		return s.handleFolderDelete(ctx, env, del)
	}
	switch env.BodyType {
	case protocol.MsgFileOffer:
		offer, err := transfer.DecodeFileOffer(body.MsgBytes)
		if err != nil {
			s.logger.Debug("ignoring malformed FileOffer", "error", err)
			return nil
		}
		return s.handleFileOffer(ctx, env, offer)
	case protocol.MsgFileAccept:
		accept, err := transfer.DecodeFileAccept(body.MsgBytes)
		if err != nil {
			s.logger.Debug("ignoring malformed FileAccept", "error", err)
			return nil
		}
		return s.handleFileAccept(ctx, env, accept)
	case protocol.MsgFileDone:
		done, err := transfer.DecodeFileDone(body.MsgBytes)
		if err != nil {
			s.logger.Debug("ignoring malformed FileDone", "error", err)
			return nil
		}
		return s.handleFileDone(ctx, env, done)
	case protocol.MsgFileCancel:
		cancel, err := transfer.DecodeFileCancel(body.MsgBytes)
		if err != nil {
			s.logger.Debug("ignoring malformed FileCancel", "error", err)
			return nil
		}
		return s.handleFileCancel(ctx, env, cancel)
	default:
		return nil
	}
}

func (s *Service) handleFileOffer(ctx context.Context, env envelope.Envelope, offer transfer.FileOffer) error {
	if offer.Mode == transfer.ModeDrop && len(offer.OriginID) == 16 {
		// Existing-item handling runs before policy/backlog/autoAccept: a later
		// group copy must only union the group and replay state, even if the
		// receiver has since disabled auto-accept or considers this a backlog
		// delivery. The content itself is already present.
		if item, itemErr := s.store.GetItem(ctx, env.Sender, offer.OriginID); itemErr == nil {
			if !bytes.Equal(item.ContentID, fileOfferContentID(offer)) {
				return s.rejectFileOffer(ctx, env.GroupID, env.Sender, offer, "content_id mismatch for item")
			}
			resumable, resumableErr := s.resumableIncomingTransfer(ctx, offer.TransferID)
			if resumableErr != nil {
				return resumableErr
			}
			if !resumable {
				added, addErr := s.store.AddItemGroup(ctx, env.Sender, offer.OriginID, env.GroupID, s.now().UnixMilli())
				if addErr != nil {
					return addErr
				}
				if added {
					if perr := s.applyPendingItemStates(ctx, env.Sender, offer.OriginID, s.now().UnixMilli()); perr != nil {
						return perr
					}
					if rerr := s.resendItemStateOnGroupJoin(ctx, env.Sender, offer.OriginID, env.GroupID); rerr != nil {
						s.logger.Debug("resend state to duplicate file group failed", "error", rerr)
					}
				}
				return s.rejectFileOffer(ctx, env.GroupID, env.Sender, offer, "duplicate item; group recorded")
			}
			// The item row is written when an offer is accepted, before its
			// bytes have all arrived. A first copy that was interrupted leaves
			// that row behind, so a retried offer for the same item must fall
			// through and resume instead of being answered as a duplicate.
			s.logger.Debug("resuming incomplete file item", "origin", hex.EncodeToString(offer.OriginID), "transfer", hex.EncodeToString(offer.TransferID))
		} else if !errors.Is(itemErr, localstore.ErrNotFound) {
			return itemErr
		}
	}
	if offer.Mode == transfer.ModeDrop {
		allowed, err := s.contentReceiveAllowed(ctx, env.Sender, protocol.ContentTypeFile)
		if err != nil {
			return err
		}
		if !allowed {
			return s.rejectFileOffer(ctx, env.GroupID, env.Sender, offer, protocol.ReceiveDisabledReason(protocol.ContentTypeFile))
		}
		if s.isBacklog(env.Backlog) {
			return s.rejectFileOffer(ctx, env.GroupID, env.Sender, offer, protocol.RejectReasonCatchUpDisabled)
		}
		if len(offer.OriginID) != ids.GroupIDSize {
			return s.rejectFileOffer(ctx, env.GroupID, env.Sender, offer, "missing origin_id for item FileOffer")
		}
	}
	if s.isStaleFileListTransfer(offer.TransferID) {
		// The descriptor was a stale file-list clipboard item that was stored
		// for history only. Reject its companion file offers so the sender's
		// transfer does not stay pending forever.
		return s.rejectFileOffer(ctx, env.GroupID, env.Sender, offer, "stale clipboard backlog")
	}
	if !s.filesEnabled() {
		return s.rejectFileOffer(ctx, env.GroupID, env.Sender, offer, "unsupported")
	}
	s.filesMu.Lock()
	maxIncomingBytes := s.maxIncomingFileBytes
	s.filesMu.Unlock()
	if offer.Mode == transfer.ModeDrop && maxIncomingBytes > 0 && offer.Size > uint64(maxIncomingBytes) {
		return s.rejectFileOffer(ctx, env.GroupID, env.Sender, offer, "too large")
	}
	if offer.Mode == transfer.ModeDrop && s.spoolCanAdmit != nil {
		refs := offer.Chunks
		if refs == nil && len(offer.Manifest) != 0 {
			if m, mErr := manifest.Decode(offer.Manifest); mErr == nil {
				refs = m.Chunks
			}
		}
		required := int64(offer.Size)
		if refs != nil {
			required = 0
			for _, ref := range refs {
				if present, hasErr := s.chunks.Has(ref.ChunkID); hasErr == nil && present {
					continue
				}
				required += int64(ref.Len) + int64(corecrypto.TagSize)
			}
		}
		if !s.spoolCanAdmit(required) {
			return s.rejectFileOffer(ctx, env.GroupID, env.Sender, offer, "storage_full")
		}
	}
	if offer.Mode == transfer.ModeDrop && s.deferLazyFileListOffer(offer.TransferID) {
		// Lazy file-list clipboard: keep only the descriptor until the user
		// pastes. MaterializeFileList creates the receiver and sends the
		// FileAccept at that point.
		if len(offer.FileKey) == 32 {
			if err := s.rememberFileKey(ctx, offer.TransferID, offer.FileKey); err != nil {
				return fmt.Errorf("service: persist deferred file key: %w", err)
			}
		}
		return nil
	}
	if offer.Mode == transfer.ModeDrop && !s.autoAcceptFiles {
		reason := "unsupported"
		if s.filesEnabled() && !s.autoAcceptFiles {
			reason = "auto accept disabled"
		}
		return s.rejectFileOffer(ctx, env.GroupID, env.Sender, offer, reason)
	}
	var syncState *incomingSyncState
	if offer.Mode != transfer.ModeDrop {
		decided, reason, err := s.decideFolderOffer(ctx, env.Sender, offer)
		if err != nil {
			s.logger.Warn("folder file offer decision failed", "error", err)
			return s.rejectFileOffer(ctx, env.GroupID, env.Sender, offer, "folder sync error")
		}
		if reason != "" {
			return s.rejectFileOffer(ctx, env.GroupID, env.Sender, offer, reason)
		}
		syncState = decided
	}
	keyID := hex.EncodeToString(offer.TransferID)
	s.filesMu.Lock()
	state := s.incomingFiles[keyID]
	if state != nil && !bytesEqual(state.sender, env.Sender) {
		s.filesMu.Unlock()
		return nil
	}
	if state == nil {
		groupEpochKey, keyErr := s.keys.GroupKey(env.GroupID, env.Epoch)
		if keyErr != nil {
			s.filesMu.Unlock()
			s.logger.Debug("cannot create file receiver: group key unavailable", "error", keyErr)
			return nil
		}
		defer corecrypto.Wipe(groupEpochKey)
		r, err := transfer.NewReceiver(transfer.ReceiverOptions{
			GroupKey: groupEpochKey, Store: s.chunks,
			ExpectedEpoch: &env.Epoch, Concurrency: 4,
		})
		if err != nil {
			s.filesMu.Unlock()
			s.logger.Debug("cannot create file receiver", "error", err)
			return nil
		}
		state = &incomingFile{
			receiver: r, sender: append([]byte(nil), env.Sender...),
			transferID: append([]byte(nil), offer.TransferID...),
			groupID:    append([]byte(nil), env.GroupID...),
			sync:       syncState,
			record: localstore.Transfer{
				TransferID: append([]byte(nil), offer.TransferID...), Direction: localstore.TransferIn,
				State: localstore.TransferActive, Name: offer.Name, Size: offer.Size,
				Mime: offer.Mime, ManifestDigest: append([]byte(nil), offer.ManifestDigest...),
				Sender: append([]byte(nil), env.Sender...), LocalPath: "",
				CreatedAtMs: s.now().UnixMilli(), UpdatedAtMs: s.now().UnixMilli(),
				GroupID: append([]byte(nil), env.GroupID...), OriginDevice: append([]byte(nil), env.Sender...),
				OriginID: append([]byte(nil), offer.OriginID...),
			},
		}
		if s.incomingFiles == nil {
			s.incomingFiles = make(map[string]*incomingFile)
		}
		s.incomingFiles[keyID] = state
	} else if state.sync == nil && offer.Mode != transfer.ModeDrop {
		// A resumed/older in-memory row may predate the sync attachment.
		state.sync = syncState
	}
	s.filesMu.Unlock()
	accept, err := state.receiver.HandleOffer(offer)
	if err != nil {
		s.logger.Debug("FileOffer rejected by receiver", "error", err)
		return s.cancelIncoming(ctx, state, env.Sender, offer.TransferID, transfer.CancelReasonFor(err))
	}
	if offer.Mode == transfer.ModeDrop && len(offer.FileKey) > 0 {
		if err := s.rememberFileKey(ctx, offer.TransferID, offer.FileKey); err != nil {
			return fmt.Errorf("service: persist incoming file key: %w", err)
		}
	}
	offerBytes, err := persistedOfferBody(offer)
	if err != nil {
		return err
	}
	state.record.Offer = offerBytes
	state.record.Name = offer.Name
	state.record.Size = offer.Size
	state.record.Mime = offer.Mime
	state.record.ManifestDigest = append([]byte(nil), offer.ManifestDigest...)
	state.record.UpdatedAtMs = s.now().UnixMilli()
	if m, ok := state.receiver.Manifest(); ok {
		manifestBytes, err := m.Encode()
		if err != nil {
			return err
		}
		state.record.Manifest = manifestBytes
	}
	if err := s.saveTransfer(ctx, state.record); err != nil {
		return fmt.Errorf("service: persist incoming transfer: %w", err)
	}
	if offer.Mode == transfer.ModeDrop && len(offer.OriginID) == 16 && accept.Accept {
		if err := s.recordIncomingFileItem(ctx, env.Sender, env.GroupID, offer.OriginID, fileOfferContentID(offer), offer.TransferID); err != nil {
			return err
		}
		_ = s.applyPendingItemStates(ctx, env.Sender, offer.OriginID, s.now().UnixMilli())
	}
	body, err := accept.Encode()
	if err != nil {
		return nil
	}
	if err := s.sendFileEnvelopeInGroup(ctx, env.GroupID, env.Sender, protocol.MsgFileAccept, body, "file", offer.TransferID); err != nil {
		return err
	}
	if !accept.Accept {
		reasonText := ""
		if accept.Reason != nil {
			reasonText = *accept.Reason
		}
		_, reason := fileAcceptRejectionOutcome(reasonText)
		state.record.State = localstore.TransferFailed
		state.record.Error = reason
		state.record.UpdatedAtMs = s.now().UnixMilli()
		if err := s.saveTransfer(ctx, state.record); err != nil {
			return fmt.Errorf("service: persist rejected incoming transfer: %w", err)
		}
		s.dropIncoming(keyID, state)
		return nil
	}
	// Consent may have been narrowed after the offer/accept round trip. Do
	// not download (or continue downloading) chunks for a category this
	// device no longer allows; mirror the mobile receiver's failed state.
	if allowed, permErr := s.contentReceiveAllowed(ctx, env.Sender, protocol.ContentTypeFile); permErr == nil && !allowed {
		return s.rejectIncomingAfterAccept(ctx, state, protocol.ReceiveDisabledReason(protocol.ContentTypeFile))
	}
	if accept.NeedManifest {
		return nil
	}
	// Start (or queue) the actual chunk download. Empty files and transfers
	// whose chunks are already cached finalize immediately inside activate.
	s.activateIncoming(ctx, keyID, state)
	return nil
}

// resumableIncomingTransfer reports whether this exact transfer already has a
// durable, unfinished incoming copy. The item row alone is not proof of
// receipt: it is created as soon as an offer is accepted. A retry of that same
// transfer may resume it, while a different group's copy is still a duplicate.
func (s *Service) resumableIncomingTransfer(ctx context.Context, transferID []byte) (bool, error) {
	row, err := s.store.GetTransfer(ctx, transferID)
	if errors.Is(err, localstore.ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return row.Direction == localstore.TransferIn &&
		(row.State == localstore.TransferOffer || row.State == localstore.TransferActive), nil
}

func (s *Service) rejectFileOffer(ctx context.Context, groupID, sender []byte, offer transfer.FileOffer, reason string) error {
	reject := transfer.FileAccept{
		TransferID: append([]byte(nil), offer.TransferID...), Accept: false, Reason: &reason, Concurrency: 1,
	}
	body, err := reject.Encode()
	if err != nil {
		return nil
	}
	return s.sendFileEnvelopeInGroup(ctx, groupID, sender, protocol.MsgFileAccept, body, "file", offer.TransferID)
}

func (s *Service) requestMissingChunks(ctx context.Context, transferID []byte, state *incomingFile) error {
	manifest, ok := state.receiver.Manifest()
	if !ok {
		return nil
	}
	var wants []transfer.ChunkWant
	for i, ref := range manifest.Chunks {
		have, err := s.chunks.Has(ref.ChunkID)
		if err != nil {
			return err
		}
		if have {
			continue
		}
		wants = append(wants, transfer.ChunkWant{
			ChunkID: append([]byte(nil), ref.ChunkID...), Index: uint32(i), Offset: ref.Offset,
			ChunkLen: uint32(ref.Len) + uint32(corecrypto.TagSize),
		})
	}
	requested := false
	for len(wants) > 0 {
		n := len(wants)
		if n > 256 {
			n = 256
		}
		batch := append([]transfer.ChunkWant(nil), wants[:n]...)
		fetch := transfer.ChunkFetch{TransferID: append([]byte(nil), transferID...), Want: batch}
		if err := fetch.Validate(); err != nil {
			return err
		}
		body, err := fetch.Encode()
		if err != nil {
			return err
		}
		v, err := codec.Decode(body)
		if err != nil {
			return err
		}
		msg, err := codec.AsMap(v)
		if err != nil {
			return err
		}
		var client hubClient
		if peer := directPeerReply(ctx); peer != nil {
			client = peer
		} else if state.groupID != nil && !bytes.Equal(state.groupID, s.hub.GroupID) {
			// Local-pair transfers never use the hub session for ChunkFetch.
			if clients := s.directClientsForLAN(state.sender); len(clients) > 0 {
				client = clients[0]
			}
		} else {
			s.mu.Lock()
			client = s.client
			s.mu.Unlock()
		}
		if client == nil {
			return ErrNotConnected
		}
		if err := client.SendControl(protocol.MsgChunkFetch, msg); err != nil {
			return err
		}
		requested = true
		wants = wants[n:]
	}
	if requested {
		keyID := hex.EncodeToString(transferID)
		s.filesMu.Lock()
		if s.incomingFiles[keyID] == state {
			state.lastChunkRequestAtMs = s.now().UnixMilli()
			state.chunkRequestAttempts++
		}
		s.filesMu.Unlock()
	}
	return nil
}

// incomingChunkStallRetry is the quiet period before a transfer that has
// already received at least one chunk is asked again for its missing chunks.
const incomingChunkStallRetry = 30 * time.Second

func (s *Service) incomingActiveLocked() int {
	active := 0
	for _, st := range s.incomingFiles {
		if st.started {
			active++
		}
	}
	return active
}

func (s *Service) incomingQueueContainsLocked(keyID string) bool {
	for _, key := range s.incomingQueue {
		if key == keyID {
			return true
		}
	}
	return false
}

// activateIncoming starts chunk fetching for a newly accepted file when a
// concurrency slot is free, otherwise appends it to the FIFO queue.
func (s *Service) activateIncoming(ctx context.Context, keyID string, state *incomingFile) {
	s.filesMu.Lock()
	if s.incomingFiles[keyID] != state {
		s.filesMu.Unlock()
		return
	}
	if state.started {
		s.filesMu.Unlock()
		return
	}
	if s.maxConcurrentIncoming > 0 && s.incomingActiveLocked() >= s.maxConcurrentIncoming {
		if !s.incomingQueueContainsLocked(keyID) {
			s.incomingQueue = append(s.incomingQueue, keyID)
		}
		s.filesMu.Unlock()
		return
	}
	state.started = true
	s.filesMu.Unlock()
	if err := s.requestMissingChunks(ctx, state.transferID, state); err != nil {
		s.logger.Debug("start incoming file transfer failed", "error", err)
	}
	if err := s.finalizeIfComplete(ctx, keyID, state); err != nil {
		s.logger.Warn("finalize incoming file after start failed", "error", err)
	}
}

// pumpIncomingQueue starts queued incoming transfers until the concurrency
// limit is reached again. A zero limit means unlimited.
func (s *Service) pumpIncomingQueue(ctx context.Context) {
	for {
		s.filesMu.Lock()
		if s.maxConcurrentIncoming > 0 && s.incomingActiveLocked() >= s.maxConcurrentIncoming {
			s.filesMu.Unlock()
			return
		}
		var nextKey string
		var next *incomingFile
		for len(s.incomingQueue) > 0 {
			key := s.incomingQueue[0]
			s.incomingQueue = s.incomingQueue[1:]
			st := s.incomingFiles[key]
			if st == nil || st.started {
				continue
			}
			nextKey, next = key, st
			break
		}
		if next == nil {
			s.filesMu.Unlock()
			return
		}
		next.started = true
		s.filesMu.Unlock()
		if err := s.requestMissingChunks(ctx, next.transferID, next); err != nil {
			s.logger.Debug("start queued incoming file failed", "error", err)
		}
		if err := s.finalizeIfComplete(ctx, nextKey, next); err != nil {
			s.logger.Warn("finalize queued incoming file failed", "error", err)
		}
	}
}

// incomingChunkRetryDue reports whether the periodic file sweep should ask
// again for a started transfer's missing chunks. Before any progress the base
// retry interval follows fileRetry with exponential backoff (fast recovery for
// a lazy sender); after chunks began flowing it only retries after a long quiet
// period, avoiding re-requests of chunks still in flight on a slow link.
func (s *Service) incomingChunkRetryDue(state *incomingFile, nowMs int64) bool {
	s.filesMu.Lock()
	defer s.filesMu.Unlock()
	if !state.started {
		return false
	}
	last := state.lastChunkRequestAtMs
	if state.lastChunkProgressAtMs > last {
		last = state.lastChunkProgressAtMs
	}
	if last == 0 {
		return true
	}
	attempts := state.chunkRequestAttempts
	if attempts < 1 {
		attempts = 1
	}
	delay := keyGrantRetryDelay(s.fileRetry, attempts)
	if state.lastChunkProgressAtMs > 0 && delay < incomingChunkStallRetry {
		delay = incomingChunkStallRetry
	}
	return nowMs-last >= delay.Milliseconds()
}

func (s *Service) handleFileAccept(ctx context.Context, env envelope.Envelope, accept transfer.FileAccept) error {
	keyID := hex.EncodeToString(accept.TransferID)
	s.filesMu.Lock()
	out := s.outgoingFiles[keyID]
	markAccepted := false
	var acceptedAtMs int64
	var policy string
	if out != nil {
		policy = out.record.UploadPolicy
		if accept.Accept {
			if out.have == nil {
				out.have = make(map[string]struct{}, len(accept.Have))
			}
			for _, id := range accept.Have {
				out.have[string(id)] = struct{}{}
			}
			if out.record.UploadPolicy != "" {
				if out.haveByPeer == nil {
					out.haveByPeer = make(map[string]map[string]struct{})
				}
				have := make(map[string]struct{}, len(accept.Have))
				for _, id := range accept.Have {
					have[string(id)] = struct{}{}
				}
				out.haveByPeer[string(env.Sender)] = have
			}
		}
		if accept.Accept && out.record.AcceptedAtMs == 0 {
			acceptedAtMs = s.now().UnixMilli()
			out.record.AcceptedAtMs = acceptedAtMs
			out.record.UpdatedAtMs = acceptedAtMs
			markAccepted = true
		}
	}
	s.filesMu.Unlock()
	if out == nil {
		return nil
	}
	if markAccepted {
		if _, err := s.store.MarkTransferAccepted(ctx, accept.TransferID, acceptedAtMs); err != nil {
			return fmt.Errorf("service: persist file acceptance: %w", err)
		}
		s.setOutgoingFileTarget(ctx, keyID, env.Sender, localstore.FileTargetSending, "")
		if s.onTransferChanged != nil {
			s.onTransferChanged()
		}
	}
	if !accept.Accept {
		if accept.Reason != nil && *accept.Reason == "duplicate item; group recorded" {
			// The same logical file already arrived through another group. The
			// receiving device has it; this extra copy needs no bytes, so do
			// not show the second group as a failed transfer.
			s.setOutgoingFileTarget(ctx, keyID, env.Sender, localstore.FileTargetDelivered, "")
			if !s.settleOutgoingFileTargets(ctx, keyID) && !s.hasFileTargets(ctx, keyID) {
				s.finishOutgoingTransfer(ctx, keyID, localstore.TransferDone, nil, nil, nil)
			}
			return nil
		}
		reasonText := ""
		if accept.Reason != nil {
			reasonText = *accept.Reason
		}
		targetState, reason := fileAcceptRejectionOutcome(reasonText)
		state := transferStateForFileTarget(targetState)
		s.setOutgoingFileTarget(ctx, keyID, env.Sender, targetState, reason)
		if !s.settleOutgoingFileTargets(ctx, keyID) && !s.hasFileTargets(ctx, keyID) {
			s.finishOutgoingTransfer(ctx, keyID, state, nil, nil, errors.New(reason))
		} else if s.onTransferChanged != nil {
			s.onTransferChanged()
		}
		s.logger.Debug("file offer rejected", "transfer_id", keyID, "reason", reason)
		return nil
	}
	s.setOutgoingFileTarget(ctx, keyID, env.Sender, localstore.FileTargetSending, "")
	if accept.Accept && len(accept.Have) > 0 {
		have := make(map[string]struct{}, len(accept.Have))
		for _, id := range accept.Have {
			have[string(id)] = struct{}{}
		}
		var haveBytes int64
		for _, ref := range out.prepared.Manifest.Chunks {
			if _, ok := have[string(ref.ChunkID)]; ok {
				haveBytes += int64(ref.PlainLen)
			}
		}
		if haveBytes > 0 {
			if err := s.setOutgoingFileTargetProgress(ctx, accept.TransferID, env.Sender, haveBytes); err != nil {
				return fmt.Errorf("service: persist file target progress: %w", err)
			}
		}
	}
	if accept.NeedManifest {
		manifestOffer, err := out.prepared.ManifestOffer()
		if err != nil {
			return err
		}
		body, err := manifestOffer.Encode()
		if err != nil {
			return err
		}
		return s.sendFileEnvelopeInGroup(ctx, env.GroupID, env.Sender, protocol.MsgFileOffer, body, "file", manifestOffer.TransferID)
	}
	if !s.isSharedGroupID(out.record.GroupID) {
		// A local-pair copy stays in the sender's local CAS and must never be
		// uploaded to the hub. Its receiver (the phone app) expects the
		// authenticated direct session that carried the FileAccept to stream
		// the file chunks next; it does not pull drop chunks with ChunkFetch.
		if out.prepared.Offer.Mode == transfer.ModeDrop {
			if client := directPeerReply(ctx); client != nil {
				// Do not block the direct connection's read loop while the
				// upload runs: FileDone/FileCancel must stay live on the same
				// session.
				go func() {
					if err := s.uploadOutgoing(ctx, client, keyID); err != nil && !errors.Is(err, errOutgoingGone) {
						s.logger.Debug("LAN file upload failed", "transfer_id", keyID, "error", err)
					}
				}()
			}
		}
		return nil
	}
	if policy == "lazy" {
		client := s.currentHubClient()
		if client == nil {
			return nil
		}
		// Do not block the connection's read loop while a large lazy upload
		// runs: FileDone/FileCancel and other members' traffic must stay live.
		go func() {
			if err := s.uploadOutgoing(ctx, client, keyID); err != nil && !errors.Is(err, errOutgoingGone) {
				// Keep the accepted state durable; the file retry ticker resumes
				// from the persisted prefix after transient upload failures.
				s.logger.Debug("lazy file upload failed; will retry", "transfer_id", keyID, "error", err)
			}
		}()
	}
	return nil
}

func (s *Service) handleFileDone(ctx context.Context, env envelope.Envelope, done transfer.FileDone) error {
	if bytesEqual(done.TransferID, nil) {
		return nil
	}
	keyID := hex.EncodeToString(done.TransferID)
	state := localstore.TransferDone
	var cause error
	reason := ""
	if !done.OK {
		state = localstore.TransferFailed
		reason = "receiver reported failure"
		if done.Reason != nil && *done.Reason != "" {
			reason += ": " + *done.Reason
		}
		cause = fmt.Errorf("%s", reason)
		s.logger.Warn("file transfer finished with ok=false", "transfer_id", fmt.Sprintf("%x", done.TransferID))
	}
	targetState := localstore.FileTargetDelivered
	if !done.OK {
		targetState = localstore.FileTargetFailed
	} else {
		_ = s.setOutgoingFileTargetProgress(ctx, done.TransferID, env.Sender, int64(done.Size))
	}
	s.setOutgoingFileTarget(ctx, keyID, env.Sender, targetState, reason)
	if !s.settleOutgoingFileTargets(ctx, keyID) && !s.hasFileTargets(ctx, keyID) {
		s.finishOutgoingTransfer(ctx, keyID, state, done.BlobID, nil, cause)
	} else if s.onTransferChanged != nil {
		s.onTransferChanged()
	}
	return nil
}

func (s *Service) handleFileCancel(ctx context.Context, env envelope.Envelope, cancel transfer.FileCancel) error {
	keyID := hex.EncodeToString(cancel.TransferID)
	targetState, reason := fileCancelTargetOutcome(cancel.Reason)
	// A cancel from one recipient only ends that recipient's target; the
	// sender keeps the transfer for all other recipients. Legacy rows without
	// per-recipient targets keep the old whole-transfer behavior.
	s.setOutgoingFileTarget(ctx, keyID, env.Sender, targetState, reason)
	s.cancelLANAttempt(keyID, env.Sender)
	if !s.settleOutgoingFileTargets(ctx, keyID) && !s.hasFileTargets(ctx, keyID) {
		transferState := transferStateForFileTarget(targetState)
		s.finishOutgoingTransfer(ctx, keyID, transferState, nil, nil,
			fmt.Errorf("%s", reason))
	} else if s.onTransferChanged != nil {
		s.onTransferChanged()
	}
	s.filesMu.Lock()
	var st *incomingFile
	if candidate := s.incomingFiles[keyID]; candidate != nil && bytesEqual(candidate.sender, env.Sender) {
		st = candidate
	}
	s.filesMu.Unlock()
	if st != nil {
		st.record.State = localstore.TransferCancelled
		// The mobile receiver records every peer-initiated cancel as
		// sender_cancelled, independent of the sender's local error reason.
		st.record.Error = "sender_cancelled"
		st.record.UpdatedAtMs = s.now().UnixMilli()
		if err := s.saveTransfer(ctx, st.record); err != nil {
			return fmt.Errorf("service: persist cancelled incoming transfer: %w", err)
		}
		s.dropIncoming(keyID, st)
	}
	return nil
}

func (s *Service) handleChunkFrame(ctx context.Context, payload []byte) error {
	cf, err := transfer.DecodeChunkFrame(payload)
	if err != nil {
		s.logger.Debug("ignoring malformed ChunkFrame", "error", err)
		return nil
	}
	keyID := hex.EncodeToString(cf.TransferID)
	s.filesMu.Lock()
	state := s.incomingFiles[keyID]
	s.filesMu.Unlock()
	if state == nil {
		return nil
	}
	// Permission is not a one-time check at FileOffer: the receiver may have
	// narrowed it after accepting. Stop the next chunk boundary and answer
	// with the same structured rejection the sender understands as terminal.
	if state.sync == nil {
		allowed, err := s.contentReceiveAllowed(ctx, state.sender, protocol.ContentTypeFile)
		if err != nil {
			return err
		}
		if !allowed {
			return s.rejectIncomingAfterAccept(ctx, state,
				protocol.ReceiveDisabledReason(protocol.ContentTypeFile))
		}
	}
	newChunk := true
	if missingBefore, missingErr := state.receiver.MissingChunkIDs(); missingErr == nil {
		newChunk = false
		chunkID := ids.ChunkID(cf.Chunk)
		for _, id := range missingBefore {
			if bytes.Equal(id, chunkID) {
				newChunk = true
				break
			}
		}
	}
	if err := state.receiver.HandleChunk(cf); err != nil {
		s.logger.Warn("received chunk failed validation", "error", err)
		return s.cancelIncoming(ctx, state, state.sender, cf.TransferID, transfer.CancelReasonFor(err))
	}
	nowMs := s.now().UnixMilli()
	if newChunk {
		if err := s.store.AddChunkRefs(ctx, []localstore.ChunkRef{{
			TransferID: append([]byte(nil), state.transferID...), ChunkID: ids.ChunkID(cf.Chunk),
			SizeBytes: int64(cf.ChunkLen), CreatedAtMs: nowMs, LastProgressAtMs: nowMs,
		}}); err != nil {
			return fmt.Errorf("service: persist incoming chunk ref: %w", err)
		}
		s.filesMu.Lock()
		if s.incomingFiles[keyID] == state {
			state.lastChunkProgressAtMs = nowMs
			state.chunkRequestAttempts = 0
		}
		s.filesMu.Unlock()
	}
	return s.finalizeIfComplete(ctx, keyID, state)
}

func (s *Service) finalizeIfComplete(ctx context.Context, keyID string, state *incomingFile) error {
	missing, err := state.receiver.MissingChunkIDs()
	if err != nil {
		// The manifest may still be requested via the follow-up FileOffer.
		return nil
	}
	if len(missing) > 0 {
		return s.updateIncomingProgress(ctx, state, missing)
	}
	if state.sync != nil {
		return s.finalizeFolderIncoming(ctx, keyID, state)
	}
	path, done, err := state.receiver.Finalize(s.currentDownloadDir())
	if err != nil {
		s.logger.Warn("file finalize failed", "error", err)
		return s.cancelIncoming(ctx, state, state.sender, state.transferID, transfer.CancelReasonFor(err))
	}
	s.logger.Info("file drop stored", "path", path, "bytes", done.Size)
	state.record.State = localstore.TransferDone
	state.record.LocalPath = path
	state.record.BlobID = append([]byte(nil), done.BlobID...)
	state.record.BytesDone = int64(done.Size)
	state.record.Error = ""
	state.record.UpdatedAtMs = s.now().UnixMilli()
	if err := s.saveTransfer(ctx, state.record); err != nil {
		return fmt.Errorf("service: persist completed incoming transfer: %w", err)
	}
	if s.keyStore != nil {
		_, _ = s.keyStore.DeleteFileKey(ctx, keystore.FileKeyScopeTransfer, state.record.TransferID)
	}
	body, err := done.Encode()
	if err != nil {
		return nil
	}
	if err := s.sendFileEnvelopeInGroup(ctx, state.groupID, state.sender, protocol.MsgFileDone, body, "file", done.TransferID); err != nil {
		return err
	}
	s.dropIncoming(keyID, state)
	s.notifyFileLists(ctx)
	s.notifyBlobClips(ctx)
	return nil
}

// updateIncomingProgress persists how many plaintext bytes have already been
// received (and passed chunk validation) while a transfer is still active. It
// is called after every accepted chunk and after reconnect recovery, so the
// file history UI can show real progress instead of an indeterminate bar.
func (s *Service) updateIncomingProgress(ctx context.Context, state *incomingFile, missing [][]byte) error {
	manifest, ok := state.receiver.Manifest()
	if !ok {
		return nil
	}
	missingSet := make(map[string]struct{}, len(missing))
	for _, id := range missing {
		missingSet[string(id)] = struct{}{}
	}
	var done int64
	for _, ref := range manifest.Chunks {
		if _, stillMissing := missingSet[string(ref.ChunkID)]; !stillMissing {
			done += int64(ref.PlainLen)
		}
	}
	if done == state.record.BytesDone {
		return nil
	}
	state.record.BytesDone = done
	state.record.UpdatedAtMs = s.now().UnixMilli()
	if err := s.saveTransfer(ctx, state.record); err != nil {
		return fmt.Errorf("service: persist incoming transfer progress: %w", err)
	}
	_ = s.store.TouchChunkRefsForTransfer(ctx, state.record.TransferID, state.record.UpdatedAtMs)
	return nil
}

// CancelTransfer stops an in-flight outgoing transfer with CancelCancelled,
// or declines an in-flight incoming transfer with CancelRejected. The local
// terminal state is persisted first; a FileCancel envelope is then queued (and
// sent immediately when connected) so the peer stops as well. Completed,
// failed, rejected and cancelled transfers return ErrTransferNotActive.
func (s *Service) CancelTransfer(ctx context.Context, transferID []byte) error {
	if len(transferID) != ids.TransferIDSize {
		return fmt.Errorf("%w: transfer_id is %d bytes", ErrInvalidConfig, len(transferID))
	}
	keyID := hex.EncodeToString(transferID)
	s.filesMu.Lock()
	out := s.outgoingFiles[keyID]
	in := s.incomingFiles[keyID]
	lan := s.lanTransfers[keyID]
	if out != nil {
		delete(s.outgoingFiles, keyID)
	}
	if lan != nil {
		lan.cancelled.Store(true)
	}
	var lanClient lanFileClient
	if lan != nil {
		lanClient = lan.client
	}
	s.filesMu.Unlock()

	if out != nil {
		out.record.State = localstore.TransferCancelled
		out.record.Error = transfer.CancelCancelled.String()
		out.record.UpdatedAtMs = s.now().UnixMilli()
		if err := s.saveTransfer(ctx, out.record); err != nil {
			return fmt.Errorf("service: persist cancelled outgoing transfer: %w", err)
		}
		_ = s.store.SetAllFileTargetsState(ctx, transferID,
			localstore.FileTargetCancelled, transfer.CancelCancelled.String(), out.record.UpdatedAtMs)
		var lanCancels []*lanAttemptHandle
		s.filesMu.Lock()
		for _, handle := range out.lanCancels {
			lanCancels = append(lanCancels, handle)
		}
		s.filesMu.Unlock()
		for _, handle := range lanCancels {
			handle.cancel()
		}
		body, err := transfer.FileCancel{
			TransferID: append([]byte(nil), transferID...), Reason: transfer.CancelCancelled,
		}.Encode()
		if err != nil {
			return err
		}
		// Broadcast: an outgoing offer is normally a drop to every other
		// member, and a recipient that already finished simply ignores it.
		if err := s.sendFileEnvelopeInGroup(ctx, out.record.GroupID, nil, protocol.MsgFileCancel, body, "file", transferID); err != nil {
			return err
		}
		return nil
	}
	if in != nil {
		return s.cancelIncoming(ctx, in, in.sender, transferID, transfer.CancelRejected)
	}
	if lan != nil {
		if lanClient != nil {
			_ = lanClient.Close()
		}
		return nil
	}
	return ErrTransferNotActive
}

func (s *Service) cancelIncoming(ctx context.Context, state *incomingFile, sender []byte, transferID []byte, reason transfer.CancelReason) error {
	c := transfer.FileCancel{TransferID: append([]byte(nil), transferID...), Reason: reason}
	body, err := c.Encode()
	if err != nil {
		return nil
	}
	keyID := hex.EncodeToString(transferID)
	switch reason {
	case transfer.CancelRejected:
		state.record.State = localstore.TransferRejected
		state.record.Error = "recipient_declined"
	case transfer.CancelCancelled:
		state.record.State = localstore.TransferCancelled
		state.record.Error = "sender_cancelled"
	default:
		// Checksum/storage/timeout and unknown receiver errors must show as
		// failures, not as a cancellation, matching the mobile receiver.
		state.record.State = localstore.TransferFailed
		state.record.Error = reason.String()
	}
	state.record.UpdatedAtMs = s.now().UnixMilli()
	if err := s.saveTransfer(ctx, state.record); err != nil {
		return fmt.Errorf("service: persist cancelled incoming transfer: %w", err)
	}
	if s.keyStore != nil && state.record.State != localstore.TransferFailed {
		_, _ = s.keyStore.DeleteFileKey(ctx, keystore.FileKeyScopeTransfer, state.record.TransferID)
	}
	s.dropIncoming(keyID, state)
	if err := s.sendFileEnvelopeInGroup(ctx, state.groupID, sender, protocol.MsgFileCancel, body, "file", transferID); err != nil {
		return err
	}
	return nil
}

// rejectIncomingAfterAccept terminates an already-accepted transfer when a
// content permission is withdrawn mid-flight. A FileAccept with accept=false
// carries the stable structured reason, so the sender's outgoing transfer
// enters the terminal rejected state instead of looking like a network error.
func (s *Service) rejectIncomingAfterAccept(ctx context.Context, state *incomingFile, reason string) error {
	keyID := hex.EncodeToString(state.transferID)
	state.record.State = localstore.TransferFailed
	state.record.Error = reason
	state.record.UpdatedAtMs = s.now().UnixMilli()
	if err := s.saveTransfer(ctx, state.record); err != nil {
		return fmt.Errorf("service: persist rejected incoming transfer: %w", err)
	}
	s.dropIncoming(keyID, state)
	reject := transfer.FileAccept{
		TransferID: append([]byte(nil), state.transferID...), Accept: false,
		Reason: &reason, Concurrency: 1,
	}
	body, err := reject.Encode()
	if err != nil {
		return nil
	}
	return s.sendFileEnvelopeInGroup(ctx, state.groupID, state.sender, protocol.MsgFileAccept, body, "file", state.transferID)
}

func (s *Service) dropIncoming(keyID string, state *incomingFile) {
	removed := false
	s.filesMu.Lock()
	if s.incomingFiles[keyID] == state {
		delete(s.incomingFiles, keyID)
		removed = true
		if len(s.incomingQueue) > 0 {
			kept := s.incomingQueue[:0]
			for _, key := range s.incomingQueue {
				if key != keyID {
					kept = append(kept, key)
				}
			}
			s.incomingQueue = kept
		}
	}
	hasQueued := len(s.incomingQueue) > 0
	s.filesMu.Unlock()
	if removed && hasQueued {
		// A download slot may have freed (or a queued transfer was cancelled).
		// Pump asynchronously to avoid recursion when finalize is itself called
		// from pumpIncomingQueue. With no queued waiters there is nothing to do.
		go s.pumpIncomingQueue(context.Background())
	}
}

func (s *Service) dropOutgoing(keyID string) {
	s.filesMu.Lock()
	delete(s.outgoingFiles, keyID)
	s.filesMu.Unlock()
}

// resumeTransfers restores durable active transfers after start/reconnect.
// Outgoing rows rebuild their sender seed from the retained CAS chunks and
// Incoming rows rebuild a Receiver (which recomputes Have from the CAS), then
// ask the hub only for chunks that are still missing. This runs after every
// authenticated connection so a dropped WSS connection is resumable too.
func (s *Service) resumeTransfers(ctx context.Context) error {
	rows, err := s.store.ListTransfers(ctx, true, 1000)
	if err != nil {
		return err
	}
	for _, row := range rows {
		keyID := hex.EncodeToString(row.TransferID)
		switch row.Direction {
		case localstore.TransferOut:
			s.filesMu.Lock()
			_, exists := s.outgoingFiles[keyID]
			s.filesMu.Unlock()
			if exists {
				continue
			}
			offer, err := s.decodeStoredOffer(ctx, row.TransferID, row.Offer)
			if err != nil {
				s.failStoredTransfer(ctx, row, fmt.Errorf("decode stored offer: %w", err))
				continue
			}
			prepared, err := transfer.RestorePreparedDrop(offer, row.Manifest, row.BlobID, s.chunks)
			if err != nil {
				s.failStoredTransfer(ctx, row, fmt.Errorf("restore sender seed: %w", err))
				continue
			}
			s.filesMu.Lock()
			s.outgoingFiles[keyID] = &outgoingFile{prepared: prepared, record: row}
			s.filesMu.Unlock()
		case localstore.TransferIn:
			s.filesMu.Lock()
			_, exists := s.incomingFiles[keyID]
			s.filesMu.Unlock()
			if exists {
				continue
			}
			offer, err := s.decodeStoredOffer(ctx, row.TransferID, row.Offer)
			if err != nil {
				s.failStoredTransfer(ctx, row, fmt.Errorf("decode stored offer: %w", err))
				continue
			}
			manifestBytes := row.Manifest
			if len(manifestBytes) == 0 {
				manifestBytes = offer.Manifest
			}
			if len(manifestBytes) == 0 {
				// A large first offer may be waiting for its manifest follow-up.
				continue
			}
			m, err := manifest.Decode(manifestBytes)
			if err != nil {
				s.failStoredTransfer(ctx, row, fmt.Errorf("decode stored manifest: %w", err))
				continue
			}
			rowGroup := row.GroupID
			if len(rowGroup) != 16 || isZeroGroupID(rowGroup) {
				rowGroup = s.hub.GroupID
			}
			key, err := s.keys.GroupKey(rowGroup, m.Epoch)
			if err != nil {
				// A late KeyGrant can arrive later; keep the row for the next
				// connection instead of destroying a valid pending transfer.
				s.logger.Debug("incoming transfer key not available yet", "epoch", m.Epoch, "error", err)
				continue
			}
			epoch := m.Epoch
			receiver, err := transfer.NewReceiver(transfer.ReceiverOptions{
				GroupKey: key, Store: s.chunks, ExpectedEpoch: &epoch, Concurrency: 4,
			})
			corecrypto.Wipe(key)
			if err != nil {
				s.failStoredTransfer(ctx, row, err)
				continue
			}
			accept, err := receiver.HandleOffer(offer)
			if err != nil || !accept.Accept {
				if err == nil {
					err = fmt.Errorf("stored offer is no longer accepted")
				}
				s.failStoredTransfer(ctx, row, err)
				continue
			}
			state := &incomingFile{
				receiver: receiver, sender: append([]byte(nil), row.Sender...),
				transferID: append([]byte(nil), row.TransferID...), groupID: append([]byte(nil), rowGroup...),
				record: row,
			}
			if offer.Mode != transfer.ModeDrop {
				syncState, reason, derr := s.decideFolderOffer(ctx, row.Sender, offer)
				if derr != nil || reason != "" {
					if derr == nil {
						derr = fmt.Errorf("folder offer can no longer be applied: %s", reason)
					}
					s.failStoredTransfer(ctx, row, derr)
					continue
				}
				state.sync = syncState
			}
			s.filesMu.Lock()
			s.incomingFiles[keyID] = state
			s.filesMu.Unlock()
		}
	}

	// Requeue every in-memory incoming receiver through the concurrency limit.
	// Previously active transfers are reset and pumped again (they only ask for
	// blocks that are still missing); the rest wait in FIFO order. This covers
	// both restored rows and transfers that survived a temporary disconnect.
	s.filesMu.Lock()
	keys := make([]string, 0, len(s.incomingFiles))
	for keyID, state := range s.incomingFiles {
		state.started = false
		keys = append(keys, keyID)
	}
	sort.Slice(keys, func(i, j int) bool {
		a, b := s.incomingFiles[keys[i]], s.incomingFiles[keys[j]]
		if a.record.CreatedAtMs != b.record.CreatedAtMs {
			return a.record.CreatedAtMs < b.record.CreatedAtMs
		}
		return keys[i] < keys[j]
	})
	s.incomingQueue = append([]string(nil), keys...)
	s.filesMu.Unlock()
	s.pumpIncomingQueue(ctx)
	s.retryPersistedFileTargets(ctx)
	return nil
}

func (s *Service) failStoredTransfer(ctx context.Context, row localstore.Transfer, cause error) {
	row.State = localstore.TransferFailed
	row.Error = cause.Error()
	row.UpdatedAtMs = s.now().UnixMilli()
	if err := s.saveTransfer(ctx, row); err != nil {
		s.logger.Warn("persist failed transfer state failed", "error", err)
	}
	s.logger.Warn("discard resumable transfer", "transfer_id", fmt.Sprintf("%x", row.TransferID), "error", cause)
}

// finishOutgoingTransfer updates the durable sender row and drops the
// in-memory seed. It is used for completion, rejection and send failures.
func (s *Service) finishOutgoingTransfer(ctx context.Context, keyID string, state localstore.TransferState, blobID []byte, localPath *string, cause error) {
	s.filesMu.Lock()
	out := s.outgoingFiles[keyID]
	if out != nil {
		delete(s.outgoingFiles, keyID)
	}
	s.filesMu.Unlock()
	if out == nil {
		// A terminal reply (FileDone/FileCancel/reject) may arrive before
		// resumeTransfers has rebuilt the in-memory sender seed after a
		// restart. The durable row must still settle instead of being lost.
		rawID, decodeErr := hex.DecodeString(keyID)
		if decodeErr != nil {
			return
		}
		row, getErr := s.store.GetTransfer(ctx, rawID)
		if getErr != nil {
			return
		}
		out = &outgoingFile{record: row}
	}
	out.record.State = state
	out.record.UpdatedAtMs = s.now().UnixMilli()
	if state == localstore.TransferDone {
		out.record.BytesDone = int64(out.record.Size)
	}
	if len(blobID) > 0 {
		out.record.BlobID = append([]byte(nil), blobID...)
	}
	if localPath != nil {
		out.record.LocalPath = *localPath
	}
	if cause != nil {
		out.record.Error = cause.Error()
	}
	if err := s.saveTransfer(ctx, out.record); err != nil {
		s.logger.Warn("persist outgoing transfer state failed", "error", err)
	}
	// A whole-transfer terminal state must not leave recipient rows looking
	// active. Per-recipient settlement reaches here only after every target is
	// already terminal, so the conditional update is a no-op in that case.
	if rawID, decodeErr := hex.DecodeString(keyID); decodeErr == nil && len(rawID) == 16 {
		reason := ""
		if cause != nil {
			reason = cause.Error()
		}
		_ = s.store.SetAllFileTargetsState(ctx, rawID,
			fileTargetStateForTransfer(state), reason, s.now().UnixMilli())
		// A delivered/rejected/cancelled transfer can no longer be manually
		// resumed, so release its protected file key. Failed transfers retain
		// the key until their retry/spool retention window ends.
		if s.keyStore != nil && state != localstore.TransferFailed && state != localstore.TransferActive {
			if _, err := s.keyStore.DeleteFileKey(ctx, keystore.FileKeyScopeTransfer, rawID); err != nil {
				s.logger.Debug("delete terminal file key failed", "transfer_id", keyID, "error", err)
			}
		}
	}
}
