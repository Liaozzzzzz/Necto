// Command relaybridge is a small cross-language relay interop fixture. It
// starts a real necto NAS (WSS handler + QUIC listener), a Go relay listener,
// and exposes the QUIC primitives over a localhost JSON-line TCP bridge so a
// Node/Vitest client can run the real TypeScript relay implementation against
// the real Go server instead of a TypeScript re-implementation.
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"sync"
	"time"

	quicgo "github.com/quic-go/quic-go"

	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/hub"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
	"github.com/liaozzzzzz/necto/core/store"
	"github.com/liaozzzzzz/necto/core/wss"
)

type info struct {
	Port         int    `json:"port"`
	QuicAddr     string `json:"quicAddr"`
	NasID        string `json:"nasId"`
	NasPublic    string `json:"nasPublic"`
	GroupID       string `json:"groupId"`
	TargetID     string `json:"targetId"`
	TargetPublic string `json:"targetPublic"`
	ClientEdSeed string `json:"clientEdSeed"`
	ClientXPriv  string `json:"clientXPriv"`
}

type request struct {
	ID        uint64 `json:"id"`
	Op        string `json:"op"`
	Addr      string `json:"addr,omitempty"`
	ALPN      string `json:"alpn,omitempty"`
	TimeoutMs int    `json:"timeoutMs,omitempty"`
	Handle    uint64 `json:"handle,omitempty"`
	Label     string `json:"label,omitempty"`
	Length    int    `json:"length,omitempty"`
	MaxLen    int    `json:"maxLen,omitempty"`
	Data      string `json:"data,omitempty"`
}

type response struct {
	ID     uint64 `json:"id"`
	OK     bool   `json:"ok"`
	Handle uint64 `json:"handle,omitempty"`
	Data   string `json:"data,omitempty"`
	Error  string `json:"error,omitempty"`
}

type bridgeServer struct {
	mu      sync.Mutex
	next    uint64
	conns   map[uint64]*quicgo.Conn
	streams map[uint64]*quicgo.Stream
}

func newBridgeServer() *bridgeServer {
	return &bridgeServer{conns: map[uint64]*quicgo.Conn{}, streams: map[uint64]*quicgo.Stream{}}
}

func (b *bridgeServer) alloc() uint64 {
	b.next++
	return b.next
}

func (b *bridgeServer) conn(id uint64) (*quicgo.Conn, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	c, ok := b.conns[id]
	return c, ok
}

func (b *bridgeServer) stream(id uint64) (*quicgo.Stream, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	s, ok := b.streams[id]
	return s, ok
}

func (b *bridgeServer) execute(req request) response {
	out := response{ID: req.ID}
	timeout := time.Duration(req.TimeoutMs) * time.Millisecond
	if timeout <= 0 {
		timeout = 5 * time.Second
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	switch req.Op {
	case "dial":
		conn, err := quicgo.DialAddr(ctx, req.Addr, &tls.Config{
			MinVersion: tls.VersionTLS13, InsecureSkipVerify: true, //nolint:gosec -- local interop fixture
			NextProtos: []string{req.ALPN},
		}, &quicgo.Config{
			HandshakeIdleTimeout: timeout, MaxIdleTimeout: 60 * time.Second,
			KeepAlivePeriod: 20 * time.Second, MaxIncomingStreams: 8,
		})
		if err == nil {
			select {
			case <-conn.HandshakeComplete():
			case <-ctx.Done():
				err = ctx.Err()
			}
		}
		if err != nil {
			out.Error = err.Error()
			return out
		}
		b.mu.Lock()
		h := b.alloc()
		b.conns[h] = conn
		b.mu.Unlock()
		out.OK, out.Handle = true, h
	case "openStream":
		conn, ok := b.conn(req.Handle)
		if !ok {
			out.Error = "unknown connection handle"
			return out
		}
		stream, err := conn.OpenStreamSync(ctx)
		if err != nil {
			out.Error = err.Error()
			return out
		}
		b.mu.Lock()
		h := b.alloc()
		b.streams[h] = stream
		b.mu.Unlock()
		out.OK, out.Handle = true, h
	case "export":
		conn, ok := b.conn(req.Handle)
		if !ok {
			out.Error = "unknown connection handle"
			return out
		}
		state := conn.ConnectionState()
		data, err := state.TLS.ExportKeyingMaterial(req.Label, nil, req.Length)
		if err != nil {
			out.Error = err.Error()
			return out
		}
		out.OK, out.Data = true, base64.StdEncoding.EncodeToString(data)
	case "write":
		stream, ok := b.stream(req.Handle)
		if !ok {
			out.Error = "unknown stream handle"
			return out
		}
		data, err := base64.StdEncoding.DecodeString(req.Data)
		if err != nil {
			out.Error = err.Error()
			return out
		}
		_, err = stream.Write(data)
		if err != nil {
			out.Error = err.Error()
			return out
		}
		out.OK = true
	case "read":
		stream, ok := b.stream(req.Handle)
		if !ok {
			out.Error = "unknown stream handle"
			return out
		}
		maxLen := req.MaxLen
		if maxLen <= 0 {
			maxLen = 64 * 1024
		}
		buf := make([]byte, maxLen)
		n, err := stream.Read(buf)
		if n > 0 {
			out.OK, out.Data = true, base64.StdEncoding.EncodeToString(buf[:n])
			return out
		}
		if err == nil || errors.Is(err, io.EOF) {
			// An empty data field is the bridge's EOF marker.
			out.OK = true
			return out
		}
		out.Error = err.Error()
	case "close":
		b.mu.Lock()
		conn := b.conns[req.Handle]
		stream := b.streams[req.Handle]
		delete(b.conns, req.Handle)
		delete(b.streams, req.Handle)
		b.mu.Unlock()
		switch {
		case conn != nil:
			_ = conn.CloseWithError(0, "bye")
		case stream != nil:
			_ = stream.Close()
		}
		out.OK = true
	default:
		out.Error = "unknown op " + req.Op
	}
	return out
}

func (b *bridgeServer) serveConn(conn net.Conn) {
	defer conn.Close()
	scanner := bufio.NewScanner(conn)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	var writeMu sync.Mutex
	encoder := json.NewEncoder(conn)
	for scanner.Scan() {
		var req request
		if err := json.Unmarshal(scanner.Bytes(), &req); err != nil {
			continue
		}
		go func(req request) {
			resp := b.execute(req)
			writeMu.Lock()
			_ = encoder.Encode(resp)
			writeMu.Unlock()
		}(req)
	}
}

func fixedSecret(start byte) []byte {
	out := make([]byte, 64)
	for i := range out {
		out[i] = start + byte(i)
	}
	return out
}

func mustIdentity(secret []byte) *identity.Identity {
	id, err := identity.Generate(bytes.NewReader(secret))
	if err != nil {
		panic(err)
	}
	return id
}

func main() {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	root, err := os.MkdirTemp("", "necto-relay-interop-")
	if err != nil {
		panic(err)
	}
	defer os.RemoveAll(root)
	st, err := store.Open(ctx, filepath.Join(root, "hub.db"))
	if err != nil {
		panic(err)
	}
	defer st.Close()
	ks, err := keystore.Open(ctx, filepath.Join(root, "keys.db"),
		keystore.KeyfileProvider{Path: filepath.Join(root, "master.key")})
	if err != nil {
		panic(err)
	}
	rt, err := hub.Open(ctx, hub.Options{Store: st, KeyStore: ks})
	if err != nil {
		panic(err)
	}
	defer rt.Close()

	clientSecret := fixedSecret(0x20)
	clientID := mustIdentity(clientSecret)
	targetID := mustIdentity(fixedSecret(0x70))
	for _, member := range []*identity.Identity{clientID, targetID} {
		name := "relay TS client"
		if member == targetID {
			name = "relay Go listener"
		}
		if err := st.CreateMember(ctx, store.Member{
			DeviceID: member.DeviceID, GroupID: rt.GroupID(), Name: name,
			Platform: uint8(protocol.PlatformLinux), IDPub: member.Ed25519Public,
			XPub: member.X25519Public, Capabilities: wss.DefaultCapabilities,
			JoinedAtMs: time.Now().UnixMilli(),
		}); err != nil {
			panic(err)
		}
	}
	wsHandler, err := wss.New(wss.Config{Runtime: rt, AllowPairing: false})
	if err != nil {
		panic(err)
	}
	quicServer, quicAddr, err := quictransport.Listen(quictransport.ServerConfig{
		ListenAddr: "127.0.0.1:0", Handler: wsHandler,
	})
	if err != nil {
		panic(err)
	}
	defer quicServer.Close()
	go func() { _ = quicServer.Serve(ctx) }()

	peerLookup := func(id []byte) (ed25519.PublicKey, error) {
		m, err := st.GetMember(ctx, id)
		if err != nil || !m.Active() {
			return nil, errors.New("not a member")
		}
		return append(ed25519.PublicKey(nil), m.IDPub...), nil
	}
	relayURL := "quic://" + quicAddr
	listener, err := quictransport.ListenRelay(ctx, relayURL, quictransport.RelayListenerConfig{
		Identity: targetID, ServerDeviceID: rt.DeviceID(),
		ServerPublicKey: ed25519.PublicKey(append([]byte(nil), rt.Identity().Ed25519Public...)),
		PeerLookup:      peerLookup, Capabilities: wss.DefaultCapabilities,
		GroupID: rt.GroupID(), KeyEpoch: rt.Epoch(), Rand: rand.Reader,
		HandshakeTimeout: 5 * time.Second,
	})
	if err != nil {
		panic(err)
	}
	go func() {
		for {
			peer, err := listener.Accept(ctx)
			if err != nil {
				return
			}
			go func() {
				defer peer.Close()
				for {
					msg, err := peer.ReadMessage()
					if err != nil {
						return
					}
					if msg.Kind != frame.SealedControl {
						continue
					}
					control, err := frame.DecodeControl(msg.Payload)
					if err != nil {
						continue
					}
					if control.Type == protocol.MsgPing {
						_ = peer.SendControl(protocol.MsgPong, control.Msg)
					}
				}
			}()
		}
	}()

	rpcListener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		panic(err)
	}
	defer rpcListener.Close()
	rpcAddress := rpcListener.Addr().(*net.TCPAddr)
	bridge := newBridgeServer()
	go func() {
		for {
			conn, err := rpcListener.Accept()
			if err != nil {
				return
			}
			go bridge.serveConn(conn)
		}
	}()

	enc := json.NewEncoder(os.Stdout)
	_ = enc.Encode(info{
		Port: rpcAddress.Port, QuicAddr: quicAddr,
		NasID:        hex.EncodeToString(rt.DeviceID()),
		NasPublic:    hex.EncodeToString(rt.Identity().Ed25519Public),
		GroupID:       hex.EncodeToString(rt.GroupID()),
		TargetID:     hex.EncodeToString(targetID.DeviceID),
		TargetPublic: hex.EncodeToString(targetID.Ed25519Public),
		ClientEdSeed: hex.EncodeToString(clientSecret[:32]),
		ClientXPriv:  hex.EncodeToString(clientSecret[32:]),
	})
	// Keep the fixture alive until the parent kills it.
	_, _ = io.Copy(io.Discard, bufio.NewReader(os.Stdin))
}
