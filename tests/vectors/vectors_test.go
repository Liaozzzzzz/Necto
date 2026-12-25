package vectors_test

import (
	"bufio"
	"bytes"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/chunk"
	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/codec"
	"github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/itemstate"
	"github.com/liaozzzzzz/necto/core/keygrant"
	"github.com/liaozzzzzz/necto/core/pairing"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/rotation"
	"github.com/liaozzzzzz/necto/core/transfer"
)

func mustHex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(strings.TrimSpace(s))
	if err != nil {
		t.Fatalf("bad hex %q: %v", s, err)
	}
	return b
}

func vectorLines(t *testing.T, name string) [][]string {
	t.Helper()
	f, err := os.Open(name)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var rows [][]string
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		rows = append(rows, strings.Split(line, "\t"))
	}
	if err := sc.Err(); err != nil {
		t.Fatal(err)
	}
	return rows
}

func TestContentIDVectors(t *testing.T) {
	rows := vectorLines(t, "content-id-01.txt")
	if len(rows) == 0 {
		t.Fatal("no content id vectors")
	}
	for _, row := range rows {
		if len(row) != 3 {
			t.Fatalf("bad row %q", row)
		}
		kind := mustHex(t, row[0])
		if len(kind) != 1 {
			t.Fatalf("bad kind %q", row[0])
		}
		payload := mustHex(t, row[1])
		want := strings.TrimSpace(row[2])
		got := hex.EncodeToString(ids.ContentID(kind[0], payload))
		if got != want {
			t.Errorf("ContentID(kind=%d, %x) = %s, want %s", kind[0], payload, got, want)
		}
	}
}

func TestSASVectors(t *testing.T) {
	rows := vectorLines(t, "sas-01.txt")
	if len(rows) == 0 {
		t.Fatal("no SAS vectors")
	}
	for _, row := range rows {
		if len(row) != 2 {
			t.Fatalf("bad row %q", row)
		}
		transcript := mustHex(t, row[0])
		if got := crypto.SAS(transcript); got != strings.TrimSpace(row[1]) {
			t.Errorf("SAS(%x) = %s, want %s", transcript, got, row[1])
		}
	}
}

type handshakeVector struct {
	BindingMethod   uint8  `json:"binding_method"`
	HelloBodyHex    string `json:"hello_body_hex"`
	HelloAckBodyHex string `json:"hello_ack_body_hex"`
	BindingDataHex  string `json:"binding_data_hex"`
	TranscriptHex   string `json:"transcript_hex"`
	IKMHex          string `json:"ikm_hex"`
	NonceCHex       string `json:"nonce_c_hex"`
	NonceSHex       string `json:"nonce_s_hex"`
	KC2SHex         string `json:"k_c2s_hex"`
	KS2CHex         string `json:"k_s2c_hex"`
}

func TestHandshakeVectors(t *testing.T) {
	raw, err := os.ReadFile("handshake-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v handshakeVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	hello := mustHex(t, v.HelloBodyHex)
	ack := mustHex(t, v.HelloAckBodyHex)
	method := handshake.BindingMethod(v.BindingMethod)
	transcript, err := handshake.TranscriptHash(method, hello, ack, mustHex(t, v.BindingDataHex))
	if err != nil {
		t.Fatal(err)
	}
	if got, want := hex.EncodeToString(transcript[:]), v.TranscriptHex; got != want {
		t.Fatalf("transcript = %s, want %s", got, want)
	}
	c2s, s2c, err := crypto.DeriveSessionKeys(
		mustHex(t, v.IKMHex), transcript[:], mustHex(t, v.NonceCHex), mustHex(t, v.NonceSHex))
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(c2s); got != v.KC2SHex {
		t.Errorf("k_c2s = %s, want %s", got, v.KC2SHex)
	}
	if got := hex.EncodeToString(s2c); got != v.KS2CHex {
		t.Errorf("k_s2c = %s, want %s", got, v.KS2CHex)
	}
	// The bodies must decode as the advertised handshake messages.
	for _, tc := range []struct {
		kind handshake.Kind
		body []byte
	}{{handshake.KindHello, hello}, {handshake.KindHelloAck, ack}} {
		wrapped, err := codec.Encode(map[uint8]any{1: uint8(tc.kind), 2: tc.body})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := handshake.DecodeMessage(wrapped); err != nil {
			t.Errorf("decode %s body: %v", tc.kind, err)
		}
	}
}

type frameVector struct {
	KeyHex     string `json:"key_hex"`
	NonceHex   string `json:"nonce_hex"`
	PlainHex   string `json:"plaintext_hex"`
	FrameType  uint16 `json:"frame_type"`
	Flags      uint16 `json:"flags"`
	Direction  uint8  `json:"direction"`
	PayloadHex string `json:"payload_hex"`
	WireHex    string `json:"wire_hex"`
}

func TestSealedFrameVectors(t *testing.T) {
	raw, err := os.ReadFile("frame-sealed-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v frameVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	key := mustHex(t, v.KeyHex)
	nonce := mustHex(t, v.NonceHex)
	plain := mustHex(t, v.PlainHex)
	method := frame.Type(v.FrameType)
	flags := v.Flags
	f, err := frame.SealPayload(key, method, flags, plain, v.Direction, bytes.NewReader(nonce))
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(f.Payload); got != v.PayloadHex {
		t.Fatalf("payload = %s, want %s", got, v.PayloadHex)
	}
	wire, err := frame.EncodeFrame(f)
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(wire); got != v.WireHex {
		t.Fatalf("wire = %s, want %s", got, v.WireHex)
	}
	bin, err := os.ReadFile("frame-sealed-01.bin")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(bin, wire) {
		t.Fatal("frame-sealed-01.bin differs from computed wire frame")
	}
	decoded, err := frame.DecodeFrame(bin)
	if err != nil {
		t.Fatal(err)
	}
	got, err := frame.OpenPayload(key, decoded, v.Direction)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, plain) {
		t.Fatalf("decrypted = %x, want %x", got, plain)
	}
}

type clipPutVector struct {
	EventIDHex   string  `json:"event_id_hex"`
	OriginHex    string  `json:"origin_hex"`
	OriginIDHex  string  `json:"origin_id_hex"`
	Seq          uint64  `json:"seq"`
	CreatedAtMs  int64   `json:"created_at_ms"`
	ContentHex   string  `json:"content_hex"`
	ContentIDHex string  `json:"content_id_hex"`
	Kind         uint8   `json:"kind"`
	Preview      *string `json:"preview"`
	Mime         *string `json:"mime"`
	Pinned       bool    `json:"pinned"`
	TTLMs        uint64  `json:"ttl_ms"`
	Schema       uint8   `json:"schema"`
	BodyHex      string  `json:"body_hex"`
}

func readClipPutVector(t *testing.T, name string) (clipPutVector, clipboard.ClipPut) {
	t.Helper()
	raw, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	var v clipPutVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	content := mustHex(t, v.ContentHex)
	c := clipboard.ClipPut{
		EventID:     mustHex(t, v.EventIDHex),
		Origin:      mustHex(t, v.OriginHex),
		OriginID:    mustHex(t, v.OriginIDHex),
		Seq:         v.Seq,
		CreatedAtMs: v.CreatedAtMs,
		ContentID:   mustHex(t, v.ContentIDHex),
		Kind:        protocol.ClipKind(v.Kind),
		Payload:     clipboard.PayloadRef{Inline: content, Len: uint64(len(content))},
		Preview:     v.Preview,
		Mime:        v.Mime,
		Pinned:      v.Pinned,
		TTLMs:       v.TTLMs,
		Ts:          v.CreatedAtMs,
		Schema:      v.Schema,
	}
	if !bytes.Equal(c.ContentID, ids.ContentID(v.Kind, content)) {
		t.Fatal("vector content_id is not ContentId(kind, content)")
	}
	return v, c
}

func TestClipPutCBORVector(t *testing.T) {
	v, c := readClipPutVector(t, "cbor-01.json")
	body, err := c.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(body); got != v.BodyHex {
		t.Fatalf("ClipPut body = %s\nwant %s", got, v.BodyHex)
	}
	wantBin, err := os.ReadFile("cbor-01.bin")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(body, wantBin) {
		t.Fatal("cbor-01.bin differs from computed ClipPut body")
	}
	hexFile, err := os.ReadFile("cbor-01.hex")
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.TrimSpace(string(hexFile)); got != v.BodyHex {
		t.Fatalf("cbor-01.hex = %s, want %s", got, v.BodyHex)
	}
	got, err := clipboard.DecodeClipPut(body)
	if err != nil {
		t.Fatal(err)
	}
	if got.Seq != c.Seq || got.CreatedAtMs != c.CreatedAtMs ||
		!bytes.Equal(got.ContentID, c.ContentID) || got.Kind != c.Kind ||
		!bytes.Equal(got.Payload.Inline, c.Payload.Inline) ||
		got.Preview == nil || c.Preview == nil || *got.Preview != *c.Preview {
		t.Fatalf("decoded ClipPut differs: %#v", got)
	}
	if got.Mime == nil || c.Mime == nil || *got.Mime != *c.Mime {
		t.Fatalf("decoded Mime differs: %v", got.Mime)
	}
}

func TestHTMLClipPutCBORVector(t *testing.T) {
	v, c := readClipPutVector(t, "clip-html-01.json")
	if c.Kind != protocol.KindHTML {
		t.Fatalf("HTML vector kind = %d", c.Kind)
	}
	body, err := c.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(body); got != v.BodyHex {
		t.Fatalf("HTML ClipPut body = %s\nwant %s", got, v.BodyHex)
	}
	wantBin, err := os.ReadFile("clip-html-01.bin")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(body, wantBin) {
		t.Fatal("clip-html-01.bin differs from computed HTML ClipPut body")
	}
	got, err := clipboard.DecodeClipPut(body)
	if err != nil {
		t.Fatal(err)
	}
	if got.Kind != protocol.KindHTML || got.Seq != c.Seq || got.CreatedAtMs != c.CreatedAtMs ||
		!bytes.Equal(got.ContentID, c.ContentID) || !bytes.Equal(got.Payload.Inline, c.Payload.Inline) ||
		got.Mime == nil || *got.Mime != *c.Mime || got.Preview == nil || *got.Preview != *c.Preview {
		t.Fatalf("decoded HTML ClipPut differs: %#v", got)
	}
}

func TestAdditionalInlineClipPutVectors(t *testing.T) {
	for _, tc := range []struct {
		name string
		kind protocol.ClipKind
	}{
		{name: "clip-png-01", kind: protocol.KindImagePNG},
		{name: "clip-rtf-01", kind: protocol.KindRTF},
	} {
		t.Run(tc.name, func(t *testing.T) {
			v, c := readClipPutVector(t, tc.name+".json")
			if c.Kind != tc.kind {
				t.Fatalf("vector kind = %d, want %d", c.Kind, tc.kind)
			}
			body, err := c.Encode()
			if err != nil {
				t.Fatal(err)
			}
			if got := hex.EncodeToString(body); got != v.BodyHex {
				t.Fatalf("body = %s, want %s", got, v.BodyHex)
			}
			wantBin, err := os.ReadFile(tc.name + ".bin")
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(body, wantBin) {
				t.Fatal("binary vector differs from computed body")
			}
			got, err := clipboard.DecodeClipPut(body)
			if err != nil {
				t.Fatal(err)
			}
			if got.Kind != c.Kind || !bytes.Equal(got.Payload.Inline, c.Payload.Inline) ||
				!bytes.Equal(got.ContentID, c.ContentID) || got.Preview == nil || *got.Preview != *c.Preview {
				t.Fatalf("decoded rich ClipPut differs: %#v", got)
			}
		})
	}
}

type clipAckVector struct {
	EventIDHex string  `json:"event_id_hex"`
	OriginHex  string  `json:"origin_hex"`
	Seq        uint64  `json:"seq"`
	Result     uint8   `json:"result"`
	Reason     *string `json:"reason"`
	AppliedAt  int64   `json:"applied_at_ms"`
	BodyHex    string  `json:"body_hex"`
}

func TestClipAckCBORVector(t *testing.T) {
	raw, err := os.ReadFile("clipack-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v clipAckVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	ack := clipboard.ClipAck{
		EventID: mustHex(t, v.EventIDHex), Origin: mustHex(t, v.OriginHex), Seq: v.Seq,
		Result: clipboard.AckResult(v.Result), Reason: v.Reason, AppliedAtMs: v.AppliedAt,
	}
	body, err := ack.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(body); got != v.BodyHex {
		t.Fatalf("ClipAck body = %s, want %s", got, v.BodyHex)
	}
	wantBin, err := os.ReadFile("clipack-01.bin")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(body, wantBin) {
		t.Fatal("clipack-01.bin differs from computed ClipAck body")
	}
	got, err := clipboard.DecodeClipAck(body)
	if err != nil {
		t.Fatal(err)
	}
	if got.Seq != ack.Seq || got.Result != ack.Result || got.AppliedAtMs != ack.AppliedAtMs ||
		!bytes.Equal(got.EventID, ack.EventID) || !bytes.Equal(got.Origin, ack.Origin) ||
		got.Reason == nil || ack.Reason == nil || *got.Reason != *ack.Reason {
		t.Fatalf("decoded ClipAck differs: %#v", got)
	}
}

type envelopeVector struct {
	SenderSeedHex string   `json:"sender_seed_hex"`
	SenderPubHex  string   `json:"sender_pub_hex"`
	SenderIDHex   string   `json:"sender_device_id_hex"`
	GroupKeyHex   string   `json:"group_key_hex"`
	NonceHex      string   `json:"nonce_hex"`
	GroupIDHex    string   `json:"group_id_hex"`
	Epoch         uint32   `json:"epoch"`
	MsgIDHex      string   `json:"msg_id_hex"`
	SentAtMs      int64    `json:"sent_at_ms"`
	TTLMs         uint64   `json:"ttl_ms"`
	RecipientsHex []string `json:"recipients_hex"`
	BodyType      uint16   `json:"body_type"`
	MsgBodyHex    string   `json:"msg_body_hex"`
	EnvelopeHex   string   `json:"envelope_hex"`
}

func TestEnvelopeVector(t *testing.T) {
	raw, err := os.ReadFile("envelope-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v envelopeVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	priv := ed25519.NewKeyFromSeed(mustHex(t, v.SenderSeedHex))
	pub := priv.Public().(ed25519.PublicKey)
	if got := hex.EncodeToString(pub); got != v.SenderPubHex {
		t.Fatalf("sender pub = %s, want %s", got, v.SenderPubHex)
	}
	deviceID, err := ids.DeviceID(pub)
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(deviceID); got != v.SenderIDHex {
		t.Fatalf("sender device_id = %s, want %s", got, v.SenderIDHex)
	}
	var recipients [][]byte
	for _, r := range v.RecipientsHex {
		recipients = append(recipients, mustHex(t, r))
	}
	header := envelope.Header{
		Version:    1,
		GroupID:    mustHex(t, v.GroupIDHex),
		Epoch:      v.Epoch,
		Sender:     deviceID,
		MsgID:      mustHex(t, v.MsgIDHex),
		SentAtMs:   v.SentAtMs,
		TTLMs:      v.TTLMs,
		Recipients: recipients,
		BodyType:   protocol.MessageType(v.BodyType),
	}
	msgBody := mustHex(t, v.MsgBodyHex)
	env, err := envelope.SealCBOR(header, mustHex(t, v.GroupKeyHex), priv, msgBody, bytes.NewReader(mustHex(t, v.NonceHex)))
	if err != nil {
		t.Fatal(err)
	}
	wire, err := env.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(wire); got != v.EnvelopeHex {
		t.Fatalf("envelope = %s\nwant %s", got, v.EnvelopeHex)
	}
	wantBin, err := os.ReadFile("envelope-01.bin")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(wire, wantBin) {
		t.Fatal("envelope-01.bin differs from computed envelope")
	}
	decoded, err := envelope.Decode(wantBin)
	if err != nil {
		t.Fatal(err)
	}
	opened, err := decoded.Open(mustHex(t, v.GroupKeyHex), pub)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(opened.MsgBytes, msgBody) {
		t.Fatal("opened message body differs")
	}
	if _, err := clipboard.DecodeClipPut(opened.MsgBytes); err != nil {
		t.Fatalf("opened message is not a valid ClipPut: %v", err)
	}
}

type pairingVector struct {
	GroupIDHex       string `json:"group_id_hex"`
	CSeedReaderHex   string `json:"c_identity_seed_reader_hex"`
	TSeedReaderHex   string `json:"t_identity_seed_reader_hex"`
	NonceCHex        string `json:"nonce_c_hex"`
	NonceSHex        string `json:"nonce_s_hex"`
	JoinTokenHex     string `json:"join_token_hex"`
	JoinTokenHashHex string `json:"join_token_hash_hex"`
	TranscriptHex    string `json:"transcript_hex"`
	SAS              string `json:"sas"`
	ConfirmCHex      string `json:"confirm_c_hex"`
	ConfirmTHex      string `json:"confirm_t_hex"`
	PairHelloHex     string `json:"pair_hello_hex"`
	PairConfirmHex   string `json:"pair_confirm_hex"`
}

func TestPairingVector(t *testing.T) {
	raw, err := os.ReadFile("pairing-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v pairingVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	c, err := identity.Generate(bytes.NewReader(mustHex(t, v.CSeedReaderHex)))
	if err != nil {
		t.Fatal(err)
	}
	s, err := identity.Generate(bytes.NewReader(mustHex(t, v.TSeedReaderHex)))
	if err != nil {
		t.Fatal(err)
	}
	token := mustHex(t, v.JoinTokenHex)
	tokenHash := pairing.JoinTokenHash(token)
	if got := hex.EncodeToString(tokenHash[:]); got != v.JoinTokenHashHex {
		t.Fatalf("join_token_hash = %s, want %s", got, v.JoinTokenHashHex)
	}
	in := pairing.TranscriptInput{
		GroupID:       mustHex(t, v.GroupIDHex),
		CDeviceID:     c.DeviceID,
		CIDPub:        c.Ed25519Public,
		CXPub:         c.X25519Public,
		TDeviceID:     s.DeviceID,
		TIDPub:        s.Ed25519Public,
		TXPub:         s.X25519Public,
		NonceC:        mustHex(t, v.NonceCHex),
		NonceS:        mustHex(t, v.NonceSHex),
		JoinTokenHash: tokenHash[:],
	}
	transcript, err := pairing.Transcript(in)
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(transcript[:]); got != v.TranscriptHex {
		t.Fatalf("transcript = %s, want %s", got, v.TranscriptHex)
	}
	if got := pairing.SAS(transcript); got != v.SAS {
		t.Fatalf("SAS = %s, want %s", got, v.SAS)
	}
	sigC, err := pairing.Confirm(c.Ed25519Private, transcript)
	if err != nil {
		t.Fatal(err)
	}
	sigT, err := pairing.Confirm(s.Ed25519Private, transcript)
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(sigC) != v.ConfirmCHex || hex.EncodeToString(sigT) != v.ConfirmTHex {
		t.Fatalf("confirmation signatures differ from vector")
	}
	if !pairing.VerifyConfirm(c.Ed25519Public, transcript, sigC) ||
		!pairing.VerifyConfirm(s.Ed25519Public, transcript, sigT) {
		t.Fatal("pairing confirmation signatures do not verify")
	}
	// PairHello and PairConfirm wire bodies.
	hello := pairing.PairHello{
		JoinToken: token, DeviceID: c.DeviceID, IDPub: c.Ed25519Public,
		XPub: c.X25519Public, Nonce: in.NonceC,
	}
	helloBytes, err := pairing.EncodePairHello(hello)
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(helloBytes) != v.PairHelloHex {
		t.Fatalf("PairHello = %x, want %s", helloBytes, v.PairHelloHex)
	}
	confirm := pairing.PairConfirm{Confirm: sigC, Ack: true}
	confirmBytes, err := pairing.EncodePairConfirm(confirm)
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(confirmBytes) != v.PairConfirmHex {
		t.Fatalf("PairConfirm = %x, want %s", confirmBytes, v.PairConfirmHex)
	}
	if got, err := pairing.DecodePairHello(helloBytes); err != nil || !bytes.Equal(got.Nonce, in.NonceC) {
		t.Fatalf("DecodePairHello = %#v, %v", got, err)
	}
	if got, err := pairing.DecodePairConfirm(confirmBytes); err != nil || !got.Ack {
		t.Fatalf("DecodePairConfirm = %#v, %v", got, err)
	}
}

type cidVector struct {
	GroupKeyHex   string `json:"group_key_hex"`
	TransferIDHex string `json:"transfer_id_hex"`
	Index         uint32 `json:"index"`
	Offset        uint64 `json:"offset"`
	PlainLen      uint32 `json:"plain_len"`
	CIDHex        string `json:"cid_hex"`
	ChunkKeyHex   string `json:"chunk_key_hex"`
	AADHex        string `json:"aad_hex"`
	CiphertextLen int    `json:"ciphertext_len"`
	ChunkIDHex    string `json:"chunk_id_hex"`
}

func TestChunkCIDVector(t *testing.T) {
	raw, err := os.ReadFile("cid-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v cidVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	plain := make([]byte, v.PlainLen)
	for i := range plain {
		plain[i] = byte(i)
	}
	sealed, err := chunk.Seal(mustHex(t, v.GroupKeyHex), mustHex(t, v.TransferIDHex), v.Index, v.Offset, plain)
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(sealed.CID); got != v.CIDHex {
		t.Fatalf("cid = %s, want %s", got, v.CIDHex)
	}
	if got := hex.EncodeToString(sealed.ChunkID); got != v.ChunkIDHex {
		t.Fatalf("chunk_id = %s, want %s", got, v.ChunkIDHex)
	}
	if len(sealed.Ciphertext) != v.CiphertextLen {
		t.Fatalf("ciphertext length = %d, want %d", len(sealed.Ciphertext), v.CiphertextLen)
	}
	ck, err := crypto.DeriveChunkKey(mustHex(t, v.GroupKeyHex), sealed.CID)
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(ck); got != v.ChunkKeyHex {
		t.Fatalf("chunk key = %s, want %s", got, v.ChunkKeyHex)
	}
	aad, err := chunk.AAD(mustHex(t, v.TransferIDHex), v.Index, v.Offset, uint32(len(sealed.Ciphertext)))
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(aad); got != v.AADHex {
		t.Fatalf("AAD = %s, want %s", got, v.AADHex)
	}
	bin, err := os.ReadFile("cid-01.bin")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(bin, sealed.Ciphertext) {
		t.Fatal("cid-01.bin differs from computed ciphertext")
	}
	hexFile, err := os.ReadFile("cid-01.hex")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(mustHex(t, string(hexFile)), sealed.Ciphertext) {
		t.Fatal("cid-01.hex differs from computed ciphertext")
	}
	back, err := chunk.Open(mustHex(t, v.GroupKeyHex), mustHex(t, v.TransferIDHex), v.Index, v.Offset,
		sealed.Ciphertext, sealed.CID, sealed.PlainLen)
	if err != nil || !bytes.Equal(back, plain) {
		t.Fatalf("Open vector chunk = %v bytes, %v", len(back), err)
	}
}

type keyGrantEntry struct {
	Epoch  uint32 `json:"epoch"`
	KeyHex string `json:"key_hex"`
}

type keyGrantVector struct {
	RecipientSeedReaderHex string          `json:"recipient_seed_reader_hex"`
	RecipientDeviceIDHex   string          `json:"recipient_device_id_hex"`
	RecipientXPubHex       string          `json:"recipient_x_pub_hex"`
	GroupIDHex             string          `json:"group_id_hex"`
	Epoch                  uint32          `json:"epoch"`
	Entries                []keyGrantEntry `json:"entries"`
	RandomReaderHex        string          `json:"random_reader_hex"`
	IssuedAtMs             int64           `json:"issued_at_ms"`
	GrantHex               string          `json:"grant_hex"`
	KEMHex                 string          `json:"kem_hex"`
	NonceHex               string          `json:"nonce_hex"`
	GrantIDHex             string          `json:"grant_id_hex"`
	KeyAckHex              string          `json:"key_ack_hex"`
}

func TestKeyGrantVector(t *testing.T) {
	raw, err := os.ReadFile("keygrant-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v keyGrantVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	recipient, err := identity.Generate(bytes.NewReader(mustHex(t, v.RecipientSeedReaderHex)))
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(recipient.DeviceID); got != v.RecipientDeviceIDHex {
		t.Fatalf("recipient device_id = %s, want %s", got, v.RecipientDeviceIDHex)
	}
	if got := hex.EncodeToString(recipient.X25519Public); got != v.RecipientXPubHex {
		t.Fatalf("recipient x_pub = %s, want %s", got, v.RecipientXPubHex)
	}
	entries := make([]keygrant.KeyEntry, len(v.Entries))
	for i, e := range v.Entries {
		entries[i] = keygrant.KeyEntry{Epoch: e.Epoch, Key: mustHex(t, e.KeyHex)}
	}
	g, err := keygrant.Seal(bytes.NewReader(mustHex(t, v.RandomReaderHex)),
		mustHex(t, v.GroupIDHex), recipient.DeviceID, recipient.X25519Public,
		v.Epoch, entries, v.IssuedAtMs)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := g.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(wire); got != v.GrantHex {
		t.Fatalf("grant bytes = %s\nwant %s", got, v.GrantHex)
	}
	if got := hex.EncodeToString(g.KEM); got != v.KEMHex {
		t.Fatalf("kem = %s, want %s", got, v.KEMHex)
	}
	if got := hex.EncodeToString(g.Nonce); got != v.NonceHex {
		t.Fatalf("nonce = %s, want %s", got, v.NonceHex)
	}
	if got, err := g.ID(); err != nil || hex.EncodeToString(got) != v.GrantIDHex {
		t.Fatalf("grant_id = %x, want %s (%v)", got, v.GrantIDHex, err)
	}
	ack, err := g.Ack()
	if err != nil {
		t.Fatal(err)
	}
	ackBytes, err := ack.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(ackBytes); got != v.KeyAckHex {
		t.Fatalf("KeyAck = %s, want %s", got, v.KeyAckHex)
	}
	decoded, err := keygrant.Decode(wire)
	if err != nil {
		t.Fatal(err)
	}
	opened, err := decoded.Open(recipient.X25519Private)
	if err != nil {
		t.Fatal(err)
	}
	if len(opened) != len(entries) {
		t.Fatalf("opened %d entries, want %d", len(opened), len(entries))
	}
	for i := range entries {
		if opened[i].Epoch != entries[i].Epoch || !bytes.Equal(opened[i].Key, entries[i].Key) {
			t.Fatalf("entry %d differs: %#v", i, opened[i])
		}
	}
}

type pairWrapVector struct {
	CSeedReaderHex  string          `json:"c_identity_seed_reader_hex"`
	TSeedReaderHex  string          `json:"t_identity_seed_reader_hex"`
	GroupIDHex      string          `json:"group_id_hex"`
	Epoch           uint32          `json:"epoch"`
	Entries         []keyGrantEntry `json:"entries"`
	RandomReaderHex string          `json:"random_reader_hex"`
	IssuedAtMs      int64           `json:"issued_at_ms"`
	WrapHex         string          `json:"wrap_hex"`
	CTHex           string          `json:"ct_hex"`
	NonceHex        string          `json:"nonce_hex"`
}

func TestPairWrapVector(t *testing.T) {
	raw, err := os.ReadFile("pairwrap-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v pairWrapVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	c, err := identity.Generate(bytes.NewReader(mustHex(t, v.CSeedReaderHex)))
	if err != nil {
		t.Fatal(err)
	}
	s, err := identity.Generate(bytes.NewReader(mustHex(t, v.TSeedReaderHex)))
	if err != nil {
		t.Fatal(err)
	}
	entries := make([]keygrant.KeyEntry, len(v.Entries))
	for i, e := range v.Entries {
		entries[i] = keygrant.KeyEntry{Epoch: e.Epoch, Key: mustHex(t, e.KeyHex)}
	}
	w, err := pairing.SealWrap(bytes.NewReader(mustHex(t, v.RandomReaderHex)),
		mustHex(t, v.GroupIDHex), c.DeviceID, s.DeviceID,
		c.X25519Public, s.X25519Private, v.Epoch, entries, v.IssuedAtMs)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := w.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(wire); got != v.WrapHex {
		t.Fatalf("wrap = %s\nwant %s", got, v.WrapHex)
	}
	if hex.EncodeToString(w.CT) != v.CTHex || hex.EncodeToString(w.Nonce) != v.NonceHex {
		t.Fatalf("wrap ct/nonce differ from vector")
	}
	got, err := pairing.DecodePairWrap(wire)
	if err != nil {
		t.Fatal(err)
	}
	opened, err := got.Open(mustHex(t, v.GroupIDHex), c.DeviceID, s.DeviceID, c.X25519Private, s.X25519Public)
	if err != nil {
		t.Fatal(err)
	}
	if len(opened) != len(entries) {
		t.Fatalf("opened %d entries, want %d", len(opened), len(entries))
	}
	for i := range entries {
		if opened[i].Epoch != entries[i].Epoch || !bytes.Equal(opened[i].Key, entries[i].Key) {
			t.Fatalf("entry %d differs", i)
		}
	}
}

type rotationVector struct {
	GroupIDHex         string `json:"group_id_hex"`
	RevokedDeviceIDHex string `json:"revoked_device_id_hex"`
	Rotate             struct {
		Epoch         uint32 `json:"epoch"`
		PreviousEpoch uint32 `json:"previous_epoch"`
		IssuedAtMs    int64  `json:"issued_at_ms"`
		Reason        uint8  `json:"reason"`
		BodyHex       string `json:"body_hex"`
	} `json:"rotate"`
	Revoke struct {
		Epoch         uint32 `json:"epoch"`
		PreviousEpoch uint32 `json:"previous_epoch"`
		IssuedAtMs    int64  `json:"issued_at_ms"`
		Reason        uint8  `json:"reason"`
		BodyHex       string `json:"body_hex"`
	} `json:"revoke"`
}

func TestRotationVectors(t *testing.T) {
	raw, err := os.ReadFile("rotation-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v rotationVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	rot := rotation.Rotate{
		GroupID: mustHex(t, v.GroupIDHex), Epoch: v.Rotate.Epoch,
		PreviousEpoch: v.Rotate.PreviousEpoch, IssuedAtMs: v.Rotate.IssuedAtMs,
		Reason: rotation.Reason(v.Rotate.Reason),
	}
	gotRot, err := rot.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(gotRot); got != v.Rotate.BodyHex {
		t.Fatalf("KeyRotate = %s\nwant %s", got, v.Rotate.BodyHex)
	}
	decodedRot, err := rotation.DecodeRotate(gotRot)
	if err != nil || !reflect.DeepEqual(decodedRot, rot) {
		t.Fatalf("DecodeRotate = %+v, %v", decodedRot, err)
	}

	rev := rotation.Revoke{
		GroupID: mustHex(t, v.GroupIDHex), DeviceID: mustHex(t, v.RevokedDeviceIDHex),
		Epoch: v.Revoke.Epoch, PreviousEpoch: v.Revoke.PreviousEpoch,
		IssuedAtMs: v.Revoke.IssuedAtMs, Reason: rotation.Reason(v.Revoke.Reason),
	}
	gotRev, err := rev.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(gotRev); got != v.Revoke.BodyHex {
		t.Fatalf("Revoke = %s\nwant %s", got, v.Revoke.BodyHex)
	}
	decodedRev, err := rotation.DecodeRevoke(gotRev)
	if err != nil || !reflect.DeepEqual(decodedRev, rev) {
		t.Fatalf("DecodeRevoke = %+v, %v", decodedRev, err)
	}
}

type firstTimeHandshakeVector struct {
	CSeedReaderHex  string `json:"c_seed_reader_hex"`
	SSeedReaderHex  string `json:"s_seed_reader_hex"`
	BindingMethod   uint8  `json:"binding_method"`
	CapabilitiesC   uint64 `json:"capabilities_c"`
	CapabilitiesS   uint64 `json:"capabilities_s"`
	ServerTimeMs    int64  `json:"server_time_ms"`
	GroupIDHex      string `json:"group_id_hex"`
	NonceCHex       string `json:"nonce_c_hex"`
	NonceSHex       string `json:"nonce_s_hex"`
	BindingDataHex  string `json:"binding_data_hex"`
	IKMHex          string `json:"ikm_hex"`
	HelloBodyHex    string `json:"hello_body_hex"`
	HelloAckBodyHex string `json:"hello_ack_body_hex"`
	TranscriptHex   string `json:"transcript_hex"`
	KC2SHex         string `json:"k_c2s_hex"`
	KS2CHex         string `json:"k_s2c_hex"`
}

type pairingURIVector struct {
	InviterSeedReaderHex string          `json:"inviter_identity_seed_reader_hex"`
	GroupIDHex           string          `json:"group_id_hex"`
	KeyEntries           []keyGrantEntry `json:"key_entries"`
	CurrentEpoch         uint32          `json:"current_epoch"`
	InvitationRandReader string          `json:"invitation_rand_reader_hex"`
	NowMs                int64           `json:"now_ms"`
	TTLMs                int64           `json:"ttl_ms"`
	URIOptions           struct {
		Host           string `json:"host"`
		WebPort        uint16 `json:"web_port"`
		QUICPort       uint16 `json:"quic_port"`
		FingerprintHex string `json:"fingerprint_hex"`
	} `json:"uri_options"`
	InviterDeviceIDHex string `json:"inviter_device_id_hex"`
	TokenHex           string `json:"token_hex"`
	ExpiresAtMs        int64  `json:"expires_at_ms"`
	URI                string `json:"uri"`
}

func TestPairingURIVector(t *testing.T) {
	raw, err := os.ReadFile("pairing-uri-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v pairingURIVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	inviter, err := identity.Generate(bytes.NewReader(mustHex(t, v.InviterSeedReaderHex)))
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(inviter.DeviceID) != v.InviterDeviceIDHex {
		t.Fatalf("inviter device_id = %x", inviter.DeviceID)
	}
	entries := make([]keygrant.KeyEntry, len(v.KeyEntries))
	for i, e := range v.KeyEntries {
		entries[i] = keygrant.KeyEntry{Epoch: e.Epoch, Key: mustHex(t, e.KeyHex)}
	}
	now := time.UnixMilli(v.NowMs)
	inv, token, err := pairing.NewInvitation(pairing.InvitationConfig{
		Identity: inviter, GroupID: mustHex(t, v.GroupIDHex), KeyEntries: entries,
		Epoch: v.CurrentEpoch, TTL: time.Duration(v.TTLMs) * time.Millisecond,
		Now: func() time.Time { return now }, Rand: bytes.NewReader(mustHex(t, v.InvitationRandReader)),
	})
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(token) != v.TokenHex || inv.ExpiresAtMs() != v.ExpiresAtMs {
		t.Fatalf("token/expiry = %x/%d", token, inv.ExpiresAtMs())
	}
	uri, err := inv.URI(token, pairing.URIOptions{
		Host: v.URIOptions.Host, WebPort: v.URIOptions.WebPort, QUICPort: v.URIOptions.QUICPort,
		Fingerprint: mustHex(t, v.URIOptions.FingerprintHex),
	})
	if err != nil {
		t.Fatal(err)
	}
	if uri != v.URI {
		t.Fatalf("URI = %s\nwant %s", uri, v.URI)
	}
	parsed, err := pairing.ParseURI(uri)
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(parsed.GroupID) != v.GroupIDHex ||
		hex.EncodeToString(parsed.InviterDeviceID) != v.InviterDeviceIDHex ||
		hex.EncodeToString(parsed.Token) != v.TokenHex ||
		parsed.ExpiresAtMs != v.ExpiresAtMs || parsed.Host != v.URIOptions.Host ||
		parsed.WebPort != v.URIOptions.WebPort || parsed.QUICPort != v.URIOptions.QUICPort ||
		hex.EncodeToString(parsed.Fingerprint) != v.URIOptions.FingerprintHex {
		t.Fatalf("parsed URI = %+v", parsed)
	}
}

func TestFirstTimeHandshakeVector(t *testing.T) {
	raw, err := os.ReadFile("handshake-firsttime-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v firstTimeHandshakeVector
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	c, err := identity.Generate(bytes.NewReader(mustHex(t, v.CSeedReaderHex)))
	if err != nil {
		t.Fatal(err)
	}
	s, err := identity.Generate(bytes.NewReader(mustHex(t, v.SSeedReaderHex)))
	if err != nil {
		t.Fatal(err)
	}
	hello := handshake.Hello{
		DeviceID: c.DeviceID, MinVersion: 1, MaxVersion: 1,
		Capabilities: v.CapabilitiesC, Nonce: mustHex(t, v.NonceCHex),
		IDPub: c.Ed25519Public,
	}
	ack := handshake.HelloAck{
		DeviceID: s.DeviceID, ChosenVersion: 1, Capabilities: v.CapabilitiesS,
		Nonce: mustHex(t, v.NonceSHex), ServerTimeMs: v.ServerTimeMs,
		NeedsPairing: true, GroupID: mustHex(t, v.GroupIDHex),
		IDPub: s.Ed25519Public,
	}
	hb, err := handshake.EncodeBody(handshake.KindHello, hello)
	if err != nil {
		t.Fatal(err)
	}
	ab, err := handshake.EncodeBody(handshake.KindHelloAck, ack)
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(hb) != v.HelloBodyHex {
		t.Fatalf("Hello body = %x, want %s", hb, v.HelloBodyHex)
	}
	if hex.EncodeToString(ab) != v.HelloAckBodyHex {
		t.Fatalf("HelloAck body = %x, want %s", ab, v.HelloAckBodyHex)
	}
	tr, err := handshake.TranscriptHash(handshake.BindingMethod(v.BindingMethod),
		hb, ab, mustHex(t, v.BindingDataHex))
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(tr[:]) != v.TranscriptHex {
		t.Fatalf("transcript = %x, want %s", tr, v.TranscriptHex)
	}
	c2s, s2c, err := crypto.DeriveSessionKeys(mustHex(t, v.IKMHex), tr[:],
		hello.Nonce, ack.Nonce)
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(c2s) != v.KC2SHex || hex.EncodeToString(s2c) != v.KS2CHex {
		t.Fatal("first-time session keys differ from vector")
	}
	for _, tc := range []struct {
		kind handshake.Kind
		body []byte
	}{{handshake.KindHello, hb}, {handshake.KindHelloAck, ab}} {
		wrapped, err := codec.Encode(map[uint8]any{1: uint8(tc.kind), 2: tc.body})
		if err != nil {
			t.Fatal(err)
		}
		msg, err := handshake.DecodeMessage(wrapped)
		if err != nil {
			t.Fatalf("decode %s: %v", tc.kind, err)
		}
		switch body := msg.Body.(type) {
		case handshake.Hello:
			if !bytes.Equal(body.IDPub, c.Ed25519Public) {
				t.Fatal("decoded Hello.id_pub differs")
			}
		case handshake.HelloAck:
			if !body.NeedsPairing || !bytes.Equal(body.IDPub, s.Ed25519Public) {
				t.Fatal("decoded HelloAck pairing fields differ")
			}
		default:
			t.Fatalf("unexpected %T", msg.Body)
		}
	}
}

func TestRelayFrameVectors(t *testing.T) {
	raw, err := os.ReadFile("relay-open-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var openVector struct {
		TargetHex string `json:"target_device_hex"`
		StreamID  uint64 `json:"stream_id"`
		BodyHex   string `json:"body_hex"`
	}
	if err := json.Unmarshal(raw, &openVector); err != nil {
		t.Fatal(err)
	}
	open, err := frame.DecodeRelayOpen(mustHex(t, openVector.BodyHex))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(open.TargetDevice, mustHex(t, openVector.TargetHex)) || open.StreamID != openVector.StreamID {
		t.Fatalf("RelayOpen vector = %+v", open)
	}
	body, err := open.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(body); got != openVector.BodyHex {
		t.Fatalf("RelayOpen body = %s, want %s", got, openVector.BodyHex)
	}

	raw, err = os.ReadFile("relay-opened-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var openedVector struct {
		StreamID uint64 `json:"stream_id"`
		OK       bool   `json:"ok"`
		Reason   string `json:"reason"`
		BodyHex  string `json:"body_hex"`
	}
	if err := json.Unmarshal(raw, &openedVector); err != nil {
		t.Fatal(err)
	}
	opened, err := frame.DecodeRelayOpened(mustHex(t, openedVector.BodyHex))
	if err != nil {
		t.Fatal(err)
	}
	if opened.StreamID != openedVector.StreamID || opened.OK != openedVector.OK ||
		opened.Reason == nil || *opened.Reason != openedVector.Reason {
		t.Fatalf("RelayOpened vector = %+v", opened)
	}
	wantOpened := frame.RelayOpened{StreamID: openedVector.StreamID, OK: openedVector.OK, Reason: &openedVector.Reason}
	encoded, err := wantOpened.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(encoded); got != openedVector.BodyHex {
		t.Fatalf("RelayOpened body = %s, want %s", got, openedVector.BodyHex)
	}
}

func TestItemStateVector(t *testing.T) {
	raw, err := os.ReadFile("itemstate-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		OriginIDHex     string `json:"origin_id_hex"`
		OriginDeviceHex string `json:"origin_device_hex"`
		Op              uint8  `json:"op"`
		Lamport         uint64 `json:"lamport"`
		ActorHex        string `json:"actor_hex"`
		ActionIDHex     string `json:"action_id_hex"`
		BodyHex         string `json:"body_hex"`
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	m := itemstate.ItemState{
		OriginID: mustHex(t, v.OriginIDHex), OriginDevice: mustHex(t, v.OriginDeviceHex),
		Op: itemstate.Op(v.Op), Lamport: v.Lamport, Actor: mustHex(t, v.ActorHex),
		ActionID: mustHex(t, v.ActionIDHex),
	}
	body, err := m.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(body); got != v.BodyHex {
		t.Fatalf("ItemState body = %s, want %s", got, v.BodyHex)
	}
	got, err := itemstate.Decode(body)
	if err != nil {
		t.Fatal(err)
	}
	again, err := got.Encode()
	if err != nil || !bytes.Equal(again, body) {
		t.Fatalf("ItemState round-trip differs: %x, %v", again, err)
	}
}

func TestFileOfferOriginVector(t *testing.T) {
	raw, err := os.ReadFile("fileoffer-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		TransferIDHex     string `json:"transfer_id_hex"`
		Name              string `json:"name"`
		Size              uint64 `json:"size"`
		Mime              string `json:"mime"`
		ManifestDigestHex string `json:"manifest_digest_hex"`
		ChunkCount        uint32 `json:"chunk_count"`
		Compress          uint8  `json:"compress"`
		Mode              uint8  `json:"mode"`
		KeepSeed          bool   `json:"keep_seed"`
		TTLMs             uint64 `json:"ttl_ms"`
		OriginIDHex       string `json:"origin_id_hex"`
		ContentIDHex      string `json:"content_id_hex"`
		BodyHex           string `json:"body_hex"`
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	o := transfer.FileOffer{
		TransferID: mustHex(t, v.TransferIDHex), Name: v.Name, Size: v.Size, Mime: &v.Mime,
		ManifestDigest: mustHex(t, v.ManifestDigestHex), ChunkCount: v.ChunkCount,
		Compress: v.Compress, Mode: transfer.Mode(v.Mode), KeepSeed: v.KeepSeed, TTLMs: v.TTLMs,
		OriginID: mustHex(t, v.OriginIDHex), ContentID: mustHex(t, v.ContentIDHex),
	}
	body, err := o.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(body); got != v.BodyHex {
		t.Fatalf("FileOffer body = %s, want %s", got, v.BodyHex)
	}
	got, err := transfer.DecodeFileOffer(body)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got.OriginID, o.OriginID) || !bytes.Equal(got.ContentID, o.ContentID) {
		t.Fatalf("FileOffer item ids did not survive decode: %+v", got)
	}
	again, err := got.Encode()
	if err != nil || !bytes.Equal(again, body) {
		t.Fatalf("FileOffer round-trip differs: %x, %v", again, err)
	}
}
