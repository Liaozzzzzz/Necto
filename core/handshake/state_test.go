package handshake

import (
	"bytes"
	"crypto/ed25519"
	"errors"
	"fmt"
	"testing"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/session"
)

func lookupFrom(t *testing.T, ids ...*identity.Identity) PeerLookup {
	t.Helper()
	m := make(map[string]ed25519.PublicKey, len(ids))
	for _, id := range ids {
		m[string(id.DeviceID)] = id.Ed25519Public
	}
	return func(deviceID []byte) (ed25519.PublicKey, error) {
		if pub, ok := m[string(deviceID)]; ok {
			return pub, nil
		}
		return nil, errors.New("unknown peer")
	}
}

type handshakeFixture struct {
	clientID, serverID *identity.Identity
	client             *Client
	serverState        *Server
}

func newHandshakeFixture(t *testing.T, binding BindingMethod, clientBindingData, serverBindingData []byte) handshakeFixture {
	t.Helper()
	clientID, err := identity.Generate(bytes.NewReader(seq(0, 64)))
	if err != nil {
		t.Fatal(err)
	}
	serverID, err := identity.Generate(bytes.NewReader(seq(64, 64)))
	if err != nil {
		t.Fatal(err)
	}
	lookup := lookupFrom(t, clientID, serverID)
	client, err := NewClient(ClientConfig{
		Identity: clientID, Binding: binding, BindingData: clientBindingData,
		Capabilities: 0x1b, PeerLookup: lookup, Rand: bytes.NewReader(seq(0xa0, 128)),
	})
	if err != nil {
		t.Fatal(err)
	}
	server, err := NewServer(ServerConfig{
		Identity: serverID, Binding: binding, BindingData: serverBindingData,
		Capabilities: 0x0f, GroupID: seq(0x10, 16), KeyEpoch: 3,
		PeerLookup: lookup, Rand: bytes.NewReader(seq(0xc0, 128)),
	})
	if err != nil {
		t.Fatal(err)
	}
	return handshakeFixture{clientID, serverID, client, server}
}

func runHandshake(t *testing.T, f handshakeFixture) (*Result, *Result) {
	t.Helper()
	ackWire, err := f.serverState.HandleHello(f.client.HelloPayload())
	if err != nil {
		t.Fatal(err)
	}
	authWire, err := f.client.HandleHelloAck(ackWire)
	if err != nil {
		t.Fatal(err)
	}
	authOkWire, serverRes, err := f.serverState.HandleAuth(authWire)
	if err != nil {
		t.Fatal(err)
	}
	clientRes, err := f.client.HandleAuthOk(authOkWire)
	if err != nil {
		t.Fatal(err)
	}
	return clientRes, serverRes
}

func TestQUICHandshakeStateMachine(t *testing.T) {
	exporter := seq(0x70, 32)
	f := newHandshakeFixture(t, BindingQUIC, exporter, exporter)
	clientRes, serverRes := runHandshake(t, f)
	if !bytes.Equal(clientRes.PeerDeviceID, f.serverID.DeviceID) ||
		!bytes.Equal(serverRes.PeerDeviceID, f.clientID.DeviceID) {
		t.Fatal("peer device IDs are wrong")
	}
	if clientRes.Capabilities != 0x0f || serverRes.Capabilities != 0x1b {
		t.Fatalf("capabilities: client=%x server=%x", clientRes.Capabilities, serverRes.Capabilities)
	}
	if clientRes.KeyEpoch != 3 || serverRes.KeyEpoch != 3 || clientRes.NeedsPairing || serverRes.NeedsPairing {
		t.Fatalf("result fields: client=%+v server=%+v", clientRes, serverRes)
	}
	if !bytes.Equal(clientRes.SessionID, serverRes.SessionID) || len(clientRes.SessionID) != 16 {
		t.Fatal("session ids differ")
	}
	if clientRes.Transcript != serverRes.Transcript {
		t.Fatal("transcripts differ")
	}
	if !bytes.Equal(clientRes.C2S, serverRes.C2S) || !bytes.Equal(clientRes.S2C, serverRes.S2C) {
		t.Fatal("derived session keys differ")
	}
	if clientRes.Binding != BindingQUIC || serverRes.Binding != BindingQUIC {
		t.Fatal("binding method not recorded")
	}
	// The established keys really drive a working SEALED session.
	cs, err := session.NewClient(clientRes.C2S, clientRes.S2C)
	if err != nil {
		t.Fatal(err)
	}
	ss, err := session.NewServer(serverRes.C2S, serverRes.S2C)
	if err != nil {
		t.Fatal(err)
	}
	fr, err := cs.Seal(frame.Message{Kind: frame.SealedEnvelope, Payload: []byte("after handshake")}, 0, bytes.NewReader(seq(0xe0, 24)))
	if err != nil {
		t.Fatal(err)
	}
	got, err := ss.Open(fr)
	if err != nil || string(got.Payload) != "after handshake" {
		t.Fatalf("post-handshake session message = %#v, %v", got, err)
	}
}

func TestWSSHandshakeStateMachine(t *testing.T) {
	f := newHandshakeFixture(t, BindingWSS, nil, seq(0x99, 32)) // data is ignored for WSS
	clientRes, serverRes := runHandshake(t, f)
	if !bytes.Equal(clientRes.C2S, serverRes.C2S) || !bytes.Equal(clientRes.S2C, serverRes.S2C) {
		t.Fatal("WSS derived session keys differ")
	}
	if clientRes.Binding != BindingWSS || serverRes.Binding != BindingWSS {
		t.Fatal("binding method not recorded")
	}
	// WSS uses ephemeral X25519, so it must not accidentally equal the QUIC
	// vector for the same deterministic identity seeds.
	q := newHandshakeFixture(t, BindingQUIC, seq(0x70, 32), seq(0x70, 32))
	qc, _ := runHandshake(t, q)
	if bytes.Equal(qc.C2S, clientRes.C2S) {
		t.Fatal("WSS and QUIC produced the same session key")
	}
}

func TestHandshakeRejectsTamperingAndWrongPeer(t *testing.T) {
	exporter := seq(0x70, 32)
	f := newHandshakeFixture(t, BindingQUIC, exporter, exporter)
	ackWire, err := f.serverState.HandleHello(f.client.HelloPayload())
	if err != nil {
		t.Fatal(err)
	}
	// Tamper with HelloAck before the client sees it: the client signs a
	// different transcript, which the server must reject.
	m, err := DecodeMessage(ackWire)
	if err != nil {
		t.Fatal(err)
	}
	ack := m.Body.(HelloAck)
	ack.Nonce = append([]byte(nil), ack.Nonce...)
	ack.Nonce[0] ^= 1
	tamperedAck, err := EncodeMessage(KindHelloAck, ack)
	if err != nil {
		t.Fatal(err)
	}
	authWire, err := f.client.HandleHelloAck(tamperedAck)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := f.serverState.HandleAuth(authWire); !errors.Is(err, ErrBadSignature) {
		t.Fatalf("tampered HelloAck error = %v, want ErrBadSignature", err)
	}

	// Tamper with Auth.sig.
	f = newHandshakeFixture(t, BindingQUIC, exporter, exporter)
	ackWire, _ = f.serverState.HandleHello(f.client.HelloPayload())
	authWire, _ = f.client.HandleHelloAck(ackWire)
	am, _ := DecodeMessage(authWire)
	auth := am.Body.(Auth)
	auth.Sig = append([]byte(nil), auth.Sig...)
	auth.Sig[0] ^= 1
	badAuth, _ := EncodeMessage(KindAuth, auth)
	if _, _, err := f.serverState.HandleAuth(badAuth); !errors.Is(err, ErrBadSignature) {
		t.Fatalf("tampered Auth error = %v, want ErrBadSignature", err)
	}

	// Tamper with AuthOk.sig.
	f = newHandshakeFixture(t, BindingQUIC, exporter, exporter)
	ackWire, _ = f.serverState.HandleHello(f.client.HelloPayload())
	authWire, _ = f.client.HandleHelloAck(ackWire)
	authOkWire, _, _ := f.serverState.HandleAuth(authWire)
	om, _ := DecodeMessage(authOkWire)
	ok := om.Body.(AuthOk)
	ok.Sig = append([]byte(nil), ok.Sig...)
	ok.Sig[0] ^= 1
	badAuthOk, _ := EncodeMessage(KindAuthOk, ok)
	if _, err := f.client.HandleAuthOk(badAuthOk); !errors.Is(err, ErrBadSignature) {
		t.Fatalf("tampered AuthOk error = %v, want ErrBadSignature", err)
	}

	// Different exporter => different transcript => Auth signature rejected.
	f = newHandshakeFixture(t, BindingQUIC, exporter, seq(0x71, 32))
	ackWire, _ = f.serverState.HandleHello(f.client.HelloPayload())
	authWire, _ = f.client.HandleHelloAck(ackWire)
	if _, _, err := f.serverState.HandleAuth(authWire); !errors.Is(err, ErrBadSignature) {
		t.Fatalf("exporter mismatch error = %v, want ErrBadSignature", err)
	}

	// Unknown client device_id must fail lookup.
	f = newHandshakeFixture(t, BindingQUIC, exporter, exporter)
	hm, _ := DecodeMessage(f.client.HelloPayload())
	hello := hm.Body.(Hello)
	hello.DeviceID = seq(0xaa, 16)
	unknownHello, _ := EncodeMessage(KindHello, hello)
	if _, err := f.serverState.HandleHello(unknownHello); !errors.Is(err, ErrBadHandshake) {
		t.Fatalf("unknown peer error = %v, want ErrBadHandshake", err)
	}
}

func TestHandshakeErrorAndStateOrder(t *testing.T) {
	f := newHandshakeFixture(t, BindingQUIC, seq(0x70, 32), seq(0x70, 32))
	if _, err := f.client.HandleAuthOk(nil); !errors.Is(err, ErrUnexpectedState) {
		t.Fatalf("client HandleAuthOk before HelloAck = %v", err)
	}
	if _, _, err := f.serverState.HandleAuth(nil); !errors.Is(err, ErrUnexpectedState) {
		t.Fatalf("server HandleAuth before Hello = %v", err)
	}
	errWire, _ := EncodeErrorMessage(protocol.ErrRevoked, "device removed", nil)
	_, err := f.client.HandleHelloAck(errWire)
	var re *RemoteError
	if !errors.As(err, &re) || re.Code != protocol.ErrRevoked || re.Reason != "device removed" {
		t.Fatalf("RemoteError = %v", err)
	}
	// A successful flow rejects a second use of a state object.
	f = newHandshakeFixture(t, BindingQUIC, seq(0x70, 32), seq(0x70, 32))
	runHandshake(t, f)
	if _, err := f.client.HandleHelloAck(nil); !errors.Is(err, ErrUnexpectedState) {
		t.Fatalf("second HandleHelloAck = %v, want ErrUnexpectedState", err)
	}
	if len(f.client.HelloPayload()) == 0 {
		t.Fatal("empty HelloPayload")
	}
}

func TestHandshakeConfigValidation(t *testing.T) {
	id, _ := identity.Generate(bytes.NewReader(seq(0, 64)))
	lookup := lookupFrom(t, id)
	if _, err := NewClient(ClientConfig{Identity: id, Binding: BindingQUIC, BindingData: make([]byte, 31), PeerLookup: lookup, Rand: bytes.NewReader(seq(1, 64))}); !errors.Is(err, ErrBadHandshake) {
		t.Error("QUIC client with short exporter accepted")
	}
	if _, err := NewServer(ServerConfig{Identity: id, Binding: BindingQUIC, BindingData: make([]byte, 32), PeerLookup: lookup, Rand: bytes.NewReader(seq(1, 64))}); err != nil {
		t.Fatalf("valid server config rejected: %v", err)
	}
	if _, err := NewClient(ClientConfig{Identity: id, Binding: BindingWSS, PeerLookup: lookup, Rand: bytes.NewReader(seq(1, 64))}); err != nil {
		t.Fatalf("WSS client without binding data should be valid: %v", err)
	}
	if _, err := NewClient(ClientConfig{Identity: id, Binding: BindingQUIC, BindingData: make([]byte, 32), Rand: bytes.NewReader(seq(1, 64))}); !errors.Is(err, ErrBadHandshake) {
		t.Error("client without PeerLookup accepted")
	}
	if _, err := NewClient(ClientConfig{Identity: id, Binding: BindingQUIC, BindingData: make([]byte, 32), PeerLookup: lookup}); !errors.Is(err, ErrBadHandshake) {
		t.Error("client without Rand accepted")
	}
	if _, err := NewClient(ClientConfig{Identity: id, Binding: BindingQUIC, BindingData: make([]byte, 32), PeerLookup: lookup, Rand: bytes.NewReader(seq(1, 64)), ExpectedServerID: make([]byte, 15)}); !errors.Is(err, ErrBadHandshake) {
		t.Error("client with short ExpectedServerID accepted")
	}
}

func unknownPeerLookup([]byte) (ed25519.PublicKey, error) {
	return nil, fmt.Errorf("%w: not in the member table", ErrUnknownPeer)
}

func TestFirstTimeHandshakeWithAllowPairing(t *testing.T) {
	clientID, err := identity.Generate(bytes.NewReader(seq(0, 64)))
	if err != nil {
		t.Fatal(err)
	}
	serverID, err := identity.Generate(bytes.NewReader(seq(64, 64)))
	if err != nil {
		t.Fatal(err)
	}
	exporter := seq(0x70, 32)
	client, err := NewClient(ClientConfig{
		Identity: clientID, Binding: BindingQUIC, BindingData: exporter,
		Capabilities: 1, PeerLookup: unknownPeerLookup,
		AllowUnpaired: true, ExpectedServerID: serverID.DeviceID,
		Rand: bytes.NewReader(seq(0xa0, 128)),
	})
	if err != nil {
		t.Fatal(err)
	}
	server, err := NewServer(ServerConfig{
		Identity: serverID, Binding: BindingQUIC, BindingData: exporter,
		Capabilities: 2, GroupID: seq(0x10, 16), KeyEpoch: 0,
		PeerLookup: unknownPeerLookup, AllowPairing: true,
		Rand: bytes.NewReader(seq(0xc0, 128)),
	})
	if err != nil {
		t.Fatal(err)
	}

	helloWire := client.HelloPayload()
	hm, err := DecodeMessage(helloWire)
	if err != nil {
		t.Fatal(err)
	}
	if hm.Body.(Hello).IDPub == nil {
		t.Fatal("first-time client did not send Hello.id_pub")
	}
	ackWire, err := server.HandleHello(helloWire)
	if err != nil {
		t.Fatal(err)
	}
	am, err := DecodeMessage(ackWire)
	if err != nil {
		t.Fatal(err)
	}
	ack := am.Body.(HelloAck)
	if !ack.NeedsPairing || !bytes.Equal(ack.IDPub, serverID.Ed25519Public) {
		t.Fatalf("first-time HelloAck = %+v", ack)
	}
	authWire, err := client.HandleHelloAck(ackWire)
	if err != nil {
		t.Fatal(err)
	}
	authWire2, serverRes, err := server.HandleAuth(authWire)
	if err != nil {
		t.Fatal(err)
	}
	clientRes, err := client.HandleAuthOk(authWire2)
	if err != nil {
		t.Fatal(err)
	}
	if !clientRes.NeedsPairing || !serverRes.NeedsPairing {
		t.Fatalf("pairing flags: client=%v server=%v", clientRes.NeedsPairing, serverRes.NeedsPairing)
	}
	if !bytes.Equal(clientRes.PeerDeviceID, serverID.DeviceID) ||
		!bytes.Equal(serverRes.PeerDeviceID, clientID.DeviceID) {
		t.Fatal("unpaired handshake peer device IDs are wrong")
	}
	if !bytes.Equal(clientRes.PeerEd25519Public, serverID.Ed25519Public) ||
		!bytes.Equal(serverRes.PeerEd25519Public, clientID.Ed25519Public) {
		t.Fatal("unpaired handshake peer public keys are wrong")
	}
	if !bytes.Equal(clientRes.C2S, serverRes.C2S) || !bytes.Equal(clientRes.S2C, serverRes.S2C) {
		t.Fatal("unpaired handshake session keys differ")
	}

	// Without AllowPairing, an unknown client is still rejected even though it
	// provided a well-formed identity key.
	server2, _ := NewServer(ServerConfig{
		Identity: serverID, Binding: BindingQUIC, BindingData: exporter,
		PeerLookup: unknownPeerLookup,
		Rand:       bytes.NewReader(seq(0xc0, 128)),
	})
	if _, err := server2.HandleHello(helloWire); !errors.Is(err, ErrBadHandshake) || !errors.Is(err, ErrUnknownPeer) {
		t.Fatalf("unknown client without AllowPairing error = %v", err)
	}

	// An unpaired client rejects an unknown server unless it explicitly opts in
	// and pins the invited device_id.
	client2, _ := NewClient(ClientConfig{
		Identity: clientID, Binding: BindingQUIC, BindingData: exporter,
		PeerLookup: unknownPeerLookup, Rand: bytes.NewReader(seq(0xa0, 128)),
	})
	if _, err := client2.HandleHelloAck(ackWire); !errors.Is(err, ErrBadHandshake) || !errors.Is(err, ErrUnknownPeer) {
		t.Fatalf("unknown server without AllowUnpaired error = %v", err)
	}
	client3, _ := NewClient(ClientConfig{
		Identity: clientID, Binding: BindingQUIC, BindingData: exporter,
		PeerLookup: unknownPeerLookup, AllowUnpaired: true,
		ExpectedServerID: seq(0xee, 16),
		Rand:             bytes.NewReader(seq(0xa0, 128)),
	})
	if _, err := client3.HandleHelloAck(ackWire); !errors.Is(err, ErrBadHandshake) {
		t.Fatalf("unexpected server device_id error = %v", err)
	}
}

func TestFirstTimeHandshakeRejectsMissingKeys(t *testing.T) {
	clientID, _ := identity.Generate(bytes.NewReader(seq(0, 64)))
	serverID, _ := identity.Generate(bytes.NewReader(seq(64, 64)))
	exporter := seq(0x70, 32)
	server, _ := NewServer(ServerConfig{
		Identity: serverID, Binding: BindingQUIC, BindingData: exporter,
		PeerLookup: unknownPeerLookup, AllowPairing: true,
		Rand: bytes.NewReader(seq(0xc0, 128)),
	})

	// A Hello without id_pub cannot authenticate an unknown client.
	noPub := Hello{
		DeviceID: clientID.DeviceID, MinVersion: 1, MaxVersion: 1, Nonce: seq(1, 32),
	}
	wire, err := EncodeMessage(KindHello, noPub)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := server.HandleHello(wire); !errors.Is(err, ErrBadHandshake) {
		t.Fatalf("unknown client without id_pub error = %v", err)
	}

	// A Hello carrying a known client's key must not override trust with an
	// attacker-chosen key.
	knownLookup := lookupFrom(t, clientID, serverID)
	server2, _ := NewServer(ServerConfig{
		Identity: serverID, Binding: BindingQUIC, BindingData: exporter,
		PeerLookup: knownLookup, AllowPairing: true,
		Rand: bytes.NewReader(seq(0xc0, 128)),
	})
	wrongPub := noPub
	wrongPub.IDPub = seq(0x99, 32)
	wrongPubWire, _ := EncodeMessage(KindHello, wrongPub)
	if _, err := server2.HandleHello(wrongPubWire); !errors.Is(err, ErrBadHandshake) {
		t.Fatalf("mismatched Hello.id_pub error = %v", err)
	}

	// A client that accepts an unknown server requires HelloAck.id_pub.
	client, _ := NewClient(ClientConfig{
		Identity: clientID, Binding: BindingQUIC, BindingData: exporter,
		PeerLookup: unknownPeerLookup, AllowUnpaired: true,
		Rand: bytes.NewReader(seq(0xa0, 128)),
	})
	ackWire, err := server2.HandleHello(wire)
	if err == nil {
		_, err = client.HandleHelloAck(ackWire)
	}
	if err == nil || !errors.Is(err, ErrBadHandshake) {
		t.Fatalf("missing HelloAck.id_pub error = %v", err)
	}
}
