package e2e

import (
	"bytes"
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/auth"
	"github.com/liaozzzzzz/necto/core/store"
	"github.com/playwright-community/playwright-go"
)

// TestAdminWebLoginAndLockedSend is a real-browser smoke test for the admin
// web login and the "login alone cannot send" rule. It starts a real nectod
// with an embedded admin SPA and an isolated temp data directory.
//
// Run with:
//
//	pnpm build:admin
//	NECTO_E2E=1 go test -tags e2e ./tests/e2e -run TestAdminWebLoginAndLockedSend -v
//
// It is opt-in because it needs a Chromium installed via playwright-go.
func TestAdminWebLoginAndLockedSend(t *testing.T) {
	if os.Getenv("NECTO_E2E") != "1" {
		t.Skip("set NECTO_E2E=1 (and build admin + install Playwright chromium) to run the browser E2E")
	}
	root, err := filepath.Abs(filepath.Join("..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	dist := filepath.Join(root, "apps", "admin", "dist")
	if _, err := os.Stat(filepath.Join(dist, "index.html")); err != nil {
		t.Fatalf("admin dist missing: run `pnpm build:admin` first: %v", err)
	}
	binDir := t.TempDir()
	nectod := filepath.Join(binDir, "nectod")
	build := exec.CommandContext(context.Background(), "go", "build", "-o", nectod, "./cmd/nectod")
	build.Dir = root
	if output, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build nectod: %v\n%s", err, output)
	}

	dataRoot := t.TempDir()
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(dataRoot, "hub.db"))
	if err != nil {
		t.Fatal(err)
	}
	authService, err := auth.New(st)
	if err != nil {
		t.Fatal(err)
	}
	password := "e2e-admin-password"
	hash, err := authService.HashPassword(password)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateAdmin(ctx, "admin", hash, time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	// Reserve one TCP port for the admin listener and one UDP port for QUIC.
	tcpListener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	webPort := tcpListener.Addr().(*net.TCPAddr).Port
	_ = tcpListener.Close()
	udpListener, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	quicPort := udpListener.LocalAddr().(*net.UDPAddr).Port
	_ = udpListener.Close()

	configPath := filepath.Join(dataRoot, "necto.toml")
	configText := fmt.Sprintf("[storage]\nroot = %q\n[web]\nenabled = true\nbind = \"127.0.0.1:%d\"\n[network]\nmdns = false\nlisten_port = %d\n", dataRoot, webPort, quicPort)
	if err := os.WriteFile(configPath, []byte(configText), 0o600); err != nil {
		t.Fatal(err)
	}
	var logs bytes.Buffer
	server := exec.CommandContext(ctx, nectod, "--config", configPath, "--web-dir", dist, "--web-bind", fmt.Sprintf("127.0.0.1:%d", webPort))
	server.Stdout = &logs
	server.Stderr = &logs
	if err := server.Start(); err != nil {
		t.Fatalf("start nectod: %v", err)
	}
	t.Cleanup(func() {
		_ = server.Process.Kill()
		_ = server.Wait()
		if t.Failed() {
			t.Logf("nectod output:\n%s", logs.String())
		}
	})

	baseURL := fmt.Sprintf("http://127.0.0.1:%d", webPort)
	client := &http.Client{Timeout: time.Second}
	ready := false
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); {
		resp, err := client.Get(baseURL + "/healthz")
		if err == nil {
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				ready = true
				break
			}
		}
		time.Sleep(150 * time.Millisecond)
	}
	if !ready {
		t.Fatalf("nectod admin did not become ready at %s", baseURL)
	}

	pw, err := playwright.Run()
	if err != nil {
		t.Fatalf("start playwright: %v", err)
	}
	defer pw.Stop()
	browser, err := pw.Chromium.Launch(playwright.BrowserTypeLaunchOptions{Headless: playwright.Bool(true)})
	if err != nil {
		t.Fatalf("launch chromium: %v", err)
	}
	defer browser.Close()
	page, err := browser.NewPage()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := page.Goto(baseURL+"/", playwright.PageGotoOptions{WaitUntil: playwright.WaitUntilStateNetworkidle}); err != nil {
		t.Fatalf("goto admin: %v", err)
	}
	if err := page.Locator("input[name='username']").Fill("admin"); err != nil {
		t.Fatal(err)
	}
	if err := page.Locator("input[name='password']").Fill(password); err != nil {
		t.Fatal(err)
	}
	if err := page.Locator("button[type='submit']").Click(); err != nil {
		t.Fatal(err)
	}
	if err := page.Locator("nav button:has-text('发送')").WaitFor(playwright.LocatorWaitForOptions{
		State: playwright.WaitForSelectorStateVisible, Timeout: playwright.Float(15000),
	}); err != nil {
		t.Fatalf("admin login did not reach the dashboard: %v", err)
	}
	if err := page.Locator("nav button:has-text('发送')").Click(); err != nil {
		t.Fatal(err)
	}
	if err := page.Locator("textarea#pair-uri").WaitFor(playwright.LocatorWaitForOptions{
		State: playwright.WaitForSelectorStateVisible, Timeout: playwright.Float(10000),
	}); err != nil {
		t.Fatalf("send page did not show the pair-URI unlock form: %v", err)
	}
	// A Bearer login must not expose the sending composer until SAS unlock.
	if count, err := page.Locator("#send-text").Count(); err != nil || count != 0 {
		t.Fatalf("login-only send composer count = %d, err=%v", count, err)
	}
	body, err := page.Locator("body").TextContent()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(body, "用可信设备配对解锁") {
		t.Fatalf("send page did not explain the member unlock: %s", body)
	}
}
