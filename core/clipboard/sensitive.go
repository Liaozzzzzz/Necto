package clipboard

import (
	"math"
	"regexp"
	"strings"
)

// Sensitive rule identifiers returned by DetectSensitive.
const (
	SensitiveRulePrivateKey    = "private_key"
	SensitiveRuleTokenPrefix   = "token_prefix"
	SensitiveRulePasswordField = "password_field"
	SensitiveRuleHighEntropy   = "high_entropy"
)

var (
	privateKeyPattern = regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY-----`)
	passwordPattern   = regexp.MustCompile(`(?i)password\s*[:=]\s*\S+`)
	tokenPrefixes     = []string{"ghp_", "AKIA", "sk-", "xoxb-", "eyJhbGciOi"}
)

// DetectSensitive applies the heuristic rules from security.md §7.1, in their
// documented order. System-marked and application-blacklisted content must be
// discarded by the caller before this heuristic is consulted.
//
// It returns the matched rule identifier, or "" when no rule matched. The
// reason never includes the content itself.
func DetectSensitive(text []byte) (sensitive bool, rule string) {
	if len(text) == 0 {
		return false, ""
	}
	s := string(text)
	if privateKeyPattern.MatchString(s) {
		return true, SensitiveRulePrivateKey
	}
	for _, prefix := range tokenPrefixes {
		if strings.Contains(s, prefix) {
			return true, SensitiveRuleTokenPrefix
		}
	}
	if passwordPattern.MatchString(s) {
		return true, SensitiveRulePasswordField
	}
	runes := []rune(s)
	if len(runes) >= 16 && len(runes) <= 128 && ShannonEntropyRunes(runes) >= 4.5 {
		return true, SensitiveRuleHighEntropy
	}
	return false, ""
}

// IsSensitive reports whether the heuristic rules match.
func IsSensitive(text []byte) bool {
	ok, _ := DetectSensitive(text)
	return ok
}

// ShannonEntropy returns Shannon entropy in bits per rune (character).
func ShannonEntropy(text []byte) float64 {
	return ShannonEntropyRunes([]rune(string(text)))
}

// ShannonEntropyRunes computes the empirical Shannon entropy in bits per rune.
func ShannonEntropyRunes(runes []rune) float64 {
	if len(runes) == 0 {
		return 0
	}
	counts := make(map[rune]int, len(runes))
	for _, r := range runes {
		counts[r]++
	}
	n := float64(len(runes))
	var h float64
	for _, c := range counts {
		p := float64(c) / n
		h -= p * math.Log2(p)
	}
	return h
}
