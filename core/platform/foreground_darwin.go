//go:build darwin

package platform

/*
#cgo LDFLAGS: -framework AppKit
#include <stdlib.h>

char *nectoForegroundAppNames(void);
*/
import "C"

import (
	"strings"
	"unsafe"
)

// ForegroundAppNames returns identifiers for the frontmost application:
// localized name, executable name and bundle id when available. The desktop
// watcher compares them case-insensitively with clipboard.blocked_apps.
func ForegroundAppNames() []string {
	ptr := C.nectoForegroundAppNames()
	if ptr == nil {
		return nil
	}
	defer C.free(unsafe.Pointer(ptr))
	var out []string
	for _, line := range strings.Split(C.GoString(ptr), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			out = append(out, line)
		}
	}
	return out
}
