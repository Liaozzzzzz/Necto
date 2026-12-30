package crypto

import (
	"bytes"
	"crypto/ed25519"
	"encoding/hex"
	"errors"
	"strings"
	"testing"
)

func seq(start byte, n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = start + byte(i)
	}
	return b
}

func hexOf(b []byte) string { return hex.EncodeToString(b) }

func TestHashKnownVectors(t *testing.T) {
	empty := Hash(nil)
	if got := hexOf(empty[:]); got != "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262" {
		t.Errorf("BLAKE3(empty) = %s", got)
	}
	abc := Hash([]byte("abc"))
	if got := hexOf(abc[:]); got != "6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85" {
		t.Errorf("BLAKE3(abc) = %s", got)
	}
	if Hash([]byte("a"), []byte("bc")) != Hash([]byte("abc")) {
		t.Error("Hash(parts...) must equal Hash(concatenated)")
	}
	if Hash([]byte("abc")) == Hash([]byte("abd")) {
		t.Error("different input produced same hash")
	}
}

func TestKDFVectors(t *testing.T) {
	groupKey := seq(0, 32)
	cid := bytes.Repeat([]byte{0xab}, 32)

	tests := []struct {
		name string
		got  func() ([]byte, error)
		want string
	}{
		{"env", func() ([]byte, error) { return DeriveEnvKey(groupKey) },
			"9a6a457c46acad15f71f599cfb3a734f8825be229a4caac8fa5c0513b73bb336"},
		{"manifest", func() ([]byte, error) { return DeriveManifestKey(groupKey) },
			"be34b15de62af865faa3842f8532c0b9c8b1282d67a30a88bac978c628c8d044"},
		{"meta", func() ([]byte, error) { return DeriveMetaKey(groupKey) },
			"a8c67fc0ad5bb4c9060e843098cfebc9ff2afdc923b708a6f7d20fe4840e1338"},
		{"chunk", func() ([]byte, error) { return DeriveChunkKey(groupKey, cid) },
			"02650884be5947add65d63ef90bfce276644caa19c772a0ada566040cb702114"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := tc.got()
			if err != nil {
				t.Fatal(err)
			}
			if hexOf(got) != tc.want {
				t.Fatalf("%s = %s, want %s", tc.name, hexOf(got), tc.want)
			}
			if len(got) != KeySize {
				t.Fatalf("key length = %d, want %d", len(got), KeySize)
			}
		})
	}
}

func TestSubkeysAreDomainSeparated(t *testing.T) {
	groupKey := seq(10, 32)
	env, _ := DeriveEnvKey(groupKey)
	manifest, _ := DeriveManifestKey(groupKey)
	meta, _ := DeriveMetaKey(groupKey)
	chunkA, _ := DeriveChunkKey(groupKey, seq(0, 32))
	chunkB, _ := DeriveChunkKey(groupKey, seq(1, 32))
	all := [][]byte{env, manifest, meta, chunkA, chunkB}
	for i := range all {
		for j := i + 1; j < len(all); j++ {
			if bytes.Equal(all[i], all[j]) {
				t.Fatalf("subkeys %d and %d collided", i, j)
			}
		}
	}
	other, _ := DeriveEnvKey(seq(11, 32))
	if bytes.Equal(env, other) {
		t.Error("different group_key must give a different env key")
	}
}

func TestKDFRejectsBadLengths(t *testing.T) {
	good := seq(0, 32)
	if _, err := DeriveEnvKey(make([]byte, 31)); err == nil {
		t.Error("short group_key must fail")
	}
	if _, err := DeriveChunkKey(good, make([]byte, 31)); err == nil {
		t.Error("short cid must fail")
	}
	if _, _, err := DeriveSessionKeys(make([]byte, 31), good, good, good); err == nil {
		t.Error("short ikm must fail")
	}
	if _, _, err := DeriveSessionKeys(good, make([]byte, 31), good, good); err == nil {
		t.Error("short transcript must fail")
	}
	if _, _, err := DeriveSessionKeys(good, good, make([]byte, 31), good); err == nil {
		t.Error("short nonce must fail")
	}
	if _, err := DeriveWrapKey(good, make([]byte, 15), 1, seq(0, 16)); err == nil {
		t.Error("short group_id must fail")
	}
}

func TestSessionKeyVector(t *testing.T) {
	c2s, s2c, err := DeriveSessionKeys(seq(0, 32), seq(32, 32), seq(64, 32), seq(96, 32))
	if err != nil {
		t.Fatal(err)
	}
	if got, want := hexOf(c2s), "f6f03ec5364fbf75e4f2a0238a08fe00061ae40ac328de0b3080d375592ee12a"; got != want {
		t.Errorf("c2s = %s, want %s", got, want)
	}
	if got, want := hexOf(s2c), "1aa053d235d4d001031c543e3820dfe37948c0eab4b7307fd37b3b3cd416739e"; got != want {
		t.Errorf("s2c = %s, want %s", got, want)
	}
	if bytes.Equal(c2s, s2c) {
		t.Error("direction keys must differ")
	}
	// Any input change must change both keys.
	otherC, otherS, err := DeriveSessionKeys(seq(1, 32), seq(32, 32), seq(64, 32), seq(96, 32))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(c2s, otherC) || bytes.Equal(s2c, otherS) {
		t.Error("changing ikm must change session keys")
	}
	otherC, otherS, err = DeriveSessionKeys(seq(0, 32), seq(32, 32), seq(65, 32), seq(96, 32))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(c2s, otherC) || bytes.Equal(s2c, otherS) {
		t.Error("changing nonce_c must change session keys")
	}
}

func TestWrapKeyVector(t *testing.T) {
	got, err := DeriveWrapKey(seq(0, 32), seq(0x10, 16), 7, seq(0x20, 16))
	if err != nil {
		t.Fatal(err)
	}
	const want = "2a4badca48abc89b180fba4197e94bc301e108232a4d29ef9419bf73ff721e9e"
	if hexOf(got) != want {
		t.Fatalf("wrap key = %s, want %s", hexOf(got), want)
	}
	otherEpoch, _ := DeriveWrapKey(seq(0, 32), seq(0x10, 16), 8, seq(0x20, 16))
	otherRecipient, _ := DeriveWrapKey(seq(0, 32), seq(0x10, 16), 7, seq(0x21, 16))
	if bytes.Equal(got, otherEpoch) || bytes.Equal(got, otherRecipient) {
		t.Error("epoch and recipient must be domain-separated")
	}
}

func TestAEADVectorAndTamper(t *testing.T) {
	key := make([]byte, 32)
	nonce := make([]byte, 24)
	plain := []byte("hello")
	aad := []byte("aad")
	ct, err := Seal(key, nonce, plain, aad)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := hexOf(ct), "10fbfae58aa508a2817d7a81436a384c3f42318d28"; got != want {
		t.Fatalf("ciphertext = %s, want %s", got, want)
	}
	back, err := Open(key, nonce, ct, aad)
	if err != nil || !bytes.Equal(back, plain) {
		t.Fatalf("Open = %q, %v", back, err)
	}
	if _, err := Open(key, nonce, ct, []byte("aaD")); !errors.Is(err, ErrDecrypt) {
		t.Errorf("changed AAD error = %v, want ErrDecrypt", err)
	}
	for _, idx := range []int{0, len(ct) - 1, len(ct) / 2} {
		bad := append([]byte(nil), ct...)
		bad[idx] ^= 0x01
		if _, err := Open(key, nonce, bad, aad); !errors.Is(err, ErrDecrypt) {
			t.Errorf("changed ciphertext byte %d error = %v, want ErrDecrypt", idx, err)
		}
	}
	badNonce := append([]byte(nil), nonce...)
	badNonce[0] ^= 1
	if _, err := Open(key, badNonce, ct, aad); !errors.Is(err, ErrDecrypt) {
		t.Errorf("changed nonce error = %v, want ErrDecrypt", err)
	}
	badKey := append([]byte(nil), key...)
	badKey[0] ^= 1
	if _, err := Open(badKey, nonce, ct, aad); !errors.Is(err, ErrDecrypt) {
		t.Errorf("changed key error = %v, want ErrDecrypt", err)
	}
	if _, err := Seal(make([]byte, 31), nonce, plain, aad); err == nil {
		t.Error("short key must fail")
	}
	if _, err := Seal(key, make([]byte, 23), plain, aad); err == nil {
		t.Error("short nonce must fail")
	}
}

func TestSealRandom(t *testing.T) {
	key := seq(1, 32)
	aad := []byte("aad")
	r := bytes.NewReader(seq(0, NonceSize*2))
	nonce1, ct1, err := SealRandom(key, []byte("hello"), aad, r)
	if err != nil {
		t.Fatal(err)
	}
	nonce2, ct2, err := SealRandom(key, []byte("hello"), aad, r)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(nonce1, nonce2) {
		t.Error("SealRandom reused a nonce")
	}
	if bytes.Equal(ct1, ct2) {
		t.Error("different nonces should produce different ciphertexts")
	}
	if _, _, err := SealRandom(key, []byte("hello"), aad, bytes.NewReader([]byte{1})); err == nil {
		t.Error("short entropy must fail")
	}
	if _, _, err := SealRandom(key, []byte("hello"), aad, nil); err == nil {
		t.Error("nil reader must fail")
	}
	if p, err := Open(key, nonce1, ct1, aad); err != nil || string(p) != "hello" {
		t.Fatalf("Open SealRandom = %q, %v", p, err)
	}
}

func TestX25519RFCVector(t *testing.T) {
	alicePriv, _ := hex.DecodeString("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a")
	alicePub, _ := hex.DecodeString("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a")
	bobPriv, _ := hex.DecodeString("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb")
	bobPub, _ := hex.DecodeString("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f")
	ab, err := X25519(alicePriv, bobPub)
	if err != nil {
		t.Fatal(err)
	}
	ba, err := X25519(bobPriv, alicePub)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(ab, ba) {
		t.Fatal("shared secrets differ")
	}
	const shared = "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742"
	if hexOf(ab) != shared {
		t.Fatalf("shared = %s, want %s", hexOf(ab), shared)
	}
	priv, pub, err := GenerateX25519(bytes.NewReader(seq(0, 32)))
	if err != nil || len(priv) != 32 || len(pub) != 32 {
		t.Fatalf("GenerateX25519 = %d/%d, %v", len(priv), len(pub), err)
	}
	if !bytes.Equal(priv, seq(0, 32)) {
		t.Error("GenerateX25519 did not consume 32 reader bytes")
	}
	if _, err := X25519(make([]byte, 31), bobPub); err == nil {
		t.Error("short private key must fail")
	}
	if _, err := X25519(alicePriv, make([]byte, 31)); err == nil {
		t.Error("short public key must fail")
	}
	if _, err := X25519(alicePriv, make([]byte, 32)); err == nil {
		t.Error("all-zero low-order public key must fail")
	}
}

func TestEd25519Vector(t *testing.T) {
	seed := seq(0, 32)
	priv := ed25519.NewKeyFromSeed(seed)
	pub := priv.Public().(ed25519.PublicKey)
	if got, want := hexOf(pub), "03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8"; got != want {
		t.Errorf("public key = %s, want %s", got, want)
	}
	sig, err := SignEd25519(priv, []byte("necto/1/test"))
	if err != nil {
		t.Fatal(err)
	}
	const wantSig = "932fa7f03a39384af19864163527d5d22f847623ed183790923bed1a6509ed5c" +
		"a11b2417f797026432727b5777ba6772c510d82969cdf15d92d17b5884f9a90d"
	if hexOf(sig) != wantSig {
		t.Errorf("signature = %s, want %s", hexOf(sig), wantSig)
	}
	if !VerifyEd25519(pub, []byte("necto/1/test"), sig) {
		t.Error("valid signature rejected")
	}
	if VerifyEd25519(pub, []byte("necto/1/tess"), sig) {
		t.Error("signature accepted for a different message")
	}
	if VerifyEd25519(make([]byte, 31), []byte("x"), sig) {
		t.Error("malformed public key must verify false")
	}
	if VerifyEd25519(pub, []byte("x"), []byte{1, 2, 3}) {
		t.Error("malformed signature must verify false")
	}
	if _, err := SignEd25519(ed25519.PrivateKey(make([]byte, 10)), []byte("x")); err == nil {
		t.Error("short private key must fail")
	}
	// GenerateEd25519 uses the supplied reader as the 32-byte seed.
	p2, k2, err := GenerateEd25519(bytes.NewReader(seed))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(p2, pub) || !bytes.Equal(k2, priv) {
		t.Error("GenerateEd25519 output differs from NewKeyFromSeed")
	}
	if _, _, err := GenerateEd25519(bytes.NewReader(seed[:31])); err == nil {
		t.Error("short entropy must fail")
	}
}

func TestSASVectors(t *testing.T) {
	if got, want := SAS(make([]byte, 32)), "733079"; got != want {
		t.Errorf("SAS(zeros) = %s, want %s", got, want)
	}
	if got, want := SAS(seq(0xff, 32)), "834626"; got != want {
		t.Errorf("SAS(ff) = %s, want %s", got, want)
	}
	s := SAS([]byte("transcript"))
	if len(s) != 6 || strings.Trim(s, "0123456789") != "" {
		t.Errorf("SAS format = %q, want six digits", s)
	}
	if SAS([]byte("a")) == SAS([]byte("b")) {
		t.Error("different transcripts produced same SAS")
	}
	if !EqualSASCode(SASCode([]byte("a")), SASCode([]byte("a"))) {
		t.Error("EqualSASCode rejected equal values")
	}
	if EqualSASCode(SASCode([]byte("a")), SASCode([]byte("b"))) {
		t.Error("EqualSASCode accepted different values")
	}
}

func TestFingerprintAndWipe(t *testing.T) {
	pub := seq(0, 32)
	fp := Fingerprint(pub)
	if got, want := hexOf(fp), "e528e95798037df4"; got != want {
		t.Errorf("Fingerprint = %s, want %s", got, want)
	}
	if len(fp) != 8 {
		t.Errorf("fingerprint length = %d, want 8", len(fp))
	}
	secret := seq(1, 32)
	Wipe(secret)
	for i, b := range secret {
		if b != 0 {
			t.Fatalf("Wipe left byte %d = %d", i, b)
		}
	}
}
