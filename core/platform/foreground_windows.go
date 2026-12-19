//go:build windows

package platform

import (
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

// ForegroundAppNames returns the executable base name (and full path) of the
// current foreground window's process. Unknown/inaccessible processes yield
// nil, which callers treat as "unknown, do not block".
func ForegroundAppNames() []string {
	hwnd := windows.GetForegroundWindow()
	if hwnd == 0 {
		return nil
	}
	var pid uint32
	_, _ = windows.GetWindowThreadProcessId(hwnd, &pid)
	if pid == 0 {
		return nil
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return nil
	}
	defer windows.CloseHandle(h)
	buf := make([]uint16, 1024)
	size := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(h, 0, &buf[0], &size); err != nil {
		return nil
	}
	full := windows.UTF16ToString(buf[:size])
	out := []string{full}
	if base := strings.TrimSpace(filepath.Base(full)); base != "" && base != full {
		out = append([]string{base}, out...)
	}
	return out
}
