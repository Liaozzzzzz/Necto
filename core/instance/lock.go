// Package instance provides the single-process lock for nectod.
package instance

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// LockedError reports the pid recorded by the already-running instance.
type LockedError struct {
	Path string
	PID  int
}

func (e *LockedError) Error() string {
	if e.PID > 0 {
		return fmt.Sprintf("another nectod instance is already running (pid=%d, lock=%s)", e.PID, e.Path)
	}
	return fmt.Sprintf("another nectod instance holds the lock %s", e.Path)
}

// Lock owns an OS-level advisory lock. The kernel releases it if the process
// exits unexpectedly. Keeping one file handle lets us write our pid while the
// same file is exclusively locked (LockFileEx would reject a second handle).
type Lock struct {
	file *os.File
	path string
}

// Acquire takes a non-blocking exclusive lock at path and records this pid.
func Acquire(path string) (*Lock, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, fmt.Errorf("instance: resolve lock path: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o700); err != nil {
		return nil, fmt.Errorf("instance: create lock directory: %w", err)
	}
	f, err := openLockFile(abs)
	if err != nil {
		return nil, fmt.Errorf("instance: open lock file: %w", err)
	}
	if err := tryLockFile(f); err != nil {
		pid := readPID(f)
		_ = f.Close()
		if errors.Is(err, errLockUnavailable) {
			return nil, &LockedError{Path: abs, PID: pid}
		}
		return nil, fmt.Errorf("instance: acquire lock: %w", err)
	}
	if err := os.Chmod(abs, 0o600); err != nil {
		_ = unlockFile(f)
		_ = f.Close()
		return nil, fmt.Errorf("instance: protect lock file: %w", err)
	}
	if err := f.Truncate(0); err != nil {
		_ = unlockFile(f)
		_ = f.Close()
		return nil, fmt.Errorf("instance: truncate lock pid: %w", err)
	}
	if _, err := f.Seek(0, 0); err != nil {
		_ = unlockFile(f)
		_ = f.Close()
		return nil, fmt.Errorf("instance: seek lock pid: %w", err)
	}
	if _, err := f.WriteString(strconv.Itoa(os.Getpid()) + "\n"); err != nil {
		_ = unlockFile(f)
		_ = f.Close()
		return nil, fmt.Errorf("instance: write lock pid: %w", err)
	}
	_ = f.Sync()
	return &Lock{file: f, path: abs}, nil
}

// lockOpenAttempts bounds the retries for transient open failures. The linear
// backoff spends ~4s in total, which covers antivirus first-scan holds and
// dying-process handle teardown without delaying a real permission error
// beyond reason.
const lockOpenAttempts = 8

// openLockFile retries opening the lock file while the error is transient.
// On Windows a freshly created lock file can be briefly held without
// sharing (an antivirus scan, or the dying previous instance whose kernel
// handle teardown has not finished after a dev-mode restart), and CreateFile
// then returns ERROR_ACCESS_DENIED even though the ACL grants full control.
func openLockFile(abs string) (*os.File, error) {
	var last error
	for attempt := 0; attempt < lockOpenAttempts; attempt++ {
		f, err := os.OpenFile(abs, os.O_CREATE|os.O_RDWR, 0o600)
		if err == nil {
			return f, nil
		}
		last = err
		if !isTransientOpenError(err) {
			return nil, err
		}
		time.Sleep(time.Duration(attempt+1) * 150 * time.Millisecond)
	}
	return nil, last
}

func readPID(f *os.File) int {
	if _, err := f.Seek(0, 0); err != nil {
		return 0
	}
	raw := make([]byte, 32)
	n, _ := f.Read(raw)
	pid, _ := strconv.Atoi(strings.TrimSpace(string(raw[:n])))
	return pid
}

// Path returns the absolute lock file path.
func (l *Lock) Path() string { return l.path }

// Release unlocks and closes the instance lock.
func (l *Lock) Release() error {
	if l == nil || l.file == nil {
		return errors.New("instance: nil lock")
	}
	unlockErr := unlockFile(l.file)
	closeErr := l.file.Close()
	l.file = nil
	if unlockErr != nil {
		return fmt.Errorf("instance: release lock: %w", unlockErr)
	}
	if closeErr != nil {
		return fmt.Errorf("instance: close lock file: %w", closeErr)
	}
	return nil
}
