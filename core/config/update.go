package config

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// Value is one TOML key update. Value is a pre-encoded TOML literal (for
// example `true`, `750`, or a quoted string produced by QuoteTOML).
type Value struct {
	Section string
	Key     string
	Value   string
}

var tomlKeyPattern = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

// QuoteTOML encodes a string as a TOML basic string. Callers should reject
// control characters where the value is user supplied.
func QuoteTOML(value string) string {
	return strconv.Quote(value)
}

// UpdateFile applies targeted key updates without re-encoding the whole file.
// It preserves comments, unrelated keys, and ordering. The write is atomic and
// the resulting file is private to the current user.
func UpdateFile(path string, updates ...Value) error {
	if strings.TrimSpace(path) == "" {
		return errors.New("config: empty config path")
	}
	raw, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("config: read %q: %w", path, err)
	}
	text := strings.ReplaceAll(string(raw), "\r\n", "\n")
	lines := strings.Split(text, "\n")
	if len(lines) == 1 && lines[0] == "" {
		lines = nil
	}
	for _, update := range updates {
		if err := validateValue(update); err != nil {
			return err
		}
		lines = setValue(lines, update)
	}
	out := strings.Join(lines, "\n")
	if out != "" && !strings.HasSuffix(out, "\n") {
		out += "\n"
	}

	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("config: create directory: %w", err)
	}
	tmp, err := os.CreateTemp(dir, ".necto.toml-*")
	if err != nil {
		return fmt.Errorf("config: create temporary file: %w", err)
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("config: set temporary file mode: %w", err)
	}
	if _, err := tmp.WriteString(out); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("config: write temporary file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("config: sync temporary file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("config: close temporary file: %w", err)
	}
	if err := os.Rename(tmpName, path); err != nil {
		return fmt.Errorf("config: replace %q: %w", path, err)
	}
	cleanup = false
	return nil
}

func validateValue(v Value) error {
	if !tomlKeyPattern.MatchString(v.Section) || !tomlKeyPattern.MatchString(v.Key) {
		return fmt.Errorf("config: invalid TOML key %q.%q", v.Section, v.Key)
	}
	if strings.ContainsAny(v.Value, "\r\n") {
		return fmt.Errorf("config: value for %s.%s must be a single line", v.Section, v.Key)
	}
	return nil
}

func setValue(lines []string, update Value) []string {
	section := ""
	for i, line := range lines {
		if name, ok := sectionHeader(line); ok {
			section = name
			continue
		}
		if section != update.Section {
			continue
		}
		if key, ok := assignmentKey(line); ok && key == update.Key {
			indent := line[:len(line)-len(strings.TrimLeft(line, " \t"))]
			replacement := indent + update.Key + " = " + update.Value
			if comment := inlineComment(line); comment != "" {
				replacement += " " + comment
			}
			lines[i] = replacement
			return lines
		}
	}

	start, end := -1, len(lines)
	section = ""
	for i, line := range lines {
		if name, ok := sectionHeader(line); ok {
			if section == update.Section {
				end = i
				break
			}
			section = name
			if section == update.Section && start < 0 {
				start = i
			}
		}
	}
	newLine := update.Key + " = " + update.Value
	if start >= 0 {
		at := end
		for at > start+1 && strings.TrimSpace(lines[at-1]) == "" {
			at--
		}
		lines = append(lines, "")
		copy(lines[at+1:], lines[at:])
		lines[at] = newLine
		return lines
	}
	if len(lines) > 0 && strings.TrimSpace(lines[len(lines)-1]) != "" {
		lines = append(lines, "")
	}
	lines = append(lines, "["+update.Section+"]", newLine)
	return lines
}

func sectionHeader(line string) (string, bool) {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" || strings.HasPrefix(trimmed, "#") || strings.HasPrefix(trimmed, "[[") {
		return "", false
	}
	if !strings.HasPrefix(trimmed, "[") {
		return "", false
	}
	close := strings.IndexByte(trimmed, ']')
	if close < 2 {
		return "", false
	}
	return strings.TrimSpace(trimmed[1:close]), true
}

func assignmentKey(line string) (string, bool) {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" || strings.HasPrefix(trimmed, "#") {
		return "", false
	}
	eq := strings.IndexByte(trimmed, '=')
	if eq <= 0 {
		return "", false
	}
	key := strings.TrimSpace(trimmed[:eq])
	if !tomlKeyPattern.MatchString(key) {
		return "", false
	}
	return key, true
}

func inlineComment(line string) string {
	eq := strings.IndexByte(line, '=')
	if eq < 0 {
		return ""
	}
	quoted := false
	escaped := false
	for i := eq + 1; i < len(line); i++ {
		switch line[i] {
		case '\\':
			if quoted {
				escaped = !escaped
			}
			continue
		case '"':
			if !escaped {
				quoted = !quoted
			}
		case '#':
			if !quoted {
				return strings.TrimSpace(line[i:])
			}
		}
		escaped = false
	}
	return ""
}
