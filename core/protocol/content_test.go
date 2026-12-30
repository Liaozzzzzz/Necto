package protocol

import "testing"

func TestClassifyTextContentBuckets(t *testing.T) {
	cases := []struct {
		text string
		want ContentType
	}{
		{"hello world", ContentTypeText},
		{"https://example.com/a?b=c", ContentTypeLink},
		{"#1a2B3c", ContentTypeColor},
		{"rgba(10, 20, 30, 0.5)", ContentTypeColor},
		{"www.example.com is not a URL alone", ContentTypeText},
		{"chrome://settings", ContentTypeText},
	}
	for _, tc := range cases {
		if got := ClassifyText(tc.text); got != tc.want {
			t.Errorf("ClassifyText(%q) = %s, want %s", tc.text, got, tc.want)
		}
	}
}

func TestContentMask(t *testing.T) {
	if !ContentMaskAll.Allows(ContentTypeColor) || !ContentMaskAll.Allows(ContentTypeText) {
		t.Fatal("all mask does not allow every category")
	}
	left := ContentMaskAll.Without(ContentTypeImage).Without(ContentTypeFile)
	if left.Allows(ContentTypeImage) || left.Allows(ContentTypeFile) || !left.Allows(ContentTypeHTML) {
		t.Fatalf("mask %#x did not preserve the expected categories", left)
	}
	if ContentMaskAll.Allows(ContentType(200)) || ContentType(0).String() != "text" {
		t.Fatal("content type enum bounds or names are invalid")
	}
}
