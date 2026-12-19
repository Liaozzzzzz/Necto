package main

import (
	"bytes"
	"errors"
	"io"
	"testing"
	"time"
)

const testALPN = "necto/1"
const testExporterLabel = "necto/1/bind"

func readN(t *testing.T, b *Bridge, stream uint64, n int) []byte {
	t.Helper()
	out := make([]byte, 0, n)
	buf := make([]byte, n)
	for len(out) < n {
		read, err := b.Read(stream, buf[:n-len(out)])
		if err != nil {
			t.Fatalf("Read(%d): %v", n, err)
		}
		if read == 0 {
			t.Fatalf("Read(%d): unexpected EOF after %d bytes", n, len(out))
		}
		out = append(out, buf[:read]...)
	}
	return out
}

func TestDialStreamAndExporter(t *testing.T) {
	bridge := NewBridge()
	defer bridge.CloseAll()

	listener, addr, err := bridge.Listen("127.0.0.1:0", testALPN)
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	if listener == 0 || addr == "" {
		t.Fatalf("Listen returned listener=%d addr=%q", listener, addr)
	}

	type serverResult struct {
		conn     uint64
		stream   uint64
		exporter []byte
		err      error
	}
	server := make(chan serverResult, 1)
	go func() {
		conn, err := bridge.Accept(listener, 5*time.Second)
		if err != nil {
			server <- serverResult{err: err}
			return
		}
		stream, err := bridge.AcceptStream(conn, 5*time.Second)
		if err != nil {
			server <- serverResult{err: err}
			return
		}
		buf := make([]byte, 4)
		if _, err := io.ReadFull(streamReader{bridge: bridge, stream: stream}, buf); err != nil {
			server <- serverResult{err: err}
			return
		}
		if string(buf) != "ping" {
			server <- serverResult{err: errors.New("server read unexpected payload")}
			return
		}
		if _, err := bridge.Write(stream, []byte("pong")); err != nil {
			server <- serverResult{err: err}
			return
		}
		exporter, err := bridge.ExportKeyingMaterial(conn, testExporterLabel, 32)
		server <- serverResult{conn: conn, stream: stream, exporter: exporter, err: err}
	}()

	clientConn, err := bridge.Dial(addr, testALPN, 5*time.Second)
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	clientStream, err := bridge.OpenStream(clientConn)
	if err != nil {
		t.Fatalf("OpenStream: %v", err)
	}
	if _, err := bridge.Write(clientStream, []byte("ping")); err != nil {
		t.Fatalf("client Write: %v", err)
	}
	if got := string(readN(t, bridge, clientStream, 4)); got != "pong" {
		t.Fatalf("client read %q, want pong", got)
	}
	clientExporter, err := bridge.ExportKeyingMaterial(clientConn, testExporterLabel, 32)
	if err != nil {
		t.Fatalf("client ExportKeyingMaterial: %v", err)
	}
	result := <-server
	if result.err != nil {
		t.Fatalf("server side: %v", result.err)
	}
	if !bytes.Equal(clientExporter, result.exporter) {
		t.Fatalf("exporter mismatch: client %x server %x", clientExporter, result.exporter)
	}

	// A different exporter label must derive a different secret.
	other, err := bridge.ExportKeyingMaterial(clientConn, "necto/1/other", 32)
	if err != nil {
		t.Fatalf("other exporter: %v", err)
	}
	if bytes.Equal(other, clientExporter) {
		t.Fatal("exporter output ignored the label")
	}

	// Short reads, multiple writes and a 200 KiB payload (larger than one
	// QUIC packet) must still round-trip.
	payload := bytes.Repeat([]byte{0x5a, 0x01, 0x7f, 0x80}, 50*1024)
	writeDone := make(chan error, 1)
	go func() {
		_, writeErr := bridge.Write(clientStream, payload)
		writeDone <- writeErr
	}()
	got := readN(t, bridge, result.stream, len(payload))
	if !bytes.Equal(got, payload) {
		t.Fatal("large payload was corrupted")
	}
	if err := <-writeDone; err != nil {
		t.Fatalf("large Write: %v", err)
	}

	if err := bridge.Close(clientStream); err != nil {
		t.Fatalf("close client stream: %v", err)
	}
	if err := bridge.Close(clientStream); err != nil {
		t.Fatalf("second close must be idempotent: %v", err)
	}
	if _, err := bridge.Read(clientStream, make([]byte, 1)); !errors.Is(err, ErrBadHandle) {
		t.Fatalf("read after close = %v, want ErrBadHandle", err)
	}
}

// streamReader adapts Bridge.Read to io.Reader for test convenience.
type streamReader struct {
	bridge *Bridge
	stream uint64
}

func (r streamReader) Read(p []byte) (int, error) {
	n, err := r.bridge.Read(r.stream, p)
	if n == 0 && err == nil {
		return 0, io.EOF
	}
	return n, err
}

func TestInvalidALPNAndAddress(t *testing.T) {
	bridge := NewBridge()
	defer bridge.CloseAll()
	if _, _, err := bridge.Listen("127.0.0.1:0", ""); !errors.Is(err, ErrBadALPN) {
		t.Fatalf("Listen empty ALPN error = %v", err)
	}
	if _, err := bridge.Dial("127.0.0.1:1", "", time.Second); !errors.Is(err, ErrBadALPN) {
		t.Fatalf("Dial empty ALPN error = %v", err)
	}
	if _, err := bridge.OpenStream(424242); !errors.Is(err, ErrBadHandle) {
		t.Fatalf("OpenStream bad handle = %v", err)
	}
	if _, err := bridge.Accept(424242, time.Millisecond); !errors.Is(err, ErrBadHandle) {
		t.Fatalf("Accept bad handle = %v", err)
	}
}

func TestALPNMismatchFailsDial(t *testing.T) {
	bridge := NewBridge()
	defer bridge.CloseAll()
	_, addr, err := bridge.Listen("127.0.0.1:0", testALPN)
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	if _, err := bridge.Dial(addr, "other/alpn", 2*time.Second); err == nil {
		t.Fatal("Dial with mismatched ALPN unexpectedly succeeded")
	}
}

func TestAcceptTimeoutAndCloseAll(t *testing.T) {
	bridge := NewBridge()
	listener, _, err := bridge.Listen("127.0.0.1:0", testALPN)
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	start := time.Now()
	if _, err := bridge.Accept(listener, 50*time.Millisecond); err == nil {
		t.Fatal("Accept without a peer unexpectedly succeeded")
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("Accept timeout took %v", elapsed)
	}
	bridge.CloseAll()
	if _, err := bridge.Accept(listener, time.Millisecond); !errors.Is(err, ErrBadHandle) {
		t.Fatalf("Accept after CloseAll = %v, want ErrBadHandle", err)
	}
}
