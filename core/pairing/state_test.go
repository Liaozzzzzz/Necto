package pairing

import (
	"bytes"
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keygrant"
	"github.com/liaozzzzzz/necto/core/session"
)

type stateFixture struct {
	client, inviter *identity.Identity
	invite          *Invitation
	token           []byte
	joiner          *Client
	server          *Server
	entries         []keygrant.KeyEntry
	now             time.Time
}

func newStateFixture(t *testing.T) *stateFixture {
	t.Helper()
	c, s := testIdentities(t)
	f := &stateFixture{
		client: c, inviter: s,
		now: time.UnixMilli(1766000000000),
		entries: []keygrant.KeyEntry{
			{Epoch: 3, Key: seq(0x60, 32)},
			{Epoch: 4, Key: seq(0x80, 32)},
		},
	}
	var err error
	f.invite, f.token, err = NewInvitation(InvitationConfig{
		Identity: s, GroupID: seq(0x10, 16), KeyEntries: f.entries, Epoch: 4,
		TTL: 5 * time.Minute, Now: func() time.Time { return f.now },
		Rand: bytes.NewReader(seq(0x40, 32)),
	})
	if err != nil {
		t.Fatal(err)
	}
	f.joiner, err = NewClient(ClientConfig{
		Identity: c, GroupID: seq(0x10, 16), InviterDeviceID: s.DeviceID,
		JoinToken: f.token, Rand: bytes.NewReader(seq(0x20, 32)),
	})
	if err != nil {
		t.Fatal(err)
	}
	f.server, err = NewServer(ServerConfig{
		Identity: s, Invite: f.invite, PeerEd25519Public: c.Ed25519Public,
		Rand: bytes.NewReader(seq(0xa0, 128)), Now: func() time.Time { return f.now },
	})
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func checkSameKeys(t *testing.T, got, want []keygrant.KeyEntry) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("keys = %x, want %x", got, want)
	}
}

func TestPairingStateMachineSuccess(t *testing.T) {
	f := newStateFixture(t)
	if f.invite.Epoch() != 4 || f.invite.IssuedAtMs() != f.now.UnixMilli() ||
		f.invite.ExpiresAtMs() != f.now.Add(5*time.Minute).UnixMilli() {
		t.Fatalf("invitation metadata = epoch %d issued %d expires %d", f.invite.Epoch(), f.invite.IssuedAtMs(), f.invite.ExpiresAtMs())
	}
	if err := f.invite.Eligible(f.now); err != nil {
		t.Fatal(err)
	}

	hello := f.joiner.Hello()
	accept, err := f.server.HandleHello(hello)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.invite.Eligible(f.now); !errors.Is(err, ErrInvitationUsed) {
		t.Fatalf("invitation after PairHello Eligible = %v, want ErrInvitationUsed", err)
	}
	confirm, clientRes, err := f.joiner.HandleAccept(accept)
	if err != nil {
		t.Fatal(err)
	}
	serverRes, err := f.server.HandleConfirm(confirm)
	if err != nil {
		t.Fatal(err)
	}

	if clientRes.KeyEpoch != 4 || serverRes.KeyEpoch != 4 {
		t.Fatalf("key epoch: client=%d server=%d", clientRes.KeyEpoch, serverRes.KeyEpoch)
	}
	checkSameKeys(t, clientRes.Keys, f.entries)
	checkSameKeys(t, serverRes.Keys, f.entries)
	if !bytes.Equal(clientRes.PeerDeviceID, f.inviter.DeviceID) ||
		!bytes.Equal(serverRes.PeerDeviceID, f.client.DeviceID) {
		t.Fatal("pairing peer device_ids are wrong")
	}
	if !bytes.Equal(clientRes.PeerEd25519Public, f.inviter.Ed25519Public) ||
		!bytes.Equal(serverRes.PeerEd25519Public, f.client.Ed25519Public) {
		t.Fatal("pairing peer Ed25519 keys are wrong")
	}
	if !bytes.Equal(clientRes.PeerX25519Public, f.inviter.X25519Public) ||
		!bytes.Equal(serverRes.PeerX25519Public, f.client.X25519Public) {
		t.Fatal("pairing peer X25519 keys are wrong")
	}
	if clientRes.Transcript != serverRes.Transcript {
		t.Fatal("pairing transcripts differ")
	}
	if clientRes.IssuedAtMs != f.now.UnixMilli() || serverRes.IssuedAtMs != f.now.UnixMilli() {
		t.Fatalf("issued_at_ms = %d/%d", clientRes.IssuedAtMs, serverRes.IssuedAtMs)
	}
	if !bytes.Equal(clientRes.GroupID, seq(0x10, 16)) || !bytes.Equal(serverRes.GroupID, seq(0x10, 16)) {
		t.Fatal("pairing group_id is wrong")
	}

	// Both states are terminal once pairing completes.
	if _, err := f.server.HandleHello(hello); !errors.Is(err, ErrUnexpectedPairingState) {
		t.Fatalf("second PairHello error = %v", err)
	}
	if _, err := f.server.HandleConfirm(confirm); !errors.Is(err, ErrUnexpectedPairingState) {
		t.Fatalf("second PairConfirm error = %v", err)
	}
	if _, _, err := f.joiner.HandleAccept(accept); !errors.Is(err, ErrUnexpectedPairingState) {
		t.Fatalf("second PairAccept error = %v", err)
	}
}

func TestInvitationRejectsExpiredAndWrongToken(t *testing.T) {
	t.Run("expired", func(t *testing.T) {
		f := newStateFixture(t)
		f.now = f.now.Add(5 * time.Minute)
		if _, err := f.server.HandleHello(f.joiner.Hello()); !errors.Is(err, ErrInvitationExpired) {
			t.Fatalf("expired invitation error = %v", err)
		}
		if err := f.invite.Eligible(f.now); !errors.Is(err, ErrInvitationExpired) {
			t.Fatalf("Eligible at expiry = %v", err)
		}
	})
	t.Run("wrong token does not consume", func(t *testing.T) {
		f := newStateFixture(t)
		badToken := seq(0x99, 32)
		bad, err := NewClient(ClientConfig{
			Identity: f.client, GroupID: seq(0x10, 16), InviterDeviceID: f.inviter.DeviceID,
			JoinToken: badToken, Rand: bytes.NewReader(seq(0x30, 32)),
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.server.HandleHello(bad.Hello()); !errors.Is(err, ErrBadToken) {
			t.Fatalf("wrong token error = %v", err)
		}
		if err := f.invite.Eligible(f.now); err != nil {
			t.Fatalf("wrong token consumed invitation: %v", err)
		}
		// The real token can still be used.
		if _, err := f.server.HandleHello(f.joiner.Hello()); err != nil {
			t.Fatalf("valid token after failed attempt: %v", err)
		}
	})
	t.Run("wrong handshake peer", func(t *testing.T) {
		f := newStateFixture(t)
		other, err := identity.Generate(bytes.NewReader(seq(0xc0, 64)))
		if err != nil {
			t.Fatal(err)
		}
		s, err := NewServer(ServerConfig{
			Identity: f.inviter, Invite: f.invite, PeerEd25519Public: other.Ed25519Public,
			Rand: bytes.NewReader(seq(0xa0, 128)), Now: func() time.Time { return f.now },
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.HandleHello(f.joiner.Hello()); !errors.Is(err, ErrPeerMismatch) {
			t.Fatalf("wrong handshake peer error = %v", err)
		}
	})
}

func TestPairingRejectsBadConfirmationsAndAccept(t *testing.T) {
	t.Run("bad confirm_C", func(t *testing.T) {
		f := newStateFixture(t)
		accept, err := f.server.HandleHello(f.joiner.Hello())
		if err != nil {
			t.Fatal(err)
		}
		confirm, _, err := f.joiner.HandleAccept(accept)
		if err != nil {
			t.Fatal(err)
		}
		bad := append([]byte(nil), confirm...)
		pc, err := DecodePairConfirm(confirm)
		if err != nil {
			t.Fatal(err)
		}
		pc.Confirm = append([]byte(nil), pc.Confirm...)
		pc.Confirm[0] ^= 1
		bad, err = EncodePairConfirm(pc)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.server.HandleConfirm(bad); !errors.Is(err, ErrBadConfirm) {
			t.Fatalf("bad confirm_C error = %v", err)
		}
		// The unchanged message still completes the pairing.
		if _, err := f.server.HandleConfirm(confirm); err != nil {
			t.Fatalf("valid PairConfirm after rejected one: %v", err)
		}
	})

	mutations := []struct {
		name string
		fn   func(*PairAccept)
	}{
		{"confirm_T", func(a *PairAccept) { a.Confirm[0] ^= 1 }},
		{"T.x_pub", func(a *PairAccept) { a.XPub[0] ^= 1 }},
		{"T.nonce", func(a *PairAccept) { a.Nonce[0] ^= 1 }},
		{"wrap_C", func(a *PairAccept) { a.WrapC = []byte{0xff} }},
	}
	for _, tc := range mutations {
		t.Run(tc.name, func(t *testing.T) {
			f := newStateFixture(t)
			accept, err := f.server.HandleHello(f.joiner.Hello())
			if err != nil {
				t.Fatal(err)
			}
			pa, err := DecodePairAccept(accept)
			if err != nil {
				t.Fatal(err)
			}
			tc.fn(&pa)
			bad, err := EncodePairAccept(pa)
			if err != nil {
				t.Fatal(err)
			}
			if _, _, err := f.joiner.HandleAccept(bad); err == nil {
				t.Fatalf("tampered PairAccept (%s) was accepted", tc.name)
			}
		})
	}

	t.Run("wrong invited device_id", func(t *testing.T) {
		f := newStateFixture(t)
		accept, err := f.server.HandleHello(f.joiner.Hello())
		if err != nil {
			t.Fatal(err)
		}
		pa, _ := DecodePairAccept(accept)
		attacker, _ := identity.Generate(bytes.NewReader(seq(0xd0, 64)))
		pa.IDPub = append([]byte(nil), attacker.Ed25519Public...)
		bad, _ := EncodePairAccept(pa)
		if _, _, err := f.joiner.HandleAccept(bad); !errors.Is(err, ErrBadConfirm) {
			t.Fatalf("wrong inviter identity error = %v", err)
		}
	})
	t.Run("wrong group id", func(t *testing.T) {
		f := newStateFixture(t)
		wrong, err := NewClient(ClientConfig{
			Identity: f.client, GroupID: seq(0x11, 16), InviterDeviceID: f.inviter.DeviceID,
			JoinToken: f.token, Rand: bytes.NewReader(seq(0x31, 32)),
		})
		if err != nil {
			t.Fatal(err)
		}
		accept, err := f.server.HandleHello(wrong.Hello())
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := wrong.HandleAccept(accept); !errors.Is(err, ErrBadConfirm) {
			t.Fatalf("wrong group_id error = %v", err)
		}
	})
}

func TestInvitationConfigAndStates(t *testing.T) {
	c, s := testIdentities(t)
	entries := []keygrant.KeyEntry{{Epoch: 1, Key: seq(0x50, 32)}}
	base := InvitationConfig{
		Identity: s, GroupID: seq(0x10, 16), KeyEntries: entries, Epoch: 1,
		Rand: bytes.NewReader(seq(0x40, 32)),
	}
	cfg := base
	cfg.TTL = MaxInvitationTTL + time.Second
	if _, _, err := NewInvitation(cfg); !errors.Is(err, ErrBadPairing) {
		t.Errorf("TTL over max error = %v", err)
	}
	cfg = base
	cfg.TTL = -time.Second
	if _, _, err := NewInvitation(cfg); !errors.Is(err, ErrBadPairing) {
		t.Errorf("negative TTL error = %v", err)
	}
	cfg = base
	cfg.Epoch = 2
	if _, _, err := NewInvitation(cfg); !errors.Is(err, ErrBadPairing) {
		t.Errorf("missing current epoch error = %v", err)
	}
	cfg = base
	cfg.Rand = bytes.NewReader(make([]byte, 31))
	if _, _, err := NewInvitation(cfg); err == nil {
		t.Error("short join token entropy accepted")
	}
	inv, _, err := NewInvitation(base)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := NewServer(ServerConfig{
		Identity: s, Invite: inv, PeerEd25519Public: s.Ed25519Public,
		Rand: bytes.NewReader(seq(0xa0, 64)),
	}); !errors.Is(err, ErrBadPairing) {
		t.Errorf("self peer allowed: %v", err)
	}
	if _, err := NewServer(ServerConfig{
		Identity: s, Invite: inv, PeerEd25519Public: c.Ed25519Public,
	}); !errors.Is(err, ErrBadPairing) {
		t.Errorf("nil server Rand accepted: %v", err)
	}
	if _, err := NewServer(ServerConfig{
		Identity: s, Invite: inv, PeerEd25519Public: c.Ed25519Public[:31],
		Rand: bytes.NewReader(seq(0xa0, 64)),
	}); !errors.Is(err, ErrBadPairing) {
		t.Errorf("short peer public key accepted: %v", err)
	}
}

func TestPairingStateMachineThroughSealedControls(t *testing.T) {
	f := newStateFixture(t)
	c2s, s2c := seq(0x11, 32), seq(0x22, 32)
	cs, err := session.NewClient(c2s, s2c)
	if err != nil {
		t.Fatal(err)
	}
	ss, err := session.NewServer(c2s, s2c)
	if err != nil {
		t.Fatal(err)
	}
	seal := func(s *session.Session, c frame.Control, start byte) frame.Frame {
		t.Helper()
		fr, err := s.SealControl(c, 0, bytes.NewReader(seq(start, 24)))
		if err != nil {
			t.Fatal(err)
		}
		return fr
	}
	open := func(s *session.Session, fr frame.Frame) frame.Control {
		t.Helper()
		c, err := s.OpenControl(fr)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}

	helloCtrl, err := f.joiner.HelloControl()
	if err != nil {
		t.Fatal(err)
	}
	gotHello := open(ss, seal(cs, helloCtrl, 0xe0))
	acceptCtrl, err := f.server.HandleHelloControl(gotHello)
	if err != nil {
		t.Fatal(err)
	}
	gotAccept := open(cs, seal(ss, acceptCtrl, 0xe1))
	confirmCtrl, clientRes, err := f.joiner.HandleAcceptControl(gotAccept)
	if err != nil {
		t.Fatal(err)
	}
	gotConfirm := open(ss, seal(cs, confirmCtrl, 0xe2))
	serverRes, err := f.server.HandleConfirmControl(gotConfirm)
	if err != nil {
		t.Fatal(err)
	}
	if clientRes.Transcript != serverRes.Transcript || !reflect.DeepEqual(clientRes.Keys, serverRes.Keys) {
		t.Fatal("sealed-control pairing results differ")
	}

	// A wrong Control type is not silently coerced into a pairing body.
	if _, err := f.server.HandleHelloControl(acceptCtrl); !errors.Is(err, ErrBadPairing) {
		t.Fatalf("wrong Control type error = %v", err)
	}
}

func TestInvitationIsConsumedByOnlyOneConcurrentAttempt(t *testing.T) {
	f := newStateFixture(t)
	const attempts = 8
	type result struct {
		server *Server
		err    error
	}
	results := make(chan result, attempts)
	for i := 0; i < attempts; i++ {
		s, err := NewServer(ServerConfig{
			Identity: f.inviter, Invite: f.invite, PeerEd25519Public: f.client.Ed25519Public,
			Rand: bytes.NewReader(seq(byte(0xa0+i), 128)), Now: func() time.Time { return f.now },
		})
		if err != nil {
			t.Fatal(err)
		}
		go func(s *Server) {
			_, err := s.HandleHello(f.joiner.Hello())
			results <- result{server: s, err: err}
		}(s)
	}
	successes := 0
	var winner *Server
	for i := 0; i < attempts; i++ {
		res := <-results
		switch {
		case res.err == nil:
			successes++
			winner = res.server
		case !errors.Is(res.err, ErrInvitationUsed):
			t.Fatalf("unexpected concurrent PairHello error: %v", res.err)
		}
	}
	if successes != 1 {
		t.Fatalf("successful concurrent PairHello attempts = %d, want 1", successes)
	}
	// The one winner can still complete; the invitation remains consumed.
	if _, err := winner.HandleHello(nil); !errors.Is(err, ErrUnexpectedPairingState) {
		t.Fatalf("winner HandleHello(nil) = %v", err)
	}
	if err := f.invite.Eligible(f.now); !errors.Is(err, ErrInvitationUsed) {
		t.Fatalf("invitation after races = %v", err)
	}
}

func TestInvitationRetryIsLimitedToTheClaimingCandidate(t *testing.T) {
	f := newStateFixture(t)
	if _, err := f.server.HandleHello(f.joiner.Hello()); err != nil {
		t.Fatal(err)
	}
	if f.invite.ReopenForRetry(f.inviter.DeviceID) {
		t.Fatal("a different identity reopened the invitation")
	}
	if !f.invite.ReopenForRetry(f.client.DeviceID) {
		t.Fatal("the claiming candidate could not retry")
	}
	joiner2, err := NewClient(ClientConfig{
		Identity: f.client, GroupID: seq(0x10, 16), InviterDeviceID: f.inviter.DeviceID,
		JoinToken: f.token, Rand: bytes.NewReader(seq(0x21, 32)),
	})
	if err != nil {
		t.Fatal(err)
	}
	server2, err := NewServer(ServerConfig{
		Identity: f.inviter, Invite: f.invite, PeerEd25519Public: f.client.Ed25519Public,
		Rand: bytes.NewReader(seq(0xa1, 128)), Now: func() time.Time { return f.now },
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := server2.HandleHello(joiner2.Hello()); err != nil {
		t.Fatalf("same-candidate retry failed: %v", err)
	}
	if err := f.invite.Eligible(f.now); !errors.Is(err, ErrInvitationUsed) {
		t.Fatalf("retried invitation Eligible = %v, want ErrInvitationUsed", err)
	}
}
