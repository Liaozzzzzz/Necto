package service

import (
	"bytes"
	"context"
	"crypto/rand"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/pairing"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
)

func TestJoinLANPairsWithoutHubThenAdmitsOnReconnect(t *testing.T) {
	h := newTestHub(t)
	ctx := context.Background()
	trustedID := newIdentity(t)
	addHubMember(t, h, trustedID, "Phone")
	groupKey := bytes.Repeat([]byte{0x6b}, 32)
	trusted := newDevice(t, h, trustedID, nil, groupKey, func(o *Options) {
		o.DeviceName = "Phone"
		o.Platform = 3
	})

	// The inviter service is deliberately NOT running yet. Only its local
	// state and LAN listener exist, mirroring a phone whose NAS is unreachable.
	view, err := trusted.svc.CreateInvitation(ctx, InvitationOptions{TTL: 2 * time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	uri, err := pairing.ParseURI(view.URI)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(uri.HubDeviceID, h.rt.DeviceID()) ||
		!bytes.Equal(uri.HubEd25519Public, h.rt.Identity().Ed25519Public) ||
		uri.HubURL != h.wsURL || uri.HubQUICURL != "quic://"+h.quicAddr {
		t.Fatalf("invitation is missing hub coordinates: %+v", uri)
	}

	server, addr, err := quictransport.ListenPeer(quictransport.PeerServerConfig{
		ListenAddr: "127.0.0.1:0", Identity: trustedID,
		Capabilities: trusted.svc.Capabilities(), GroupID: h.rt.GroupID(), KeyEpoch: h.rt.Epoch(),
		AllowPairing: true, PeerLookup: trusted.svc.relayPeerLookup(),
		HandshakeTimeout: time.Second,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	acceptCtx, cancelAccept := context.WithCancel(ctx)
	defer cancelAccept()
	go func() {
		for {
			client, err := server.Accept(acceptCtx)
			if err != nil {
				return
			}
			if client.Result().NeedsPairing {
				go trusted.svc.ServeLANPairing(acceptCtx, client)
			} else {
				go trusted.svc.ServeLANPeer(acceptCtx, client)
			}
		}
	}()

	croot := t.TempDir()
	cks, err := keystore.Open(ctx, filepath.Join(croot, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(croot, "master.key")})
	if err != nil {
		t.Fatal(err)
	}
	defer cks.Close()
	cID, created, err := cks.LoadOrCreateIdentity(ctx, rand.Reader)
	if err != nil || !created {
		t.Fatalf("candidate identity: created=%v err=%v", created, err)
	}
	cls, err := localstore.Open(ctx, filepath.Join(croot, "necto.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer cls.Close()

	var candidateSAS, trustedSAS, inviterName string
	sasMatched := false
	res, err := JoinLAN(ctx, JoinLANOptions{
		Store: cls, KeyStore: cks, Identity: cID, URI: view.URI, Endpoint: addr,
		DeviceName: "New PC", Platform: 0,
		ConfirmSASWithInviter: func(s, name string) (bool, error) {
			candidateSAS = s
			inviterName = name
			if code, ok := trusted.svc.PendingPairingSAS(cID.DeviceID); ok {
				trustedSAS = code
				sasMatched = code == s
			}
			return true, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(candidateSAS) != 6 || candidateSAS != trustedSAS || !sasMatched {
		t.Fatalf("SAS mismatch: candidate=%q trusted=%q matched=%v", candidateSAS, trustedSAS, sasMatched)
	}
	if inviterName != "Phone" {
		t.Fatalf("inviter name = %q, want Phone", inviterName)
	}
	if res.SAS != candidateSAS || res.KeyEpoch != h.rt.Epoch() {
		t.Fatalf("JoinLAN result = %+v", res)
	}
	if !bytes.Equal(res.Binding.DeviceID, h.rt.DeviceID()) ||
		!bytes.Equal(res.Binding.IDPub, h.rt.Identity().Ed25519Public) ||
		res.Binding.URL != h.wsURL || res.Binding.QUICURL != "quic://"+h.quicAddr {
		t.Fatalf("LAN join binding = %+v", res.Binding)
	}
	if peer, err := cls.GetPeer(ctx, trustedID.DeviceID); err != nil || peer.State != localstore.PeerActive ||
		!bytes.Equal(peer.XPub, trustedID.X25519Public) ||
		peer.Name != "Phone" || peer.Platform != 3 {
		t.Fatalf("candidate inviter peer = %+v, %v", peer, err)
	}
	entries, err := cks.LoadGroupKeys(ctx, h.rt.GroupID())
	if err != nil || len(entries) != 1 || !bytes.Equal(entries[0].Key, groupKey) {
		t.Fatalf("candidate keys after LAN pairing = %d, %v", len(entries), err)
	}
	// The inviter stored the candidate as a peer and queued its MemberAdmit.
	if peer, err := trusted.ls.GetPeer(ctx, cID.DeviceID); err != nil || peer.State != localstore.PeerActive ||
		peer.Name != "New PC" || peer.Platform != 0 {
		t.Fatalf("inviter peer = %+v, %v", peer, err)
	}
	pending, err := trusted.ls.ListPendingAdmits(ctx)
	if err != nil || len(pending) != 1 || !bytes.Equal(pending[0].DeviceID, cID.DeviceID) ||
		pending[0].Name != "New PC" || pending[0].Platform != 0 {
		t.Fatalf("pending admits = %+v, %v", pending, err)
	}
	if m, err := h.st.GetMember(ctx, cID.DeviceID); err == nil && m.Active() {
		t.Fatal("candidate was admitted before the inviter connected to the hub")
	}

	// NAS comes back: starting the inviter flushes the queued MemberAdmit.
	stop := startService(t, trusted.svc)
	defer stop()
	waitFor(t, func() bool {
		m, err := h.st.GetMember(ctx, cID.DeviceID)
		return err == nil && m.Active() && bytes.Equal(m.IDPub, cID.Ed25519Public)
	}, "hub to admit the LAN-paired candidate after reconnect")
	waitFor(t, func() bool {
		left, err := trusted.ls.ListPendingAdmits(ctx)
		return err == nil && len(left) == 0
	}, "pending admit queue to drain")

	// The candidate can now start its normal service: the stored binding points
	// at the NAS and its new peer is usable for direct sessions.
}
