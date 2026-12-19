//go:build !windows && !darwin && !linux

package platform

type unsupportedClipboard struct{}

func newClipboardBackend() ClipboardBackend { return unsupportedClipboard{} }

func (unsupportedClipboard) Snapshot() (*RawClip, error) {
	return nil, ErrClipboardUnsupported
}

func (unsupportedClipboard) WriteText(string) error {
	return ErrClipboardUnsupported
}
