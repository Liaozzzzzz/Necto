// Package auth implements the two-layer admin-console authentication rules:
// password accounts (read-only panel) and short-lived server-side sessions.
// Member/SAS unlocking is deliberately a separate protocol concern.
package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
)

// Argon2Params are the production password-hashing work factors from ADR-0023.
type Argon2Params struct {
	MemoryKiB uint32
	Time      uint32
	Threads   uint8
	SaltBytes uint32
	KeyBytes  uint32
}

// DefaultParams is Argon2id, m=64 MiB, t=3, p=2, salt=16 B, hash=32 B.
var DefaultParams = Argon2Params{
	MemoryKiB: 64 * 1024,
	Time:      3,
	Threads:   2,
	SaltBytes: 16,
	KeyBytes:  32,
}

// Password validation limits. They are intentionally simple and documented in
// the CLI help: at least 10 characters, at most 1024 UTF-8 bytes.
const (
	MinPasswordRunes = 10
	MaxPasswordBytes = 1024
)

// HashPassword returns an Argon2id PHC string with a random salt.
func HashPassword(password string, p Argon2Params) (string, error) {
	if p.MemoryKiB == 0 || p.Time == 0 || p.Threads == 0 || p.SaltBytes < 8 || p.KeyBytes < 16 {
		return "", errors.New("auth: invalid Argon2 parameters")
	}
	salt := make([]byte, p.SaltBytes)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("auth: generate password salt: %w", err)
	}
	hash := argon2.IDKey([]byte(password), salt, p.Time, p.MemoryKiB, p.Threads, p.KeyBytes)
	defer clear(hash)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		19, p.MemoryKiB, p.Time, p.Threads,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(hash)), nil
}

type parsedPHC struct {
	params Argon2Params
	salt   []byte
	hash   []byte
}

func parsePHC(encoded string) (parsedPHC, error) {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[0] != "" || parts[1] != "argon2id" {
		return parsedPHC{}, errors.New("auth: unsupported password hash format")
	}
	if parts[2] != "v=19" {
		return parsedPHC{}, errors.New("auth: unsupported Argon2 version")
	}
	var p Argon2Params
	for _, field := range strings.Split(parts[3], ",") {
		kv := strings.SplitN(field, "=", 2)
		if len(kv) != 2 {
			return parsedPHC{}, errors.New("auth: malformed Argon2 parameters")
		}
		n, err := strconv.ParseUint(kv[1], 10, 32)
		if err != nil {
			return parsedPHC{}, errors.New("auth: malformed Argon2 parameters")
		}
		switch kv[0] {
		case "m":
			p.MemoryKiB = uint32(n)
		case "t":
			p.Time = uint32(n)
		case "p":
			if n > 255 {
				return parsedPHC{}, errors.New("auth: Argon2 parallelism out of range")
			}
			p.Threads = uint8(n)
		default:
			return parsedPHC{}, errors.New("auth: unknown Argon2 parameter")
		}
	}
	// Defend against absurd values if a database row is ever modified. These
	// caps are well above the production parameters but keep memory bounded.
	if p.MemoryKiB < 8 || p.MemoryKiB > 1024*1024 || p.Time < 1 || p.Time > 10 ||
		p.Threads < 1 || p.Threads > 16 {
		return parsedPHC{}, errors.New("auth: Argon2 parameters out of range")
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) < 8 || len(salt) > 64 {
		return parsedPHC{}, errors.New("auth: malformed Argon2 salt")
	}
	hash, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(hash) < 16 || len(hash) > 64 {
		return parsedPHC{}, errors.New("auth: malformed Argon2 hash")
	}
	p.SaltBytes = uint32(len(salt))
	p.KeyBytes = uint32(len(hash))
	return parsedPHC{params: p, salt: salt, hash: hash}, nil
}

// VerifyPassword checks password against a PHC string in constant time and
// reports whether the stored parameters are weaker than current defaults.
func VerifyPassword(password, encoded string, current Argon2Params) (ok bool, needsRehash bool, err error) {
	parsed, err := parsePHC(encoded)
	if err != nil {
		return false, false, err
	}
	got := argon2.IDKey([]byte(password), parsed.salt, parsed.params.Time,
		parsed.params.MemoryKiB, parsed.params.Threads, parsed.params.KeyBytes)
	defer clear(got)
	ok = subtle.ConstantTimeCompare(got, parsed.hash) == 1
	needsRehash = ok && (parsed.params.MemoryKiB < current.MemoryKiB ||
		parsed.params.Time < current.Time || parsed.params.Threads < current.Threads ||
		parsed.params.KeyBytes < current.KeyBytes || parsed.params.SaltBytes < current.SaltBytes)
	return ok, needsRehash, nil
}

// ValidateUsername limits usernames to human-readable letters, digits, '.',
// '_', '-', and '@', 1..64 runes. The first rune must be a letter or digit.
func ValidateUsername(username string) error {
	if n := utf8.RuneCountInString(username); n < 1 || n > 64 {
		return errors.New("username must contain 1 to 64 characters")
	}
	for i, r := range username {
		if i == 0 && !unicode.IsLetter(r) && !unicode.IsDigit(r) {
			return errors.New("username must start with a letter or digit")
		}
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '.' && r != '_' && r != '-' && r != '@' {
			return errors.New("username may contain only letters, digits, '.', '_', '-', and '@'")
		}
	}
	return nil
}

// ValidatePassword enforces the admin password length bounds. It never trims
// the password: leading and trailing spaces are significant.
func ValidatePassword(password string) error {
	if !utf8.ValidString(password) {
		return errors.New("password must be valid UTF-8")
	}
	if strings.IndexByte(password, 0) >= 0 {
		return errors.New("password must not contain NUL")
	}
	if utf8.RuneCountInString(password) < MinPasswordRunes {
		return fmt.Errorf("password must contain at least %d characters", MinPasswordRunes)
	}
	if len(password) > MaxPasswordBytes {
		return fmt.Errorf("password must be at most %d UTF-8 bytes", MaxPasswordBytes)
	}
	return nil
}
