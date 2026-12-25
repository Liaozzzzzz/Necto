package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/liaozzzzzz/necto/core/config"
	"github.com/liaozzzzzz/necto/core/hub"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keygrant"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	"github.com/liaozzzzzz/necto/core/service"
	"github.com/liaozzzzzz/necto/core/store"
)

func pairUsage() {
	fmt.Fprint(os.Stderr, `Usage:
  necto [--config path] [--keyfile path] pair bootstrap [--hub ws(s)://.../ws/v1] [--sas] [--ttl 5m]
  necto [--config path] [--keyfile path] pair invite [--sas] [--host host:port] [--web-port n] [--ttl 5m]
  necto [--config path] [--keyfile path] pair join <necto://pair?...> [--hub ws(s)://.../ws/v1] [--sas]
  necto [--config path] pair bind-token [--ttl 10m]
`)
}

func runPair(configPath string, explicit bool, keyfile string, args []string) int {
	if len(args) == 0 {
		pairUsage()
		return 2
	}
	switch args[0] {
	case "bootstrap":
		return runPairBootstrap(configPath, explicit, keyfile, args[1:])
	case "invite":
		return runPairInvite(configPath, explicit, keyfile, args[1:])
	case "join":
		return runPairJoin(configPath, explicit, keyfile, args[1:])
	case "bind-token":
		return runPairBindToken(configPath, explicit, args[1:])
	case "help", "--help", "-h":
		pairUsage()
		return 0
	default:
		fmt.Fprintf(os.Stderr, "necto pair: unknown action %q\n", args[0])
		pairUsage()
		return 2
	}
}

// localQUICURL derives the NAS QUIC address for the bootstrap flow, which is
// run on the NAS itself. The CLI has no binding yet, so this is the only way
// the first QR can advertise the QUIC listener. An ephemeral port (0) cannot
// be advertised safely here; discovery will fill it in later.
func localQUICURL(cfg config.Config, hubURL string) string {
	if cfg.Network.ListenPort <= 0 || cfg.Network.ListenPort > 65535 {
		return ""
	}
	u, err := url.Parse(hubURL)
	if err != nil || u.Hostname() == "" {
		return ""
	}
	return "quic://" + net.JoinHostPort(u.Hostname(), strconv.Itoa(cfg.Network.ListenPort))
}

func pairKeyfile(cfg config.Config, keyfile string) string {
	if keyfile != "" {
		return keyfile
	}
	return filepath.Join(cfg.Storage.Root, "master.key")
}

func runPairInvite(configPath string, explicit bool, keyfile string, args []string) int {
	fs := flag.NewFlagSet("necto pair invite", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	showSAS := fs.Bool("sas", false, "show the six-digit SAS when a candidate connects")
	host := fs.String("host", "", "host:port placed in the pairing URI (default: hub URL host)")
	webPort := fs.Uint("web-port", 0, "Web/WSS port placed in the pairing URI")
	ttl := fs.Duration("ttl", 5*time.Minute, "invitation lifetime (max 5m)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() != 0 {
		fmt.Fprintf(os.Stderr, "necto pair invite: unexpected argument %q\n", fs.Arg(0))
		return 2
	}
	if *webPort > 65535 {
		fmt.Fprintln(os.Stderr, "necto pair invite: --web-port must be 1..65535")
		return 2
	}
	cfg, _, err := config.Load(configPath, explicit)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	st, ks, id, group, keys, epoch, err := openPairedDevice(ctx, cfg, keyfile)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer st.Close()
	defer ks.Close()
	defer id.Wipe()
	svc, err := service.New(ctx, service.Options{
		Store: st, Identity: id, Keys: keys, KeyStore: ks,
		KeyEpochRetentionDays: cfg.Retention.KeyEpochRetentionDays,
		RotateIntervalDays:    cfg.Security.RotateIntervalDays,
		UploadPolicy:          cfg.File.UploadPolicy,
		DeviceName:            cfg.Device.Name, Platform: localPlatform(),
		Hub: service.HubConfig{
			URL: group.HubURL, QUICURL: group.HubQUICURL, DeviceID: group.HubDeviceID,
			Ed25519Public: group.HubIDPub, GroupID: group.GroupID, Epoch: epoch,
		},
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer svc.Close()
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	runDone := make(chan error, 1)
	go func() { runDone <- svc.Run(runCtx) }()
	if err := waitPairConnected(ctx, svc, 15*time.Second); err != nil {
		cancel()
		<-runDone
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	view, err := svc.CreateInvitation(ctx, service.InvitationOptions{
		TTL: *ttl, Host: *host, WebPort: uint16(*webPort),
	})
	if err != nil {
		cancel()
		<-runDone
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	initial, err := st.ListPeers(ctx, false)
	if err != nil {
		cancel()
		<-runDone
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	known := make(map[string]struct{}, len(initial))
	for _, p := range initial {
		known[string(p.DeviceID)] = struct{}{}
	}
	fmt.Println(view.URI)
	fmt.Fprintf(os.Stderr, "Pairing URI printed above. It expires at %s. Keep it private.\n",
		time.UnixMilli(view.ExpiresAtMs).Format(time.RFC3339))
	if *showSAS {
		fmt.Fprintln(os.Stderr, "The six-digit SAS will be printed when a device connects; compare it with the joining device.")
	}
	shas := make(map[string]struct{})
	deadline := time.UnixMilli(view.ExpiresAtMs).Add(20 * time.Second)
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			cancel()
			<-runDone
			fmt.Fprintln(os.Stderr, "necto pair invite: cancelled")
			return 1
		case <-ticker.C:
			if time.Now().After(deadline) {
				cancel()
				<-runDone
				fmt.Fprintln(os.Stderr, "necto pair invite: invitation expired or no device completed pairing")
				return 1
			}
			peers, err := st.ListPeers(ctx, false)
			if err != nil {
				continue
			}
			for _, p := range peers {
				if _, ok := known[string(p.DeviceID)]; !ok {
					fmt.Fprintf(os.Stderr, "Paired new device %x (%s).\n", p.DeviceID, p.Name)
					cancel()
					<-runDone
					return 0
				}
			}
			if !*showSAS {
				continue
			}
			for _, pending := range svc.PendingPairings() {
				key := string(pending.DeviceID)
				if _, ok := shas[key]; ok {
					continue
				}
				shas[key] = struct{}{}
				fmt.Fprintf(os.Stderr, "SAS for %x: %s\n", pending.DeviceID, pending.SAS)
			}
		}
	}
}

func runPairJoin(configPath string, explicit bool, keyfile string, args []string) int {
	fs := flag.NewFlagSet("necto pair join", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	hubURL := fs.String("hub", "", "override WSS URL (use wss:// in production)")
	useSAS := fs.Bool("sas", false, "prompt to compare the six-digit SAS before confirming")
	timeout := fs.Duration("timeout", 30*time.Second, "pairing timeout")
	uri := ""
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		uri = args[0]
		args = args[1:]
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if uri == "" {
		if fs.NArg() != 1 {
			fmt.Fprintln(os.Stderr, "necto pair join: exactly one necto://pair URI is required")
			return 2
		}
		uri = fs.Arg(0)
	} else if fs.NArg() != 0 {
		fmt.Fprintf(os.Stderr, "necto pair join: unexpected argument %q\n", fs.Arg(0))
		return 2
	}
	cfg, _, err := config.Load(configPath, explicit)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	ks, err := keystore.Open(ctx, filepath.Join(cfg.Storage.Root, "keys.db"),
		keystore.KeyfileProvider{Path: pairKeyfile(cfg, keyfile)})
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer ks.Close()
	id, created, err := ks.LoadOrCreateIdentity(ctx, rand.Reader)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer id.Wipe()
	if created {
		fmt.Fprintf(os.Stderr, "Created new device identity %x.\n", id.DeviceID)
	}
	st, err := localstore.Open(ctx, filepath.Join(cfg.Storage.Root, "necto.db"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer st.Close()
	if existing, ok, err := st.SharedGroup(ctx, false); err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	} else if ok {
		fmt.Fprintf(os.Stderr, "necto: this device is already paired (%s); remove the existing binding before joining another hub\n", existing.HubURL)
		return 1
	}
	opts := service.JoinOptions{
		Store: st, KeyStore: ks, Identity: id, URI: uri,
		DeviceName: cfg.Device.Name, Platform: localPlatform(),
		HubURL: *hubURL, Timeout: *timeout,
	}
	if *useSAS {
		reader := bufio.NewReader(os.Stdin)
		opts.ConfirmSAS = func(s string) (bool, error) {
			fmt.Fprintf(os.Stderr, "SAS for this pairing: %s\n", s)
			fmt.Fprint(os.Stderr, "Confirm that the trusted device shows the same six digits [y/N]: ")
			line, err := reader.ReadString('\n')
			if err != nil && len(line) == 0 {
				return false, errors.New("no SAS confirmation supplied")
			}
			ok := strings.Contains(strings.ToLower(strings.TrimSpace(line)), "y")
			return ok, nil
		}
	}
	res, err := service.Join(ctx, opts)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	fmt.Fprintf(os.Stderr, "Paired device %x with inviter %x; hub %s; epoch %d; SAS %s.\n",
		id.DeviceID, res.Inviter.DeviceID, res.Binding.URL, res.KeyEpoch, res.SAS)
	fmt.Fprintln(os.Stderr, "Start Necto again to sync with the hub. The trusted device has been asked to admit this device.")
	return 0
}

func openPairedDevice(ctx context.Context, cfg config.Config, keyfile string) (
	st *localstore.Store, ks *keystore.Store, id *identity.Identity,
	group localstore.Group, keys service.MapKeyRing, maxEpoch uint32, err error,
) {
	st, err = localstore.Open(ctx, filepath.Join(cfg.Storage.Root, "necto.db"))
	if err != nil {
		return
	}
	ok := false
	defer func() {
		if !ok {
			_ = st.Close()
		}
	}()
	group, found, err := st.SharedGroup(ctx, false)
	if err != nil {
		return
	}
	if !found {
		err = errors.New("this device is not paired with a hub; run `necto pair join <necto://pair...>` first")
		return
	}
	ks, err = keystore.Open(ctx, filepath.Join(cfg.Storage.Root, "keys.db"),
		keystore.KeyfileProvider{Path: pairKeyfile(cfg, keyfile)})
	if err != nil {
		return
	}
	defer func() {
		if !ok {
			_ = ks.Close()
		}
	}()
	id, err = ks.LoadIdentity(ctx)
	if err != nil {
		return
	}
	entries, err := ks.LoadGroupKeys(ctx, group.GroupID)
	if err != nil {
		return
	}
	if len(entries) == 0 {
		err = errors.New("paired binding exists but keys.db has no group key; pair again")
		return
	}
	keys = make(service.MapKeyRing, len(entries))
	for _, e := range entries {
		keys[e.Epoch] = e.Key
		if e.Epoch > maxEpoch {
			maxEpoch = e.Epoch
		}
	}
	ok = true
	return
}

func waitPairConnected(ctx context.Context, svc *service.Service, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for {
		if svc.Status().Connected {
			return nil
		}
		if time.Now().After(deadline) {
			if last := svc.Status().LastError; last != "" {
				return fmt.Errorf("could not connect to hub: %s", last)
			}
			return errors.New("could not connect to hub before timeout")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}
}

// hubWSSURL finds the local web endpoint when hub.url is not already a
// WebSocket URL. It mirrors nectod's web.bind and is used by bootstrap where
// the CLI and daemon run on the same host.
func hubWSSURL(cfg config.Config) (string, error) {
	if strings.HasPrefix(cfg.Hub.URL, "ws://") || strings.HasPrefix(cfg.Hub.URL, "wss://") {
		return cfg.Hub.URL, nil
	}
	if !cfg.Web.Enabled {
		return "", errors.New("web.enabled is false; enable [web] or pass --hub ws(s)://host:port/ws/v1")
	}
	host, port, err := net.SplitHostPort(cfg.Web.Bind)
	if err != nil {
		return "", fmt.Errorf("web.bind must be host:port: %w", err)
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	return "ws://" + net.JoinHostPort(host, port) + "/ws/v1", nil
}

func runPairBootstrap(configPath string, explicit bool, keyfile string, args []string) int {
	fs := flag.NewFlagSet("necto pair bootstrap", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	hubOverride := fs.String("hub", "", "override WSS URL for the local hub")
	showSAS := fs.Bool("sas", false, "show the six-digit SAS when a candidate connects")
	ttl := fs.Duration("ttl", 5*time.Minute, "invitation lifetime (max 5m)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() != 0 {
		fmt.Fprintf(os.Stderr, "necto pair bootstrap: unexpected argument %q\n", fs.Arg(0))
		return 2
	}
	cfg, _, err := config.Load(configPath, explicit)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	hubURL := *hubOverride
	if hubURL == "" {
		hubURL, err = hubWSSURL(cfg)
		if err != nil {
			fmt.Fprintln(os.Stderr, "necto:", err)
			return 1
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	st, err := store.Open(ctx, filepath.Join(cfg.Storage.Root, "hub.db"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer st.Close()
	ks, err := keystore.Open(ctx, filepath.Join(cfg.Storage.Root, "keys.db"),
		keystore.KeyfileProvider{Path: pairKeyfile(cfg, keyfile)})
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	rt, err := hub.Open(ctx, hub.Options{Store: st, KeyStore: ks})
	if err != nil {
		_ = ks.Close()
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer rt.Close()
	// The hub server identity cannot authenticate to itself (handshake rejects
	// same-device peers), so bootstrap uses a fresh temporary member identity
	// that never touches keys.db. The NAS never keeps a group_key after this
	// command: it is deleted together with the temporary member on exit.
	bootstrapID, err := identity.Generate(rand.Reader)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer bootstrapID.Wipe()
	nowMs := time.Now().UnixMilli()
	members, err := st.ListMembers(ctx, true)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	for _, m := range members {
		if m.Name == "Hub bootstrap" {
			// A stale bootstrap member from a killed earlier attempt is safe to
			// remove only when there are no real members (checked below).
			if err := st.DeleteMember(ctx, m.DeviceID); err != nil && !errors.Is(err, store.ErrNotMember) {
				fmt.Fprintln(os.Stderr, "necto:", err)
				return 1
			}
			continue
		}
		fmt.Fprintln(os.Stderr, "necto: hub already has a trusted member; run `necto pair invite` on a trusted device instead")
		return 1
	}
	// No real member exists. Any pre-existing group key for this hub is an
	// incomplete bootstrap secret, so discard it before generating a new one.
	oldEntries, err := ks.LoadGroupKeys(ctx, rt.GroupID())
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	var oldMax uint32
	for _, e := range oldEntries {
		if e.Epoch > oldMax {
			oldMax = e.Epoch
		}
	}
	if oldMax < ^uint32(0) {
		if _, err := ks.DeleteGroupKeysBelow(ctx, rt.GroupID(), oldMax+1); err != nil {
			fmt.Fprintln(os.Stderr, "necto:", err)
			return 1
		}
	}
	key, err := keygrant.NewGroupKey(rand.Reader)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	if err := ks.StoreGroupKeys(ctx, rt.GroupID(), []keygrant.KeyEntry{{Epoch: rt.Epoch(), Key: key}}); err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	keys := service.MapKeyRing{rt.Epoch(): key}
	maxEpoch := rt.Epoch()
	if err := st.CreateMember(ctx, store.Member{
		DeviceID: append([]byte(nil), bootstrapID.DeviceID...), GroupID: rt.GroupID(),
		Name: "Hub bootstrap", Platform: uint8(protocol.PlatformServer),
		IDPub: append([]byte(nil), bootstrapID.Ed25519Public...),
		XPub:  append([]byte(nil), bootstrapID.X25519Public...), JoinedAtMs: nowMs,
	}); err != nil {
		_ = ks.Close()
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	cleanupBootstrap := func() {
		if maxEpoch < ^uint32(0) {
			if _, err := ks.DeleteGroupKeysBelow(ctx, rt.GroupID(), maxEpoch+1); err != nil {
				fmt.Fprintln(os.Stderr, "necto: warning: remove bootstrap group key:", err)
			}
		}
		if err := st.DeleteMember(ctx, bootstrapID.DeviceID); err != nil && !errors.Is(err, store.ErrNotMember) {
			fmt.Fprintln(os.Stderr, "necto: warning: remove bootstrap member:", err)
		}
	}
	defer cleanupBootstrap()
	tmpDir, err := os.MkdirTemp(cfg.Storage.Root, ".bootstrap-*")
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer os.RemoveAll(tmpDir)
	tmpStore, err := localstore.Open(ctx, filepath.Join(tmpDir, "necto.db"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer tmpStore.Close()
	svc, err := service.New(ctx, service.Options{
		Store: tmpStore, Identity: bootstrapID, Keys: keys, KeyStore: ks,
		KeyEpochRetentionDays: cfg.Retention.KeyEpochRetentionDays,
		RotateIntervalDays:    cfg.Security.RotateIntervalDays,
		UploadPolicy:          cfg.File.UploadPolicy,
		Hub: service.HubConfig{
			URL: hubURL, QUICURL: localQUICURL(cfg, hubURL),
			DeviceID: rt.DeviceID(), Ed25519Public: rt.Identity().Ed25519Public,
			GroupID: rt.GroupID(), Epoch: rt.Epoch(),
		},
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer svc.Close()
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	runDone := make(chan error, 1)
	go func() { runDone <- svc.Run(runCtx) }()
	if err := waitPairConnected(ctx, svc, 15*time.Second); err != nil {
		cancel()
		<-runDone
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	view, err := svc.CreateInvitation(ctx, service.InvitationOptions{TTL: *ttl})
	if err != nil {
		cancel()
		<-runDone
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	fmt.Println(view.URI)
	fmt.Fprintf(os.Stderr, "Bootstrap URI printed above. It expires at %s. Keep it private.\n",
		time.UnixMilli(view.ExpiresAtMs).Format(time.RFC3339))
	shas := make(map[string]struct{})
	deadline := time.UnixMilli(view.ExpiresAtMs).Add(20 * time.Second)
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			cancel()
			<-runDone
			fmt.Fprintln(os.Stderr, "necto pair bootstrap: cancelled")
			return 1
		case <-ticker.C:
			if time.Now().After(deadline) {
				cancel()
				<-runDone
				fmt.Fprintln(os.Stderr, "necto pair bootstrap: invitation expired or no device completed pairing")
				return 1
			}
			peers, err := tmpStore.ListPeers(ctx, false)
			if err != nil || len(peers) == 0 {
				if *showSAS {
					for _, pending := range svc.PendingPairings() {
						key := string(pending.DeviceID)
						if _, ok := shas[key]; ok {
							continue
						}
						shas[key] = struct{}{}
						fmt.Fprintf(os.Stderr, "SAS for %x: %s\n", pending.DeviceID, pending.SAS)
					}
				}
				continue
			}
			// Wait until the hub processed our MemberAdmit and the first real
			// member can authenticate. Only then remove the temporary anchor.
			admitted := false
			for _, p := range peers {
				m, err := st.GetMember(ctx, p.DeviceID)
				if err == nil && m.Active() {
					admitted = true
					fmt.Fprintf(os.Stderr, "Paired first device %x (%s) and admitted it to the hub.\n", p.DeviceID, p.Name)
					break
				}
			}
			if !admitted {
				if *showSAS {
					for _, pending := range svc.PendingPairings() {
						key := string(pending.DeviceID)
						if _, ok := shas[key]; ok {
							continue
						}
						shas[key] = struct{}{}
						fmt.Fprintf(os.Stderr, "SAS for %x: %s\n", pending.DeviceID, pending.SAS)
					}
				}
				continue
			}
			cancel()
			<-runDone
			return 0
		}
	}
}

// runPairBindToken creates a one-time administrator token for importing a
// client-created LAN group into an empty server. The plaintext token is shown
// once; only its hash and expiry are stored in hub.db.
func runPairBindToken(configPath string, explicit bool, args []string) int {
	fs := flag.NewFlagSet("necto pair bind-token", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	ttl := fs.Duration("ttl", 10*time.Minute, "token lifetime (max 24h)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() != 0 {
		fmt.Fprintf(os.Stderr, "necto pair bind-token: unexpected argument %q\n", fs.Arg(0))
		return 2
	}
	if *ttl <= 0 || *ttl > 24*time.Hour {
		fmt.Fprintln(os.Stderr, "necto pair bind-token: ttl must be between 0 and 24h")
		return 2
	}
	cfg, _, err := config.Load(configPath, explicit)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(cfg.Storage.Root, "hub.db"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer st.Close()
	members, err := st.ListMembers(ctx, true)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	if len(members) != 0 {
		fmt.Fprintln(os.Stderr, "necto: server already has a device group; local groups are not merged automatically")
		return 1
	}
	tokenBytes := make([]byte, 32)
	if _, err := rand.Read(tokenBytes); err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	token := base64.RawURLEncoding.EncodeToString(tokenBytes)
	expiresAtMs := time.Now().Add(*ttl).UnixMilli()
	if err := st.CreateGroupBindToken(ctx, token, expiresAtMs); err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	fmt.Printf("bind token (valid until %s):\n%s\n", time.UnixMilli(expiresAtMs).Format(time.RFC3339), token)
	fmt.Println("Enter this token together with the server's HTTP URL on the device that owns the local group.")
	return 0
}
