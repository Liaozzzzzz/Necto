package transfer

import (
	"testing"
	"time"
)

func TestChooseRouteLANFirstAndLocalOnly(t *testing.T) {
	if got := ChooseRoute(true, true, false, true); got != RouteLAN {
		t.Fatalf("direct LAN route = %q", got)
	}
	if got := ChooseRoute(true, false, true, true); got != RouteLAN {
		t.Fatalf("discovered LAN route = %q", got)
	}
	if got := ChooseRoute(true, false, false, true); got != RouteHub {
		t.Fatalf("shared fallback = %q", got)
	}
	if got := ChooseRoute(false, false, false, true); got != RouteNone {
		t.Fatalf("local group escaped LAN: %q", got)
	}
}

func TestSharedLANFailureFallsBackWithSameEpochOrdering(t *testing.T) {
	policy := DefaultTargetPolicy()
	target := TargetRouteState{State: TargetPending, RetryBudget: 5}
	target, action := ApplyTargetEvent(target, TargetEvent{
		Type: EventOfferQueued, Route: RouteLAN, NowMs: 1000, SharedGroup: true,
	}, policy)
	if action != ActionSendOffer || target.Route != RouteLAN || target.RouteEpoch != 1 {
		t.Fatalf("LAN offer = %+v, %q", target, action)
	}
	accepted, action := ApplyTargetEvent(target, TargetEvent{
		Type: EventFileAccept, RouteEpoch: 1, NowMs: 1100, SharedGroup: true,
	}, policy)
	if action != ActionSendOffer || accepted.State != TargetSending {
		t.Fatalf("accept = %+v, %q", accepted, action)
	}
	progress, _ := ApplyTargetEvent(accepted, TargetEvent{
		Type: EventProgress, RouteEpoch: 1, NowMs: 1200, SharedGroup: true,
	}, policy)
	failed, action := ApplyTargetEvent(progress, TargetEvent{
		Type: EventLANRecoverable, RouteEpoch: 1, NowMs: 1300,
		Reason: "lan_disconnected", SharedGroup: true,
	}, policy)
	if action != ActionSendOffer || failed.State != TargetSending || failed.Route != RouteHub ||
		failed.RouteEpoch != 2 || failed.RetryCount != 1 || failed.RetryBudget != 5 {
		t.Fatalf("fallback = %+v, %q", failed, action)
	}
	if failed.NextTryMs != 1300+2000 {
		t.Fatalf("first retry delay = %d", failed.NextTryMs)
	}
	// A late progress/done event from the old LAN route cannot move the new
	// hub attempt (epoch 2), and a duplicate accept at the current epoch is
	// harmless.
	late, action := ApplyTargetEvent(failed, TargetEvent{
		Type: EventDelivered, RouteEpoch: 1, NowMs: 1400, SharedGroup: true,
	}, policy)
	if action != ActionNone || late.State != TargetSending || late.RouteEpoch != 2 {
		t.Fatalf("stale delivered event = %+v, %q", late, action)
	}
	done, action := ApplyTargetEvent(late, TargetEvent{
		Type: EventDelivered, RouteEpoch: 2, NowMs: 1500, SharedGroup: true,
	}, policy)
	if action != ActionDeactivate || done.State != TargetDelivered {
		t.Fatalf("delivered = %+v, %q", done, action)
	}
	// Terminal states never regress even with a newer-looking duplicate.
	if got, action := ApplyTargetEvent(done, TargetEvent{
		Type: EventFileAccept, RouteEpoch: 99, NowMs: 1600,
	}, policy); action != ActionNone || got.State != TargetDelivered {
		t.Fatalf("terminal regressed: %+v, %q", got, action)
	}
}

func TestRejectCancelExpiryAndRetryLimitAreTerminal(t *testing.T) {
	policy := DefaultTargetPolicy()
	base := TargetRouteState{State: TargetSending, RetryBudget: 5, Route: RouteLAN, RouteEpoch: 1}
	for name, event := range map[string]TargetEvent{
		"reject":  {Type: EventFileReject, Reason: "recipient_declined", NowMs: 1000},
		"cancel":  {Type: EventCancel, Reason: "cancelled", NowMs: 1000},
		"expired": {Type: EventExpired, NowMs: 1000},
	} {
		got, action := ApplyTargetEvent(base, event, policy)
		if action != ActionDeactivate || !got.State.Terminal() {
			t.Fatalf("%s = %+v, %q", name, got, action)
		}
		if again, action := ApplyTargetEvent(got, TargetEvent{
			Type: EventLANRecoverable, RouteEpoch: got.RouteEpoch + 1, NowMs: 2000,
			SharedGroup: true,
		}, policy); action != ActionNone || again.State != got.State {
			t.Fatalf("%s terminal revived: %+v, %q", name, again, action)
		}
	}
	got, _ := ApplyTargetEvent(base, TargetEvent{Type: EventExpired, NowMs: 1000}, policy)
	if got.State != TargetFailed || got.Reason != "expired" {
		t.Fatalf("expiry reason = %+v", got)
	}

	zeroBudgetPolicy := DefaultTargetPolicy()
	zeroBudgetPolicy.RetryBudget = 0
	target := TargetRouteState{State: TargetPending}
	target, _ = ApplyTargetEvent(target, TargetEvent{
		Type: EventOfferQueued, Route: RouteLAN, NowMs: 1000, SharedGroup: true,
	}, zeroBudgetPolicy)
	target, action := ApplyTargetEvent(target, TargetEvent{
		Type: EventLANRecoverable, NowMs: 1100, SharedGroup: true,
	}, zeroBudgetPolicy)
	if action != ActionDeactivate || target.State != TargetFailed || target.Reason != "retry_limit" {
		t.Fatalf("budget zero = %+v, %q", target, action)
	}

	target = TargetRouteState{State: TargetPending, RetryBudget: 2}
	for attempt := 1; attempt <= 3; attempt++ {
		target, _ = ApplyTargetEvent(target, TargetEvent{
			Type: EventOfferQueued, Route: RouteLAN, NowMs: int64(attempt * 1000), SharedGroup: true,
		}, policy)
		target, action = ApplyTargetEvent(target, TargetEvent{
			Type: EventLANRecoverable, NowMs: int64(attempt*1000 + 1), SharedGroup: true,
		}, policy)
		if attempt < 3 && (target.State != TargetSending || target.RetryCount != attempt || action != ActionSendOffer) {
			t.Fatalf("attempt %d = %+v, %q", attempt, target, action)
		}
	}
	if target.State != TargetFailed || target.Reason != "retry_limit" || target.RetryCount != 3 {
		t.Fatalf("exhausted = %+v", target)
	}
}

func TestHubRecoverableFailureUsesSharedRetryReducer(t *testing.T) {
	policy := DefaultTargetPolicy()
	target, action := ApplyTargetEvent(TargetRouteState{
		State: TargetSending, RetryBudget: 5, Route: RouteHub, RouteEpoch: 2,
	}, TargetEvent{
		Type: EventHubRecoverable, Reason: "hub_upload_failed", NowMs: 5000,
	}, policy)
	if action != ActionSendOffer || target.RetryCount != 1 || target.Route != RouteHub ||
		target.RouteEpoch != 3 || target.NextTryMs != 7000 {
		t.Fatalf("hub recoverable = %+v, %q", target, action)
	}
}

func TestHubOfflineDoesNotConsumeBudgetAndLocalGroupNeverFallsBack(t *testing.T) {
	policy := DefaultTargetPolicy()
	target := TargetRouteState{State: TargetSending, Route: RouteHub, RouteEpoch: 3, RetryBudget: 5}
	wait, action := ApplyTargetEvent(target, TargetEvent{
		Type: EventHubOffline, Reason: "offline", NowMs: 5000, SharedGroup: true,
	}, policy)
	if action != ActionWait || wait.Route != RouteHub || wait.RouteEpoch != 3 ||
		wait.RetryCount != 0 || wait.NextTryMs != 7000 {
		t.Fatalf("hub offline = %+v, %q", wait, action)
	}
	local := TargetRouteState{State: TargetSending, Route: RouteLAN, RouteEpoch: 1, RetryBudget: 5}
	local, _ = ApplyTargetEvent(local, TargetEvent{
		Type: EventLANRecoverable, NowMs: 6000, SharedGroup: false, Reason: "lan_timeout",
	}, policy)
	if local.Route != RouteLAN || local.State != TargetSending || local.RetryCount != 1 {
		t.Fatalf("local group fell back to hub: %+v", local)
	}
}

func TestRetryBackoffAndAggregation(t *testing.T) {
	policy := DefaultTargetPolicy()
	want := []time.Duration{2 * time.Second, 4 * time.Second, 8 * time.Second, 16 * time.Second, 30 * time.Second, 30 * time.Second}
	for i, expected := range want {
		if got := NextRetryDelay(policy, i+1); got != expected {
			t.Fatalf("backoff %d = %s, want %s", i+1, got, expected)
		}
	}
	for _, tc := range []struct {
		states []TargetState
		want   TargetState
	}{
		{[]TargetState{TargetDelivered, TargetSending}, TargetSending},
		{[]TargetState{TargetDelivered, TargetFailed}, TargetFailed},
		{[]TargetState{TargetDelivered, TargetRejected}, TargetRejected},
		{[]TargetState{TargetCancelled, TargetRejected, TargetDelivered}, TargetCancelled},
		{[]TargetState{TargetDelivered}, TargetDelivered},
	} {
		got, err := AggregateTargetState(tc.states)
		if err != nil || got != tc.want {
			t.Fatalf("aggregate %v = %q, %v", tc.states, got, err)
		}
	}
	// Reason-aware precedence used by the service and the projection:
	// failed > declined > cancelled > rejected > delivered.
	for _, tc := range []struct {
		outcomes []TargetOutcome
		state    TargetState
		reason   string
	}{
		{[]TargetOutcome{{TargetFailed, "checksum"}, {TargetRejected, "recipient_declined"}}, TargetFailed, "checksum"},
		{[]TargetOutcome{{TargetRejected, "recipient_declined"}, {TargetCancelled, "cancelled"}}, TargetRejected, "recipient_declined"},
		{[]TargetOutcome{{TargetCancelled, "cancelled"}, {TargetRejected, "too_large"}}, TargetCancelled, "cancelled"},
		{[]TargetOutcome{{TargetRejected, "too_large"}, {TargetDelivered, ""}}, TargetRejected, "too_large"},
		{[]TargetOutcome{{TargetDelivered, ""}}, TargetDelivered, ""},
		{[]TargetOutcome{{TargetPending, ""}, {TargetFailed, "x"}}, TargetSending, ""},
	} {
		state, reason, err := AggregateTargetOutcomes(tc.outcomes)
		if err != nil || state != tc.state || reason != tc.reason {
			t.Fatalf("aggregate outcomes %v = %q %q %v", tc.outcomes, state, reason, err)
		}
	}
}
