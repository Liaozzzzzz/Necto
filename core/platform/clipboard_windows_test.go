//go:build windows

package platform

import (
	"os"
	"testing"
	"time"
)

// TestWindowsClipboardRoundTrip touches the real system clipboard, so it is
// opt-in. It only runs when the clipboard already holds ordinary text, and it
// restores that text before returning.
func TestWindowsClipboardRoundTrip(t *testing.T) {
	if os.Getenv("NECTO_TEST_CLIPBOARD") != "1" {
		t.Skip("set NECTO_TEST_CLIPBOARD=1 to run the real clipboard round-trip")
	}
	backend := Clipboard()
	original, err := backend.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	if original == nil || original.Sensitive || original.Text == "" {
		t.Skip("clipboard does not currently hold ordinary text; refusing to replace non-text content")
	}
	defer func() {
		if err := backend.WriteText(original.Text); err != nil {
			t.Errorf("restore clipboard: %v", err)
		}
	}()

	marker := "necto clipboard round-trip " + time.Now().Format(time.RFC3339Nano)
	if err := backend.WriteText(marker); err != nil {
		t.Fatalf("WriteText: %v", err)
	}
	got, err := backend.Snapshot()
	if err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	if got == nil || got.Sensitive || got.Text != marker {
		t.Fatalf("clipboard round-trip mismatch: got %#v", got)
	}
	if revisioner, ok := backend.(ClipboardRevisioner); ok {
		first := revisioner.Revision()
		if err := backend.WriteText(marker + " again"); err != nil {
			t.Fatalf("second WriteText: %v", err)
		}
		if second := revisioner.Revision(); second == first {
			t.Fatalf("clipboard revision did not change (%d)", first)
		}
	}
}
