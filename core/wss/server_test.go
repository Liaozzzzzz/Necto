package wss

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/hub"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/pairing"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/session"
	"github.com/liaozzzzzz/necto/core/store"
	"github.com/liaozzzzzz/necto/core/sync"
)

const testReadTimeout = 3 * time.Second

type wssFixture struct {
	t     *testing.T
	st    *store.Store
	rt    *hub.Runtime
	srv   *Server
	http  *httptest.Server
	wsURL string
	host  string
}

func discardLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func newWSSFixture(t *testing.T, tweak func(*Config)) *wssFixture {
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
	cfg := Config{Runtime: rt, Logger: discardLogger()}
	if tweak != nil {
		tweak(&cfg)
	}
	srv, err := New(cfg)
	if err != nil {
		_ = rt.Close()
		_ = st.Close()
		t.Fatal(err)
	}
	httpSrv := httptest.NewServer(srv)
	f := &wssFixture{t: t, st: st, rt: rt, srv: srv, http: httpSrv,
		wsURL: "ws" + strings.TrimPrefix(httpSrv.URL, "http") + "/ws/v1",
		host:  strings.TrimPrefix(httpSrv.URL, "http://")}
	t.Cleanup(func() {
		httpSrv.Close()
		_ = rt.Close()
		_ = st.Close()
	})
	return f
}

func (f *wssFixture) newIdentity() *identity.Identity {
	f.t.Helper()
	id, err := identity.Generate(rand.Reader)
	if err != nil {
		f.t.Fatal(err)
	}
	return id
}

func (f *wssFixture) addMember(t *testing.T, id *identity.Identity, name string) {
	t.Helper()
	err := f.st.CreateMember(context.Background(), store.Member{
		DeviceID: id.DeviceID, GroupID: f.rt.GroupID(), Name: name, Platform: 2,
		IDPub: id.Ed25519Public, XPub: id.X25519Public,
		Capabilities: DefaultCapabilities, JoinedAtMs: 1000,
	})
	if err != nil {
		t.Fatal(err)
	}
}

func (f *wssFixture) dial(t *testing.T, header http.Header, withSubprotocol bool) (*websocket.Conn, *http.Response, error) {
	t.Helper()
	d := websocket.Dialer{HandshakeTimeout: 2 * time.Second}
	if withSubprotocol {
		d.Subprotocols = []string{Subprotocol}
	}
	return d.Dial(f.wsURL, header)
}

type peerClient struct {
	id   *identity.Identity
	conn *websocket.Conn
	sess *session.Session
	res  *handshake.Result
}

func (p *peerClient) close() {
	if p != nil && p.conn != nil {
		_ = p.conn.Close()
	}
}

func (p *peerClient) sendFrame(t *testing.T, f frame.Frame) {
	t.Helper()
	data, err := frame.EncodeFrame(f)
	if err != nil {
		t.Fatal(err)
	}
	if err := p.conn.WriteMessage(websocket.BinaryMessage, data); err != nil {
		t.Fatal(err)
	}
}

func (p *peerClient) readFrame(t *testing.T) frame.Frame {
	t.Helper()
	_ = p.conn.SetReadDeadline(time.Now().Add(testReadTimeout))
	typ, data, err := p.conn.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	if typ != websocket.BinaryMessage {
		t.Fatalf("server sent WS message type %d, want binary", typ)
	}
	f, err := frame.DecodeFrame(data)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func (p *peerClient) sendMessage(t *testing.T, m frame.Message) {
	t.Helper()
	f, err := p.sess.Seal(m, 0, rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	p.sendFrame(t, f)
}

func (p *peerClient) readMessage(t *testing.T) frame.Message {
	t.Helper()
	for {
		f := p.readFrame(t)
		if f.Type != frame.TypeSealed {
			t.Fatalf("frame type = %s, want SEALED", f.Type)
		}
		m, err := p.sess.Open(f)
		if err != nil {
			t.Fatal(err)
		}
		if m.Kind == frame.SealedControl {
			if c, err := frame.DecodeControl(m.Payload); err == nil && c.Type == protocol.MsgDevList {
				continue
			}
		}
		return m
	}
}

func (p *peerClient) readControl(t *testing.T) frame.Control {
	t.Helper()
	m := p.readMessage(t)
	if m.Kind != frame.SealedControl {
		t.Fatalf("message kind = %s, want Control", m.Kind)
	}
	c, err := frame.DecodeControl(m.Payload)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func (p *peerClient) sendControl(t *testing.T, typ protocol.MessageType, fields map[uint8]any) {
	t.Helper()
	p.sendMessage(t, frame.Message{
		Kind: frame.SealedControl, Payload: mustTestControl(t, frame.Control{Type: typ, Msg: fields}),
	})
}

type testDevInfo struct {
	Name         string
	Online       bool
	Platform     uint8
	Capabilities uint64
}

func decodeTestDevList(t *testing.T, c frame.Control) map[string]testDevInfo {
	t.Helper()
	arr, err := codec.GetArray(c.Msg, 1)
	if err != nil {
		t.Fatal(err)
	}
	out := make(map[string]testDevInfo, len(arr))
	for _, raw := range arr {
		m, err := codec.AsMap(raw)
		if err != nil {
			t.Fatal(err)
		}
		id, err := codec.GetBytes(m, 1)
		if err != nil {
			t.Fatal(err)
		}
		name, _ := codec.GetText(m, 2)
		online, _ := codec.GetBool(m, 3)
		caps, _ := codec.GetUint(m, 5)
		platform, _ := codec.GetUint8(m, 6)
		out[hex.EncodeToString(id)] = testDevInfo{
			Name: name, Online: online, Platform: platform, Capabilities: caps,
		}
	}
	return out
}

// readDevList returns the next DevList control, skipping unrelated frames.
func (p *peerClient) readDevList(t *testing.T) map[string]testDevInfo {
	t.Helper()
	for {
		f := p.readFrame(t)
		if f.Type != frame.TypeSealed {
			continue
		}
		m, err := p.sess.Open(f)
		if err != nil {
			t.Fatal(err)
		}
		if m.Kind != frame.SealedControl {
			continue
		}
		c, err := frame.DecodeControl(m.Payload)
		if err != nil {
			t.Fatal(err)
		}
		if c.Type == protocol.MsgDevList {
			return decodeTestDevList(t, c)
		}
	}
}

func waitForDevList(t *testing.T, p *peerClient, what string, ok func(map[string]testDevInfo) bool) map[string]testDevInfo {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for DevList: %s", what)
		}
		if list := p.readDevList(t); ok(list) {
			return list
		}
	}
}

// handshake performs the client side of the WSS four-message handshake on an
// already-open WebSocket connection.
func (f *wssFixture) handshake(conn *websocket.Conn, id *identity.Identity, allowUnpaired bool) (*peerClient, error) {
	serverPub := ed25519.PublicKey(append([]byte(nil), f.rt.Identity().Ed25519Public...))
	hs, err := handshake.NewClient(handshake.ClientConfig{
		Identity: id, Binding: handshake.BindingWSS, Capabilities: DefaultCapabilities,
		PeerLookup: func(deviceID []byte) (ed25519.PublicKey, error) {
			if bytes.Equal(deviceID, f.rt.DeviceID()) {
				return serverPub, nil
			}
			return nil, handshake.ErrUnknownPeer
		},
		AllowUnpaired: allowUnpaired, Rand: rand.Reader,
	})
	if err != nil {
		return nil, err
	}
	readFrame := func() (frame.Frame, error) {
		_ = conn.SetReadDeadline(time.Now().Add(testReadTimeout))
		typ, data, err := conn.ReadMessage()
		if err != nil {
			return frame.Frame{}, err
		}
		if typ != websocket.BinaryMessage {
			return frame.Frame{}, fmt.Errorf("non-binary WS message %d", typ)
		}
		return frame.DecodeFrame(data)
	}
	sendFrame := func(f frame.Frame) error {
		data, err := frame.EncodeFrame(f)
		if err != nil {
			return err
		}
		return conn.WriteMessage(websocket.BinaryMessage, data)
	}
	if err := sendFrame(frame.Frame{Type: frame.TypeHandshake, Payload: hs.HelloPayload()}); err != nil {
		return nil, err
	}
	ackFrame, err := readFrame()
	if err != nil {
		return nil, err
	}
	if ackFrame.Type != frame.TypeHandshake {
		return nil, fmt.Errorf("hello response frame type %s", ackFrame.Type)
	}
	authPayload, err := hs.HandleHelloAck(ackFrame.Payload)
	if err != nil {
		return nil, err
	}
	if err := sendFrame(frame.Frame{Type: frame.TypeHandshake, Payload: authPayload}); err != nil {
		return nil, err
	}
	okFrame, err := readFrame()
	if err != nil {
		return nil, err
	}
	if okFrame.Type != frame.TypeHandshake {
		return nil, fmt.Errorf("auth response frame type %s", okFrame.Type)
	}
	res, err := hs.HandleAuthOk(okFrame.Payload)
	if err != nil {
		return nil, err
	}
	sess, err := session.NewClient(res.C2S, res.S2C)
	if err != nil {
		return nil, err
	}
	return &peerClient{id: id, conn: conn, sess: sess, res: res}, nil
}

func (f *wssFixture) connect(t *testing.T, id *identity.Identity) *peerClient {
	t.Helper()
	conn, resp, err := f.dial(t, nil, true)
	if err != nil {
		if resp != nil {
			t.Fatalf("dial: %v (status %d)", err, resp.StatusCode)
		}
		t.Fatal(err)
	}
	pc, err := f.handshake(conn, id, false)
	if err != nil {
		_ = conn.Close()
		t.Fatal(err)
	}
	t.Cleanup(pc.close)
	return pc
}

func (f *wssFixture) envelopeFor(t *testing.T, id *identity.Identity, text string, seq uint64) (envelope.Envelope, []byte) {
	t.Helper()
	now := time.Now().UnixMilli()
	msgID, err := ids.NewMsgID(now)
	if err != nil {
		t.Fatal(err)
	}
	groupKey := bytes.Repeat([]byte{0x5a}, 32)
	clip, err := sync.NewTextClipPut(id.DeviceID, msgID, []byte(text), now,
		sync.TextClipOptions{Seq: seq})
	if err != nil {
		t.Fatal(err)
	}
	env, err := sync.SealClipPut(envelope.Header{
		Version: envelope.Version, GroupID: f.rt.GroupID(), Epoch: f.rt.Epoch(),
		Sender: id.DeviceID, MsgID: msgID, SentAtMs: now, TTLMs: 60_000,
		BodyType: protocol.MsgClipPut,
	}, groupKey, id.Ed25519Private, clip, rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	body, err := env.Encode()
	if err != nil {
		t.Fatal(err)
	}
	return env, body
}

func TestWSSKnownPeerHandshakeAndEnvelopeQueue(t *testing.T) {
	f := newWSSFixture(t, nil)
	aID := f.newIdentity()
	bID := f.newIdentity()
	f.addMember(t, aID, "Laptop")
	f.addMember(t, bID, "Phone")
	a := f.connect(t, aID)
	b := f.connect(t, bID)

	env, envBytes := f.envelopeFor(t, aID, "hello wss", 1)
	a.sendMessage(t, frame.Message{Kind: frame.SealedEnvelope, Payload: envBytes})
	ackMsg := a.readMessage(t)
	if ackMsg.Kind != frame.SealedControl {
		t.Fatalf("ack message kind = %s, want Control", ackMsg.Kind)
	}
	ack, err := frame.DecodeControl(ackMsg.Payload)
	if err != nil {
		t.Fatal(err)
	}
	if ack.Type != protocol.MsgEnvelopeAck {
		t.Fatalf("control type = %s, want EnvelopeAck", ack.Type)
	}
	gotMsgID, err := codec.GetBytes(ack.Msg, 1)
	if err != nil || !bytes.Equal(gotMsgID, env.MsgID) {
		t.Fatalf("EnvelopeAck msg_id = %x, %v; want %x", gotMsgID, err, env.MsgID)
	}
	if _, err := codec.GetInt(ack.Msg, 2); err != nil {
		t.Fatalf("EnvelopeAck queued_at_ms: %v", err)
	}

	// B's handshake is immediately followed by the queued envelope.
	pushed := b.readMessage(t)
	if pushed.Kind != frame.SealedEnvelope {
		t.Fatalf("pushed message kind = %s, want Envelope", pushed.Kind)
	}
	if !bytes.Equal(pushed.Payload, envBytes) {
		t.Fatal("hub changed the canonical envelope bytes")
	}
	// B acknowledges receipt; the row must leave the queued state.
	b.sendMessage(t, frame.Message{Kind: frame.SealedControl, Payload: mustTestControl(t, frame.Control{
		Type: protocol.MsgDeliveredAck,
		Msg:  map[uint8]any{1: bID.DeviceID, 2: []any{env.MsgID}},
	})})
	waitFor(t, func() bool {
		q, err := f.st.ListQueuedEnvelopes(context.Background(), bID.DeviceID, time.Now().UnixMilli(), 10)
		return err == nil && len(q) == 0
	}, "B inbox to become empty after DeliveredAck")

	// The sender gets no copy of its own broadcast.
	if q, err := f.st.ListQueuedEnvelopes(context.Background(), aID.DeviceID, time.Now().UnixMilli(), 10); err != nil || len(q) != 0 {
		t.Fatalf("sender inbox = %d, %v", len(q), err)
	}

	// Reconnect B: an already delivered envelope must not be pushed again.
	b.close()
	b2 := f.connect(t, bID)
	b2.sendMessage(t, frame.Message{Kind: frame.SealedControl, Payload: mustTestControl(t, frame.Control{
		Type: protocol.MsgPing,
		Msg:  map[uint8]any{1: []byte{1, 2, 3, 4, 5, 6, 7, 8}, 2: int64(1234)},
	})})
	pong := b2.readMessage(t)
	if pong.Kind != frame.SealedControl {
		t.Fatalf("expected Pong control, got %s", pong.Kind)
	}
	pc, err := frame.DecodeControl(pong.Payload)
	if err != nil || pc.Type != protocol.MsgPong {
		t.Fatalf("response to Ping = %#v, %v", pc, err)
	}
}

func mustTestControl(t *testing.T, c frame.Control) []byte {
	t.Helper()
	b, err := c.Encode()
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestDevListBroadcastsPresenceChanges(t *testing.T) {
	f := newWSSFixture(t, func(c *Config) { c.DevListThrottle = 25 * time.Millisecond })
	aID := f.newIdentity()
	bID := f.newIdentity()
	f.addMember(t, aID, "Laptop")
	f.addMember(t, bID, "Phone")
	aKey, bKey := hex.EncodeToString(aID.DeviceID), hex.EncodeToString(bID.DeviceID)
	a := f.connect(t, aID)

	waitForDevList(t, a, "a online and b offline", func(list map[string]testDevInfo) bool {
		da, aOK := list[aKey]
		db, bOK := list[bKey]
		return aOK && da.Online && bOK && !db.Online
	})

	b := f.connect(t, bID)
	waitForDevList(t, a, "b online", func(list map[string]testDevInfo) bool {
		d, ok := list[bKey]
		return ok && d.Online
	})

	b.close()
	waitForDevList(t, a, "b offline", func(list map[string]testDevInfo) bool {
		d, ok := list[bKey]
		return ok && !d.Online
	})
}

func TestMemberProfileUpdatesOwnMemberAndBroadcastsDevList(t *testing.T) {
	f := newWSSFixture(t, func(c *Config) { c.DevListThrottle = 25 * time.Millisecond })
	aID := f.newIdentity()
	f.addMember(t, aID, "Paired device")
	aKey := hex.EncodeToString(aID.DeviceID)
	a := f.connect(t, aID)

	waitForDevList(t, a, "initial member name", func(list map[string]testDevInfo) bool {
		d, ok := list[aKey]
		return ok && d.Name == "Paired device"
	})

	a.sendControl(t, protocol.MsgMemberProfile, map[uint8]any{
		1: "书房电脑", 2: uint8(protocol.PlatformMacOS), 3: uint64(0x1b),
	})
	waitForDevList(t, a, "updated member profile", func(list map[string]testDevInfo) bool {
		d, ok := list[aKey]
		return ok && d.Name == "书房电脑" && d.Platform == uint8(protocol.PlatformMacOS) &&
			d.Capabilities == 0x1b
	})
	member, err := f.st.GetMember(context.Background(), aID.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	if member.Name != "书房电脑" || member.Platform != uint8(protocol.PlatformMacOS) || member.Capabilities != 0x1b {
		t.Fatalf("member profile = %+v", member)
	}

	// A malformed profile is rejected, gets an Error control, and cannot
	// overwrite the previously accepted name.
	a.sendControl(t, protocol.MsgMemberProfile, map[uint8]any{1: "", 2: uint8(1), 3: uint64(1)})
	c := a.readControl(t)
	if c.Type != protocol.MsgError {
		t.Fatalf("bad MemberProfile response type = %s, want Error", c.Type)
	}
	member, _ = f.st.GetMember(context.Background(), aID.DeviceID)
	if member.Name != "书房电脑" {
		t.Fatalf("bad profile changed name to %q", member.Name)
	}
}

func TestWSSQueueBatchFlowControl(t *testing.T) {
	f := newWSSFixture(t, func(c *Config) { c.QueueBatch = 1 })
	aID := f.newIdentity()
	bID := f.newIdentity()
	f.addMember(t, aID, "Laptop")
	f.addMember(t, bID, "Phone")
	a := f.connect(t, aID)
	for i := 0; i < 2; i++ {
		_, body := f.envelopeFor(t, aID, fmt.Sprintf("batch %d", i), uint64(i+1))
		a.sendMessage(t, frame.Message{Kind: frame.SealedEnvelope, Payload: body})
		assertAck(t, a)
	}
	b := f.connect(t, bID)
	first := b.readMessage(t)
	firstEnv, err := envelope.Decode(first.Payload)
	if err != nil {
		t.Fatal(err)
	}
	b.sendMessage(t, frame.Message{Kind: frame.SealedControl, Payload: mustTestControl(t, frame.Control{
		Type: protocol.MsgDeliveredAck,
		Msg:  map[uint8]any{1: bID.DeviceID, 2: []any{firstEnv.MsgID}},
	})})
	second := b.readMessage(t)
	secondEnv, err := envelope.Decode(second.Payload)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(firstEnv.MsgID, secondEnv.MsgID) {
		t.Fatal("queue batch pushed the same envelope twice")
	}
}

func assertAck(t *testing.T, p *peerClient) {
	t.Helper()
	m := p.readMessage(t)
	if m.Kind != frame.SealedControl {
		t.Fatalf("expected EnvelopeAck control, got %s", m.Kind)
	}
	c, err := frame.DecodeControl(m.Payload)
	if err != nil || c.Type != protocol.MsgEnvelopeAck {
		t.Fatalf("expected EnvelopeAck, got %#v, %v", c, err)
	}
}

func TestWSSRejectsMissingEphPub(t *testing.T) {
	f := newWSSFixture(t, nil)
	clientID := f.newIdentity()
	f.addMember(t, clientID, "Laptop")
	conn, resp, err := f.dial(t, nil, true)
	if err != nil {
		if resp != nil {
			t.Fatalf("dial: %v (status %d)", err, resp.StatusCode)
		}
		t.Fatal(err)
	}
	defer conn.Close()
	// A QUIC-binding Hello has eph_pub=null, which is invalid on WSS.
	serverPub := ed25519.PublicKey(append([]byte(nil), f.rt.Identity().Ed25519Public...))
	hs, err := handshake.NewClient(handshake.ClientConfig{
		Identity: clientID, Binding: handshake.BindingQUIC, BindingData: bytes.Repeat([]byte{1}, 32),
		PeerLookup: func(deviceID []byte) (ed25519.PublicKey, error) {
			if bytes.Equal(deviceID, f.rt.DeviceID()) {
				return serverPub, nil
			}
			return nil, handshake.ErrUnknownPeer
		}, Rand: rand.Reader,
	})
	if err != nil {
		t.Fatal(err)
	}
	data, _ := frame.EncodeFrame(frame.Frame{Type: frame.TypeHandshake, Payload: hs.HelloPayload()})
	if err := conn.WriteMessage(websocket.BinaryMessage, data); err != nil {
		t.Fatal(err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(testReadTimeout))
	typ, response, err := conn.ReadMessage()
	if err != nil {
		t.Fatal(err)
	}
	if typ != websocket.BinaryMessage {
		t.Fatalf("handshake error was WS type %d", typ)
	}
	ef, err := frame.DecodeFrame(response)
	if err != nil || ef.Type != frame.TypeHandshake {
		t.Fatalf("handshake error frame = %#v, %v", ef, err)
	}
	hm, err := handshake.DecodeMessage(ef.Payload)
	if err != nil {
		t.Fatal(err)
	}
	if hm.Kind != handshake.KindError {
		t.Fatalf("handshake response kind = %s, want Error", hm.Kind)
	}
	he, ok := hm.Body.(handshake.Error)
	if !ok || he.Code != protocol.ErrBadHS {
		t.Fatalf("handshake error = %#v, want ERR_BAD_HS", hm.Body)
	}
}

func TestWSSSubprotocolOriginAndTextRejection(t *testing.T) {
	f := newWSSFixture(t, func(c *Config) {
		c.AllowedOrigins = []string{"https://admin.example.test"}
	})
	// No Sec-WebSocket-Protocol is an HTTP 400 before Upgrade.
	_, resp, err := f.dial(t, nil, false)
	if err == nil {
		t.Fatal("dial without subprotocol succeeded")
	}
	if resp == nil || resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("dial without subprotocol response = %#v, %v", resp, err)
	}
	_ = resp.Body.Close()

	// A foreign browser origin is rejected.
	_, resp, err = f.dial(t, http.Header{"Origin": []string{"https://evil.example"}}, true)
	if err == nil {
		t.Fatal("dial with foreign Origin succeeded")
	}
	if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("foreign origin response = %#v, %v", resp, err)
	}
	_ = resp.Body.Close()

	// An explicitly allowlisted admin origin is accepted.
	conn, _, err := f.dial(t, http.Header{"Origin": []string{"https://admin.example.test"}}, true)
	if err != nil {
		t.Fatal(err)
	}
	if conn.Subprotocol() != Subprotocol {
		t.Fatalf("negotiated subprotocol = %q, want %q", conn.Subprotocol(), Subprotocol)
	}
	_ = conn.Close()

	// Legacy non-browser clients offering the pre-v0.16 "necto/1" token remain
	// accepted during migration; browsers can only send token-valid strings.
	legacyDialer := websocket.Dialer{HandshakeTimeout: 2 * time.Second, Subprotocols: []string{LegacySubprotocol}}
	legacyConn, _, err := legacyDialer.Dial(f.wsURL, http.Header{"Origin": []string{"https://admin.example.test"}})
	if err != nil {
		t.Fatalf("legacy subprotocol dial: %v", err)
	}
	if legacyConn.Subprotocol() != LegacySubprotocol {
		t.Fatalf("legacy negotiated subprotocol = %q", legacyConn.Subprotocol())
	}
	_ = legacyConn.Close()

	// Same-host browser origins are accepted without an allowlist entry.
	conn, _, err = f.dial(t, http.Header{"Origin": []string{"http://" + f.host}}, true)
	if err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()

	// Text WebSocket messages are not necto frames and must be rejected.
	conn, _, err = f.dial(t, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := conn.WriteMessage(websocket.TextMessage, []byte("not a frame")); err != nil {
		t.Fatal(err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(testReadTimeout))
	_, _, err = conn.ReadMessage()
	var ce *websocket.CloseError
	if !errors.As(err, &ce) || ce.Code != websocket.CloseUnsupportedData {
		t.Fatalf("text message close error = %v, want 1003", err)
	}
}

func TestWSSUnpairedPolicyAndAllowPairing(t *testing.T) {
	f := newWSSFixture(t, func(c *Config) { c.AllowPairing = true })
	unknown := f.newIdentity()
	conn, _, err := f.dial(t, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	pc, err := f.handshake(conn, unknown, true)
	if err != nil {
		t.Fatal(err)
	}
	defer pc.close()
	if !pc.res.NeedsPairing {
		t.Fatal("first-time client was not marked needs_pairing")
	}
	// Envelope sending is forbidden before pairing. The server seals an
	// ERR_NOT_PAIRED control (when it can) and terminates the connection.
	_, envBytes := f.envelopeFor(t, unknown, "not allowed yet", 1)
	pc.sendMessage(t, frame.Message{Kind: frame.SealedEnvelope, Payload: envBytes})
	m := pc.readMessage(t)
	if m.Kind != frame.SealedControl {
		t.Fatalf("response kind = %s, want Control error", m.Kind)
	}
	c, err := frame.DecodeControl(m.Payload)
	if err != nil || c.Type != protocol.MsgError {
		t.Fatalf("response control = %#v, %v, want Error", c, err)
	}
	code, err := codec.GetUint16(c.Msg, 1)
	if err != nil || protocol.ErrorCode(code) != protocol.ErrNotPaired {
		t.Fatalf("error code = %x, %v, want ERR_NOT_PAIRED", code, err)
	}
}

func TestWSSAllowPairingFalseRejectsUnknown(t *testing.T) {
	f := newWSSFixture(t, func(c *Config) { c.AllowPairing = false })
	unknown := f.newIdentity()
	conn, _, err := f.dial(t, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_, err = f.handshake(conn, unknown, true)
	if err == nil {
		t.Fatal("unknown client handshake succeeded with AllowPairing=false")
	}
	var remote *handshake.RemoteError
	if !errors.As(err, &remote) || remote.Code != protocol.ErrNotPaired {
		t.Fatalf("unexpected rejection: %v", err)
	}
}

func TestWSSPairRelayAndMemberAdmit(t *testing.T) {
	f := newWSSFixture(t, func(c *Config) { c.AllowPairing = true })
	trustedID := f.newIdentity()
	candidateID := f.newIdentity()
	f.addMember(t, trustedID, "Trusted Laptop")
	trusted := f.connect(t, trustedID)

	conn, _, err := f.dial(t, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	candidate, err := f.handshake(conn, candidateID, true)
	if err != nil {
		t.Fatal(err)
	}
	defer candidate.close()
	if !candidate.res.NeedsPairing {
		t.Fatal("candidate was not marked needs_pairing")
	}

	helloFields := map[uint8]any{
		1: bytes.Repeat([]byte{0x11}, 32), 2: candidateID.DeviceID,
		3: []byte(candidateID.Ed25519Public), 4: candidateID.X25519Public,
		5: bytes.Repeat([]byte{0x22}, 32),
	}
	candidate.sendControl(t, protocol.MsgPairHello, helloFields)
	got := trusted.readControl(t)
	if got.Type != protocol.MsgPairHello {
		t.Fatalf("relayed control type = %s, want PairHello", got.Type)
	}
	gotDevice, err := codec.GetBytes(got.Msg, 2)
	if err != nil || !bytes.Equal(gotDevice, candidateID.DeviceID) {
		t.Fatalf("relayed PairHello device = %x, %v", gotDevice, err)
	}

	acceptFields := map[uint8]any{
		1: []byte(trustedID.Ed25519Public), 2: trustedID.X25519Public,
		3: bytes.Repeat([]byte{0x33}, 32), 4: bytes.Repeat([]byte{0x44}, 64),
		5: []byte("wrapped key"),
	}
	trusted.sendControl(t, protocol.MsgPairAccept, acceptFields)
	got = candidate.readControl(t)
	if got.Type != protocol.MsgPairAccept {
		t.Fatalf("relayed control type = %s, want PairAccept", got.Type)
	}

	candidate.sendControl(t, protocol.MsgPairConfirm, map[uint8]any{
		1: bytes.Repeat([]byte{0x55}, 64), 2: true,
	})
	got = trusted.readControl(t)
	if got.Type != protocol.MsgPairConfirm {
		t.Fatalf("relayed control type = %s, want PairConfirm", got.Type)
	}

	// A trusted member asks the hub to admit the paired candidate. The hub
	// verifies that the admitted id derives from the supplied Ed25519 key.
	trusted.sendControl(t, protocol.MsgMemberAdmit, map[uint8]any{
		1: candidateID.DeviceID, 2: []byte(candidateID.Ed25519Public), 3: candidateID.X25519Public,
		4: "New Phone", 5: uint8(3), 6: wssCapabilities(), 7: int64(1700),
	})
	waitFor(t, func() bool {
		m, err := f.st.GetMember(context.Background(), candidateID.DeviceID)
		return err == nil && m.Active() && m.Name == "New Phone" && m.Platform == 3 && m.JoinedAtMs == 1700
	}, "MemberAdmit to create the candidate member")

	// MemberAdmit must not accept a device_id that does not derive from the
	// supplied key. The trusted sender gets an Error but no member is created.
	badID := bytes.Repeat([]byte{0x77}, 16)
	trusted.sendControl(t, protocol.MsgMemberAdmit, map[uint8]any{
		1: badID, 2: []byte(candidateID.Ed25519Public), 3: candidateID.X25519Public,
		4: "Bad", 5: uint8(0), 6: uint64(0), 7: int64(1700),
	})
	errControl := trusted.readControl(t)
	if errControl.Type != protocol.MsgError {
		t.Fatalf("bad MemberAdmit response = %s, want Error", errControl.Type)
	}
	if _, err := f.st.GetMember(context.Background(), badID); !errors.Is(err, store.ErrNotMember) {
		t.Fatalf("invalid MemberAdmit created a member: %v", err)
	}
}

func TestWSSPairRejectRoutesByDirection(t *testing.T) {
	f := newWSSFixture(t, func(c *Config) { c.AllowPairing = true })
	trustedID := f.newIdentity()
	candidateID := f.newIdentity()
	f.addMember(t, trustedID, "Trusted Laptop")
	trusted := f.connect(t, trustedID)

	conn, _, err := f.dial(t, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	candidate, err := f.handshake(conn, candidateID, true)
	if err != nil {
		t.Fatal(err)
	}
	defer candidate.close()

	cancel, err := pairing.PairRejectControl(pairing.PairReject{
		CandidateDeviceID: candidateID.DeviceID,
		InviterDeviceID:   trustedID.DeviceID,
		Reason:            pairing.PairRejectCanceled,
	})
	if err != nil {
		t.Fatal(err)
	}
	candidate.sendControl(t, cancel.Type, cancel.Msg)
	if got := trusted.readControl(t); got.Type != protocol.MsgPairReject {
		t.Fatalf("candidate PairReject relay type = %s, want PairReject", got.Type)
	}

	used, err := pairing.PairRejectControl(pairing.PairReject{
		CandidateDeviceID: candidateID.DeviceID,
		InviterDeviceID:   trustedID.DeviceID,
		Reason:            pairing.PairRejectInvitationUsed,
	})
	if err != nil {
		t.Fatal(err)
	}
	trusted.sendControl(t, used.Type, used.Msg)
	if got := candidate.readControl(t); got.Type != protocol.MsgPairReject {
		t.Fatalf("inviter PairReject relay type = %s, want PairReject", got.Type)
	}
}

func wssCapabilities() uint64 { return DefaultCapabilities }

func waitFor(t *testing.T, cond func() bool, what string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestWSSOriginParsing(t *testing.T) {
	if _, err := New(Config{Runtime: nil}); err == nil {
		t.Fatal("New(nil runtime) succeeded")
	}
	// Build a minimal valid server config through the fixture then check the
	// origin helper directly without opening sockets.
	f := newWSSFixture(t, nil)
	u, _ := url.Parse(f.wsURL)
	if !f.srv.checkOrigin(&http.Request{Host: u.Host, Header: http.Header{"Origin": []string{"http://" + u.Host}}}) {
		t.Fatal("same-host origin rejected")
	}
	if f.srv.checkOrigin(&http.Request{Host: u.Host, Header: http.Header{"Origin": []string{"null"}}}) {
		t.Fatal("null origin accepted")
	}
}
