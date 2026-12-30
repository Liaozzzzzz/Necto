package service

import (
	"context"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/transfer"
)

// serveDirectChunkFetch answers a ChunkFetch received over an authenticated
// direct session from this device's local chunk CAS. A hub-backed session
// never reaches this path (the hub serves its own CAS); it is what makes
// >256 KiB clipboard blobs possible in a server-less LAN group.
func (s *Service) serveDirectChunkFetch(ctx context.Context, client hubClient, c frame.Control) error {
	if s.chunks == nil || directPeerReply(ctx) == nil {
		return nil
	}
	body, err := codec.Encode(c.Msg)
	if err != nil {
		return err
	}
	fetch, err := transfer.DecodeChunkFetch(body)
	if err != nil {
		return err
	}
	// A control-frame fetch has no envelope-level group id. Authorize it from
	// the group that owns the requested transfer instead of serving the local
	// CAS to every authenticated direct peer.
	res := client.Result()
	if res == nil {
		return nil
	}
	rec, err := s.store.GetTransfer(ctx, fetch.TransferID)
	if err != nil || len(rec.GroupID) != 16 {
		return nil
	}
	gc, ok := s.groupContext(rec.GroupID)
	if !ok {
		return nil
	}
	if _, ok := gc.member(res.PeerDeviceID); !ok {
		return nil
	}
	// A local-pair chunk fetch must come from a real LAN direct session.
	// Membership alone is not enough: the same device may also reach this
	// service through a server relay or hub session, which local-group traffic
	// must never use (§6.3).
	if gc.Kind == localstore.GroupLocalPair && (s.isRelayClient(client) || s.isHubClient(client)) {
		return nil
	}
	for _, want := range fetch.Want {
		chunk, err := s.chunks.Get(want.ChunkID)
		if err != nil || uint32(len(chunk)) != want.ChunkLen {
			continue
		}
		cf := transfer.ChunkFrame{
			TransferID: append([]byte(nil), fetch.TransferID...), Index: want.Index,
			Offset: want.Offset, ChunkLen: want.ChunkLen, Chunk: chunk,
		}
		plain, err := cf.Encode()
		if err != nil {
			return err
		}
		if err := client.SendChunkFrame(plain); err != nil {
			return err
		}
	}
	return nil
}
