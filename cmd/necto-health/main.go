// Command necto-health is the tiny liveness probe used by the NAS Docker image.
//
// It exits 0 when the daemon's /healthz endpoint answers with a 2xx status and
// exits non-zero otherwise. NECTO_HEALTH_URL overrides the default target URL.
package main

import (
	"fmt"
	"net/http"
	"os"
	"time"
)

const defaultHealthURL = "http://127.0.0.1:8080/healthz"

func check(url string) error {
	client := &http.Client{Timeout: 2 * time.Second}
	resp, err := client.Get(url)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("unexpected status %s", resp.Status)
	}
	return nil
}

func main() {
	url := os.Getenv("NECTO_HEALTH_URL")
	if url == "" {
		url = defaultHealthURL
	}
	if err := check(url); err != nil {
		fmt.Fprintln(os.Stderr, "necto-health:", err)
		os.Exit(1)
	}
}
