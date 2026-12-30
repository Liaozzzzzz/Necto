package service

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"strconv"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/codec"
	corecrypto "github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keygrant"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/pairing"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/wss"
)

// pairState is the in-memory pairing side state for a running trusted device.
// Invitations are one-time and short-lived; they are deliberately not
// persisted in plaintext/token form.
type pairState struct {
	mu            sync.Mutex
	invitations   []*pairing.Invitation
	servers       map[string]*pairing.Server
	pendingAdmits map[string]map[uint8]any
	// requests holds inbound LAN click-pairing requests that are waiting for
	// the local user to allow or deny them. A remote request must never spend
	// an invitation token (and therefore the group key) on its own.
	requests    map[string]*pendingPairRequest
	requestSeen map[string]int64
}

func newPairState() *pairState {
	return &pairState{
		servers:       make(map[string]*pairing.Server),
		pendingAdmits: make(map[string]map[uint8]any),
		requests:      make(map[string]*pendingPairRequest),
		requestSeen:   make(map[string]int64),
	}
}

// InvitationOptions controls the optional fields of a pairing QR URI.
type InvitationOptions struct {
	TTL         time.Duration
	Host        string // host:port; defaults to the configured hub URL host
	WebPort     uint16 // defaults to the hub URL port or 8080
	QUICPort    uint16 // optional NAS UDP port; defaults from hub.QUICURL
	Fingerprint []byte // 8 bytes; defaults to this device's key fingerprint
}

// InvitationView is the safe one-time output of CreateInvitation. The raw
// join token lives only inside URI and must not be logged.
type InvitationView struct {
	URI         string
	ExpiresAtMs int64
}

// CreateInvitation draws a one-time join token, keeps only its hash in memory
// and returns the QR URI for a new device. The running Service must be
// connected to the hub: PairHello is relayed to online trusted members by the
// hub.
func (s *Service) CreateInvitation(ctx context.Context, opts InvitationOptions) (InvitationView, error) {
	if err := ctx.Err(); err != nil {
		return InvitationView{}, err
	}
	epoch, key, err := s.keyForSend(s.hub.GroupID)
	if err != nil {
		return InvitationView{}, err
	}
	entries := []keygrant.KeyEntry{{Epoch: epoch, Key: append([]byte(nil), key...)}}
	corecrypto.Wipe(key)
	host := opts.Host
	webPort := opts.WebPort
	if host == "" {
		u, err := url.Parse(s.hub.URL)
		if err != nil || u.Host == "" {
			return InvitationView{}, fmt.Errorf("service: cannot derive QR host from hub URL %q", s.hub.URL)
		}
		host = u.Host
		if webPort == 0 {
			if p := u.Port(); p != "" {
				n, err := strconv.ParseUint(p, 10, 16)
				if err == nil && n > 0 && n <= 65535 {
					webPort = uint16(n)
				}
			}
		}
	}
	if webPort == 0 {
		webPort = pairing.DefaultWebPort
	}
	quicPort := opts.QUICPort
	if quicPort == 0 && s.hub.QUICURL != "" {
		if u, err := url.Parse(s.hub.QUICURL); err == nil {
			if p, err := strconv.ParseUint(u.Port(), 10, 16); err == nil && p > 0 && p <= 65535 {
				quicPort = uint16(p)
			}
		}
	}
	fingerprint := opts.Fingerprint
	if len(fingerprint) == 0 {
		fingerprint = s.identity.Fingerprint()
	}
	inv, token, err := pairing.NewInvitation(pairing.InvitationConfig{
		Identity: s.identity, GroupID: s.hub.GroupID, KeyEntries: entries,
		Epoch: epoch, TTL: opts.TTL, Now: s.now, Rand: s.random,
	})
	if err != nil {
		return InvitationView{}, err
	}
	defer corecrypto.Wipe(token)
	uriOpts := pairing.URIOptions{
		Host: host, WebPort: webPort, QUICPort: quicPort, Fingerprint: fingerprint,
	}
	// Carry the NAS identity so a candidate that can only reach this device
	// over the LAN can persist a complete hub binding for later admission.
	if s.hub.URL != "" && len(s.hub.DeviceID) == 16 && len(s.hub.Ed25519Public) == ed25519.PublicKeySize {
		uriOpts.HubURL = s.hub.URL
		uriOpts.HubQUICURL = s.hub.QUICURL
		uriOpts.HubDeviceID = append([]byte(nil), s.hub.DeviceID...)
		uriOpts.HubEd25519Public = append([]byte(nil), s.hub.Ed25519Public...)
	}
	uri, err := inv.URI(token, uriOpts)
	if err != nil {
		return InvitationView{}, err
	}
	s.pair.mu.Lock()
	// Generating a new code invalidates every earlier code immediately (the
	// plan's "重新生成会让旧码立即作废"). Also drop in-flight servers so a
	// candidate that already consumed an old code cannot still confirm it.
	s.pair.invitations = []*pairing.Invitation{inv}
	s.pair.servers = make(map[string]*pairing.Server)
	s.pair.mu.Unlock()
	return InvitationView{URI: uri, ExpiresAtMs: inv.ExpiresAtMs()}, nil
}

// PendingPairingSAS returns the six-digit SAS for an in-progress invitation
// consumed by deviceID (the candidate device id). It is useful for the CLI/
// desktop UI to show both parties the same code before confirmation.
func (s *Service) PendingPairingSAS(deviceID []byte) (string, bool) {
	s.pair.mu.Lock()
	defer s.pair.mu.Unlock()
	srv, ok := s.pair.servers[string(deviceID)]
	if !ok {
		return "", false
	}
	code, err := srv.SAS()
	if err != nil {
		return "", false
	}
	return code, true
}

// PendingPairing is one relayed PairHello waiting for PairConfirm. The SAS is
// the six-digit value both sides should compare before the candidate sends
// PairConfirm.
type PendingPairing struct {
	DeviceID []byte
	SAS      string
}

// PendingPairings lists candidates that consumed a local invitation and are
// waiting for confirmation. Callers can display their SAS and then keep
// waiting until the peer is persisted after PairConfirm.
func (s *Service) PendingPairings() []PendingPairing {
	s.pair.mu.Lock()
	defer s.pair.mu.Unlock()
	out := make([]PendingPairing, 0, len(s.pair.servers))
	nowMs := s.now().UnixMilli()
	for id, srv := range s.pair.servers {
		if nowMs >= srv.InvitationExpiresAtMs() {
			delete(s.pair.servers, id)
			continue
		}
		code, err := srv.PendingSAS()
		if err != nil {
			continue
		}
		out = append(out, PendingPairing{DeviceID: []byte(id), SAS: code})
	}
	return out
}

func (s *Service) handlePairHello(ctx context.Context, client hubClient, c frame.Control) error {
	_ = ctx
	body, err := codec.Encode(c.Msg)
	if err != nil {
		return err
	}
	hello, err := pairing.DecodePairHello(body)
	if err != nil {
		s.logger.Debug("ignoring malformed relayed PairHello", "error", err)
		return nil
	}
	s.pair.mu.Lock()
	defer s.pair.mu.Unlock()
	now := s.now()
	kept := make([]*pairing.Invitation, 0, len(s.pair.invitations))
	var expiredMatch *pairing.Invitation
	// First drop expired invitations, remembering a matching one so an
	// in-flight retry still gets an immediate "expired" response. Consumed
	// invitations stay until expiry and are handled in the loop below.
	for _, inv := range s.pair.invitations {
		if now.UnixMilli() >= inv.ExpiresAtMs() {
			if inv.MatchesToken(hello.JoinToken) {
				expiredMatch = inv
			}
			continue
		}
		kept = append(kept, inv)
	}
	s.pair.invitations = kept
	var usedMatch *pairing.Invitation
	peerPub := ed25519.PublicKey(append([]byte(nil), hello.IDPub...))
	existing := s.pair.servers[string(hello.DeviceID)]
	for _, inv := range kept {
		reopened := false
		if inv.Eligible(now) != nil {
			// A consumed invitation stays in memory until expiry. The same
			// authenticated candidate may retry while its pending session is
			// still alive (for example, its first PairAccept was lost before
			// falling back from the server relay to the LAN). Other reuse of
			// the token is rejected immediately below.
			retry := inv.MatchesToken(hello.JoinToken) &&
				existing != nil && existing.UsesInvitation(inv)
			if !retry {
				if usedMatch == nil && inv.MatchesToken(hello.JoinToken) {
					usedMatch = inv
				}
				continue
			}
			if !inv.ReopenForRetry(hello.DeviceID) {
				continue
			}
			reopened = true
		}
		srv, err := pairing.NewServer(pairing.ServerConfig{
			Identity: s.identity, Invite: inv, PeerEd25519Public: peerPub,
			Name: s.deviceName, Platform: s.platform,
			Rand: s.random, Now: s.now,
		})
		if err != nil {
			if reopened {
				inv.RestoreClaim(hello.DeviceID)
			}
			continue
		}
		accept, err := srv.HandleHelloControl(c)
		if err != nil {
			// ErrBadToken simply means this invitation belongs to another
			// candidate. A raced expiry drops the invitation at next prune.
			if reopened {
				inv.RestoreClaim(hello.DeviceID)
			}
			continue
		}
		s.pair.servers[string(hello.DeviceID)] = srv
		return client.SendControl(accept.Type, accept.Msg)
	}
	if usedMatch != nil || expiredMatch != nil {
		// The candidate came back with a token whose invitation was already
		// consumed (for example after cancelling the SAS dialog). The URL is
		// unusable: answer at once and clear any stale SAS prompt on the PC.
		delete(s.pair.servers, string(hello.DeviceID))
		reason := pairing.PairRejectInvitationUsed
		if usedMatch == nil {
			reason = pairing.PairRejectInvitationExpired
		}
		ctrl, err := pairing.PairRejectControl(pairing.PairReject{
			CandidateDeviceID: hello.DeviceID,
			InviterDeviceID:   s.identity.DeviceID,
			Reason:            reason,
		})
		if err != nil {
			return err
		}
		return client.SendControl(ctrl.Type, ctrl.Msg)
	}
	s.logger.Debug("relayed PairHello matched no active invitation")
	return nil
}

// handlePairReject consumes the candidate's explicit pairing cancellation. It
// clears the SAS prompt on this inviter; the consumed invitation remains until
// expiry so a retry of the same URL is rejected immediately.
func (s *Service) handlePairReject(c frame.Control) error {
	reject, err := pairing.DecodePairRejectControl(c)
	if err != nil {
		s.logger.Debug("ignoring malformed relayed PairReject", "error", err)
		return nil
	}
	if !bytesEqual(reject.InviterDeviceID, s.identity.DeviceID) {
		return nil
	}
	if reject.Reason != pairing.PairRejectCanceled {
		return nil
	}
	s.pair.mu.Lock()
	delete(s.pair.servers, string(reject.CandidateDeviceID))
	s.pair.mu.Unlock()
	return nil
}

func (s *Service) handlePairConfirm(ctx context.Context, client hubClient, c frame.Control) error {
	var result *pairing.Result
	var confirmedKey string
	var confirmedServer *pairing.Server
	s.pair.mu.Lock()
	nowMs := s.now().UnixMilli()
	for key, srv := range s.pair.servers {
		if srv.InvitationExpiresAtMs() <= nowMs {
			delete(s.pair.servers, key)
			continue
		}
		res, err := srv.HandleConfirmControl(c)
		if err != nil {
			// PairConfirm is broadcast to all trusted devices; a non-matching
			// transcript simply means this Server instance is not the inviter.
			continue
		}
		confirmedKey = key
		confirmedServer = srv
		result = res
		break
	}
	s.pair.mu.Unlock()
	if result == nil {
		s.logger.Debug("relayed PairConfirm matched no pending invitation")
		return nil
	}
	err := s.finishPairAdmission(ctx, client, result)
	// Keep the pending entry visible until the new peer has been persisted.
	// This lets the desktop UI tell a successful confirmation from a cancel
	// without seeing an empty pending list while devices are still old.
	s.pair.mu.Lock()
	if s.pair.servers[confirmedKey] == confirmedServer {
		delete(s.pair.servers, confirmedKey)
	}
	s.pair.mu.Unlock()
	return err
}

func (s *Service) finishPairAdmission(ctx context.Context, client hubClient, result *pairing.Result) error {
	// The hub relay path still sends MemberAdmit over the authenticated hub
	// session immediately, after persisting the queue record (so a crash
	// between the two is retried on the next connect).
	if err := s.persistPairedPeer(ctx, result); err != nil {
		result.Wipe()
		return err
	}
	result.Wipe()
	if err := s.flushPendingAdmits(ctx, client); err != nil {
		return err
	}
	s.notifyPeersChanged()
	return nil
}

// persistPairedPeer stores the newly paired member locally and queues its
// MemberAdmit. The queue is durable and idempotent, which is what lets a LAN
// pairing finish while the NAS is offline and be admitted on a later connect.
func (s *Service) persistPairedPeer(ctx context.Context, result *pairing.Result) error {
	nowMs := s.now().UnixMilli()
	peerName := result.PeerName
	if peerName == "" {
		peerName = "Paired device"
	}
	g, gerr := s.store.GetGroup(ctx, result.GroupID)
	if gerr == nil && g.Kind == localstore.GroupLocalPair {
		return s.persistLocalPairPeer(ctx, result, peerName, nowMs)
	}
	if !bytesEqual(result.GroupID, s.hub.GroupID) {
		return errors.New("service: paired group does not match configured hub group")
	}
	// Upserting an inviter peer is idempotent for an identical active row. If a
	// local row exists, verify keys rather than silently replacing its name.
	existing, err := s.store.GetMember(ctx, result.GroupID, result.PeerDeviceID)
	if errors.Is(err, localstore.ErrNotFound) {
		if err := s.store.UpsertMember(ctx, localstore.Peer{
			DeviceID: result.PeerDeviceID, GroupID: result.GroupID, Name: peerName,
			Platform: result.PeerPlatform, IDPub: result.PeerEd25519Public, XPub: result.PeerX25519Public,
			JoinedAtMs: nowMs,
		}); err != nil {
			return err
		}
	} else if err != nil {
		return err
	} else {
		if !bytesEqual(existing.IDPub, result.PeerEd25519Public) ||
			!bytesEqual(existing.XPub, result.PeerX25519Public) {
			return localstore.ErrPeerConflict
		}
		if existing.State == localstore.PeerRevoked {
			existing.State = localstore.PeerActive
			existing.RevokedAtMs = 0
			existing.JoinedAtMs = nowMs
			if err := s.store.ReactivatePeer(ctx, existing); err != nil {
				return err
			}
		} else if existing.State != localstore.PeerActive {
			return localstore.ErrPeerConflict
		}
	}
	fields := map[uint8]any{
		1: append([]byte(nil), result.PeerDeviceID...),
		2: append([]byte(nil), result.PeerEd25519Public...),
		3: append([]byte(nil), result.PeerX25519Public...),
		4: peerName, 5: result.PeerPlatform, 6: uint64(0), 7: nowMs,
	}
	if err := s.store.PutPendingAdmit(ctx, localstore.PendingAdmit{
		DeviceID: append([]byte(nil), result.PeerDeviceID...),
		IDPub:    append([]byte(nil), result.PeerEd25519Public...),
		XPub:     append([]byte(nil), result.PeerX25519Public...),
		Name:     peerName, Platform: result.PeerPlatform, Capabilities: 0, JoinedAtMs: nowMs,
	}); err != nil {
		return err
	}
	s.pair.mu.Lock()
	s.pair.pendingAdmits[string(result.PeerDeviceID)] = fields
	s.pair.mu.Unlock()
	return nil
}

// persistLocalPairPeer adds the second device to a local-pair group. A local
// group is permanently closed after that: a third device cannot join.
func (s *Service) persistLocalPairPeer(ctx context.Context, result *pairing.Result, peerName string, nowMs int64) error {
	if other, derr := s.localPairWithPeer(ctx, result.PeerDeviceID, result.GroupID); derr != nil {
		return derr
	} else if other != nil {
		return errors.New("service: this device already has a local pair with that peer")
	}
	members, err := s.store.ListGroupMembers(ctx, result.GroupID, false)
	if err != nil {
		return err
	}
	hasSelf := false
	for _, m := range members {
		if bytesEqual(m.DeviceID, s.identity.DeviceID) {
			hasSelf = true
			continue
		}
		if m.State == localstore.PeerActive && !bytesEqual(m.DeviceID, result.PeerDeviceID) {
			return errors.New("service: local group already has two devices")
		}
	}
	if !hasSelf {
		if err := s.store.UpsertMember(ctx, localstore.Peer{
			DeviceID: append([]byte(nil), s.identity.DeviceID...), GroupID: result.GroupID,
			Name: s.deviceName, Platform: s.platform, Capabilities: s.capabilities,
			IDPub:      append([]byte(nil), s.identity.Ed25519Public...),
			XPub:       append([]byte(nil), s.identity.X25519Public...),
			JoinedAtMs: nowMs,
		}); err != nil {
			return err
		}
	}
	existing, err := s.store.GetMember(ctx, result.GroupID, result.PeerDeviceID)
	if errors.Is(err, localstore.ErrNotFound) {
		if err := s.store.UpsertMember(ctx, localstore.Peer{
			DeviceID: result.PeerDeviceID, GroupID: result.GroupID, Name: peerName,
			Platform: result.PeerPlatform, IDPub: result.PeerEd25519Public, XPub: result.PeerX25519Public,
			JoinedAtMs: nowMs,
		}); err != nil {
			return err
		}
	} else if err != nil {
		return err
	} else if !bytesEqual(existing.IDPub, result.PeerEd25519Public) || !bytesEqual(existing.XPub, result.PeerX25519Public) {
		return localstore.ErrPeerConflict
	}
	// This is the moment the two-device local group becomes real: the peer is
	// persisted, so promote the invitation-only pending row to active.
	if err := s.store.SetGroupState(ctx, result.GroupID, localstore.GroupActive); err != nil {
		return err
	}
	if err := s.refreshGroups(ctx); err != nil {
		return err
	}
	return nil
}

func pendingAdmitFields(p localstore.PendingAdmit) map[uint8]any {
	return map[uint8]any{
		1: append([]byte(nil), p.DeviceID...), 2: append([]byte(nil), p.IDPub...),
		3: append([]byte(nil), p.XPub...), 4: p.Name, 5: p.Platform,
		6: p.Capabilities, 7: p.JoinedAtMs,
	}
}

func (s *Service) flushPendingAdmits(ctx context.Context, client hubClient) error {
	if client == nil {
		return nil
	}
	s.pair.mu.Lock()
	type item struct {
		key    string
		fields map[uint8]any
	}
	items := make([]item, 0, len(s.pair.pendingAdmits))
	for k, v := range s.pair.pendingAdmits {
		items = append(items, item{k, v})
	}
	s.pair.mu.Unlock()
	for _, it := range items {
		if err := client.SendControl(protocol.MsgMemberAdmit, it.fields); err != nil {
			return err
		}
		s.pair.mu.Lock()
		delete(s.pair.pendingAdmits, it.key)
		s.pair.mu.Unlock()
		// The hub is idempotent for MemberAdmit; a failed removal only means
		// the same admit is retried after reconnect.
		_ = s.store.RemovePendingAdmit(ctx, []byte(it.key))
	}
	return nil
}

func bytesEqual(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// JoinOptions configures Join, the candidate side of pairing over the hub's
// WebSocket endpoint.
type JoinOptions struct {
	Store    *localstore.Store
	KeyStore *keystore.Store
	Identity *identity.Identity
	URI      string
	// DeviceName/Platform are shown to the inviter during pairing so the
	// device list has a useful name before the first hub DevList arrives.
	DeviceName string
	Platform   uint8
	// HubURL overrides the WSS URL. When empty it is derived from the URI's
	// host/WebPort using ws:// (pass an explicit wss:// URL in production).
	HubURL  string
	Rand    io.Reader
	Now     func() time.Time
	Timeout time.Duration
	// ConfirmSAS, when non-nil, is called after PairAccept with the six-digit
	// SAS. Returning false aborts before PairConfirm is sent. QR pairing can
	// leave it nil.
	ConfirmSAS func(sas string) (bool, error)
	// ConfirmSASWithInviter is the same confirmation with the inviter's
	// self-declared name from PairAccept, for dialogs that should say who sent
	// the invitation. It takes precedence over ConfirmSAS when both are set.
	ConfirmSASWithInviter func(sas, inviterName string) (bool, error)
}

// JoinResult describes the persisted pairing outcome without exposing keys.
type JoinResult struct {
	Binding  localstore.HubBinding
	Inviter  localstore.Peer
	KeyEpoch uint32
	SAS      string
}

// Join consumes a necto://pair QR URI: connects to the hub as a needs_pairing
// device, relays PairHello to online trusted members, accepts the matching
// inviter's PairAccept, sends PairConfirm and persists the wrapped group keys,
// hub binding and inviter peer locally. The caller can then start a Service
// with the saved binding; hub admission may race the first reconnect, so Run's
// normal retry handles it.
func Join(ctx context.Context, opts JoinOptions) (JoinResult, error) {
	var out JoinResult
	if opts.Store == nil || opts.KeyStore == nil || opts.Identity == nil || opts.URI == "" {
		return out, fmt.Errorf("%w: Join requires store, keystore, identity and URI", ErrInvalidConfig)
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
	random := opts.Rand
	if random == nil {
		random = rand.Reader
	}
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	hubURL := opts.HubURL
	if hubURL == "" && uri.HubURL != "" {
		hubURL = uri.HubURL
	}
	if hubURL == "" {
		if uri.Host != "" {
			hubURL = "ws://" + uri.Host + "/ws/v1"
		} else {
			hubURL = fmt.Sprintf("ws://127.0.0.1:%d/ws/v1", uri.WebPortOrDefault())
		}
	}
	client, err := wss.Dial(ctx, hubURL, wss.ClientConfig{
		Identity: opts.Identity, PeerLookup: func([]byte) (ed25519.PublicKey, error) {
			return nil, handshake.ErrUnknownPeer
		},
		AllowUnpaired: true, Rand: random,
	})
	if err != nil {
		return out, err
	}
	defer client.Close()
	if !client.Result().NeedsPairing {
		return out, errors.New("service: hub did not mark this device needs_pairing; it may already be a member")
	}
	pairResult, err := pairOverTransport(client, uri, opts.Identity, random, now, timeout, opts.DeviceName, opts.Platform,
		opts.ConfirmSAS, opts.ConfirmSASWithInviter)
	if err != nil {
		return out, err
	}
	defer pairResult.Wipe()
	if !bytesEqual(pairResult.GroupID, uri.GroupID) {
		return out, errors.New("service: pairing result group does not match QR")
	}
	if err := opts.KeyStore.StoreGroupKeys(ctx, uri.GroupID, pairResult.Keys); err != nil {
		return out, fmt.Errorf("service: persist paired group keys: %w", err)
	}
	if _, err := opts.Store.BindDeviceID(ctx, opts.Identity.DeviceID); err != nil {
		return out, fmt.Errorf("service: bind paired device id: %w", err)
	}
	hubRes := client.Result()
	binding := localstore.HubBinding{
		URL: hubURL, DeviceID: append([]byte(nil), hubRes.PeerDeviceID...),
		IDPub: append([]byte(nil), hubRes.PeerEd25519Public...), GroupID: append([]byte(nil), uri.GroupID...),
	}
	if uri.QUICPort != 0 {
		hostOnly := uri.Host
		if h, _, err := net.SplitHostPort(uri.Host); err == nil {
			hostOnly = h
		}
		if hostOnly == "" {
			hostOnly = "127.0.0.1"
		}
		binding.QUICURL = "quic://" + net.JoinHostPort(hostOnly, strconv.Itoa(int(uri.QUICPort)))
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
	// The bootstrap flow uses the hub's own identity as a temporary inviter.
	// That identity is not a group member and must not be persisted as a peer;
	// after bootstrap it is removed from the hub's member table too.
	if !bytesEqual(hubRes.PeerDeviceID, inviter.DeviceID) {
		if err := opts.Store.UpsertPeer(ctx, inviter); err != nil {
			return out, fmt.Errorf("service: persist inviter peer: %w", err)
		}
	}
	// The inviter's MemberAdmit travels through the hub after PairConfirm. Wait
	// (best effort) until that admission is visible to a fresh member handshake
	// so a just-revoked device that re-paired does not observe ERR_REVOKED on
	// its first reconnect and undo the pairing it just completed.
	waitForHubAdmission(ctx, hubURL, hubRes, opts.Identity, opts.Rand, opts.Timeout)
	return JoinResult{
		Binding: binding, Inviter: inviter, KeyEpoch: pairResult.KeyEpoch,
		SAS: pairing.SAS(pairResult.Transcript),
	}, nil
}

// pairOverTransport drives PairHello -> PairAccept -> PairConfirm on an
// authenticated connection where the hub (or a LAN inviter) marked this
// device as needing pairing. It is shared by hub relay and LAN pairing.
func pairOverTransport(client hubClient, uri pairing.URI, identity *identity.Identity, random io.Reader, now func() time.Time, timeout time.Duration, deviceName string, platform uint8,
	confirmSAS func(string) (bool, error), confirmSASWithInviter func(string, string) (bool, error)) (*pairing.Result, error) {
	pclient, err := pairing.NewClient(pairing.ClientConfig{
		Identity: identity, GroupID: uri.GroupID, InviterDeviceID: uri.InviterDeviceID,
		JoinToken: uri.Token, Name: deviceName, Platform: platform, Rand: random,
	})
	if err != nil {
		return nil, err
	}
	helloCtrl, err := pclient.HelloControl()
	if err != nil {
		return nil, err
	}
	if err := client.SendControl(helloCtrl.Type, helloCtrl.Msg); err != nil {
		return nil, err
	}
	if err := client.SetReadDeadline(now().Add(timeout)); err != nil {
		return nil, err
	}
	for {
		m, err := client.ReadMessage()
		if err != nil {
			return nil, err
		}
		if m.Kind != frame.SealedControl {
			continue
		}
		c, err := frame.DecodeControl(m.Payload)
		if err != nil {
			continue
		}
		if c.Type == protocol.MsgError {
			if code, e := codec.GetUint16(c.Msg, 1); e == nil {
				return nil, fmt.Errorf("service: pairing rejected: %s", protocol.ErrorCode(code))
			}
			return nil, errors.New("service: pairing rejected")
		}
		if c.Type == protocol.MsgPairReject {
			reject, rejectErr := pairing.DecodePairRejectControl(c)
			if rejectErr == nil &&
				bytesEqual(reject.CandidateDeviceID, identity.DeviceID) &&
				bytesEqual(reject.InviterDeviceID, uri.InviterDeviceID) {
				switch reject.Reason {
				case pairing.PairRejectInvitationExpired:
					return nil, pairing.ErrInvitationExpired
				case pairing.PairRejectInvitationUsed:
					return nil, pairing.ErrInvitationUsed
				case pairing.PairRejectCanceled:
					return nil, pairing.ErrInvitationCanceled
				}
			}
			continue
		}
		if c.Type != protocol.MsgPairAccept {
			continue
		}
		confirm, res, err := pclient.HandleAcceptControl(c)
		if err != nil {
			if errors.Is(err, pairing.ErrBadConfirm) {
				// PairAccept is relayed to all unbonded hubs/candidates; an
				// accept whose inviter is not this URI's inviter is ignored.
				continue
			}
			return nil, err
		}
		if confirmSASWithInviter != nil || confirmSAS != nil {
			ok := false
			var err error
			if confirmSASWithInviter != nil {
				ok, err = confirmSASWithInviter(pairing.SAS(res.Transcript), res.PeerName)
			} else {
				ok, err = confirmSAS(pairing.SAS(res.Transcript))
			}
			if err != nil {
				res.Wipe()
				sendPairCancel(client, identity, uri.InviterDeviceID)
				return nil, err
			}
			if !ok {
				res.Wipe()
				sendPairCancel(client, identity, uri.InviterDeviceID)
				return nil, errors.New("service: pairing aborted by SAS confirmation")
			}
		}
		// The user may leave the SAS prompt open past the invitation deadline.
		// The inviter has already refused (or will refuse) this PairConfirm,
		// so never report success locally after that point.
		if uri.Expired(now()) {
			res.Wipe()
			sendPairCancel(client, identity, uri.InviterDeviceID)
			return nil, pairing.ErrInvitationExpired
		}
		if err := client.SendControl(confirm.Type, confirm.Msg); err != nil {
			res.Wipe()
			return nil, err
		}
		return res, nil
	}
}

// sendPairCancel tells the inviter to clear its pending SAS prompt. The
// invitation is already consumed by PairHello; a retry is rejected by the
// inviter with a precise invitation_used response.
func sendPairCancel(client hubClient, identity *identity.Identity, inviterDeviceID []byte) {
	ctrl, err := pairing.PairRejectControl(pairing.PairReject{
		CandidateDeviceID: identity.DeviceID,
		InviterDeviceID:   inviterDeviceID,
		Reason:            pairing.PairRejectCanceled,
	})
	if err != nil {
		return
	}
	_ = client.SendControl(ctrl.Type, ctrl.Msg)
}

func waitForHubAdmission(ctx context.Context, hubURL string, hub *handshake.Result, id *identity.Identity, random io.Reader, timeout time.Duration) {
	if timeout <= 0 || timeout > 5*time.Second {
		timeout = 5 * time.Second
	}
	waitCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	lookup := func(deviceID []byte) (ed25519.PublicKey, error) {
		if bytesEqual(deviceID, hub.PeerDeviceID) {
			return ed25519.PublicKey(append([]byte(nil), hub.PeerEd25519Public...)), nil
		}
		return nil, handshake.ErrUnknownPeer
	}
	for {
		attemptCtx, cancelAttempt := context.WithTimeout(waitCtx, time.Second)
		client, err := wss.Dial(attemptCtx, hubURL, wss.ClientConfig{
			Identity: id, PeerLookup: lookup,
			ExpectedServerID: append([]byte(nil), hub.PeerDeviceID...),
			HandshakeTimeout: time.Second, Rand: random,
		})
		cancelAttempt()
		if err == nil {
			needsPairing := client.Result().NeedsPairing
			_ = client.Close()
			if !needsPairing {
				return
			}
		}
		select {
		case <-waitCtx.Done():
			return
		case <-time.After(25 * time.Millisecond):
		}
	}
}
