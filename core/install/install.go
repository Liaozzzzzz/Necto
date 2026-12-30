// Package install describes the installed desktop app identity (prod or dev).
// Unlike a deployment environment switch, this is baked into a desktop package
// so dev and prod can be installed side by side with distinct OS identities.
package install

import "strings"

const (
	Dev  = "dev"
	Prod = "prod"
)

// Variant is set at desktop build time with
// `-ldflags "-X github.com/liaozzzzzz/necto/core/install.Variant=dev"`.
var Variant = "prod"

// IsDev reports whether this desktop package is the dev-install variant.
func IsDev() bool {
	return strings.EqualFold(strings.TrimSpace(Variant), Dev)
}

// Suffix returns "-dev" for the dev installation and "" for production.
func Suffix() string {
	if IsDev() {
		return "-dev"
	}
	return ""
}

// Name is the user-facing installed app name.
func Name() string {
	if IsDev() {
		return "Necto Dev"
	}
	return "Necto"
}

// DataName is the default config/data directory name.
func DataName() string {
	if IsDev() {
		return "necto-dev"
	}
	return "necto"
}

// Identifier suffixes a reverse-DNS identifier with ".dev" for dev installs.
func Identifier(base string) string {
	if IsDev() {
		return base + ".dev"
	}
	return base
}
