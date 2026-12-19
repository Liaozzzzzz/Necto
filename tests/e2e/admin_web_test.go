package e2e

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/liaozzzzzz/necto/core/auth"
	"github.com/liaozzzzzz/necto/core/store"
	"github.com/playwright-community/playwright-go"
)

type adminE2EEnv struct {
	baseURL    string
	webPort    int
	configPath string
	nectoBin   string
}

// startAdminE2E starts a real nectod with the embedded admin SPA and an
// isolated temp data directory. The caller gets an admin account
// (admin / e2e-admin-password) and a built necto CLI for pair bootstrap.
func startAdminE2E(t *testing.T) *adminE2EEnv {
	t.Helper()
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
	nectoBin := filepath.Join(binDir, "necto")
	for _, target := range []struct{ out, pkg string }{
		{nectod, "./cmd/nectod"}, {nectoBin, "./cmd/necto"},
	} {
		build := exec.CommandContext(context.Background(), "go", "build", "-o", target.out, target.pkg)
		build.Dir = root
		if output, err := build.CombinedOutput(); err != nil {
			t.Fatalf("build %s: %v\n%s", target.pkg, err, output)
		}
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
	return &adminE2EEnv{baseURL: baseURL, webPort: webPort, configPath: configPath, nectoBin: nectoBin}
}

func newChromiumPage(t *testing.T) playwright.Page {
	t.Helper()
	pw, err := playwright.Run()
	if err != nil {
		t.Fatalf("start playwright: %v (install its Chromium driver first)", err)
	}
	browser, err := pw.Chromium.Launch(playwright.BrowserTypeLaunchOptions{Headless: playwright.Bool(true)})
	if err != nil {
		_ = pw.Stop()
		t.Fatalf("launch chromium: %v", err)
	}
	page, err := browser.NewPage()
	if err != nil {
		_ = browser.Close()
		_ = pw.Stop()
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = browser.Close()
		_ = pw.Stop()
	})
	return page
}

func loginAdmin(t *testing.T, page playwright.Page, baseURL string) {
	t.Helper()
	if _, err := page.Goto(baseURL+"/", playwright.PageGotoOptions{WaitUntil: playwright.WaitUntilStateNetworkidle}); err != nil {
		t.Fatalf("goto admin: %v", err)
	}
	if err := page.Locator("input[name='username']").Fill("admin"); err != nil {
		t.Fatal(err)
	}
	if err := page.Locator("input[name='password']").Fill("e2e-admin-password"); err != nil {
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
}

func openSendPage(t *testing.T, page playwright.Page) {
	t.Helper()
	if err := page.Locator("nav button:has-text('发送')").Click(); err != nil {
		t.Fatal(err)
	}
	if err := page.Locator("textarea#pair-uri").WaitFor(playwright.LocatorWaitForOptions{
		State: playwright.WaitForSelectorStateVisible, Timeout: playwright.Float(10000),
	}); err != nil {
		t.Fatalf("send page did not show the pair-URI unlock form: %v", err)
	}
}

// TestAdminWebLoginAndLockedSend verifies real-browser login and the rule that
// a Bearer login alone cannot reveal the send composer.
//
// Run with:
//
//	pnpm build:admin
//	NECTO_E2E=1 go test ./tests/e2e -run TestAdminWebLoginAndLockedSend -v
//
// It is opt-in because it needs a Chromium installed via playwright-go.
func TestAdminWebLoginAndLockedSend(t *testing.T) {
	if os.Getenv("NECTO_E2E") != "1" {
		t.Skip("set NECTO_E2E=1 (and build admin + install Playwright chromium) to run the browser E2E")
	}
	env := startAdminE2E(t)
	page := newChromiumPage(t)
	loginAdmin(t, page, env.baseURL)
	openSendPage(t, page)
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

// TestAdminWebSasUnlockAndSend runs the empty-hub bootstrap flow in a real
// browser: SAS confirm -> browser becomes a Web member -> send a ClipPut.
func TestAdminWebSasUnlockAndSend(t *testing.T) {
	if os.Getenv("NECTO_E2E") != "1" {
		t.Skip("set NECTO_E2E=1 (and build admin + install Playwright chromium) to run the browser E2E")
	}
	env := startAdminE2E(t)
	page := newChromiumPage(t)
	loginAdmin(t, page, env.baseURL)
	openSendPage(t, page)

	hubURL := fmt.Sprintf("ws://127.0.0.1:%d/ws/v1", env.webPort)
	bootstrap := exec.CommandContext(context.Background(), env.nectoBin, "--config", env.configPath,
		"pair", "bootstrap", "--hub", hubURL, "--sas")
	stdout, err := bootstrap.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	var bootstrapErr bytes.Buffer
	bootstrap.Stderr = &bootstrapErr
	if err := bootstrap.Start(); err != nil {
		t.Fatalf("start necto pair bootstrap: %v", err)
	}
	t.Cleanup(func() {
		_ = bootstrap.Process.Kill()
		_ = bootstrap.Wait()
		if t.Failed() {
			t.Logf("pair bootstrap output:\n%s", bootstrapErr.String())
		}
	})

	uriCh := make(chan string, 1)
	go func() {
		scanner := bufio.NewScanner(stdout)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if strings.HasPrefix(line, "necto://pair?") {
				uriCh <- line
				return
			}
		}
	}()
	var pairingURI string
	select {
	case pairingURI = <-uriCh:
	case <-time.After(20 * time.Second):
		t.Fatalf("timed out waiting for the bootstrap pairing URI: %s", bootstrapErr.String())
	}

	var dialogSeen atomic.Bool
	page.OnDialog(func(dialog playwright.Dialog) {
		if strings.Contains(dialog.Message(), "SAS") {
			dialogSeen.Store(true)
		}
		_ = dialog.Accept()
	})
	if err := page.Locator("textarea#pair-uri").Fill(pairingURI); err != nil {
		t.Fatal(err)
	}
	if err := page.Locator("button:has-text('配对并解锁')").Click(); err != nil {
		t.Fatal(err)
	}
	if err := page.Locator("#send-text").WaitFor(playwright.LocatorWaitForOptions{
		State: playwright.WaitForSelectorStateVisible, Timeout: playwright.Float(30000),
	}); err != nil {
		t.Fatalf("browser SAS unlock did not expose the send composer: %v", err)
	}
	if !dialogSeen.Load() {
		t.Fatal("browser did not ask for SAS confirmation before unlocking")
	}
	if err := page.Locator("#send-text").Fill("hello from the admin web e2e"); err != nil {
		t.Fatal(err)
	}
	if err := page.Locator("form:has(#send-text) button[type='submit']").Click(); err != nil {
		t.Fatal(err)
	}
	if err := page.Locator("[role='status']:has-text('已发送到全部设备')").WaitFor(playwright.LocatorWaitForOptions{
		State: playwright.WaitForSelectorStateVisible, Timeout: playwright.Float(20000),
	}); err != nil {
		t.Fatalf("ClipPut was not acknowledged after browser unlock: %v", err)
	}
	if err := bootstrap.Wait(); err != nil {
		t.Fatalf("pair bootstrap did not finish after the web member joined: %v", err)
	}
}
