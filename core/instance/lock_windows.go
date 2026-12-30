//go:build windows

package instance

import (
	"errors"
	"os"
	"syscall"

	"golang.org/x/sys/windows"
)

var errLockUnavailable = errors.New("instance: lock unavailable")

// isTransientOpenError reports Win32 errors that mean "busy right now"
// rather than "you may never open this file": ERROR_ACCESS_DENIED here
// commonly comes from a non-shared handle (antivirus scan, dying process)
// and clears within a few hundred milliseconds.
func isTransientOpenError(err error) bool {
	var errno syscall.Errno
	if !errors.As(err, &errno) {
		return false
	}
	switch errno {
	case windows.ERROR_ACCESS_DENIED, windows.ERROR_SHARING_VIOLATION, windows.ERROR_LOCK_VIOLATION:
		return true
	}
	return false
}

// lockOffset places the locked byte well after the pid text. This keeps the
// pid readable by another process that is only inspecting why the lock is held.
const lockOffset = 1024

func tryLockFile(f *os.File) error {
	overlapped := windows.Overlapped{Offset: lockOffset}
	err := windows.LockFileEx(
		windows.Handle(f.Fd()),
		windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY,
		0, 1, 0, &overlapped,
	)
	if errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
		return errLockUnavailable
	}
	return err
}

func unlockFile(f *os.File) error {
	overlapped := windows.Overlapped{Offset: lockOffset}
	return windows.UnlockFileEx(windows.Handle(f.Fd()), 0, 1, 0, &overlapped)
}
