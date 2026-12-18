//go:build !windows && !darwin

// Command necto-desktop is only built for the documented Windows and macOS
// targets. This stub keeps `go test ./...` working on Linux/BSD without pulling
// in Wails' GTK/webkit system dependencies.
package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Fprintln(os.Stderr, "necto-desktop: supported desktop targets are Windows and macOS")
	os.Exit(1)
}
