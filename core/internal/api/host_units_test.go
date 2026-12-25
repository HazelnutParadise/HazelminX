package api

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
	"github.com/HazelnutParadise/hazelminx/core/internal/store"
)

type unitsHub struct {
	asked atomic.Int32
	err   error
	own   atomic.Pointer[protocol.UnitFile]
}

func (h *unitsHub) RequestUnits(_ context.Context, _ string, _ protocol.ExecutorGrant, unit string) (*protocol.UnitReport, error) {
	h.asked.Add(1)
	if h.err != nil {
		return nil, h.err
	}
	r := &protocol.UnitReport{CollectedAt: time.Now().UTC(), Units: []protocol.HostUnit{{Name: "nginx.service", ActiveState: "active", LoadState: "loaded", UnitFileState: "enabled", CanStop: true}}}
	if unit != "" {
		r.Dependencies = &protocol.UnitDependencies{AlsoStops: []string{"shop.service"}}
	}
	return r, nil
}

func (h *unitsHub) RequestUnitConfig(_ context.Context, _ string, _ protocol.ExecutorGrant, unit string) (*protocol.UnitConfig, error) {
	h.asked.Add(1)
	if h.err != nil {
		return nil, h.err
	}
	return &protocol.UnitConfig{CollectedAt: time.Now().UTC(), Unit: unit, Files: []protocol.UnitFile{}, OwnPath: "/etc/systemd/system/" + unit + ".d/90-hazelminx.conf", Own: h.own.Load()}, nil
}

type unitsGrants struct{ powerTestGrants }

func (unitsGrants) Issue(string, []string, time.Duration) (protocol.ExecutorGrant, error) {
	return protocol.ExecutorGrant{}, nil
}

// SYS-004: an operator of another node cannot read this node's services,
// plan an action on them, or make the server ask the host at all; the
// answers do not tell whether the node or the unit exists.
func TestHostUnitsAreScopedToTheNode(t *testing.T) {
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
	hub := &unitsHub{}
	sent := make(chan nodes.Action, 4)
	svc := &hostunits.Service{Hub: hub, Grants: unitsGrants{}, Steps: powerTestSteps{sent}, Node: func(ctx context.Context, id string) (hostunits.Node, error) {
		n, err := reg.GetNode(ctx, id)
		if err != nil {
			return hostunits.Node{}, hostunits.ErrNoNode
		}
		return hostunits.Node{ID: n.ID, Name: n.Name, Fingerprint: n.Fingerprint, State: n.State}, nil
	}}
	ph.srv.RegisterHostUnits(reg, svc)
	if err := ph.plans.Register(hostunits.PlanKind{S: svc}); err != nil {
		t.Fatal(err)
	}
	if err := ph.engine.Register(hostunits.Handler{S: svc}); err != nil {
		t.Fatal(err)
	}
	claim := func(code string) { claimAs(t, reg, code, "h", "") }
	a, b := approveNode(t, ph.owner, claim, "a"), approveNode(t, ph.owner, claim, "b")
	opB := ph.createUser(ph.owner, "op-b", iam.RoleHostOperator, iam.Scope{Kind: iam.ScopeNode, ID: b}, "10.0.8.2")
	units := func(node, unit string) string { return "/management/v1/nodes/" + node + "/units" + unit }
	const plansPath = "/management/v1/change-plans"
	plan := func(node, verb string) map[string]any {
		return map[string]any{"kind": hostunits.Kind, "params": map[string]any{"nodeId": node, "unit": "nginx.service", "verb": verb}}
	}

	for _, unit := range []string{"", "/nginx.service"} {
		other, missing := opB.do(http.MethodGet, units(a, unit), nil, nil), opB.do(http.MethodGet, units("nod_zzz", unit), nil, nil)
		if other.Code != missing.Code || other.Body["code"] != missing.Body["code"] || other.Code/100 == 2 {
			t.Fatalf("another node %d %s, no node %d %s", other.Code, other.Raw, missing.Code, missing.Raw)
		}
	}
	other, missing := opB.do(http.MethodPost, plansPath, plan(a, "stop"), nil), opB.do(http.MethodPost, plansPath, plan("nod_zzz", "stop"), nil)
	if other.Code != missing.Code || other.Body["code"] != missing.Body["code"] || other.Code/100 == 2 {
		t.Fatalf("plan for another node %d %s, no node %d %s", other.Code, other.Raw, missing.Code, missing.Raw)
	}
	if n := hub.asked.Load(); n != 0 {
		t.Fatalf("a caller without permission made the server ask the host %d times", n)
	}

	// Their own node.
	if r := opB.do(http.MethodGet, units(b, ""), nil, nil); r.Code != 200 || r.Body["error"] != nil || len(obj(r.Body["report"])["units"].([]any)) != 1 {
		t.Fatalf("own node: %d %s", r.Code, r.Raw)
	}
	one := opB.do(http.MethodGet, units(b, "/nginx.service"), nil, nil)
	if one.Code != 200 || obj(obj(one.Body["report"])["dependencies"])["alsoStops"].([]any)[0] != "shop.service" {
		t.Fatalf("one unit: %d %s", one.Code, one.Raw)
	}
	if r := opB.do(http.MethodGet, units(b, "/nginx.service;reboot"), nil, nil); r.Code/100 != 4 {
		t.Fatalf("hostile name: %d %s", r.Code, r.Raw)
	}
	hub.err = nodes.ErrNodeOffline
	if r := opB.do(http.MethodGet, units(b, ""), nil, nil); r.Code != 200 || r.Body["report"] != nil || obj(r.Body["error"])["code"] != "NODE_OFFLINE" || obj(r.Body["error"])["at"] == nil {
		t.Fatalf("offline: %d %s", r.Code, r.Raw)
	}
	hub.err = nil

	// A stop waits for approval and names what stops with it; nobody submits
	// the job without a plan.
	r := opB.do(http.MethodPost, plansPath, plan(b, "stop"), nil)
	p := planOf(r)
	if r.Code != http.StatusCreated || p["state"] != "awaiting_approval" || obj(p["affected"].([]any)[0])["name"] != "shop.service" {
		t.Fatalf("plan: %d %s", r.Code, r.Raw)
	}
	direct := ph.owner.do(http.MethodPost, "/management/v1/jobs", map[string]any{"requestId": "d", "kind": hostunits.Kind,
		"params": map[string]any{"nodeId": b, "unit": "nginx.service", "verb": "stop", "fingerprint": "fp"}, "node": "fp"}, nil)
	if direct.Code != http.StatusConflict || direct.Body["code"] != CodeChangePlanRequired || len(sent) != 0 {
		t.Fatalf("direct job: %d %s", direct.Code, direct.Raw)
	}
	id, digest := p["id"].(string), p["digest"].(string)
	if r := opB.do(http.MethodPost, plansPath+"/"+id+"/approve", map[string]any{"digest": digest}, nil); r.Code != 200 {
		t.Fatalf("approve: %d %s", r.Code, r.Raw)
	}
	if r := opB.do(http.MethodPost, plansPath+"/"+id+"/execute", map[string]any{"digest": digest, "requestId": "u1"}, nil); r.Code != http.StatusAccepted {
		t.Fatalf("execute: %d %s", r.Code, r.Raw)
	}
	select {
	case got := <-sent:
		if got.Name != hostunits.Kind || got.Params["unit"] != "nginx.service" || got.Params["verb"] != "stop" {
			t.Fatalf("sent %+v", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the approved plan sent nothing")
	}
}
