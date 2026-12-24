// Command nectod is the Necto server daemon: SQLite hub, admin API, embedded
// Vite React admin console, and (in later milestones) the device transport.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	adminassets "github.com/liaozzzzzz/necto/apps/admin"
	"github.com/liaozzzzzz/necto/core/auth"
	"github.com/liaozzzzzz/necto/core/cas"
	"github.com/liaozzzzzz/necto/core/config"
	"github.com/liaozzzzzz/necto/core/discovery"
	"github.com/liaozzzzzz/necto/core/httpapi"
	"github.com/liaozzzzzz/necto/core/hub"
	"github.com/liaozzzzzz/necto/core/instance"
	"github.com/liaozzzzzz/necto/core/keystore"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
	"github.com/liaozzzzzz/necto/core/store"
	"github.com/liaozzzzzz/necto/core/version"
	"github.com/liaozzzzzz/necto/core/wss"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "nectod:", err)
		os.Exit(1)
	}
}

type cliFlags struct {
	configPath string
	configSet  bool
	root       string
	keyfile    string
	webBind    string
	webDir     string
	version    bool
	check      bool
}

func run(args []string) error {
	defaultConfig := os.Getenv("NECTO_CONFIG")
	if defaultConfig == "" {
		defaultConfig = config.DefaultConfigPath()
	}
	fs := flag.NewFlagSet("nectod", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	var flags cliFlags
	fs.StringVar(&flags.configPath, "config", defaultConfig, "path to necto.toml")
	fs.StringVar(&flags.root, "root", "", "override storage.root")
	fs.StringVar(&flags.keyfile, "keyfile", "", "path to the 32-byte KEK keyfile (default <root>/master.key)")
	fs.StringVar(&flags.webBind, "web-bind", "", "override web.bind")
	fs.StringVar(&flags.webDir, "web-dir", "", "serve the admin SPA from this directory")
	fs.BoolVar(&flags.version, "version", false, "print version and exit")
	fs.BoolVar(&flags.check, "check", false, "validate configuration, lock, and database, then exit")
	fs.Usage = func() {
		fmt.Fprintln(os.Stderr, "Usage: nectod [--config path] [--root dir] [--keyfile path] [--web-bind host:port] [--web-dir dir]")
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 0 {
		return fmt.Errorf("unexpected argument %q", fs.Arg(0))
	}
	flags.configSet = os.Getenv("NECTO_CONFIG") != "" || flagWasSet(fs, "config")
	if flags.version {
		fmt.Println("nectod", version.Version)
		return nil
	}

	cfg, warnings, err := config.Load(flags.configPath, flags.configSet)
	if err != nil {
		return err
	}
	if flags.root != "" {
		root, err := filepath.Abs(flags.root)
		if err != nil {
			return fmt.Errorf("resolve --root: %w", err)
		}
		cfg.Storage.Root = root
	}
	if flags.webBind != "" {
		cfg.Web.Bind = flags.webBind
	}
	if flags.webDir != "" {
		dir, err := filepath.Abs(flags.webDir)
		if err != nil {
			return fmt.Errorf("resolve --web-dir: %w", err)
		}
		cfg.Web.Admin = dir
	}
	if err := cfg.Validate(); err != nil {
		return err
	}

	logger, closeLog, err := newLogger(cfg.Log.Level, cfg.Log.Dir)
	if err != nil {
		return err
	}
	if closeLog != nil {
		defer closeLog()
	}
	slog.SetDefault(logger)
	for _, warning := range warnings {
		logger.Warn(warning)
	}
	logger.Info("starting necto server", "version", version.Version, "root", cfg.Storage.Root)

	lock, err := instance.Acquire(filepath.Join(cfg.Storage.Root, "nectod.lock"))
	if err != nil {
		var locked *instance.LockedError
		if errors.As(err, &locked) {
			return err
		}
		return err
	}
	defer func() {
		if err := lock.Release(); err != nil {
			logger.Error("release instance lock failed", "error", err)
		}
	}()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	st, err := store.Open(ctx, filepath.Join(cfg.Storage.Root, "hub.db"))
	if err != nil {
		return err
	}
	defer func() {
		if err := st.Close(); err != nil {
			logger.Error("close database failed", "error", err)
		}
	}()
	keyfilePath := flags.keyfile
	if keyfilePath == "" {
		keyfilePath = filepath.Join(cfg.Storage.Root, "master.key")
	}
	ks, err := keystore.Open(ctx, filepath.Join(cfg.Storage.Root, "keys.db"),
		keystore.KeyfileProvider{Path: keyfilePath})
	if err != nil {
		return err
	}
	rt, err := hub.Open(ctx, hub.Options{Store: st, KeyStore: ks, Rand: rand.Reader})
	if err != nil {
		_ = ks.Close()
		return err
	}
	defer func() {
		if err := rt.Close(); err != nil {
			logger.Error("close runtime keys failed", "error", err)
		}
	}()
	logger.Info("server identity loaded",
		"device_id", hex.EncodeToString(rt.DeviceID()),
		"group_id", hex.EncodeToString(rt.GroupID()),
		"epoch", rt.Epoch())
	if flags.check {
		schemaVersion, _ := st.SchemaVersion(ctx)
		logger.Info("configuration, database and identity are valid", "schema_version", schemaVersion)
		return nil
	}

	authService, err := auth.New(st)
	if err != nil {
		return err
	}
	if cleaned, err := authService.CleanupSessions(ctx); err != nil {
		logger.Warn("cleanup expired admin sessions failed", "error", err)
	} else if cleaned > 0 {
		logger.Info("cleaned expired admin sessions", "count", cleaned)
	}
	admins, err := authService.ListAdmins(ctx)
	if err == nil && len(admins) == 0 {
		logger.Warn("no admin accounts exist yet; create one locally with `necto admin add <username>`")
	}
	chunkStore, err := cas.Open(filepath.Join(cfg.Storage.Root, "chunks"))
	if err != nil {
		return err
	}
	wsHandler, err := wss.New(wss.Config{
		Runtime: rt, Chunks: chunkStore, AllowedOrigins: cfg.Web.AllowedOrigins, Logger: logger,
		// First-time devices may finish a needs_pairing handshake; the session
		// policy still blocks Envelope/KeyGrant traffic until pairing succeeds.
		AllowPairing: true,
		// Bound the number of queued envelopes outstanding per connection; the
		// configured batch was previously not passed through to the transport.
		QueueBatch:            cfg.Queue.EnvelopeBatch,
		DefaultTTLMs:          uint64(cfg.Queue.EnvelopeTTLHours) * uint64(time.Hour/time.Millisecond),
		MaxEnvelopesPerDevice: cfg.Queue.MaxEnvelopesPerDevice,
	})
	if err != nil {
		return err
	}
	// Connected devices stay "online" for as long as their authenticated
	// session is alive; the live connection map is the source of truth for
	// DevList and the admin API. Refresh last_seen_ms while connected so the
	// "最近在线" column and DevList snapshots do not freeze at handshake time.
	go func() {
		interval := time.Duration(cfg.Queue.DevicesOnlineTTLS) * time.Second / 2
		if interval < time.Second {
			interval = time.Second
		}
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				for id := range wsHandler.OnlineDeviceIDs() {
					rawID, decodeErr := hex.DecodeString(id)
					if decodeErr != nil {
						continue
					}
					if touchErr := st.TouchMember(ctx, rawID, now.UnixMilli()); touchErr != nil &&
						!errors.Is(touchErr, store.ErrMemberRevoked) && !errors.Is(touchErr, store.ErrNotMember) {
						logger.Debug("refresh online member last_seen failed", "device_id", id, "error", touchErr)
					}
				}
			}
		}
	}()

	quicServer, quicAddr, err := quictransport.Listen(quictransport.ServerConfig{
		ListenAddr: fmt.Sprintf(":%d", cfg.Network.ListenPort), Handler: wsHandler, Logger: logger,
		IdleTimeout: time.Duration(cfg.Network.IdleTimeoutS) * time.Second,
		Heartbeat:   time.Duration(cfg.Network.HeartbeatS) * time.Second,
	})
	if err != nil {
		return err
	}
	quicCtx, cancelQuic := context.WithCancel(ctx)
	defer cancelQuic()
	go func() {
		if serveErr := quicServer.Serve(quicCtx); serveErr != nil {
			logger.Error("QUIC listener stopped", "error", serveErr)
			stop()
		}
	}()
	defer func() { _ = quicServer.Close() }()
	logger.Info("QUIC listener ready", "address", quicAddr)
	if cfg.Network.MDNS {
		_, portText, splitErr := net.SplitHostPort(quicAddr)
		port, parseErr := strconv.Atoi(portText)
		if splitErr != nil || parseErr != nil || port <= 0 || port > 65535 {
			logger.Warn("cannot advertise mDNS: invalid QUIC address", "address", quicAddr)
		} else if advertised, advertiseErr := discovery.Advertise(discovery.AdvertiseOptions{
			Port: port, DeviceID: rt.DeviceID(), Fingerprint: rt.Identity().Fingerprint(), Name: cfg.Device.Name,
		}); advertiseErr != nil {
			logger.Warn("mDNS advertisement failed; explicit hub addresses still work", "error", advertiseErr)
		} else {
			defer advertised.Shutdown()
			logger.Info("mDNS advertised", "service", discovery.Service, "port", port)
		}
	}

	// Queue housekeeping is independent of the admin web listener. Retrieval
	// already filters expired rows, but this loop actually removes recipient
	// rows and old key grants so offline storage does not grow forever.
	go func() {
		ticker := time.NewTicker(10 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				nowMs := time.Now().UnixMilli()
				if n, cleanupErr := st.ExpireEnvelopes(ctx, nowMs); cleanupErr != nil {
					logger.Warn("expire envelopes failed", "error", cleanupErr)
				} else if n > 0 {
					logger.Info("expired hub envelopes", "count", n)
				}
				// A sender may retry an envelope until its own ledger window
				// (7 days) closes, so keep bodies for one more week after
				// expiry before dropping the ciphertext.
				if n, cleanupErr := st.ClearExpiredEnvelopeBodies(ctx, nowMs, int64(7*24*time.Hour/time.Millisecond)); cleanupErr != nil {
					logger.Warn("clear expired envelope bodies failed", "error", cleanupErr)
				} else if n > 0 {
					logger.Info("cleared expired envelope bodies", "count", n)
				}
				if n, cleanupErr := st.ExpireKeyGrants(ctx, nowMs); cleanupErr != nil {
					logger.Warn("expire key grants failed", "error", cleanupErr)
				} else if n > 0 {
					logger.Info("expired key grants", "count", n)
				}
				// CAS entries are encrypted blobs; their last upload or
				// ChunkFetch read refreshes mtime. After file TTL with no
				// reader the hub can reclaim them without knowing the key or
				// decrypting the filename.
				if cfg.Retention.FileTTLHours > 0 {
					cutoff := time.Now().Add(-time.Duration(cfg.Retention.FileTTLHours) * time.Hour)
					if n, cleanupErr := chunkStore.Sweep(cutoff); cleanupErr != nil {
						logger.Warn("sweep chunk store failed", "error", cleanupErr)
					} else if n > 0 {
						logger.Info("swept expired chunks", "count", n)
					}
				}
			}
		}
	}()

	queueCfg := newQueueSettings(flags.configPath, cfg, wsHandler, st, logger)
	if cfg.Web.Enabled {
		if err := serveWeb(ctx, logger, cfg, st, authService, wsHandler, queueCfg, rt); err != nil {
			return err
		}
	} else {
		logger.Info("web interface is disabled (set [web] enabled = true to start the admin API)")
		<-ctx.Done()
		logger.Info("shutdown requested")
	}
	return nil
}

func serveWeb(ctx context.Context, logger *slog.Logger, cfg config.Config, st *store.Store, authService *auth.Service, webSocket *wss.Server, queueCfg *queueSettings, rt *hub.Runtime) error {
	serverCtx, cancelServer := context.WithCancel(ctx)
	defer cancelServer()
	var adminFS fs.FS
	if cfg.Web.Admin != "off" {
		if cfg.Web.Admin == "embed" {
			fsys, err := adminassets.FS()
			if err != nil {
				return fmt.Errorf("open embedded admin assets: %w", err)
			}
			adminFS = fsys
		} else {
			adminFS = os.DirFS(cfg.Web.Admin)
		}
	}
	startedAt := time.Now().UnixMilli()
	handler, err := httpapi.NewHandler(httpapi.Options{
		Store: st, Auth: authService, AdminMode: cfg.Web.Admin,
		AllowedOrigins: cfg.Web.AllowedOrigins, QuotaBytes: cfg.Storage.QuotaBytes,
		OnlineTTL:     time.Duration(cfg.Queue.DevicesOnlineTTLS) * time.Second,
		OnlineDevices: webSocket.OnlineDeviceIDs,
		StartedAtMs:   startedAt, Version: version.Version, Logger: logger, WebSocket: webSocket,
		Settings: queueCfg.hooks(),
		GroupInfo: func(context.Context) (httpapi.GroupInfoResult, error) {
			return httpapi.GroupInfoResult{
				GroupID: rt.GroupID(), DeviceID: rt.DeviceID(),
				Ed25519Public: append([]byte(nil), rt.Identity().Ed25519Public...),
			}, nil
		},
		BindGroup: func(ctx context.Context, req httpapi.BindGroupRequest) (httpapi.BindGroupResult, error) {
			members := make([]hub.LocalGroupMember, 0, len(req.Members))
			for _, member := range req.Members {
				members = append(members, hub.LocalGroupMember{
					DeviceID: member.DeviceID, Name: member.Name, Platform: member.Platform,
					IDPub: member.IDPub, XPub: member.XPub,
					Capabilities: member.Capabilities, JoinedAtMs: member.JoinedAtMs,
				})
			}
			if err := rt.AdoptLocalGroup(ctx, req.GroupID, req.Epoch, members); err != nil {
				return httpapi.BindGroupResult{}, err
			}
			return httpapi.BindGroupResult{
				DeviceID: rt.DeviceID(), Ed25519Public: append([]byte(nil), rt.Identity().Ed25519Public...),
			}, nil
		},
	}, adminFS)
	if err != nil {
		return err
	}

	listener, err := net.Listen("tcp", cfg.Web.Bind)
	if err != nil {
		return fmt.Errorf("listen on web.bind %q: %w", cfg.Web.Bind, err)
	}
	server := &http.Server{
		Handler: handler, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second,
		WriteTimeout: 30 * time.Second, IdleTimeout: 120 * time.Second, MaxHeaderBytes: 64 << 10,
		ErrorLog: slog.NewLogLogger(logger.Handler(), slog.LevelError),
	}
	serveErr := make(chan error, 1)
	go func() {
		defer func() {
			if r := recover(); r != nil {
				err := fmt.Errorf("http server panic: %v", r)
				logger.Error("http server panic", "panic", r)
				serveErr <- err
			}
		}()
		logger.Info("admin web listening", "address", listener.Addr().String(), "admin", adminDisplay(cfg.Web.Admin))
		if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serveErr <- err
		}
	}()

	cleanupDone := make(chan struct{})
	go func() {
		defer close(cleanupDone)
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-serverCtx.Done():
				return
			case <-ticker.C:
				cleaned, err := authService.CleanupSessions(serverCtx)
				if err != nil {
					logger.Warn("cleanup expired admin sessions failed", "error", err)
				} else if cleaned > 0 {
					logger.Info("cleaned expired admin sessions", "count", cleaned)
				}
			}
		}
	}()

	select {
	case err := <-serveErr:
		cancelServer()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_ = server.Shutdown(shutdownCtx)
		cancel()
		<-cleanupDone
		return fmt.Errorf("serve admin web: %w", err)
	case <-serverCtx.Done():
	}

	logger.Info("shutting down admin web")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		logger.Error("graceful shutdown failed", "error", err)
		_ = server.Close()
	}
	<-cleanupDone
	return nil
}

func adminDisplay(admin string) string {
	if admin == "embed" || admin == "off" {
		return admin
	}
	return "directory"
}

func newLogger(levelText, dir string) (*slog.Logger, func(), error) {
	var level slog.Level
	switch strings.ToLower(levelText) {
	case "error":
		level = slog.LevelError
	case "warn":
		level = slog.LevelWarn
	case "info":
		level = slog.LevelInfo
	case "debug":
		level = slog.LevelDebug
	case "trace":
		level = slog.LevelDebug - 4
	default:
		return nil, nil, fmt.Errorf("invalid log level %q", levelText)
	}
	var out *os.File = os.Stderr
	closeFn := func() {}
	if dir != "" {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, nil, fmt.Errorf("create log directory: %w", err)
		}
		path := filepath.Join(dir, "nectod.log")
		f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
		if err != nil {
			return nil, nil, fmt.Errorf("open log file: %w", err)
		}
		out = f
		closeFn = func() { _ = f.Close() }
	}
	handler := slog.NewTextHandler(out, &slog.HandlerOptions{Level: level})
	return slog.New(handler), closeFn, nil
}

func flagWasSet(fs *flag.FlagSet, name string) bool {
	set := false
	fs.Visit(func(f *flag.Flag) {
		if f.Name == name {
			set = true
		}
	})
	return set
}
