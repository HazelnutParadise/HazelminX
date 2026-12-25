package api

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostprocesses"
	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
	"github.com/HazelnutParadise/hazelminx/core/internal/store"
)

const processBoot = "0b1c2d3e-4f50-4162-8374-95a6b7c8d9e0"

type processesHub struct {
	asked atomic.Int32
	err   error
}

func (h *processesHub) RequestProcesses(_ context.Context, _ string, _ protocol.ExecutorGrant, _ *uint32) (*protocol.ProcessReport, error) {
	h.asked.Add(1)
	if h.err != nil {
		return nil, h.err
	}
	return &protocol.ProcessReport{CollectedAt: time.Now().UTC(), Processes: []protocol.Process{{
		Process: protocol.ProcessRef{PID: 42, StartTicks: 7, BootID: processBoot}, Name: "node server.js", State: "S"}}}, nil
}

// SYS-006: an operator of another node cannot list this node's processes,
// plan an action on them, or make the server ask the host at all, and a
// auditor cannot plan one; nobody submits the job without a plan.
func TestHostProcessesAreScopedToTheNode(t *testing.T) {
	ph := newPlansHarness(t)
	pki, err := nodes.LoadOrCreatePKI(context.Background(), &pkiSecrets{vals: map[string][]byte{}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(context.Background(), t.TempDir()+"/nodes.db")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	reg, err := nodereg.New(nodereg.Options{DB: st.DB, PKI: pki, IssuerKeyPEM: []byte("pub"), Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err != nil {
		t.Fatal(err)
	}
	ph.srv.RegisterNodes(reg)
	hub := &processesHub{}
	sent := make(chan nodes.Action, 4)
	svc := &hostprocesses.Service{Hub: hub, Grants: unitsGrants{}, Steps: powerTestSteps{sent}, Node: func(ctx context.Context, id string) (hostunits.Node, error) {
		n, err := reg.GetNode(ctx, id)
		if err != nil {
			return hostunits.Node{}, hostunits.ErrNoNode
		}
		return hostunits.Node{ID: n.ID, Name: n.Name, Fingerprint: n.Fingerprint, State: n.State}, nil
	}}
	ph.srv.RegisterHostProcesses(reg, svc)
	if err := ph.plans.Register(hostprocesses.PlanKind{S: svc}); err != nil {
		t.Fatal(err)
	}
	if err := ph.engine.Register(hostprocesses.Handler{S: svc}); err != nil {
		t.Fatal(err)
	}
	claim := func(code string) { claimAs(t, reg, code, "h", "") }
	a, b := approveNode(t, ph.owner, claim, "a"), approveNode(t, ph.owner, claim, "b")
	opB := ph.createUser(ph.owner, "op-b", iam.RoleHostOperator, iam.Scope{Kind: iam.ScopeNode, ID: b}, "10.0.8.2")
	auditor := ph.createUser(ph.owner, "auditor-b", iam.RoleAuditor, iam.Scope{Kind: iam.ScopeNode, ID: b}, "10.0.8.3")
	list := func(node string) string { return "/management/v1/nodes/" + node + "/processes" }
	const plansPath = "/management/v1/change-plans"
	params := func(node string) map[string]any {
		return map[string]any{"nodeId": node, "pid": 42, "startTicks": 7, "bootId": processBoot, "verb": "terminate"}
	}
	plan := func(node string) map[string]any {
		return map[string]any{"kind": hostprocesses.Kind, "params": params(node)}
	}

	for name, call := range map[string]func(node string) apiResult{
		"list": func(node string) apiResult {
			r := opB.do(http.MethodGet, list(node), nil, nil)
			return apiResult{r.Code, r.Body["code"]}
		},
		"plan": func(node string) apiResult {
			r := opB.do(http.MethodPost, plansPath, plan(node), nil)
			return apiResult{r.Code, r.Body["code"]}
		},
	} {
		if other, missing := call(a), call("nod_zzz"); other != missing || other.status/100 == 2 {
			t.Fatalf("%s: another node %v, no node %v", name, other, missing)
		}
	}
	if r := auditor.do(http.MethodPost, plansPath, plan(b), nil); r.Code/100 != 4 {
		t.Fatalf("an auditor planned: %d %s", r.Code, r.Raw)
	}
	if n := hub.asked.Load(); n != 0 {
		t.Fatalf("a caller without permission made the server ask the host %d times", n)
	}

	r := opB.do(http.MethodGet, list(b), nil, nil)
	if r.Code != 200 || r.Body["error"] != nil || len(obj(r.Body["report"])["processes"].([]any)) != 1 {
		t.Fatalf("own node: %d %s", r.Code, r.Raw)
	}
	if p := obj(obj(r.Body["report"])["processes"].([]any)[0]); p["cpuPercent"] != nil || p["user"] != nil {
		t.Fatalf("a value the host did not give was made up: %s", r.Raw)
	}
	hub.err = nodes.ErrNodeOffline
	if r := opB.do(http.MethodGet, list(b), nil, nil); r.Code != 200 || r.Body["report"] != nil || obj(r.Body["error"])["code"] != "NODE_OFFLINE" {
		t.Fatalf("offline: %d %s", r.Code, r.Raw)
	}
	hub.err = nil

	made := opB.do(http.MethodPost, plansPath, plan(b), nil)
	if made.Code != http.StatusCreated || planOf(made)["state"] != "awaiting_approval" {
		t.Fatalf("plan: %d %s", made.Code, made.Raw)
	}
	p := params(b)
	p["fingerprint"] = "fp"
	direct := ph.owner.do(http.MethodPost, "/management/v1/jobs", map[string]any{"requestId": "d", "kind": hostprocesses.Kind, "params": p, "node": "fp"}, nil)
	if direct.Code != http.StatusConflict || direct.Body["code"] != CodeChangePlanRequired || len(sent) != 0 {
		t.Fatalf("direct job: %d %s", direct.Code, direct.Raw)
	}
}

type apiResult struct {
	status int
	code   any
}
