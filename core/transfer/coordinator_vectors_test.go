package transfer

import (
	"encoding/json"
	"os"
	"testing"
	"time"
)

// The target-coordinator vectors are shared with packages/core-ts so the Go
// and TypeScript reducers are checked against the same behavioural input,
// not only against struct field names.
type coordinatorVectorFile struct {
	Policy struct {
		RetryBudget int   `json:"retry_budget"`
		BackoffMs   []int `json:"backoff_ms"`
	} `json:"policy"`
	BackoffCases []struct {
		N  int   `json:"n"`
		Ms int64 `json:"ms"`
	} `json:"backoff_cases"`
	Routes []struct {
		SharedGroup     bool   `json:"shared_group"`
		LANDirect       bool   `json:"lan_direct"`
		LANDiscoverable bool   `json:"lan_discoverable"`
		Hub             bool   `json:"hub"`
		Route           string `json:"route"`
	} `json:"routes"`
	Aggregation []struct {
		Outcomes []struct {
			State  string `json:"state"`
			Reason string `json:"reason"`
		} `json:"outcomes"`
		State  string `json:"state"`
		Reason string `json:"reason"`
	} `json:"aggregation"`
	Scenarios []struct {
		Name    string   `json:"name"`
		Initial vectorTS `json:"initial"`
		Events  []struct {
			Type        string `json:"type"`
			Route       string `json:"route"`
			RouteEpoch  uint32 `json:"route_epoch"`
			NowMs       int64  `json:"now_ms"`
			Reason      string `json:"reason"`
			SharedGroup bool   `json:"shared_group"`
		} `json:"events"`
		Actions []string `json:"actions"`
		Expect  vectorTS `json:"expect"`
	} `json:"scenarios"`
}

type vectorTS struct {
	State            string `json:"state"`
	RetryCount       int    `json:"retry_count"`
	RetryBudget      int    `json:"retry_budget"`
	Route            string `json:"route"`
	RouteEpoch       uint32 `json:"route_epoch"`
	NextTryMs        int64  `json:"next_try_ms"`
	LastError        string `json:"last_error"`
	Reason           string `json:"reason"`
	LastProgressAtMs int64  `json:"last_progress_at_ms"`
}

func (v vectorTS) routeState() TargetRouteState {
	return TargetRouteState{
		State:            TargetState(v.State),
		RetryCount:       v.RetryCount,
		RetryBudget:      v.RetryBudget,
		Route:            TargetRoute(v.Route),
		RouteEpoch:       v.RouteEpoch,
		NextTryMs:        v.NextTryMs,
		LastError:        v.LastError,
		Reason:           v.Reason,
		LastProgressAtMs: v.LastProgressAtMs,
	}
}

func (v vectorTS) fromRouteState(s TargetRouteState) vectorTS {
	return vectorTS{
		State:            string(s.State),
		RetryCount:       s.RetryCount,
		RetryBudget:      s.RetryBudget,
		Route:            string(s.Route),
		RouteEpoch:       s.RouteEpoch,
		NextTryMs:        s.NextTryMs,
		LastError:        s.LastError,
		Reason:           s.Reason,
		LastProgressAtMs: s.LastProgressAtMs,
	}
}

func loadCoordinatorVectors(t *testing.T) coordinatorVectorFile {
	t.Helper()
	raw, err := os.ReadFile("../../tests/vectors/target-coordinator-01.json")
	if err != nil {
		t.Fatal(err)
	}
	var v coordinatorVectorFile
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestSharedTargetCoordinatorVectors(t *testing.T) {
	v := loadCoordinatorVectors(t)
	policy := TargetPolicy{RetryBudget: v.Policy.RetryBudget}
	for _, ms := range v.Policy.BackoffMs {
		policy.Backoff = append(policy.Backoff, time.Duration(ms)*time.Millisecond)
	}
	for _, c := range v.BackoffCases {
		if got := NextRetryDelay(policy, c.N).Milliseconds(); got != c.Ms {
			t.Fatalf("backoff %d = %d, want %d", c.N, got, c.Ms)
		}
	}
	for _, r := range v.Routes {
		if got := string(ChooseRoute(r.SharedGroup, r.LANDirect, r.LANDiscoverable, r.Hub)); got != r.Route {
			t.Fatalf("route(%+v) = %q, want %q", r, got, r.Route)
		}
	}
	for _, a := range v.Aggregation {
		outcomes := make([]TargetOutcome, 0, len(a.Outcomes))
		for _, o := range a.Outcomes {
			outcomes = append(outcomes, TargetOutcome{State: TargetState(o.State), Reason: o.Reason})
		}
		state, reason, err := AggregateTargetOutcomes(outcomes)
		if err != nil {
			t.Fatalf("aggregate %+v: %v", a, err)
		}
		if string(state) != a.State || reason != a.Reason {
			t.Fatalf("aggregate %+v = %q/%q, want %q/%q", a.Outcomes, state, reason, a.State, a.Reason)
		}
	}
	for _, sc := range v.Scenarios {
		target := sc.Initial.routeState()
		for i, ev := range sc.Events {
			var action TargetAction
			target, action = ApplyTargetEvent(target, TargetEvent{
				Type:        TargetEventType(ev.Type),
				Route:       TargetRoute(ev.Route),
				RouteEpoch:  ev.RouteEpoch,
				NowMs:       ev.NowMs,
				Reason:      ev.Reason,
				SharedGroup: ev.SharedGroup,
			}, policy)
			if i < len(sc.Actions) && string(action) != sc.Actions[i] {
				t.Fatalf("%s event %d (%s) action = %q, want %q", sc.Name, i, ev.Type, action, sc.Actions[i])
			}
		}
		got := vectorTS{}.fromRouteState(target)
		if got != sc.Expect {
			t.Fatalf("%s final = %+v, want %+v", sc.Name, got, sc.Expect)
		}
	}
}
