//go:build !windows && !darwin && !linux && !freebsd && !openbsd && !netbsd

package platform

import "errors"

// AutostartSupported reports whether the current OS autostart path is implemented.
func AutostartSupported() bool { return false }

// AutostartEnabled is unavailable on this platform.
func AutostartEnabled() (bool, error) {
	return false, errors.New("autostart: not supported on this OS")
}

// SetAutostart is unavailable on this platform.
func SetAutostart(bool) error {
	return errors.New("autostart: not supported on this OS")
}
