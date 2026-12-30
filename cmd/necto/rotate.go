package main

import (
	"bufio"
	"context"
	"encoding/hex"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/liaozzzzzz/necto/core/config"
	"github.com/liaozzzzzz/necto/core/rotation"
	"github.com/liaozzzzzz/necto/core/service"
)

func runKey(configPath string, explicit bool, keyfile string, args []string) int {
	if len(args) != 1 || args[0] != "rotate" {
		fmt.Fprintln(os.Stderr, "Usage: necto [--config path] [--keyfile path] key rotate")
		return 2
	}
	return runRotate(configPath, explicit, keyfile, nil)
}

func runRevoke(configPath string, explicit bool, keyfile string, args []string) int {
	fs := flag.NewFlagSet("necto revoke", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	yes := fs.Bool("yes", false, "skip the confirmation prompt")
	var idText string
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		idText = args[0]
		args = args[1:]
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if idText == "" {
		if fs.NArg() != 1 {
			fmt.Fprintln(os.Stderr, "Usage: necto [--config path] [--keyfile path] revoke <device_id_hex> [--yes]")
			return 2
		}
		idText = fs.Arg(0)
	} else if fs.NArg() != 0 {
		fmt.Fprintf(os.Stderr, "necto revoke: unexpected argument %q\n", fs.Arg(0))
		return 2
	}
	deviceID, err := hex.DecodeString(strings.TrimSpace(idText))
	if err != nil || len(deviceID) != 16 {
		fmt.Fprintln(os.Stderr, "necto revoke: device id must be 32 hexadecimal characters")
		return 2
	}
	if !*yes {
		fmt.Fprintf(os.Stderr, "Revoke device %s and rotate the group to a new epoch? Type yes to continue: ", idText)
		line, _ := bufio.NewReader(os.Stdin).ReadString('\n')
		if strings.ToLower(strings.TrimSpace(line)) != "yes" {
			fmt.Fprintln(os.Stderr, "necto revoke: cancelled")
			return 1
		}
	}
	return runRotate(configPath, explicit, keyfile, deviceID)
}

func runRotate(configPath string, explicit bool, keyfile string, revoked []byte) int {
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
		Store: st, Identity: id, Keys: keys, KeyStore: ks,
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
	if err := waitPairConnected(ctx, svc, 15*time.Second); err != nil {
		cancel()
		<-runDone
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	// Rotation must never run before the full member snapshot (DevList) has
	// arrived, or a member would be omitted from the new epoch's KeyGrants.
	deadline := time.Now().Add(5 * time.Second)
	for !svc.MembersSynced() {
		if time.Now().After(deadline) {
			cancel()
			<-runDone
			fmt.Fprintln(os.Stderr, "necto: member list did not synchronize before rotation; refusing to continue")
			return 1
		}
		select {
		case <-ctx.Done():
			cancel()
			<-runDone
			return 1
		case <-time.After(25 * time.Millisecond):
		}
	}
	reason := rotation.ReasonManual
	if len(revoked) != 0 {
		reason = rotation.ReasonDeviceRemoved
	}
	newEpoch, err := svc.Rotate(ctx, service.RotateOptions{RevokedDeviceID: revoked, Reason: reason})
	if err != nil {
		cancel()
		<-runDone
		fmt.Fprintln(os.Stderr, "necto:", err)
		return 1
	}
	fmt.Printf("Rotated group to epoch %d.\n", newEpoch)
	if len(revoked) != 0 {
		fmt.Printf("Revoked device %x.\n", revoked)
	} else {
		fmt.Println("KeyGrants were sent to all other active members.")
	}
	// Let the last WebSocket writes reach the hub before closing the CLI's
	// connection. Announcements are ordered before the close frame.
	time.Sleep(200 * time.Millisecond)
	cancel()
	<-runDone
	return 0
}
