package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"testing"

	"github.com/liaozzzzzz/necto/core/ids"
)

func bridgeRequest(t *testing.T, method string, payload any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	result, err := mobileTransfers.requestJSON(method, raw)
	if err != nil {
		t.Fatalf("%s: %v", method, err)
	}
	var out map[string]any
	if err := json.Unmarshal(result, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestMobileTransferBridgePersistsLeaderAndSpoolRefs(t *testing.T) {
	base := t.TempDir()
	t.Cleanup(func() { mobileTransfers.close() })
	bridgeRequest(t, "open", map[string]any{"baseDir": base})

	transferID := bytes.Repeat([]byte{0x11}, 16)
	peerID := bytes.Repeat([]byte{0x22}, 16)
	now := int64(1_800_000_000_000)
	tr := transferWire{
		TransferID: transferID, Direction: "out", State: "active", Name: "a.bin",
		Size: 1024, Offer: []byte{0xa0}, Manifest: []byte{0xa1},
		CreatedAtMs: now, UpdatedAtMs: now, OriginID: bytes.Repeat([]byte{3}, 16),
		OriginDevice: bytes.Repeat([]byte{4}, 16), GroupID: bytes.Repeat([]byte{5}, 16),
	}
	bridgeRequest(t, "saveTransfer", map[string]any{"transfer": tr})
	bridgeRequest(t, "addTargets", map[string]any{
		"transferId": transferID, "peers": [][]byte{peerID}, "nowMs": now,
	})
	targets := bridgeRequest(t, "listTargets", map[string]any{"transferId": transferID})["targets"].([]any)
	if len(targets) != 1 {
		t.Fatalf("targets = %v", targets)
	}
	target := targets[0].(map[string]any)
	if target["state"] != "pending" || target["retryBudget"].(float64) != 5 {
		t.Fatalf("new target = %#v", target)
	}

	bridgeRequest(t, "setTargetRoute", map[string]any{
		"transferId": transferID, "peerId": peerID, "route": "lan", "routeEpoch": 1,
		"lastError": "", "nowMs": now + 10,
	})
	// A stale route epoch is rejected while a newer attempt is accepted.
	stale := bridgeRequest(t, "setTargetRoute", map[string]any{
		"transferId": transferID, "peerId": peerID, "route": "hub", "routeEpoch": 1,
		"nowMs": now + 20,
	})["changed"]
	if stale != false {
		t.Fatal("stale target route accepted")
	}

	chunkID := ids.ChunkID([]byte("ciphertext"))
	bridgeRequest(t, "addChunkRefs", map[string]any{
		"refs": []map[string]any{{
			"transferId": transferID, "chunkId": chunkID, "sizeBytes": 10,
			"createdAtMs": now, "lastProgressAtMs": now,
		}},
	})
	protected := bridgeRequest(t, "protectedChunkIds", map[string]any{})["chunkIds"].([]any)
	if len(protected) != 1 {
		t.Fatalf("protected ids = %v", protected)
	}

	stats := bridgeRequest(t, "spoolStats", map[string]any{
		"nowMs": now + 1000, "maxBytes": 512 << 20, "ttlHours": 24,
	})
	if stats["used_bytes"].(float64) != 0 {
		// The metadata exists in the ledger but no ciphertext was written in
		// this test, so actual occupancy remains zero.
		t.Fatalf("spool stats = %#v", stats)
	}
	if err := mobileTransfers.chunks.Put(chunkID, []byte("ciphertext")); err != nil {
		t.Fatal(err)
	}
	stats = bridgeRequest(t, "spoolStats", map[string]any{
		"nowMs": now + 1000, "maxBytes": 512 << 20, "ttlHours": 24,
	})
	if stats["used_bytes"].(float64) != 10 {
		t.Fatalf("spool usage = %#v", stats)
	}

	// Marking the transfer terminal releases protection but leaves the
	// residual inside TTL for best-effort cross-group reuse.
	tr.State = "done"
	tr.UpdatedAtMs = now + 2000
	tr.BytesDone = 1024
	bridgeRequest(t, "saveTransfer", map[string]any{"transfer": tr})
	protected = bridgeRequest(t, "protectedChunkIds", map[string]any{})["chunkIds"].([]any)
	if len(protected) != 0 {
		t.Fatalf("terminal transfer still protects chunks: %v", protected)
	}
	bridgeRequest(t, "spoolSweep", map[string]any{
		"nowMs": now + 1000, "maxBytes": 512 << 20, "ttlHours": 24,
	})
	if exists, _ := mobileTransfers.chunks.Has(chunkID); !exists {
		t.Fatal("terminal residual inside TTL was swept")
	}
	// After the sliding TTL the reference-aware sweep removes it.
	bridgeRequest(t, "spoolSweep", map[string]any{
		"nowMs": now + 25*3600*1000, "maxBytes": 512 << 20, "ttlHours": 24,
	})
	if exists, _ := mobileTransfers.chunks.Has(chunkID); exists {
		t.Fatal("expired terminal chunk survived sweep")
	}
}

func TestMobileTransferBridgeCloseAndReopen(t *testing.T) {
	t.Cleanup(func() { mobileTransfers.close() })
	base := t.TempDir()
	bridgeRequest(t, "open", map[string]any{"baseDir": base})
	if _, err := mobileTransfers.requestJSON("close", []byte("{}")); err != nil {
		t.Fatal(err)
	}
	if _, err := mobileTransfers.requestJSON("listTransfers", []byte(`{}`)); err == nil {
		t.Fatal("closed transfer bridge still served a query")
	}
	bridgeRequest(t, "open", map[string]any{"baseDir": base})
	tr := transferWire{
		TransferID: bytes.Repeat([]byte{0x31}, 16), Direction: "in", State: "active",
		Name: "b.bin", Size: 1, Offer: []byte{0xa0}, CreatedAtMs: 1, UpdatedAtMs: 1,
	}
	bridgeRequest(t, "saveTransfer", map[string]any{"transfer": tr})
	out := bridgeRequest(t, "listTransfers", map[string]any{"activeOnly": true, "limit": 10})
	if len(out["transfers"].([]any)) != 1 {
		t.Fatalf("reopened ledger = %#v", out)
	}
}

func TestMobileTransferBridgeSpoolPutGet(t *testing.T) {
	t.Cleanup(func() { mobileTransfers.close() })
	bridgeRequest(t, "open", map[string]any{"baseDir": t.TempDir()})
	ciphertext := []byte("encrypted-chunk")
	chunkID := ids.ChunkID(ciphertext)
	bridgeRequest(t, "spoolPut", map[string]any{"chunkId": chunkID, "ciphertext": ciphertext})
	got := bridgeRequest(t, "spoolGet", map[string]any{"chunkId": chunkID})
	if got["found"] != true {
		t.Fatalf("spoolGet found = %#v", got)
	}
	decoded, err := base64.StdEncoding.DecodeString(got["ciphertext"].(string))
	if err != nil || !bytes.Equal(decoded, ciphertext) {
		t.Fatalf("spoolGet ciphertext = %x, %v", decoded, err)
	}
	missing := bridgeRequest(t, "spoolGet", map[string]any{
		"chunkId": bytes.Repeat([]byte{0xee}, 32),
	})
	if missing["found"] != false {
		t.Fatalf("missing spoolGet = %#v", missing)
	}
}
