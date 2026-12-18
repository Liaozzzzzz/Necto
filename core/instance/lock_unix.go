//go:build !windows

package instance

import (
	"errors"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

var errLockUnavailable = errors.New("instance: lock unavailable")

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
