package service

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/liaozzzzzz/necto/core/discovery"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/pairing"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
)

// JoinLANOptions configures joining a device group through an inviter on the
// same LAN, without contacting the NAS. The invitation URI must have been
// created by a paired device and carry its hub coordinates (new invitations
// include them). The NAS may be offline for the whole process; the saved hub
// binding is used once it becomes reachable again.
type JoinLANOptions struct {
	Store    *localstore.Store
	KeyStore *keystore.Store
	Identity *identity.Identity
	URI      string
	// DeviceName/Platform are advertised in PairHello so the inviter can show
	// this new device by name immediately (before any hub DevList).
	DeviceName string
	Platform   uint8
	// Endpoint optionally pins the inviter QUIC address (host:port or
	// quic://host:port). When empty the inviter device id from the QR is
	// resolved over mDNS.
	Endpoint         string
	DiscoveryTimeout time.Duration
	Rand             io.Reader
	Now              func() time.Time
	Timeout          time.Duration
	// ConfirmSAS is called after PairAccept and before PairConfirm. Returning
	// false aborts and tells the inviter the attempt was cancelled.
	ConfirmSAS func(sas string) (bool, error)
	// ConfirmSASWithInviter is ConfirmSAS with the inviter's display name from
	// PairAccept. It takes precedence over ConfirmSAS when non-nil.
	ConfirmSASWithInviter func(sas, inviterName string) (bool, error)
}

// JoinLAN pairs this (new) device with an already-trusted inviter reachable on
// the local network. Pairing messages are sealed by the direct QUIC session
// and require the same one-time invitation and six-digit SAS as the NAS relay
// path. After success the inviter is persisted as a peer and the NAS binding
// is saved for the moment the NAS returns.
func JoinLAN(ctx context.Context, opts JoinLANOptions) (JoinResult, error) {
	var out JoinResult
	if opts.Store == nil || opts.KeyStore == nil || opts.Identity == nil || opts.URI == "" {
		return out, fmt.Errorf("%w: JoinLAN requires store, keystore, identity and URI", ErrInvalidConfig)
	}
	uri, err := pairing.ParseURI(opts.URI)
	if err != nil {
		return out, err
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	if uri.Expired(now()) {
		return out, pairing.ErrInvitationExpired
	}
	localPair := len(uri.HubDeviceID) == 0 && len(uri.HubEd25519Public) == 0 && uri.HubURL == "" && uri.HubQUICURL == ""
	if !localPair && (len(uri.HubDeviceID) != 16 || len(uri.HubEd25519Public) != ed25519.PublicKeySize ||
		(uri.HubURL == "" && uri.HubQUICURL == "")) {
		return out, errors.New("service: LAN pairing invitation has malformed hub identity")
	}
	random := opts.Rand
	if random == nil {
		random = rand.Reader
	}
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	endpoint := strings.TrimSpace(opts.Endpoint)
	if endpoint == "" {
		discoveryTimeout := opts.DiscoveryTimeout
		if discoveryTimeout <= 0 {
			discoveryTimeout = 3000 * time.Millisecond
		}
		entry, err := discovery.Resolve(ctx, hex.EncodeToString(uri.InviterDeviceID), discoveryTimeout)
		if err != nil {
			return out, fmt.Errorf("service: find the inviter on the local network: %w", err)
		}
		endpoint = entry.Address
	}
	if !strings.Contains(endpoint, "://") {
		endpoint = "quic://" + endpoint
	}
	client, err := quictransport.Dial(ctx, endpoint, quictransport.ClientConfig{
		Identity: opts.Identity, AllowUnpaired: true,
		ExpectedServerID: append([]byte(nil), uri.InviterDeviceID...),
		PeerLookup: func([]byte) (ed25519.PublicKey, error) {
			return nil, handshake.ErrUnknownPeer
		},
		Rand: random,
	})
	if err != nil {
		return out, err
	}
	defer client.Close()
	if !client.Result().NeedsPairing {
		return out, errors.New("service: the LAN inviter did not accept a new device; it may already be a member")
	}
	pairResult, err := pairOverTransport(client, uri, opts.Identity, random, now, timeout, opts.DeviceName, opts.Platform,
		opts.ConfirmSAS, opts.ConfirmSASWithInviter)
	if err != nil {
		return out, err
	}
	defer pairResult.Wipe()
	// PairConfirm has no protocol-level ack. The inviter closes this QUIC
	// connection after it has processed the confirmation and persisted the
	// new peer. Waiting briefly for that close prevents the candidate from
	// tearing the transport down while the inviter is still reading
	// PairConfirm (the inviter would otherwise report the code as failed even
	// though this side already saved its binding).
	waitForPairingPeerClose(client, 3*time.Second)
	if !bytesEqual(pairResult.GroupID, uri.GroupID) {
		return out, errors.New("service: pairing result group does not match QR")
	}
	if !bytesEqual(pairResult.PeerDeviceID, uri.InviterDeviceID) {
		return out, errors.New("service: LAN pairing result inviter does not match QR")
	}
	if localPair {
		groups, gerr := opts.Store.ListGroups(ctx, false)
		if gerr != nil {
			return out, gerr
		}
		for _, g := range groups {
			if g.Kind != localstore.GroupLocalPair || bytes.Equal(g.GroupID, uri.GroupID) {
				continue
			}
			if m, merr := opts.Store.GetMember(ctx, g.GroupID, pairResult.PeerDeviceID); merr == nil && m.State == localstore.PeerActive {
				return out, errors.New("service: this device already has a local pair with that peer")
			}
		}
	}
	if err := opts.KeyStore.StoreGroupKeys(ctx, uri.GroupID, pairResult.Keys); err != nil {
		return out, fmt.Errorf("service: persist paired group keys: %w", err)
	}
	if _, err := opts.Store.BindDeviceID(ctx, opts.Identity.DeviceID); err != nil {
		return out, fmt.Errorf("service: bind paired device id: %w", err)
	}
	if localPair {
		nowMs := now().UnixMilli()
		if err := opts.Store.UpsertGroup(ctx, localstore.Group{
			GroupID: append([]byte(nil), uri.GroupID...), Kind: localstore.GroupLocalPair,
			State: localstore.GroupActive, CreatedAtMs: nowMs,
		}); err != nil {
			return out, err
		}
		inviterName := pairResult.PeerName
		if inviterName == "" {
			inviterName = "Inviter"
		}
		for _, member := range []localstore.Peer{
			{DeviceID: append([]byte(nil), opts.Identity.DeviceID...), GroupID: uri.GroupID,
				Platform: opts.Platform, IDPub: opts.Identity.Ed25519Public, XPub: opts.Identity.X25519Public,
				JoinedAtMs: nowMs},
			{DeviceID: append([]byte(nil), pairResult.PeerDeviceID...), GroupID: uri.GroupID,
				Name: inviterName, Platform: pairResult.PeerPlatform,
				IDPub: pairResult.PeerEd25519Public, XPub: pairResult.PeerX25519Public, JoinedAtMs: nowMs},
		} {
			if err := opts.Store.UpsertMember(ctx, member); err != nil {
				return out, err
			}
		}
		inviter, _ := opts.Store.GetMember(ctx, uri.GroupID, pairResult.PeerDeviceID)
		return JoinResult{Binding: localstore.HubBinding{GroupID: append([]byte(nil), uri.GroupID...)},
			Inviter: inviter, KeyEpoch: 1, SAS: pairing.SAS(pairResult.Transcript)}, nil
	}
	binding := localstore.HubBinding{
		URL: uri.HubURL, QUICURL: uri.HubQUICURL,
		DeviceID: append([]byte(nil), uri.HubDeviceID...),
		IDPub:    append([]byte(nil), uri.HubEd25519Public...),
		GroupID:  append([]byte(nil), uri.GroupID...),
	}
	if binding.URL == "" {
		// HubBinding requires a URL. A QUIC-only hub uses the same endpoint
		// as its fallback value; it is never dialed as WSS when no URL is set.
		binding.URL = binding.QUICURL
	}
	if err := opts.Store.SaveSharedGroup(ctx, binding.AsGroup()); err != nil {
		return out, fmt.Errorf("service: persist hub binding: %w", err)
	}
	inviterName := pairResult.PeerName
	if inviterName == "" {
		inviterName = "Inviter"
	}
	inviter := localstore.Peer{
		DeviceID: append([]byte(nil), pairResult.PeerDeviceID...), GroupID: uri.GroupID,
		Name: inviterName, Platform: pairResult.PeerPlatform,
		IDPub: append([]byte(nil), pairResult.PeerEd25519Public...),
		XPub:  append([]byte(nil), pairResult.PeerX25519Public...), JoinedAtMs: now().UnixMilli(),
	}
	if err := opts.Store.UpsertPeer(ctx, inviter); err != nil {
		return out, fmt.Errorf("service: persist inviter peer: %w", err)
	}
	return JoinResult{
		Binding: binding, Inviter: inviter, KeyEpoch: pairResult.KeyEpoch,
		SAS: pairing.SAS(pairResult.Transcript),
	}, nil
}

// waitForPairingPeerClose waits for the inviter to finish with PairConfirm.
// The inviter closes the direct connection after success or failure; the
// timeout keeps a dead peer from blocking a local pairing forever.
func waitForPairingPeerClose(client *quictransport.Client, timeout time.Duration) {
	if client == nil || timeout <= 0 {
		return
	}
	deadline := time.Now().Add(timeout)
	for {
		if err := client.SetReadDeadline(deadline); err != nil {
			return
		}
		if _, err := client.ReadMessage(); err != nil {
			return
		}
	}
}
