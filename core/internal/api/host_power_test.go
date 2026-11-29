package api

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostpower"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

type powerTestHosts struct{}

func (powerTestHosts) Node(_ context.Context, id string) (hostpower.Node, error) {
	at := time.Now().Add(-time.Hour)
	switch id {
	case "nod_a", "nod_b":
		return hostpower.Node{ID: id, Name: "host-" + id, Fingerprint: "fp-" + id, State: "active", Connection: "online", ConnectedAt: &at}, nil
	}
	return hostpower.Node{}, hostpower.ErrNoNode
}
func (powerTestHosts) BootID(context.Context, string) (string, error) {
	return "57b7b7e7-2aa5-4632-b0e7-4bd354389af7", nil
}
func (powerTestHosts) Impact(context.Context, string) (hostpower.Impact, error) {
	return hostpower.Impact{HostsPlatform: "no"}, nil
}

type powerTestGrants struct{}

func (powerTestGrants) IssueBound(string, []string, time.Duration, string) (protocol.ExecutorGrant, error) {
	return protocol.ExecutorGrant{}, nil
}

type powerTestSteps struct{ sent chan nodes.Action }

func (s powerTestSteps) Execute(_ context.Context, _ *jobs.Job, _ *jobs.Step, _ jobs.Reporter, a nodes.Action) (json.RawMessage, error) {
	s.sent <- a
	return json.RawMessage(`{}`), nil
}
func (powerTestSteps) Reconcile(context.Context, *jobs.Job, *jobs.Step) (jobs.StepReport, error) {
	return jobs.StepReport{}, nil
}

// SYS-010: a restart goes through a plan scoped to the node. An operator of
// another node cannot plan it, see it, approve it or run it, and nobody can
// submit the job without a plan.
func TestHostPowerIsPlannedPerNodeAndNeverSubmittedDirectly(t *testing.T) {
	ph := newPlansHarness(t)
	sent := make(chan nodes.Action, 4)
	svc := &hostpower.Service{Hosts: powerTestHosts{}, Grants: powerTestGrants{}, Steps: powerTestSteps{sent}, Wait: 20 * time.Millisecond, Poll: time.Millisecond}
	if err := ph.plans.Register(hostpower.PlanKind{S: svc}); err != nil {
		t.Fatal(err)
	}
	if err := ph.engine.Register(hostpower.Handler{S: svc}); err != nil {
		t.Fatal(err)
	}
	const plansPath = "/management/v1/change-plans"
	body := func(node, mode string) map[string]any {
		return map[string]any{"kind": hostpower.Kind, "params": map[string]any{"nodeId": node, "mode": mode}}
	}
	opB := ph.createUser(ph.owner, "op-b", iam.RoleHostOperator, iam.Scope{Kind: iam.ScopeNode, ID: "nod_b"}, "10.0.7.2")

	// The operator of node B asks for node A: the same answer as for a node
	// that does not exist.
	other := opB.do(http.MethodPost, plansPath, body("nod_a", "reboot"), nil)
	missing := opB.do(http.MethodPost, plansPath, body("nod_zzz", "reboot"), nil)
	t.Logf("another node: %d %v; no node: %d %v", other.Code, other.Body["code"], missing.Code, missing.Body["code"])
	if other.Code != missing.Code || other.Body["code"] != missing.Body["code"] || other.Code/100 == 2 {
		t.Fatalf("another node (%d %s) must read like no node (%d %s)", other.Code, other.Raw, missing.Code, missing.Raw)
	}
	// Their own node they may plan.
	if r := opB.do(http.MethodPost, plansPath, body("nod_b", "reboot"), nil); r.Code != http.StatusCreated {
		t.Fatalf("own node: %d %s", r.Code, r.Raw)
	}

	r := ph.owner.do(http.MethodPost, plansPath, body("nod_a", "reboot"), nil)
	if r.Code != http.StatusCreated {
		t.Fatalf("owner: %d %s", r.Code, r.Raw)
	}
	p := planOf(r)
	id, digest := p["id"].(string), p["digest"].(string)
	if p["state"] != "awaiting_approval" {
		t.Fatalf("a restart always waits for approval: %s", r.Raw)
	}
	for _, path := range []string{"", "/approve", "/execute"} {
		method, b := http.MethodPost, any(map[string]any{"digest": digest})
		switch path {
		case "":
			method, b = http.MethodGet, nil
		case "/execute":
			b = map[string]any{"digest": digest, "requestId": "x"}
		}
		if r := opB.do(method, plansPath+"/"+id+path, b, nil); r.Code != http.StatusNotFound {
			t.Fatalf("operator of another node on %q: %d %s", path, r.Code, r.Raw)
		}
	}
	// Not approved yet: it does not run.
	if r := ph.owner.do(http.MethodPost, plansPath+"/"+id+"/execute", map[string]any{"digest": digest, "requestId": "run-1"}, nil); r.Code/100 == 2 {
		t.Fatalf("ran without approval: %d %s", r.Code, r.Raw)
	}
	// No plan at all.
	direct := ph.owner.do(http.MethodPost, "/management/v1/jobs", map[string]any{"requestId": "direct", "kind": hostpower.Kind,
		"params": map[string]any{"nodeId": "nod_a", "mode": "reboot", "fingerprint": "fp-nod_a"}, "node": "fp-nod_a"}, nil)
	if direct.Code != http.StatusConflict || direct.Body["code"] != CodeChangePlanRequired {
		t.Fatalf("direct job: %d %s", direct.Code, direct.Raw)
	}
	select {
	case a := <-sent:
		t.Fatalf("a request reached the host: %+v", a)
	default:
	}

	// Approved and run: exactly one request, for the planned mode.
	if r := ph.owner.do(http.MethodPost, plansPath+"/"+id+"/approve", map[string]any{"digest": digest}, nil); r.Code != http.StatusOK {
		t.Fatalf("approve: %d %s", r.Code, r.Raw)
	}
	if r := ph.owner.do(http.MethodPost, plansPath+"/"+id+"/execute", map[string]any{"digest": digest, "requestId": "run-2"}, nil); r.Code != http.StatusAccepted {
		t.Fatalf("execute: %d %s", r.Code, r.Raw)
	}
	select {
	case a := <-sent:
		if a.Name != hostpower.ActionName || a.Params["mode"] != "reboot" {
			t.Fatalf("sent %+v", a)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the approved plan sent nothing")
	}
}
