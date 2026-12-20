package service

import "context"

type directPeerReplyKey struct{}

// withDirectPeerReply marks the handler context of an authenticated inbound
// peer session. File replies (FileAccept, FileDone, ChunkFetch, FileCancel)
// then go back over that session instead of the NAS outbox. Without this an
// offline LAN peer would wait forever for an acknowledgement the hub cannot
// deliver.
func withDirectPeerReply(ctx context.Context, client hubClient) context.Context {
	return context.WithValue(ctx, directPeerReplyKey{}, client)
}

func directPeerReply(ctx context.Context) hubClient {
	client, _ := ctx.Value(directPeerReplyKey{}).(hubClient)
	return client
}
