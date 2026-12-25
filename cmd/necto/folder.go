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
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/service"
)

// runFolder runs the P2 folder synchronization loop for the configured
// [[folders]] entries. It is useful for a device that only participates in
// folder sync (for example a backup target on a NAS/desktop session).
func runFolder(configPath string, explicit bool, keyfile string, args []string) int {
	fs := flag.NewFlagSet("necto folder", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	once := fs.Bool("once", false, "scan once and exit after transfers settle")
	timeout := fs.Duration("timeout", 30*time.Second, "wait limit for connect and one-shot transfers")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() != 0 {
		fmt.Fprintf(os.Stderr, "necto folder: unexpected argument %q\n", fs.Arg(0))
		return 2
	}
	cfg, _, err := config.Load(configPath, explicit)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	folderOpts, err := service.FoldersFromConfig(cfg.Folders)
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	if len(folderOpts) == 0 {
		fmt.Fprintln(os.Stderr, "necto folder: no [[folders]] configured in necto.toml")
		return 1
	}
	downloadDir := cfg.File.DownloadDir
	if downloadDir == "" {
		downloadDir = config.DefaultDownloadDir()
	}
	if downloadDir == "" {
		fmt.Fprintln(os.Stderr, "necto folder: a download_dir is required for incoming sync files")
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
		DownloadDir: downloadDir, AutoAcceptFiles: cfg.File.AutoAccept,
		UploadPolicy: cfg.File.UploadPolicy, Folders: folderOpts,
		TrashDays: cfg.Retention.TrashDays, VersionRetentionDays: cfg.Retention.VersionDays,
		KeyEpochRetentionDays: cfg.Retention.KeyEpochRetentionDays,
		RotateIntervalDays:    cfg.Security.RotateIntervalDays,
		DeviceName:            cfg.Device.Name, Platform: localPlatform(),
		Hub: service.HubConfig{
			URL: binding.HubURL, QUICURL: binding.HubQUICURL, DeviceID: binding.HubDeviceID,
			Ed25519Public: binding.HubIDPub, GroupID: binding.GroupID, Epoch: epoch,
		},
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	defer svc.Close()
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- svc.Run(runCtx) }()
	if err := waitPairConnected(ctx, svc, *timeout); err != nil {
		cancel()
		<-done
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	if !*once {
		fmt.Println("folder sync running; press Ctrl-C to stop")
		select {
		case err := <-done:
			if err != nil {
				fmt.Fprintln(os.Stderr, "necto:", err)
				return 1
			}
			return 0
		case <-ctx.Done():
			cancel()
			<-done
			return 0
		}
	}
	// Wait briefly for the first DevList so capability filtering sees peers.
	deadline := time.Now().Add(*timeout)
	for !svc.MembersSynced() && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	if err := svc.SyncFoldersNow(ctx); err != nil {
		fmt.Fprintln(os.Stderr, "necto folder:", err)
		cancel()
		<-done
		return 1
	}
	// Keep the connection open while queued offers/chunks are accepted. Stop
	// when no active transfer remains, or after the wait limit.
	for time.Now().Before(deadline) {
		page, err := st.QueryTransfers(context.Background(), localstore.TransferQuery{
			States: []localstore.TransferState{localstore.TransferOffer, localstore.TransferActive},
			Limit:  1,
		})
		if err == nil && page.Total == 0 {
			// Give the hub a moment to receive the final FileDone/Accepts.
			time.Sleep(500 * time.Millisecond)
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	cancel()
	<-done
	return 0
}
