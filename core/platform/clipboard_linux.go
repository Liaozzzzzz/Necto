//go:build linux

package platform

import (
	"bytes"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/liaozzzzzz/necto/core/protocol"
)

// The Linux backend deliberately shells out to the standard clipboard tools
// instead of linking GTK/Qt into the daemon. Wayland is preferred when a
// Wayland session and wl-clipboard are present; xclip/xsel remains the X11
// fallback. A missing tool degrades to ErrClipboardUnsupported.
type linuxClipboard struct{}

func newClipboardBackend() ClipboardBackend { return linuxClipboard{} }

func linuxHas(command string) bool {
	_, err := exec.LookPath(command)
	return err == nil
}

func linuxWayland() bool { return len(strings.TrimSpace(os.Getenv("WAYLAND_DISPLAY"))) > 0 }

func linuxRead(args ...string) []byte {
	out, err := exec.Command("wl-paste", args...).Output()
	if err == nil {
		return out
	}
	return nil
}

func linuxReadX(args ...string) []byte {
	xargs := append([]string{"-selection", "clipboard", "-o"}, args...)
	out, err := exec.Command("xclip", xargs...).Output()
	if err == nil {
		return out
	}
	if xsel, xerr := exec.Command("xsel", "--clipboard", "--output").Output(); xerr == nil && len(args) == 0 {
		return xsel
	}
	return nil
}

func linuxTypes() string {
	if linuxWayland() && linuxHas("wl-paste") {
		return string(linuxRead("--list-types"))
	}
	return string(linuxReadX("-t", "TARGETS"))
}

func linuxReadType(target string) []byte {
	if linuxWayland() && linuxHas("wl-paste") {
		return linuxRead("--no-newline", "-t", target)
	}
	return linuxReadX("-t", target)
}

func (linuxClipboard) Snapshot() (*RawClip, error) {
	wayland := linuxWayland() && linuxHas("wl-paste")
	if !wayland && !linuxHas("xclip") && !linuxHas("xsel") {
		return nil, ErrClipboardUnsupported
	}
	raw := &RawClip{}
	if wayland {
		raw.Text = string(linuxRead("--no-newline"))
	} else {
		raw.Text = string(linuxReadX())
	}
	types := strings.ToLower(linuxTypes())
	if strings.Contains(types, "text/html") {
		raw.HTML = linuxReadType("text/html")
	}
	if strings.Contains(types, "text/rtf") {
		raw.RTF = linuxReadType("text/rtf")
	}
	if strings.Contains(types, "image/png") {
		raw.PNG = linuxReadType("image/png")
	}
	if strings.Contains(types, "text/uri-list") {
		raw.Files = parseURIList(linuxReadType("text/uri-list"))
	}
	if raw.Text == "" && len(raw.HTML) == 0 && len(raw.RTF) == 0 && len(raw.PNG) == 0 && len(raw.Files) == 0 {
		return nil, nil
	}
	return raw, nil
}

func (linuxClipboard) WriteText(text string) error {
	return linuxWrite([]byte(text), "")
}

func (linuxClipboard) WriteClip(content ClipContent) error {
	switch content.Kind {
	case protocol.KindHTML:
		return linuxWrite(content.Payload, "text/html")
	case protocol.KindRTF:
		return linuxWrite(content.Payload, "text/rtf")
	case protocol.KindImagePNG:
		return linuxWrite(content.Payload, "image/png")
	case protocol.KindFileList:
		if len(content.Files) == 0 {
			return errors.New("platform: empty file-list clipboard")
		}
		return linuxWrite([]byte(uriList(content.Files)), "text/uri-list")
	default:
		return errors.New("platform: unsupported rich clipboard kind")
	}
}

func linuxWrite(data []byte, target string) error {
	if linuxWayland() && linuxHas("wl-copy") {
		args := []string{}
		if target != "" {
			args = append(args, "--type", target)
		}
		return runClipboardCommand(data, "wl-copy", args...)
	}
	if linuxHas("xclip") {
		args := []string{"-selection", "clipboard", "-i"}
		if target != "" {
			args = append(args, "-t", target)
		}
		return runClipboardCommand(data, "xclip", args...)
	}
	if target == "" && linuxHas("xsel") {
		return runClipboardCommand(data, "xsel", "--clipboard", "--input")
	}
	return ErrClipboardUnsupported
}

func runClipboardCommand(data []byte, command string, args ...string) error {
	cmd := exec.Command(command, args...)
	cmd.Stdin = bytes.NewReader(data)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return errors.New("platform: clipboard command failed: " + err.Error() + " " + strings.TrimSpace(stderr.String()))
	}
	return nil
}

func parseURIList(data []byte) []string {
	var out []string
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		u, err := url.Parse(line)
		if err != nil || u.Scheme != "file" {
			continue
		}
		if u.Host != "" && u.Host != "localhost" {
			continue
		}
		if p, err := url.PathUnescape(u.Path); err == nil && p != "" {
			out = append(out, filepath.Clean(p))
		}
	}
	return out
}

func uriList(paths []string) string {
	var b strings.Builder
	for _, path := range paths {
		abs, err := filepath.Abs(path)
		if err != nil {
			abs = path
		}
		u := url.URL{Scheme: "file", Path: filepath.ToSlash(abs)}
		b.WriteString(u.String())
		b.WriteString("\r\n")
	}
	return b.String()
}

var _ ClipboardBackend = linuxClipboard{}
var _ RichClipboard = linuxClipboard{}
