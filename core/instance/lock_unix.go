//go:build !windows

package instance

import (
	"errors"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

var errLockUnavailable = errors.New("instance: lock unavailable")

// isTransientOpenError covers the short-lived open failures seen on local and
// network filesystems (NFS silly-rename, delayed handle teardown). A genuine
// permission problem simply fails again after the bounded retries.
func isTransientOpenError(err error) bool {
	var errno syscall.Errno
	if !errors.As(err, &errno) {
		return false
	}
	switch errno {
	case syscall.EACCES, syscall.EBUSY, syscall.EAGAIN, syscall.ETXTBSY:
		return true
	}
	return false
}

func tryLockFile(f *os.File) error {
	err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB)
	if errors.Is(err, syscall.EWOULDBLOCK) || errors.Is(err, syscall.EAGAIN) {
		return errLockUnavailable
	}
	return err
}

func unlockFile(f *os.File) error {
	return unix.Flock(int(f.Fd()), unix.LOCK_UN)
}
