//go:build windows || darwin

package main

import "testing"

func TestAnswerPairingConfirmationResolvesTheBlockedJoin(t *testing.T) {
	app := &DesktopApp{}
	if err := app.AnswerPairingConfirmation(true); err == nil {
		t.Fatal("answering without a pending prompt should fail")
	}
	answer := make(chan bool, 1)
	app.pairConfirmCh = answer
	if err := app.AnswerPairingConfirmation(false); err != nil {
		t.Fatal(err)
	}
	if got := <-answer; got {
		t.Fatal("negative answer resolved as true")
	}
}
