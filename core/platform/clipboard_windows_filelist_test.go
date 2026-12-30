//go:build windows

package platform

import (
	"encoding/binary"
	"testing"
	"unicode/utf16"
)

func TestBuildHDrop(t *testing.T) {
	data, err := buildHDrop([]string{`C:\Users\me\a.txt`, `D:\b c.png`})
	if err != nil {
		t.Fatal(err)
	}
	if got := binary.LittleEndian.Uint32(data[:4]); got != 20 {
		t.Fatalf("pFiles = %d, want 20", got)
	}
	if got := binary.LittleEndian.Uint32(data[16:20]); got != 1 {
		t.Fatalf("fWide = %d, want 1", got)
	}
	units := make([]uint16, (len(data)-20)/2)
	for i := range units {
		units[i] = binary.LittleEndian.Uint16(data[20+i*2:])
	}
	text := string(utf16.Decode(units))
	want := "C:\\Users\\me\\a.txt\x00D:\\b c.png\x00\x00"
	if text != want {
		t.Fatalf("DROPFILES paths = %q, want %q", text, want)
	}
}
