package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/liaozzzzzz/necto/core/cas"
	"github.com/liaozzzzzz/necto/core/config"
	"github.com/liaozzzzzz/necto/core/service"
)

func runSend(configPath string, explicit bool, keyfile string, args []string) int {
	fs := flag.NewFlagSet("necto send", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	timeout := fs.Duration("timeout", 15*time.Second, "how long to wait for the hub connection")
	path := ""
	if len(args) > 0 && len(args[0]) > 0 && args[0][0] != '-' {
		path = args[0]
		args = args[1:]
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if path == "" {
		if fs.NArg() != 1 {
			fmt.Fprintln(os.Stderr, "Usage: necto [--config path] [--keyfile path] send <file> [--timeout 15s]")
			return 2
		}
		path = fs.Arg(0)
	} else if fs.NArg() != 0 {
		fmt.Fprintf(os.Stderr, "necto send: unexpected argument %q\n", fs.Arg(0))
		return 2
	}
	path, err := filepath.Abs(path)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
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
	chunks, err := cas.Open(filepath.Join(cfg.Storage.Root, "chunks"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	svc, err := service.New(ctx, service.Options{
		Store: st, Identity: id, Keys: keys, KeyStore: ks, ChunkStore: chunks,
		DeviceName: cfg.Device.Name, Platform: localPlatform(),
		Hub: service.HubConfig{
			URL: binding.URL, QUICURL: binding.QUICURL, DeviceID: binding.DeviceID,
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
	if err := waitPairConnected(ctx, svc, *timeout); err != nil {
		cancel()
		<-runDone
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	transferID, err := svc.SendFile(ctx, path)
	if err != nil {
		cancel()
		<-runDone
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	fmt.Printf("File drop %x announced: %s\n", transferID, filepath.Base(path))
	// The frames and FileOffer are already written; allow the hub to read the
	// final WebSocket messages and durably queue the offer before closing.
	time.Sleep(300 * time.Millisecond)
	cancel()
	<-runDone
	return 0
}
