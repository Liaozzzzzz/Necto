//go:build windows || darwin

// Command necto-desktop is the Wails 2 desktop shell for Necto.
package main

import (
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"fmt"
	"log"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/liaozzzzzz/necto/core/config"
	"github.com/liaozzzzzz/necto/core/install"
	"github.com/liaozzzzzz/necto/core/version"
	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/mac"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

//go:embed all:frontend/dist
var assets embed.FS

type cliOptions struct {
	configPath     string
	configExplicit bool
	autostart      bool
	noTray         bool
	showVersion    bool
}

// parseCLIOptions deliberately ignores flags it does not own. In development
// Wails itself may append its own arguments; rejecting those would break
// `wails dev`.
func parseCLIOptions(args []string) (cliOptions, error) {
	var out cliOptions
	for i := 0; i < len(args); i++ {
		arg := args[i]
		switch {
		case arg == "--autostart":
			out.autostart = true
		case arg == "--no-tray":
			out.noTray = true
		case arg == "--version" || arg == "-version":
			out.showVersion = true
		case arg == "--config":
			if i+1 >= len(args) {
				return out, fmt.Errorf("--config requires a path")
			}
			i++
			out.configPath = args[i]
			out.configExplicit = true
		case strings.HasPrefix(arg, "--config="):
			out.configPath = strings.TrimPrefix(arg, "--config=")
			out.configExplicit = true
		}
	}
	if out.configExplicit && strings.TrimSpace(out.configPath) == "" {
		return out, fmt.Errorf("--config requires a non-empty path")
	}
	return out, nil
}

// desktopInstanceID scopes the single-instance lock to the resolved data root.
// Two configs with different storage.root directories can therefore run side
// by side; two instances pointing at the same data root still cannot collide.
func desktopInstanceID(storageRoot string) string {
	sum := sha256.Sum256([]byte(filepath.Clean(storageRoot)))
	return "com.necto.desktop." + hex.EncodeToString(sum[:8])
}

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	cli, err := parseCLIOptions(args)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto-desktop:", err)
		return 2
	}
	if cli.showVersion {
		fmt.Printf("necto-desktop %s\n", version.Version)
		return 0
	}
	configPath := cli.configPath
	explicit := cli.configExplicit || os.Getenv("NECTO_CONFIG") != ""
	if configPath == "" {
		configPath = config.DesktopConfigPath()
	}
	app, err := NewDesktopApp(configPath, explicit)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto-desktop: cannot start:", err)
		return 1
	}
	defer func() { _ = app.close() }()

	var (
		ctxMu    sync.RWMutex
		wailsCtx context.Context
		quitting atomic.Bool
		tray     *trayManager
		trayMu   sync.RWMutex
	)
	getTray := func() *trayManager {
		trayMu.RLock()
		defer trayMu.RUnlock()
		return tray
	}
	getCtx := func() context.Context {
		ctxMu.RLock()
		defer ctxMu.RUnlock()
		return wailsCtx
	}
	showWindow := func() {
		ctx := getCtx()
		if ctx == nil {
			return
		}
		runtime.WindowUnminimise(ctx)
		runtime.WindowShow(ctx)
		runtime.WindowSetAlwaysOnTop(ctx, true)
		runtime.WindowSetAlwaysOnTop(ctx, false)
	}
	quitApp := func() {
		if !quitting.CompareAndSwap(false, true) {
			return
		}
		ctx := getCtx()
		if ctx == nil {
			// No Wails context means the shutdown callback will not run for
			// us; stop the background runtime and close the store first.
			_ = app.close()
			os.Exit(0)
			return
		}
		runtime.Quit(ctx)
	}
	trayEnabled := !cli.noTray
	app.setHooks(appHooks{
		show: showWindow,
		quit: quitApp,
		refreshTray: func() {
			if trayEnabled {
				if manager := getTray(); manager != nil {
					manager.refresh()
				}
			}
		},
	})
	var manager *trayManager
	if trayEnabled {
		// Wails' OnStartup callback runs off the thread that entered wails.Run.
		// fyne/systray's Windows backend registers its hidden window class and
		// creates its window on the calling thread, so initialize it here on
		// the main thread (the same ordering as its own Run loop).
		manager = newTrayManager(app, showWindow, quitApp)
		trayMu.Lock()
		tray = manager
		trayMu.Unlock()
		if !manager.waitReady(2 * time.Second) {
			log.Printf("necto: tray failed to initialize; continuing without tray")
			trayEnabled = false
		}
	}
	app.setTrayAvailable(trayEnabled)

	startHidden := cli.autostart && trayEnabled
	err = wails.Run(&options.App{
		Title:                    install.Name() + " · 结绳",
		Frameless:                goruntime.GOOS == "windows",
		Width:                    1180,
		Height:                   780,
		MinWidth:                 1000,
		MinHeight:                680,
		BackgroundColour:         options.NewRGB(244, 240, 231),
		Assets:                   assets,
		StartHidden:              startHidden,
		HideWindowOnClose:        false,
		EnableDefaultContextMenu: true,
		Bind:                     []interface{}{app},
		OnStartup: func(ctx context.Context) {
			ctxMu.Lock()
			wailsCtx = ctx
			ctxMu.Unlock()
			app.onStartup(ctx)
			if trayEnabled && manager != nil {
				manager.start()
			}
		},
		OnDomReady: func(ctx context.Context) {
			runtime.EventsEmit(ctx, eventStatusChanged, nil)
		},
		OnBeforeClose: func(ctx context.Context) (prevent bool) {
			if !trayEnabled || quitting.Load() {
				return false
			}
			// Closing the window keeps Necto alive in the tray; only the tray's
			// Quit action (or a non-tray launch) actually ends the process.
			runtime.WindowHide(ctx)
			return true
		},
		OnShutdown: func(context.Context) {
			if manager := getTray(); manager != nil {
				manager.stop()
			}
			_ = app.close()
		},
		SingleInstanceLock: &options.SingleInstanceLock{
			UniqueId: desktopInstanceID(app.cfg.Storage.Root),
			OnSecondInstanceLaunch: func(options.SecondInstanceData) {
				if quitting.Load() {
					return
				}
				showWindow()
			},
		},
		DragAndDrop: &options.DragAndDrop{
			EnableFileDrop:     true,
			DisableWebViewDrop: true,
		},
		Mac: &mac.Options{
			TitleBar: mac.TitleBarHiddenInset(),
		},
		Windows: &windows.Options{
			Theme:               windows.Light,
			BackdropType:        windows.None,
			WebviewUserDataPath: filepath.Join(app.cfg.Storage.Root, "webview2"),
			DisableWindowIcon:   false,
		},
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto-desktop:", err)
		return 1
	}
	return 0
}
