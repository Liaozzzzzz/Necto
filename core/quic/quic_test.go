package quic

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"io"
	"log/slog"
	"path/filepath"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/hub"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/store"
	"github.com/liaozzzzzz/necto/core/wss"
)

type quicFixture struct {
	rt     *hub.Runtime
	st     *store.Store
	client *identity.Identity
	addr   string
	stop   func()
}

func newQUICFixture(t *testing.T) *quicFixture {
	t.Helper()
	ctx := context.Background()
	root := t.TempDir()
	st, err := store.Open(ctx, filepath.Join(root, "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	ks, err := keystore.Open(ctx, filepath.Join(root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(root, "master.key")})
	if err != nil {
		_ = st.Close()
		t.Fatal(err)
	}
	rt, err := hub.Open(ctx, hub.Options{Store: st, KeyStore: ks})
	if err != nil {
		_ = ks.Close()
		_ = st.Close()
		t.Fatal(err)
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	websocketServer, err := wss.New(wss.Config{Runtime: rt, AllowPairing: true, Logger: logger})
	if err != nil {
		_ = rt.Close()
		_ = st.Close()
		t.Fatal(err)
	}
	server, addr, err := Listen(ServerConfig{ListenAddr: "127.0.0.1:0", Handler: websocketServer, Logger: logger})
	if err != nil {
		_ = rt.Close()
		_ = st.Close()
		t.Fatal(err)
	}
	clientID, err := identity.Generate(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateMember(ctx, store.Member{
		DeviceID: clientID.DeviceID, GroupID: rt.GroupID(), Name: "QUIC laptop",
		Platform: uint8(protocol.PlatformMacOS), IDPub: clientID.Ed25519Public, XPub: clientID.X25519Public,
		Capabilities: wss.DefaultCapabilities, JoinedAtMs: time.Now().UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}
	runCtx, cancel := context.WithCancel(ctx)
	done := make(chan error, 1)
	go func() { done <- server.Serve(runCtx) }()
	t.Cleanup(func() {
		cancel()
		_ = server.Close()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
		}
		_ = rt.Close()
		_ = st.Close()
	})
	return &quicFixture{rt: rt, st: st, client: clientID, addr: addr, stop: cancel}
}

func (f *quicFixture) dial(t *testing.T, expected []byte) (*Client, error) {
	t.Helper()
	return Dial(context.Background(), "quic://"+f.addr, ClientConfig{
		Identity: f.client,
		PeerLookup: func(id []byte) (ed25519.PublicKey, error) {
			if bytes.Equal(id, f.rt.DeviceID()) {
				return append(ed25519.PublicKey(nil), f.rt.Identity().Ed25519Public...), nil
			}
			return nil, handshake.ErrUnknownPeer
		},
		ExpectedServerID: expected,
	})
}

func TestQUICBindingAuthenticatesAndCarriesControl(t *testing.T) {
	f := newQUICFixture(t)
	client, err := f.dial(t, f.rt.DeviceID())
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	defer client.Close()
	res := client.Result()
	if res.NeedsPairing || !bytes.Equal(res.PeerDeviceID, f.rt.DeviceID()) {
		t.Fatalf("QUIC handshake result = %+v", res)
	}
	nonce := []byte("12345678")
	if err := client.SendControl(protocol.MsgPing, map[uint8]any{1: nonce, 2: time.Now().UnixMilli()}); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		_ = client.SetReadDeadline(deadline)
		m, err := client.ReadMessage()
		if err != nil {
			t.Fatalf("ReadMessage: %v", err)
		}
		if m.Kind != frame.SealedControl {
			continue
		}
		c, err := frame.DecodeControl(m.Payload)
		if err != nil {
			t.Fatal(err)
		}
		if c.Type == protocol.MsgPong {
			got, _ := c.Msg[1].([]byte)
			if !bytes.Equal(got, nonce) {
				t.Fatalf("Pong nonce = %x, want %x", got, nonce)
			}
			return
		}
	}
}

func TestQUICPinsExpectedServerIdentity(t *testing.T) {
	f := newQUICFixture(t)
	wrong, err := hex.DecodeString("00000000000000000000000000000001")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.dial(t, wrong); err == nil {
		t.Fatal("QUIC handshake accepted the wrong expected server id")
	}
}
