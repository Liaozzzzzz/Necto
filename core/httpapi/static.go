package httpapi

import (
	"bytes"
	"errors"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"
)

const contentSecurityPolicy = "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'"

type staticSite struct {
	fsys fs.FS
}

func newStaticSite(fsys fs.FS) (*staticSite, error) {
	info, err := fs.Stat(fsys, "index.html")
	if err != nil || info.IsDir() {
		return nil, errors.New("httpapi: embedded admin assets are missing index.html; run `npm --prefix apps/admin run build` before building nectod")
	}
	return &staticSite{fsys: fsys}, nil
}

// handleStaticOrNotFound serves the SPA and keeps unknown /api paths as JSON
// 404s instead of returning index.html.
func (h *Handler) handleStaticOrNotFound(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/api" {
		writeError(w, http.StatusNotFound, "not_found", "API route not found.")
		return
	}
	if h.static == nil {
		writeError(w, http.StatusNotFound, "not_found", "The admin web interface is disabled on this server.")
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Only GET and HEAD are supported.")
		return
	}
	h.static.serve(w, r)
}

func (s *staticSite) serve(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if name == "" || name == "." {
		name = "index.html"
	}
	if !fs.ValidPath(name) || hasHiddenSegment(name) {
		http.NotFound(w, r)
		return
	}

	info, statErr := fs.Stat(s.fsys, name)
	if statErr == nil && info.IsDir() {
		statErr = fs.ErrNotExist
	}
	if statErr != nil {
		if !errors.Is(statErr, fs.ErrNotExist) {
			http.Error(w, "unable to read asset", http.StatusInternalServerError)
			return
		}
		if looksLikeFile(name) {
			http.NotFound(w, r)
			return
		}
		name = "index.html"
	}
	if name == "index.html" {
		w.Header().Set("Content-Security-Policy", contentSecurityPolicy)
		w.Header().Set("Cache-Control", "no-cache")
	} else if strings.HasPrefix(name, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}

	data, err := fs.ReadFile(s.fsys, name)
	if err != nil {
		http.Error(w, "unable to read asset", http.StatusInternalServerError)
		return
	}
	ctype := mime.TypeByExtension(path.Ext(name))
	if ctype == "" {
		ctype = http.DetectContentType(data)
	}
	if strings.HasPrefix(ctype, "text/") || ctype == "image/svg+xml" || ctype == "application/javascript" {
		if !strings.Contains(ctype, "charset=") {
			ctype += "; charset=utf-8"
		}
	}
	w.Header().Set("Content-Type", ctype)
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}

func hasHiddenSegment(name string) bool {
	for _, segment := range strings.Split(name, "/") {
		if strings.HasPrefix(segment, ".") {
			return true
		}
	}
	return false
}

func looksLikeFile(name string) bool {
	return path.Ext(name) != ""
}
