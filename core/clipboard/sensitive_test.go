package clipboard

import (
	"strings"
	"testing"
)

func TestDetectSensitiveRules(t *testing.T) {
	cases := []struct {
		text string
		rule string
	}{
		{"-----BEGIN RSA PRIVATE KEY-----\nMIIEow...", SensitiveRulePrivateKey},
		{"-----BEGIN PRIVATE KEY-----", SensitiveRulePrivateKey},
		{"please use ghp_abcdefghijklmnop here", SensitiveRuleTokenPrefix},
		{"AKIAIOSFODNN7EXAMPLE", SensitiveRuleTokenPrefix},
		{"config: sk-abc123", SensitiveRuleTokenPrefix},
		{"xoxb-1234-5678", SensitiveRuleTokenPrefix},
		{"eyJhbGciOiJIUzI1NiJ9.payload.sig", SensitiveRuleTokenPrefix},
		{"password=hunter2", SensitiveRulePasswordField},
		{"Password: s3cr3t", SensitiveRulePasswordField},
		{"PASSWORD = abc", SensitiveRulePasswordField},
	}
	for _, tc := range cases {
		ok, rule := DetectSensitive([]byte(tc.text))
		if !ok || rule != tc.rule {
			t.Errorf("DetectSensitive(%q) = %v, %q; want true, %q", tc.text, ok, rule, tc.rule)
		}
		if !IsSensitive([]byte(tc.text)) {
			t.Errorf("IsSensitive(%q) = false", tc.text)
		}
	}
	for _, text := range []string{
		"",
		"hello world",
		"the password is not written here",
		"-----BEGIN PUBLIC KEY-----",
		"password = ",
		"regular text with some numbers 12345",
	} {
		if ok, rule := DetectSensitive([]byte(text)); ok {
			t.Errorf("DetectSensitive(%q) = true (%s), want false", text, rule)
		}
	}
}

func TestShannonEntropy(t *testing.T) {
	if got := ShannonEntropy([]byte("aaaa")); got != 0 {
		t.Errorf("entropy(aaaa) = %v, want 0", got)
	}
	if got := ShannonEntropy([]byte("ab")); got != 1 {
		t.Errorf("entropy(ab) = %v, want 1", got)
	}
	if got := ShannonEntropy([]byte("abcd")); got != 2 {
		t.Errorf("entropy(abcd) = %v, want 2", got)
	}
	if got := ShannonEntropy(nil); got != 0 {
		t.Errorf("entropy(empty) = %v", got)
	}
}

func TestHighEntropyRule(t *testing.T) {
	// All printable ASCII, 33..126: 94 distinct runes, entropy ~6.55.
	var b strings.Builder
	for r := rune(33); r <= 126; r++ {
		b.WriteRune(r)
	}
	alphabet := b.String()
	ok, rule := DetectSensitive([]byte(alphabet))
	if !ok || rule != SensitiveRuleHighEntropy {
		t.Fatalf("94-char printable string = %v, %q; want high_entropy", ok, rule)
	}

	// Same entropy but outside the 16..128 character window.
	if ok, _ := DetectSensitive([]byte(alphabet[:15])); ok {
		t.Error("15-character high-entropy string should be below the length floor")
	}
	long := strings.Repeat(alphabet, 2)[:129]
	if ok, _ := DetectSensitive([]byte(long)); ok {
		t.Error("129-character high-entropy string should be above the length ceiling")
	}

	// A 16-character alphabet with low entropy is not flagged.
	low := "abababababababab"
	if ok, _ := DetectSensitive([]byte(low)); ok {
		t.Error("low entropy string flagged as sensitive")
	}
}
