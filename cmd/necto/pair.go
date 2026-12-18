package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/liaozzzzzz/necto/core/config"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/service"
)

func pairUsage() {
	fmt.Fprint(os.Stderr, `Usage:
  necto [--config path] [--keyfile path] pair invite [--sas] [--host host:port] [--web-port n] [--ttl 5m]
  necto [--config path] [--keyfile path] pair join <necto://pair?...> [--hub ws(s)://.../ws/v1] [--sas]
`)
}

func runPair(configPath string, explicit bool, keyfile string, args []string) int {
	if len(args) == 0 {
		pairUsage()
		return 2
	}
	switch args[0] {
	case "invite":
		return runPairInvite(configPath, explicit, keyfile, args[1:])
	case "join":
		return runPairJoin(configPath, explicit, keyfile, args[1:])
	case "help", "--help", "-h":
		pairUsage()
		return 0
	default:
		fmt.Fprintf(os.Stderr, "necto pair: unknown action %q\n", args[0])
		pairUsage()
		return 2
	}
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
	st, ks, id, binding, keys, epoch, err := openPairedDevice(ctx, cfg, keyfile)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer st.Close()
	defer ks.Close()
	defer id.Wipe()
	svc, err := service.New(ctx, service.Options{
		Store: st, Identity: id, Keys: keys,
		Hub: service.HubConfig{
			URL: binding.URL, DeviceID: binding.DeviceID,
			Ed25519Public: binding.IDPub, KnotID: binding.KnotID, Epoch: epoch,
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
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() != 1 {
		fmt.Fprintln(os.Stderr, "necto pair join: exactly one necto://pair URI is required")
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
	if existing, ok, err := st.GetHubBinding(ctx); err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	} else if ok {
		fmt.Fprintf(os.Stderr, "necto: this device is already paired (%s); remove the existing binding before joining another hub\n", existing.URL)
		return 1
	}
	opts := service.JoinOptions{
		Store: st, KeyStore: ks, Identity: id, URI: fs.Arg(0),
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
	binding localstore.HubBinding, keys service.MapKeyRing, maxEpoch uint32, err error,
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
	binding, found, err := st.GetHubBinding(ctx)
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
	entries, err := ks.LoadKnotKeys(ctx, binding.KnotID)
	if err != nil {
		return
	}
	if len(entries) == 0 {
		err = errors.New("paired binding exists but keys.db has no knot key; pair again")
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
