package main

import (
	"runtime"

	"github.com/liaozzzzzz/necto/core/protocol"
)

// localPlatform maps the CLI host OS to the protocol platform value used in
// MemberProfile announcements.
func localPlatform() uint8 {
	switch runtime.GOOS {
	case "windows":
		return uint8(protocol.PlatformWindows)
	case "darwin":
		return uint8(protocol.PlatformMacOS)
	case "linux":
		return uint8(protocol.PlatformLinux)
	default:
		return 0
	}
}
