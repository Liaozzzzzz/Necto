//go:build windows || darwin

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/liaozzzzzz/necto/core/protocol"
)

func TestClipboardSensitivityMatchesSharedVectors(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "tests", "vectors", "sensitive-01.json"))
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		ClipboardCases []struct {
			Name      string `json:"name"`
			Kind      string `json:"kind"`
			Text      string `json:"text"`
			HTML      string `json:"html"`
			RTF       string `json:"rtf"`
			Sensitive bool   `json:"sensitive"`
			Rule      string `json:"rule"`
		} `json:"clipboard_cases"`
	}
	if err := json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	if len(vectors.ClipboardCases) == 0 {
		t.Fatal("shared clipboard vectors are empty")
	}
	for _, tc := range vectors.ClipboardCases {
		var kind protocol.ClipKind
		var payload []byte
		switch tc.Kind {
		case "text":
			kind, payload = protocol.KindText, []byte(tc.Text)
		case "html":
			kind, payload = protocol.KindHTML, []byte(tc.HTML)
		case "rtf":
			kind, payload = protocol.KindRTF, []byte(tc.RTF)
		default:
			t.Fatalf("%s: unsupported clipboard kind %q", tc.Name, tc.Kind)
		}
		flags := detectClipboardSensitiveFlags(kind, payload, tc.Text)
		if flags.Sensitive != tc.Sensitive || flags.SensitiveRule != tc.Rule {
			t.Errorf("%s: flags = %+v; want sensitive=%v rule=%q",
				tc.Name, flags, tc.Sensitive, tc.Rule)
		}
	}
}
