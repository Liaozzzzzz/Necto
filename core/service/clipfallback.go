package service

import (
	"bytes"
	"strings"

	"golang.org/x/net/html"
)

// htmlToPlainText extracts visible text from an HTML clipboard payload for
// receivers whose platform has no rich HTML writer. Script/style bodies are
// ignored; whitespace is collapsed for a predictable clipboard fallback.
func htmlToPlainText(data []byte) (string, bool) {
	doc, err := html.Parse(bytes.NewReader(data))
	if err != nil {
		return "", false
	}
	var b strings.Builder
	skip := 0
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode {
			switch strings.ToLower(n.Data) {
			case "script", "style", "head":
				skip++
				defer func() { skip-- }()
			}
			switch strings.ToLower(n.Data) {
			case "p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6":
				b.WriteByte('\n')
			}
		}
		if n.Type == html.TextNode && skip == 0 {
			b.WriteString(n.Data)
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(doc)
	lines := strings.Split(b.String(), "\n")
	out := lines[:0]
	for _, line := range lines {
		if line = strings.Join(strings.Fields(line), " "); line != "" {
			out = append(out, line)
		}
	}
	return strings.Join(out, "\n"), true
}
