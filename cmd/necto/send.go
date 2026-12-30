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

func runSend(configPath string, explicit bool, keyfile string, args []string) int {
	fs := flag.NewFlagSet("necto send", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	timeout := fs.Duration("timeout", 15*time.Second, "how long to wait for the hub connection")
	wait := fs.Bool("wait", false, "wait for the transfer to reach done, failed or cancelled")
	waitTimeout := fs.Duration("wait-timeout", 10*time.Minute, "maximum wait for --wait")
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
			fmt.Fprintln(os.Stderr, "Usage: necto [--config path] [--keyfile path] send <file> [--wait] [--timeout 15s]")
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
		KeyEpochRetentionDays: cfg.Retention.KeyEpochRetentionDays,
		RotateIntervalDays:    cfg.Security.RotateIntervalDays,
		UploadPolicy:          cfg.File.UploadPolicy,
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
	if *wait {
		state, waitErr := waitForTransfer(ctx, st, transferID, *waitTimeout)
		if waitErr != nil {
			cancel()
			<-runDone
			fmt.Fprintln(os.Stderr, "necto:", waitErr)
			return 1
		}
		if state != localstore.TransferDone {
			cancel()
			<-runDone
			fmt.Fprintf(os.Stderr, "necto send: transfer ended in state %s\n", transferStateName(state))
			return 1
		}
	}
	// The frames and FileOffer are already written; allow the hub to read the
	// final WebSocket messages and durably queue the offer before closing.
	time.Sleep(300 * time.Millisecond)
	cancel()
	<-runDone
	return 0
}

func transferStateName(state localstore.TransferState) string {
	switch state {
	case localstore.TransferOffer:
		return "waiting"
	case localstore.TransferActive:
		return "active"
	case localstore.TransferDone:
		return "done"
	case localstore.TransferFailed:
		return "failed"
	case localstore.TransferCancelled:
		return "cancelled"
	default:
		return fmt.Sprintf("unknown(%d)", state)
	}
}

// waitForTransfer polls the durable transfer row while svc.Run keeps the
// connection alive. It prints state/progress changes and returns as soon as
// the transfer reaches a terminal state or the timeout/context expires.
func waitForTransfer(ctx context.Context, st *localstore.Store, transferID []byte, timeout time.Duration) (localstore.TransferState, error) {
	deadline := time.Now().Add(timeout)
	lastState := localstore.TransferState(255)
	lastDone := int64(-1)
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	for {
		row, err := st.GetTransfer(ctx, transferID)
		if err != nil {
			return 0, fmt.Errorf("read transfer state: %w", err)
		}
		if row.State != lastState || row.BytesDone != lastDone {
			fmt.Printf("Transfer %x: %s (%d/%d bytes)\n", transferID, transferStateName(row.State), row.BytesDone, row.Size)
			lastState, lastDone = row.State, row.BytesDone
		}
		switch row.State {
		case localstore.TransferDone, localstore.TransferFailed, localstore.TransferCancelled:
			return row.State, nil
		}
		if !time.Now().Before(deadline) {
			return row.State, fmt.Errorf("timed out after %s waiting for transfer completion", timeout)
		}
		select {
		case <-ctx.Done():
			return row.State, ctx.Err()
		case <-ticker.C:
		}
	}
}
