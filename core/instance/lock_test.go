package instance

import (
	"errors"
	"os"
	"testing"
)

func TestLockIsExclusiveAndReleases(t *testing.T) {
	path := t.TempDir() + "/nectod.lock"
	first, err := Acquire(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = first.Release() })
	if _, err := Acquire(path); err == nil {
		t.Fatal("second lock attempt succeeded")
	} else {
		var locked *LockedError
		if !errors.As(err, &locked) || locked.PID != os.Getpid() {
			t.Fatalf("second lock error = %v", err)
		}
	}
	if err := first.Release(); err != nil {
		t.Fatal(err)
	}
	second, err := Acquire(path)
	if err != nil {
		t.Fatalf("reacquire after release failed: %v", err)
	}
	if err := second.Release(); err != nil {
		t.Fatal(err)
	}
}
