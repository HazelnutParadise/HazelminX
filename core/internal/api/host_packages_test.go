package api

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostpackages"
	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
	"github.com/HazelnutParadise/hazelminx/core/internal/store"
)

type packagesHub struct {
	asked atomic.Int32
	err   error
}

func (h *packagesHub) RequestPackages(_ context.Context, _ string, _ protocol.ExecutorGrant, q protocol.PackageQuestion) (*protocol.PackagesReport, error) {
	h.asked.Add(1)
	if h.err != nil {
		return nil, h.err
	}
	v := "1.7"
	return &protocol.PackagesReport{CollectedAt: time.Now(), Answer: map[string]protocol.PackageAnswer{
		protocol.PackageQuestionUpdates: {Updates: &protocol.PackageUpdates{Manager: "apt", Updates: []protocol.PackageUpdate{{Name: "openssl", Candidate: "3", Security: true}}}},
		protocol.PackageQuestionSearch:  {Search: &protocol.PackageSearch{Manager: "apt", Packages: []protocol.PackageSummary{{Name: q.Query}}}},
		protocol.PackageQuestionShow:    {Detail: &protocol.PackageDetail{Manager: "apt", Package: protocol.PackageSummary{Name: q.Name}}},
		protocol.PackageQuestionSources: {Sources: &protocol.PackageSources{Manager: "apt", Sources: []protocol.PackageSource{}}},
		protocol.PackageQuestionState:   {State: &protocol.PackageState{Installed: []protocol.InstalledPackage{{Name: "jq", Version: v}}, Outdated: []string{}}},
		protocol.PackageQuestionSimulate: {Simulation: &protocol.PackageSimulation{Manager: "apt", Services: []string{"shop.service"},
			Install: []protocol.PackageStep{{Name: "jq", To: &v}}}},
	}[q.Kind]}, nil
}

// SYS-002: an operator of another node cannot read this node's packages,
// plan a change of them, or make the server ask the host at all, and nobody
// gets around the plan.
func TestHostPackagesAreScopedToTheNode(t *testing.T) {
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
	hub := &packagesHub{}
	sent := make(chan nodes.Action, 4)
	svc := &hostpackages.Service{Hub: hub, Grants: unitsGrants{}, Steps: powerTestSteps{sent}, Node: func(ctx context.Context, id string) (hostunits.Node, error) {
		n, err := reg.GetNode(ctx, id)
		if err != nil {
			return hostunits.Node{}, hostunits.ErrNoNode
		}
		return hostunits.Node{ID: n.ID, Name: n.Name, Fingerprint: n.Fingerprint, State: n.State}, nil
	}}
	ph.srv.RegisterHostPackages(reg, svc)
	if err := ph.plans.Register(hostpackages.PlanKind{S: svc}); err != nil {
		t.Fatal(err)
	}
	if err := ph.engine.Register(hostpackages.Handler{S: svc}); err != nil {
		t.Fatal(err)
	}
	claim := func(code string) { claimAs(t, reg, code, "h", "") }
	a, b := approveNode(t, ph.owner, claim, "a"), approveNode(t, ph.owner, claim, "b")
	opB := ph.createUser(ph.owner, "op-b", iam.RoleHostOperator, iam.Scope{Kind: iam.ScopeNode, ID: b}, "10.0.8.2")
	viewB := ph.createUser(ph.owner, "view-b", iam.RoleAuditor, iam.Scope{Kind: iam.ScopeNode, ID: b}, "10.0.8.3")
	path := func(node, rest string) string { return "/management/v1/nodes/" + node + "/packages/" + rest }
	const plansPath = "/management/v1/change-plans"
	plan := func(node string) map[string]any {
		return map[string]any{"kind": hostpackages.Kind, "params": map[string]any{"nodeId": node, "change": map[string]any{"op": "install", "names": []string{"jq"}}}}
	}
	reads := map[string]string{"updates": "updates", "search?q=jq": "packages", "by-name/libstdc++6": "package", "sources": "sources"}

	for rest := range reads {
		other, missing := opB.do(http.MethodGet, path(a, rest), nil, nil), opB.do(http.MethodGet, path("nod_zzz", rest), nil, nil)
		if other.Code != missing.Code || other.Body["code"] != missing.Body["code"] || other.Code/100 == 2 {
			t.Fatalf("%s: another node %d %s, no node %d %s", rest, other.Code, other.Raw, missing.Code, missing.Raw)
		}
	}
	other, missing := opB.do(http.MethodPost, plansPath, plan(a), nil), opB.do(http.MethodPost, plansPath, plan("nod_zzz"), nil)
	if other.Code != missing.Code || other.Body["code"] != missing.Body["code"] || other.Code/100 == 2 {
		t.Fatalf("plan for another node %d %s, no node %d %s", other.Code, other.Raw, missing.Code, missing.Raw)
	}
	if r := viewB.do(http.MethodPost, plansPath, plan(b), nil); r.Code/100 != 4 {
		t.Fatalf("a viewer planned a change: %d %s", r.Code, r.Raw)
	}
	for _, bad := range []string{"search", "search?q=-o", "search?q=a", "search?q=jq%3Breboot", "by-name/openssl-", "by-name/-o", "by-name/a%20b"} {
		if r := opB.do(http.MethodGet, path(b, bad), nil, nil); r.Code/100 != 4 {
			t.Fatalf("%s: %d %s", bad, r.Code, r.Raw)
		}
	}
	if n := hub.asked.Load(); n != 0 {
		t.Fatalf("the server asked the host %d times for callers without permission or for bad words", n)
	}

	for rest, key := range reads {
		r := viewB.do(http.MethodGet, path(b, rest), nil, nil)
		if r.Code != 200 || r.Body["error"] != nil || r.Body["collectedAt"] == nil || obj(r.Body["report"])[key] == nil {
			t.Fatalf("%s: %d %s", rest, r.Code, r.Raw)
		}
	}
	hub.err = nodes.ErrNodeOffline
	if r := viewB.do(http.MethodGet, path(b, "updates"), nil, nil); r.Code != 200 || r.Body["report"] != nil || r.Body["collectedAt"] != nil || obj(r.Body["error"])["code"] != "NODE_OFFLINE" {
		t.Fatalf("offline: %d %s", r.Code, r.Raw)
	}
	hub.err = nil

	r := opB.do(http.MethodPost, plansPath, plan(b), nil)
	p := planOf(r)
	if r.Code != http.StatusCreated || p["state"] != "awaiting_approval" || obj(p["changes"].([]any)[0])["path"] != "jq" || obj(p["affected"].([]any)[0])["name"] != "shop.service" {
		t.Fatalf("plan: %d %s", r.Code, r.Raw)
	}
	one := "1.7"
	direct := ph.owner.do(http.MethodPost, "/management/v1/jobs", map[string]any{"requestId": "d", "kind": hostpackages.Kind, "node": "fp",
		"params": map[string]any{"nodeId": b, "fingerprint": "fp", "change": map[string]any{"op": "install", "names": []string{"jq"}},
			"steps": hostpackages.Steps{Install: []protocol.PackageStep{{Name: "jq", To: &one}}}}}, nil)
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
		if s := got.Params["plan"].(*hostpackages.Steps); got.Name != hostpackages.Kind || len(s.Install) != 1 || s.Install[0].Name != "jq" || *s.Install[0].To != "1.7" {
			t.Fatalf("sent %+v", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the approved plan sent nothing")
	}
}
