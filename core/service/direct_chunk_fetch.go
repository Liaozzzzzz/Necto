package service

import (
	"context"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/frame"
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
