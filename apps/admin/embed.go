// Package adminassets embeds the built Vite SPA for nectod.
package adminassets

import (
	"embed"
	"io/fs"
)

// dist is produced by `npm --prefix apps/admin run build`. The tracked
// .gitkeep lets this package compile before the first frontend build.
//
//go:embed all:dist
var dist embed.FS

// FS returns the embedded bundle rooted at the dist directory. It returns
// fs.ErrNotExist when only the placeholder is present.
func FS() (fs.FS, error) {
	return fs.Sub(dist, "dist")
}
