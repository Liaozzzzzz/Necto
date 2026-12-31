package transfer

import (
	"fmt"
	"strings"
	"time"
)

// TargetState is the user-visible per-recipient state shared with localstore
// and the mobile runtime. Route attempts are deliberately not states.
type TargetState string

const (
	TargetPending   TargetState = "pending"
	TargetSending   TargetState = "sending"
	TargetDelivered TargetState = "delivered"
	TargetRejected  TargetState = "rejected"
	TargetFailed    TargetState = "failed"
	TargetCancelled TargetState = "cancelled"
)

func (s TargetState) Terminal() bool {
	return s == TargetDelivered || s == TargetRejected || s == TargetFailed || s == TargetCancelled
}

// TargetRoute is the transport currently used by a target, not a target state.
type TargetRoute string

const (
	RouteNone TargetRoute = ""
	RouteLAN  TargetRoute = "lan"
	RouteHub  TargetRoute = "hub"
)

// TargetRouteState is the reducer's route and retry state for one recipient.
// localstore also persists a per-target bytes_done column (migration v0004)
// for independent LAN recipient progress; the reducer struct deliberately
// omits it so hub-union accounting stays transfer-level.
type TargetRouteState struct {
	State            TargetState `json:"state"`
	RetryCount       int         `json:"retry_count"`
	RetryBudget      int         `json:"retry_budget"`
	Route            TargetRoute `json:"route"`
	RouteEpoch       uint32      `json:"route_epoch"`
	NextTryMs        int64       `json:"next_try_ms"`
	LastError        string      `json:"last_error,omitempty"`
	Reason           string      `json:"reason,omitempty"`
	LastProgressAtMs int64       `json:"last_progress_at_ms,omitempty"`
}

// TargetPolicy is the transport-independent retry/backoff policy.
type TargetPolicy struct {
	RetryBudget int
	Backoff     []time.Duration
}

func DefaultTargetPolicy() TargetPolicy {
	return TargetPolicy{
		RetryBudget: 5,
		Backoff: []time.Duration{
			2 * time.Second, 4 * time.Second, 8 * time.Second,
			16 * time.Second, 30 * time.Second,
		},
	}
}

type TargetEventType string

const (
	EventOfferQueued    TargetEventType = "offer_queued"
	EventFileAccept     TargetEventType = "file_accept"
	EventFileReject     TargetEventType = "file_reject"
	EventProgress       TargetEventType = "progress"
	EventLANRecoverable TargetEventType = "lan_recoverable_failure"
	EventHubRecoverable TargetEventType = "hub_recoverable_failure"
	EventHubOffline     TargetEventType = "hub_offline"
	EventExpired        TargetEventType = "sliding_ttl_expired"
	EventDelivered      TargetEventType = "delivered"
	EventPermanentError TargetEventType = "permanent_error"
	EventRetryExhausted TargetEventType = "retry_exhausted"
	EventCancel         TargetEventType = "cancel"
)

type TargetEvent struct {
	Type       TargetEventType
	Route      TargetRoute
	RouteEpoch uint32
	NowMs      int64
	Reason     string
	// SharedGroup distinguishes a group that may fall back to hub from a
	// local-only group whose LAN failures must stay on LAN.
	SharedGroup bool
}

type TargetAction string

const (
	ActionNone       TargetAction = ""
	ActionSendOffer  TargetAction = "send_offer"
	ActionWait       TargetAction = "wait"
	ActionDeactivate TargetAction = "deactivate"
)

// ChooseRoute applies the LAN-first policy. Returning RouteNone means wait for
// discovery instead of emitting an offer. A relay is never considered LAN.
func ChooseRoute(sharedGroup, lanDirectAvailable, lanDiscoverable, hubAvailable bool) TargetRoute {
	if lanDirectAvailable || lanDiscoverable {
		return RouteLAN
	}
	if sharedGroup && hubAvailable {
		return RouteHub
	}
	return RouteNone
}

// NextRetryDelay returns the per-target exponential backoff for the attempt
// number being scheduled (the first retry is 1 -> 2s).
func NextRetryDelay(policy TargetPolicy, retryNumber int) time.Duration {
	if retryNumber <= 0 {
		retryNumber = 1
	}
	if len(policy.Backoff) == 0 {
		policy = DefaultTargetPolicy()
	}
	if retryNumber > len(policy.Backoff) {
		retryNumber = len(policy.Backoff)
	}
	return policy.Backoff[retryNumber-1]
}

func normalizeTarget(t TargetRouteState, policy TargetPolicy) TargetRouteState {
	if t.State == "" {
		t.State = TargetPending
	}
	if t.RetryBudget == 0 && t.RetryCount == 0 && t.Route == "" && t.RouteEpoch == 0 {
		t.RetryBudget = policy.RetryBudget
	}
	return t
}

func targetReason(reason, fallback string) string {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		return fallback
	}
	return reason
}

// ApplyTargetEvent is the shared pure reducer. It returns the next state and
// at most one next action. Terminal states never move: duplicate/late
// FileAccept/FileDone/Progress events are no-ops.
func ApplyTargetEvent(target TargetRouteState, event TargetEvent, policy TargetPolicy) (TargetRouteState, TargetAction) {
	target = normalizeTarget(target, policy)
	if target.State.Terminal() {
		return target, ActionNone
	}
	if event.RouteEpoch != 0 && event.RouteEpoch < target.RouteEpoch {
		return target, ActionNone
	}
	now := event.NowMs
	if now <= 0 {
		now = time.Now().UnixMilli()
	}
	switch event.Type {
	case EventOfferQueued:
		if target.State != TargetPending && target.State != TargetSending {
			return target, ActionNone
		}
		if event.Route != "" {
			target.Route = event.Route
		}
		target.State = TargetSending
		target.RouteEpoch++
		target.NextTryMs = 0
		target.LastError = ""
		target.LastProgressAtMs = now
		return target, ActionSendOffer
	case EventFileAccept:
		if target.State != TargetPending && target.State != TargetSending {
			return target, ActionNone
		}
		target.State = TargetSending
		target.NextTryMs = 0
		target.LastError = ""
		target.LastProgressAtMs = now
		return target, ActionSendOffer
	case EventFileReject:
		if target.State != TargetPending && target.State != TargetSending {
			return target, ActionNone
		}
		target.State = TargetRejected
		target.Reason = targetReason(event.Reason, "rejected")
		target.LastError = target.Reason
		target.NextTryMs = 0
		return target, ActionDeactivate
	case EventProgress:
		if target.State != TargetSending {
			return target, ActionNone
		}
		if now > target.LastProgressAtMs {
			target.LastProgressAtMs = now
		}
		target.LastError = ""
		return target, ActionNone
	case EventLANRecoverable:
		if target.State != TargetSending || target.Route != RouteLAN {
			return target, ActionNone
		}
		return targetRecoverableFailure(target, event, policy, now)
	case EventHubRecoverable:
		if target.State != TargetSending && target.State != TargetPending {
			return target, ActionNone
		}
		if target.Route != RouteHub {
			return target, ActionNone
		}
		return targetRecoverableFailure(target, event, policy, now)
	case EventHubOffline:
		if target.State != TargetSending && target.State != TargetPending {
			return target, ActionNone
		}
		// Waiting for hub connectivity does not consume retry budget and does
		// not change the route. The wait is a fixed reconnect tick (2s at the
		// default policy), matching the desktop hub_offline scheduling; the
		// reconnect path also wakes the target immediately.
		target.LastError = targetReason(event.Reason, "hub_offline")
		target.NextTryMs = now + int64(NextRetryDelay(policy, 1)/time.Millisecond)
		return target, ActionWait
	case EventExpired:
		target.State = TargetFailed
		target.Reason = "expired"
		target.LastError = "expired"
		target.NextTryMs = 0
		return target, ActionDeactivate
	case EventDelivered:
		if target.State != TargetSending {
			return target, ActionNone
		}
		target.State = TargetDelivered
		target.Reason = ""
		target.LastError = ""
		target.NextTryMs = 0
		target.LastProgressAtMs = now
		return target, ActionDeactivate
	case EventPermanentError:
		if target.State != TargetSending && target.State != TargetPending {
			return target, ActionNone
		}
		target.State = TargetFailed
		target.Reason = targetReason(event.Reason, "permanent_error")
		target.LastError = target.Reason
		target.NextTryMs = 0
		return target, ActionDeactivate
	case EventRetryExhausted:
		target.State = TargetFailed
		target.Reason = "retry_limit"
		target.LastError = targetReason(event.Reason, "retry_limit")
		target.NextTryMs = 0
		return target, ActionDeactivate
	case EventCancel:
		if target.State != TargetPending && target.State != TargetSending {
			return target, ActionNone
		}
		target.State = TargetCancelled
		target.Reason = targetReason(event.Reason, "cancelled")
		target.LastError = target.Reason
		target.NextTryMs = 0
		return target, ActionDeactivate
	default:
		return target, ActionNone
	}
}

func targetRecoverableFailure(target TargetRouteState, event TargetEvent, policy TargetPolicy, now int64) (TargetRouteState, TargetAction) {
	target.RetryCount++
	target.LastError = targetReason(event.Reason, "lan_failed")
	if target.RetryBudget > 0 && target.RetryCount > target.RetryBudget {
		target.State = TargetFailed
		target.Reason = "retry_limit"
		target.NextTryMs = 0
		return target, ActionDeactivate
	}
	if target.RetryBudget == 0 {
		target.State = TargetFailed
		target.Reason = "retry_limit"
		target.NextTryMs = 0
		return target, ActionDeactivate
	}
	if event.SharedGroup {
		target.Route = RouteHub
	}
	target.RouteEpoch++
	target.NextTryMs = now + int64(NextRetryDelay(policy, target.RetryCount)/time.Millisecond)
	target.State = TargetSending
	return target, ActionSendOffer
}

// TargetOutcome is a terminal target state together with its reason. The
// reason is what distinguishes a deliberate decline from a permission or
// capacity rejection.
type TargetOutcome struct {
	State  TargetState
	Reason string
}

// AggregateTargetOutcomes implements the terminal precedence shared with the
// desktop service aggregateFileTargetState and the mobile projection:
// failed > declined > cancelled > rejected > delivered. A declined target is a
// rejected row whose reason names the decline. Any non-terminal target keeps
// the copy active (sending). The returned reason belongs to the winning
// bucket.
func AggregateTargetOutcomes(outcomes []TargetOutcome) (TargetState, string, error) {
	if len(outcomes) == 0 {
		return TargetPending, "", fmt.Errorf("transfer: no targets")
	}
	var failed, declined, cancelled, rejected bool
	var failedReason, declinedReason, cancelledReason, rejectedReason string
	for _, out := range outcomes {
		switch out.State {
		case TargetPending, TargetSending:
			return TargetSending, "", nil
		case TargetDelivered:
			continue
		case TargetFailed:
			if !failed {
				failed, failedReason = true, out.Reason
			}
		case TargetCancelled:
			if !cancelled {
				cancelled, cancelledReason = true, out.Reason
			}
		case TargetRejected:
			if strings.Contains(strings.ToLower(out.Reason), "declin") {
				if !declined {
					declined, declinedReason = true, out.Reason
				}
			} else if !rejected {
				rejected, rejectedReason = true, out.Reason
			}
		default:
			return TargetPending, "", fmt.Errorf("transfer: unknown target state %q", out.State)
		}
	}
	switch {
	case failed:
		return TargetFailed, failedReason, nil
	case declined:
		return TargetRejected, declinedReason, nil
	case cancelled:
		return TargetCancelled, cancelledReason, nil
	case rejected:
		return TargetRejected, rejectedReason, nil
	default:
		return TargetDelivered, "", nil
	}
}

// AggregateTargetState is the reason-less shorthand for the same precedence.
func AggregateTargetState(states []TargetState) (TargetState, error) {
	outcomes := make([]TargetOutcome, 0, len(states))
	for _, state := range states {
		outcomes = append(outcomes, TargetOutcome{State: state})
	}
	state, _, err := AggregateTargetOutcomes(outcomes)
	return state, err
}
