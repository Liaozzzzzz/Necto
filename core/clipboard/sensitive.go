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
	SensitiveRuleBearer        = "bearer"
	SensitiveRulePasswordField = "password_field"
	SensitiveRuleHighEntropy   = "high_entropy"
)

// Shared whitespace set (Unicode White_Space plus U+FEFF), kept explicit so
// Go's regexp and the TypeScript RegExp agree on both ends.
const sensitiveWhitespace = `\t\n\v\f\r \x{0085}\x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}`

var (
	privateKeyPattern = regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY-----`)
	passwordPattern   = regexp.MustCompile(`(?i)password[` + sensitiveWhitespace + `]*[:=][` + sensitiveWhitespace + `]*[^` + sensitiveWhitespace + `]+`)
	bearerPattern     = regexp.MustCompile(`\bBearer[` + sensitiveWhitespace + `]+[A-Za-z0-9._~+/=-]{8,}`)
	// tokenPrefixes are matched as literal substrings; sk- is deliberately not
	// in this list. A bare "sk-" is the tail of common English words followed
	// by a hyphen (task-, risk-, desk-, mask-), which flagged ordinary
	// clipboard text as sensitive, so sk- requires a key-shaped tail instead.
	// Rule order is fixed; the tail length is part of the semantics.
	tokenPrefixes = []string{"ghp_", "AKIA", "xoxb-", "eyJhbGciOi"}
	// skTokenPattern mirrors SK_TOKEN_PATTERN in packages/core-ts/src/sensitive.ts.
	skTokenPattern = regexp.MustCompile(`sk-[A-Za-z0-9_-]{16,}`)
)

// DetectSensitive applies the built-in heuristics documented in
// docs/clipboard.md, in their fixed order.
// Keep the rules in sync with packages/core-ts/src/sensitive.ts and
// tests/vectors/sensitive-01.json. System-marked and application-blacklisted
// content must be discarded by the caller before this heuristic is consulted
//
// Behavior notes:
//
//   - private_key and token_prefix are always-on built-in rules; this
//     function is their single source of truth.
//   - the returned rule id is device-local. Never put it on the wire;
//     core/clipboard/message.go carries only the Sensitive bool.
//   - a detection failure means "matched" to the caller. Never map an error
//     or an unavailable detector to (false, "") on a send/apply path.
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
	if skTokenPattern.MatchString(s) {
		return true, SensitiveRuleTokenPrefix
	}
	if bearerPattern.MatchString(s) {
		return true, SensitiveRuleBearer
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
