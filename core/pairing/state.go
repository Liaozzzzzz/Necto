package pairing

import (
	"crypto/ed25519"
	"crypto/subtle"
	"errors"
	"fmt"
	"io"
	"sync"
	"time"

	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/keygrant"
)

const (
	// DefaultInvitationTTL is the QR invitation lifetime from security.md §4.1.
	DefaultInvitationTTL = 5 * time.Minute
	// MaxInvitationTTL is an upper bound so a caller cannot accidentally make a
	// one-time pairing credential long-lived.
	MaxInvitationTTL = 5 * time.Minute
)

var (
	// ErrInvitationExpired means a PairHello arrived after the invitation
	// deadline.
	ErrInvitationExpired = errors.New("pairing: invitation expired")
	// ErrInvitationUsed means a PairHello tried to consume an invitation that
	// has already been used (or whose pairing attempt is in progress).
	ErrInvitationUsed = errors.New("pairing: invitation already used")
	// ErrBadToken means PairHello did not carry the invitation's join token.
	ErrBadToken = errors.New("pairing: join token does not match the invitation")
	// ErrPeerMismatch means PairHello's identity does not match the handshake
	// peer that the connection was authenticated as.
	ErrPeerMismatch = errors.New("pairing: PairHello identity does not match the handshake peer")
	// ErrBadConfirm means confirm_T/confirm_C or the confirmed peer identity is
	// invalid.
	ErrBadConfirm = errors.New("pairing: invalid confirmation")
)

// Invitation is the inviter's one-time pairing credential. It stores only
// BLAKE3(join_token), never the raw token; the raw token is returned once by
// NewInvitation for the QR/URI and must not be written to disk.
type Invitation struct {
	groupID      []byte
	inviterID   []byte
	tokenHash   [32]byte
	entries     []keygrant.KeyEntry
	epoch       uint32
	issuedAtMs  int64
	expiresAtMs int64
	mu          sync.Mutex
	used        bool
	claimedBy   []byte
}

// InvitationConfig configures a new one-time QR invitation.
type InvitationConfig struct {
	Identity   *identity.Identity
	GroupID     []byte
	KeyEntries []keygrant.KeyEntry
	Epoch      uint32 // current group key epoch; must be present in KeyEntries
	TTL        time.Duration
	// Now is optional and defaults to time.Now.
	Now  func() time.Time
	Rand io.Reader
}

// NewInvitation draws a fresh 256-bit join token and returns the invitation
// state plus the one-time raw token for the QR code. If TTL is zero it uses
// DefaultInvitationTTL; a TTL above MaxInvitationTTL is rejected.
func NewInvitation(cfg InvitationConfig) (*Invitation, []byte, error) {
	if cfg.Identity == nil {
		return nil, nil, fmt.Errorf("%w: nil inviter identity", ErrBadPairing)
	}
	if err := cfg.Identity.Validate(); err != nil {
		return nil, nil, fmt.Errorf("%w: inviter identity: %v", ErrBadPairing, err)
	}
	if len(cfg.GroupID) != ids.GroupIDSize {
		return nil, nil, fmt.Errorf("%w: group_id is %d bytes", ErrBadPairing, len(cfg.GroupID))
	}
	if cfg.Rand == nil {
		return nil, nil, fmt.Errorf("%w: nil random reader", ErrBadPairing)
	}
	ttl := cfg.TTL
	if ttl == 0 {
		ttl = DefaultInvitationTTL
	}
	if ttl < 0 || ttl > MaxInvitationTTL {
		return nil, nil, fmt.Errorf("%w: invitation ttl %s is outside (0, %s]", ErrBadPairing, ttl, MaxInvitationTTL)
	}
	entries, err := copyKeyEntries(cfg.KeyEntries)
	if err != nil {
		return nil, nil, err
	}
	foundEpoch := false
	for _, e := range entries {
		if e.Epoch == cfg.Epoch {
			foundEpoch = true
			break
		}
	}
	if !foundEpoch {
		return nil, nil, fmt.Errorf("%w: key entries do not include epoch %d", ErrBadPairing, cfg.Epoch)
	}
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	token, err := NewJoinToken(cfg.Rand)
	if err != nil {
		return nil, nil, err
	}
	issued := now().UnixMilli()
	inv := &Invitation{
		groupID:      append([]byte(nil), cfg.GroupID...),
		inviterID:   append([]byte(nil), cfg.Identity.DeviceID...),
		tokenHash:   JoinTokenHash(token),
		entries:     entries,
		epoch:       cfg.Epoch,
		issuedAtMs:  issued,
		expiresAtMs: issued + ttl.Milliseconds(),
	}
	if inv.expiresAtMs <= inv.issuedAtMs {
		return nil, nil, fmt.Errorf("%w: invitation ttl is too short", ErrBadPairing)
	}
	return inv, token, nil
}

// Eligible reports whether the invitation can still be consumed at now. It
// returns an exported sentinel error for callers that want to show a precise
// "expired" or "already used" state.
func (i *Invitation) Eligible(now time.Time) error {
	if i == nil {
		return fmt.Errorf("%w: nil invitation", ErrBadPairing)
	}
	i.mu.Lock()
	defer i.mu.Unlock()
	return i.eligibleLocked(now)
}

func (i *Invitation) eligibleLocked(now time.Time) error {
	if i.used {
		return ErrInvitationUsed
	}
	if now.UnixMilli() >= i.expiresAtMs {
		return ErrInvitationExpired
	}
	return nil
}

// claim atomically checks the invitation and matching token hash, then marks
// the invitation used before any response is produced. Using a lock matters:
// two connections sharing an invitation must not both consume it.
func (i *Invitation) claim(peerID []byte, now time.Time, tokenHash [32]byte) error {
	i.mu.Lock()
	defer i.mu.Unlock()
	if err := i.eligibleLocked(now); err != nil {
		return err
	}
	if subtle.ConstantTimeCompare(tokenHash[:], i.tokenHash[:]) != 1 {
		return ErrBadToken
	}
	i.used = true
	i.claimedBy = append([]byte(nil), peerID...)
	return nil
}

// ReopenForRetry lets the service reissue PairAccept to the same authenticated
// candidate after its first connection dropped while the pairing session was
// still pending. Callers must only invoke it when a matching pending Server
// exists, and the normal one-time claim rules apply again immediately.
func (i *Invitation) ReopenForRetry(peerID []byte) bool {
	i.mu.Lock()
	defer i.mu.Unlock()
	if !i.used || subtle.ConstantTimeCompare(peerID, i.claimedBy) != 1 {
		return false
	}
	i.used = false
	i.claimedBy = nil
	return true
}

// RestoreClaim rolls back ReopenForRetry if the service could not build the
// replacement pairing session. It is a no-op if the replacement already
// claimed the invitation.
func (i *Invitation) RestoreClaim(peerID []byte) {
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.used {
		return
	}
	i.used = true
	i.claimedBy = append([]byte(nil), peerID...)
}

// ExpiresAtMs is the invitation's expiry as Unix milliseconds.
func (i *Invitation) ExpiresAtMs() int64 { return i.expiresAtMs }

// MatchesToken reports whether token belongs to this invitation. It keeps
// working after PairHello consumed the invitation, so a retry of the same QR
// can receive a precise "already used" rejection instead of waiting for the
// PairAccept timeout.
func (i *Invitation) MatchesToken(token []byte) bool {
	if i == nil {
		return false
	}
	hash := JoinTokenHash(token)
	return subtle.ConstantTimeCompare(hash[:], i.tokenHash[:]) == 1
}

// IssuedAtMs is the invitation's creation time as Unix milliseconds.
func (i *Invitation) IssuedAtMs() int64 { return i.issuedAtMs }

// Epoch is the current group-key epoch carried by the invitation.
func (i *Invitation) Epoch() uint32 { return i.epoch }

func copyKeyEntries(in []keygrant.KeyEntry) ([]keygrant.KeyEntry, error) {
	if _, err := keygrant.EncodeKeyMaterial(in); err != nil {
		return nil, fmt.Errorf("%w: key entries: %v", ErrBadPairing, err)
	}
	out := make([]keygrant.KeyEntry, len(in))
	for i, e := range in {
		out[i] = keygrant.KeyEntry{Epoch: e.Epoch, Key: append([]byte(nil), e.Key...)}
	}
	return out, nil
}

func copyKeyEntriesTo(in []keygrant.KeyEntry) []keygrant.KeyEntry {
	out := make([]keygrant.KeyEntry, len(in))
	for i, e := range in {
		out[i] = keygrant.KeyEntry{Epoch: e.Epoch, Key: append([]byte(nil), e.Key...)}
	}
	return out
}

// Result is the established pairing state returned to both sides. Keys owns
// its own copies of the group key material; call Wipe when discarding it.
type Result struct {
	GroupID            []byte
	PeerDeviceID      []byte
	PeerEd25519Public ed25519.PublicKey
	PeerX25519Public  []byte
	// PeerName/PeerPlatform are the optional display metadata advertised in
	// PairHello (candidate) or PairAccept (inviter). Empty means "not supplied"
	// (an older peer); callers fall back to a neutral label.
	PeerName     string
	PeerPlatform uint8
	KeyEpoch     uint32
	Keys         []keygrant.KeyEntry
	IssuedAtMs   int64
	Transcript   [32]byte
}

// Wipe zeroes the key material in the result.
func (r *Result) Wipe() {
	if r == nil {
		return
	}
	for i := range r.Keys {
		crypto.Wipe(r.Keys[i].Key)
	}
}

// ServerConfig configures the trusted inviter (T) side.
type ServerConfig struct {
	Identity *identity.Identity
	Invite   *Invitation
	// PeerEd25519Public is the identity key of the handshake-authenticated
	// client that is allowed to consume this invitation. Binding PairHello to
	// that key prevents another connected device from using a leaked token.
	PeerEd25519Public ed25519.PublicKey
	// Name/Platform describe the inviter (this device) in PairAccept.
	Name     string
	Platform uint8
	Rand     io.Reader
	// Now is optional and defaults to time.Now.
	Now func() time.Time
}

// Server drives the inviter side of PairHello -> PairAccept -> PairConfirm.
type Server struct {
	cfg        ServerConfig
	now        func() time.Time
	invite     *Invitation
	inviter    *identity.Identity
	peer       ed25519.PublicKey
	hello      PairHello
	transcript [32]byte
	wrap       PairWrap
	state      int
}

const (
	serverWaitHello = iota + 1
	serverWaitConfirm
	serverDone
)

// NewServer creates the inviter state for one invitation. The server must be
// bound to the already-authenticated handshake peer by setting
// PeerEd25519Public.
func NewServer(cfg ServerConfig) (*Server, error) {
	if cfg.Identity == nil {
		return nil, fmt.Errorf("%w: nil inviter identity", ErrBadPairing)
	}
	if err := cfg.Identity.Validate(); err != nil {
		return nil, fmt.Errorf("%w: inviter identity: %v", ErrBadPairing, err)
	}
	if cfg.Invite == nil {
		return nil, fmt.Errorf("%w: nil invitation", ErrBadPairing)
	}
	if len(cfg.PeerEd25519Public) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("%w: peer Ed25519 public key is %d bytes", ErrBadPairing, len(cfg.PeerEd25519Public))
	}
	if cfg.Rand == nil {
		return nil, fmt.Errorf("%w: nil random reader", ErrBadPairing)
	}
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	peerID, err := ids.DeviceID(cfg.PeerEd25519Public)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadPairing, err)
	}
	if string(peerID) == string(cfg.Identity.DeviceID) {
		return nil, fmt.Errorf("%w: cannot pair with our own device_id", ErrBadPairing)
	}
	return &Server{
		cfg: cfg, now: now, invite: cfg.Invite, inviter: cfg.Identity,
		peer:  append(ed25519.PublicKey(nil), cfg.PeerEd25519Public...),
		state: serverWaitHello,
	}, nil
}

// HandleHello consumes PairHello and returns PairAccept. The invitation is
// consumed immediately, even if the final PairConfirm never arrives, so a
// captured token cannot be replayed by another candidate. The service may
// explicitly reopen it for a retry from the same authenticated candidate.
func (s *Server) HandleHello(data []byte) ([]byte, error) {
	if s.state != serverWaitHello {
		return nil, ErrUnexpectedPairingState
	}
	hello, err := DecodePairHello(data)
	if err != nil {
		return nil, err
	}
	if hello.Validate() != nil {
		return nil, ErrBadPairing
	}
	if !bytesEqual(hello.IDPub, s.peer) || !bytesEqual(hello.DeviceID, mustDeviceID(s.peer)) {
		return nil, ErrPeerMismatch
	}
	now := s.now()
	tokenHash := JoinTokenHash(hello.JoinToken)
	if err := s.invite.claim(hello.DeviceID, now, tokenHash); err != nil {
		return nil, err
	}
	if bytesEqual(hello.DeviceID, s.inviter.DeviceID) {
		return nil, ErrPeerMismatch
	}
	nonceS := make([]byte, 32)
	if _, err := io.ReadFull(s.cfg.Rand, nonceS); err != nil {
		return nil, fmt.Errorf("%w: read server nonce: %v", ErrBadPairing, err)
	}
	tr, err := Transcript(TranscriptInput{
		GroupID:        s.invite.groupID,
		CDeviceID:     hello.DeviceID,
		CIDPub:        hello.IDPub,
		CXPub:         hello.XPub,
		TDeviceID:     s.inviter.DeviceID,
		TIDPub:        s.inviter.Ed25519Public,
		TXPub:         s.inviter.X25519Public,
		NonceC:        hello.Nonce,
		NonceS:        nonceS,
		JoinTokenHash: tokenHash[:],
	})
	if err != nil {
		return nil, err
	}
	confirm, err := Confirm(s.inviter.Ed25519Private, tr)
	if err != nil {
		return nil, err
	}
	wrap, err := SealWrap(s.cfg.Rand, s.invite.groupID, hello.DeviceID, s.inviter.DeviceID,
		hello.XPub, s.inviter.X25519Private, s.invite.epoch, s.invite.entries, now.UnixMilli())
	if err != nil {
		return nil, err
	}
	wrapBytes, err := wrap.Encode()
	if err != nil {
		return nil, err
	}
	accept := PairAccept{
		IDPub:   append([]byte(nil), s.inviter.Ed25519Public...),
		XPub:    append([]byte(nil), s.inviter.X25519Public...),
		Nonce:   nonceS,
		Confirm: confirm,
		WrapC:   wrapBytes,
		Name:    s.cfg.Name, Platform: s.cfg.Platform,
	}
	body, err := EncodePairAccept(accept)
	if err != nil {
		return nil, err
	}
	hello.JoinToken = nil // keep only the token hash
	s.hello = hello
	s.transcript = tr
	s.wrap = wrap
	s.state = serverWaitConfirm
	return body, nil
}

// UsesInvitation reports whether this pending server was created for inv.
// Services use it to recognise a safe retry by the same candidate.
func (s *Server) UsesInvitation(inv *Invitation) bool {
	return s != nil && s.invite == inv
}

// HandleConfirm verifies confirm_C and returns the paired member's keys. The
// returned Result contains copies of the key material.
func (s *Server) HandleConfirm(data []byte) (*Result, error) {
	if s.state != serverWaitConfirm {
		return nil, ErrUnexpectedPairingState
	}
	confirm, err := DecodePairConfirm(data)
	if err != nil {
		return nil, err
	}
	if !VerifyConfirm(s.peer, s.transcript, confirm.Confirm) {
		return nil, ErrBadConfirm
	}
	entries := copyKeyEntriesTo(s.invite.entries)
	res := &Result{
		GroupID:            append([]byte(nil), s.invite.groupID...),
		PeerDeviceID:      append([]byte(nil), s.hello.DeviceID...),
		PeerEd25519Public: append(ed25519.PublicKey(nil), s.hello.IDPub...),
		PeerX25519Public:  append([]byte(nil), s.hello.XPub...),
		PeerName:          s.hello.Name, PeerPlatform: s.hello.Platform,
		KeyEpoch:   s.invite.epoch,
		Keys:       entries,
		IssuedAtMs: s.wrap.IssuedAtMs,
		Transcript: s.transcript,
	}
	s.state = serverDone
	return res, nil
}

// SAS returns the six-digit short authentication string for the transcript
// established by HandleHello. It is available only after a PairHello was
// accepted and before confirmation completes; callers display it for the user
// to compare out of band before sending PairConfirm.
func (s *Server) SAS() (string, error) {
	if s.state != serverWaitConfirm {
		return "", ErrUnexpectedPairingState
	}
	return SAS(s.transcript), nil
}

// PendingSAS also keeps the code visible after PairConfirm while the service
// persists the new peer and sends MemberAdmit. The service removes that
// transition entry once admission has been handed to the hub, so callers do
// not observe an empty pending list before the device list catches up.
func (s *Server) PendingSAS() (string, error) {
	if s.state != serverWaitConfirm && s.state != serverDone {
		return "", ErrUnexpectedPairingState
	}
	return SAS(s.transcript), nil
}

// InvitationExpiresAtMs is the expiry of the invitation this pairing attempt
// consumed. The service uses it to drop stale pending codes.
func (s *Server) InvitationExpiresAtMs() int64 { return s.invite.ExpiresAtMs() }

// ClientConfig configures the new device (C) side.
type ClientConfig struct {
	Identity        *identity.Identity
	GroupID          []byte
	InviterDeviceID []byte
	JoinToken       []byte
	// Name/Platform describe this candidate in PairHello (optional).
	Name     string
	Platform uint8
	Rand     io.Reader
}

// Client drives the joiner side of PairHello -> PairAccept -> PairConfirm.
type Client struct {
	cfg        ClientConfig
	helloBody  []byte
	hello      PairHello
	tokenHash  [32]byte
	transcript [32]byte
	state      int
}

const (
	clientWaitAccept = iota + 1
	clientReady
)

// NewClient creates the joiner state and its PairHello body.
func NewClient(cfg ClientConfig) (*Client, error) {
	if cfg.Identity == nil {
		return nil, fmt.Errorf("%w: nil client identity", ErrBadPairing)
	}
	if err := cfg.Identity.Validate(); err != nil {
		return nil, fmt.Errorf("%w: client identity: %v", ErrBadPairing, err)
	}
	if len(cfg.GroupID) != ids.GroupIDSize {
		return nil, fmt.Errorf("%w: group_id is %d bytes", ErrBadPairing, len(cfg.GroupID))
	}
	if len(cfg.InviterDeviceID) != ids.DeviceIDSize {
		return nil, fmt.Errorf("%w: inviter device_id is %d bytes", ErrBadPairing, len(cfg.InviterDeviceID))
	}
	if len(cfg.JoinToken) != 32 {
		return nil, fmt.Errorf("%w: join_token is %d bytes", ErrBadPairing, len(cfg.JoinToken))
	}
	if cfg.Rand == nil {
		return nil, fmt.Errorf("%w: nil random reader", ErrBadPairing)
	}
	nonce := make([]byte, 32)
	if _, err := io.ReadFull(cfg.Rand, nonce); err != nil {
		return nil, fmt.Errorf("%w: read client nonce: %v", ErrBadPairing, err)
	}
	hello := PairHello{
		JoinToken: append([]byte(nil), cfg.JoinToken...),
		DeviceID:  append([]byte(nil), cfg.Identity.DeviceID...),
		IDPub:     append([]byte(nil), cfg.Identity.Ed25519Public...),
		XPub:      append([]byte(nil), cfg.Identity.X25519Public...),
		Nonce:     nonce, Name: cfg.Name, Platform: cfg.Platform,
	}
	body, err := EncodePairHello(hello)
	if err != nil {
		return nil, err
	}
	c := &Client{
		cfg: cfg, helloBody: body, hello: hello,
		tokenHash: JoinTokenHash(cfg.JoinToken),
		state:     clientWaitAccept,
	}
	return c, nil
}

// Hello returns the encoded PairHello body. The returned slice is a copy.
func (c *Client) Hello() []byte { return append([]byte(nil), c.helloBody...) }

// HandleAccept verifies PairAccept, unwraps wrap_C using C's static X25519
// key, and returns the PairConfirm body plus the established keys.
func (c *Client) HandleAccept(data []byte) ([]byte, *Result, error) {
	if c.state != clientWaitAccept {
		return nil, nil, ErrUnexpectedPairingState
	}
	accept, err := DecodePairAccept(data)
	if err != nil {
		return nil, nil, err
	}
	tID, err := ids.DeviceID(accept.IDPub)
	if err != nil {
		return nil, nil, fmt.Errorf("%w: %v", ErrBadConfirm, err)
	}
	if !bytesEqual(tID, c.cfg.InviterDeviceID) {
		return nil, nil, fmt.Errorf("%w: PairAccept id_pub is not the invited device", ErrBadConfirm)
	}
	if bytesEqual(tID, c.cfg.Identity.DeviceID) {
		return nil, nil, fmt.Errorf("%w: PairAccept identity is our own", ErrBadConfirm)
	}
	tr, err := Transcript(TranscriptInput{
		GroupID:        c.cfg.GroupID,
		CDeviceID:     c.hello.DeviceID,
		CIDPub:        c.hello.IDPub,
		CXPub:         c.hello.XPub,
		TDeviceID:     tID,
		TIDPub:        accept.IDPub,
		TXPub:         accept.XPub,
		NonceC:        c.hello.Nonce,
		NonceS:        accept.Nonce,
		JoinTokenHash: c.tokenHash[:],
	})
	if err != nil {
		return nil, nil, err
	}
	if !VerifyConfirm(accept.IDPub, tr, accept.Confirm) {
		return nil, nil, ErrBadConfirm
	}
	wrap, err := DecodePairWrap(accept.WrapC)
	if err != nil {
		return nil, nil, err
	}
	entries, err := wrap.Open(c.cfg.GroupID, c.cfg.Identity.DeviceID, tID,
		c.cfg.Identity.X25519Private, accept.XPub)
	if err != nil {
		return nil, nil, err
	}
	confirm, err := Confirm(c.cfg.Identity.Ed25519Private, tr)
	if err != nil {
		return nil, nil, err
	}
	body, err := EncodePairConfirm(PairConfirm{Confirm: confirm, Ack: true})
	if err != nil {
		return nil, nil, err
	}
	res := &Result{
		GroupID:            append([]byte(nil), c.cfg.GroupID...),
		PeerDeviceID:      append([]byte(nil), tID...),
		PeerEd25519Public: append(ed25519.PublicKey(nil), accept.IDPub...),
		PeerX25519Public:  append([]byte(nil), accept.XPub...),
		PeerName:          accept.Name, PeerPlatform: accept.Platform,
		KeyEpoch:   wrap.Epoch,
		Keys:       entries,
		IssuedAtMs: wrap.IssuedAtMs,
		Transcript: tr,
	}
	c.transcript = tr
	c.state = clientReady
	return body, res, nil
}

// ErrUnexpectedPairingState means a pairing message was passed in the wrong
// state or a completed/failed state object was reused.
var ErrUnexpectedPairingState = errors.New("pairing: unexpected pairing state")

func mustDeviceID(pub ed25519.PublicKey) []byte {
	id, err := ids.DeviceID(pub)
	if err != nil {
		return nil
	}
	return id
}

func bytesEqual(a, b []byte) bool {
	return subtle.ConstantTimeCompare(a, b) == 1 && len(a) == len(b)
}
