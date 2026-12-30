//go:build !darwin && !windows

package platform

// ForegroundAppNames is unsupported on this platform; callers treat nil as
// "unknown" and do not block the clipboard.
func ForegroundAppNames() []string { return nil }
