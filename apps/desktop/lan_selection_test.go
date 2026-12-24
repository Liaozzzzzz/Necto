//go:build windows || darwin

package main

import (
	"context"
	"encoding/json"
	"testing"
)

// selectTestLANNetworks gives the test app one real interface as an explicit
// LAN selection, matching the opt-in state a user reaches through the picker.
// Production never auto-selects anything.
func selectTestLANNetworks(t *testing.T, app *DesktopApp) {
	t.Helper()
	for _, network := range listLANNetworks(nil) {
		if !network.Up || len(network.Addresses) == 0 {
			continue
		}
		raw, err := json.Marshal([]string{network.ID})
		if err != nil {
			t.Fatal(err)
		}
		if err := app.store.SetMeta(context.Background(), metaLanNetworks, string(raw)); err != nil {
			t.Fatal(err)
		}
		return
	}
	t.Skip("no up LAN interface available for explicit test selection")
}
