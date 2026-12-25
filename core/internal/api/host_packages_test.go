package api

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"strings"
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
		return hostunits.Node{ID: n.ID, Name: n.Name, Fingerprint: n.Fingerprint, State: n.State, Window: n.MaintenanceWindow}, nil
	}}
	ph.srv.RegisterHostPackages(reg, svc)
	if err := ph.plans.Register(hostpackages.PlanKind{S: svc}); err != nil {
		t.Fatal(err)
	}
	if err := ph.plans.Register(hostpackages.SourcePlanKind{S: svc}); err != nil {
		t.Fatal(err)
	}
	if err := ph.engine.Register(hostpackages.SourceHandler{S: svc}); err != nil {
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
	key := map[string]any{"url": "https://127.0.0.1:1/k"}
	source := func(node string) map[string]any {
		return map[string]any{"kind": hostpackages.SourceKind, "params": map[string]any{"nodeId": node, "op": "remove", "name": "docker"}}
	}
	other, missing = opB.do(http.MethodPost, path(a, "source-key"), key, nil), opB.do(http.MethodPost, path("nod_zzz", "source-key"), key, nil)
	if other.Code != missing.Code || other.Body["code"] != missing.Body["code"] || other.Code/100 == 2 {
		t.Fatalf("key for another node %d %s, no node %d %s", other.Code, other.Raw, missing.Code, missing.Raw)
	}
	other, missing = opB.do(http.MethodPost, plansPath, source(a), nil), opB.do(http.MethodPost, plansPath, source("nod_zzz"), nil)
	if other.Code != missing.Code || other.Body["code"] != missing.Body["code"] || other.Code/100 == 2 {
		t.Fatalf("source of another node %d %s, no node %d %s", other.Code, other.Raw, missing.Code, missing.Raw)
	}
	for _, r := range []resp{viewB.do(http.MethodPost, path(b, "source-key"), key, nil), viewB.do(http.MethodPost, plansPath, source(b), nil)} {
		if r.Code != http.StatusForbidden && r.Code != http.StatusNotFound {
			t.Fatalf("a viewer: %d %s", r.Code, r.Raw)
		}
	}
	for _, bad := range []map[string]any{{}, key, {"key": "SECRET"}, {"url": "https://a.example/k", "key": "x"}, {"url": "http://a.example/k"}} {
		if r := opB.do(http.MethodPost, path(b, "source-key"), bad, nil); r.Code != http.StatusBadRequest && r.Code != http.StatusUnprocessableEntity || r.Body["code"] != CodeValidationFailed {
			t.Fatalf("%v: %d %s", bad, r.Code, r.Raw)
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
	direct = ph.owner.do(http.MethodPost, "/management/v1/jobs", map[string]any{"requestId": "d2", "kind": hostpackages.SourceKind, "node": "fp",
		"params": map[string]any{"nodeId": b, "fingerprint": "fp", "op": "remove", "name": "docker", "manager": "apt", "digest": strings.Repeat("a", 64)}}, nil)
	if direct.Code != http.StatusConflict || direct.Body["code"] != CodeChangePlanRequired || len(sent) != 0 {
		t.Fatalf("direct source job: %d %s", direct.Code, direct.Raw)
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

	// SYS-003: the same change put off to the host's window. The operator of
	// another node cannot set it; the plan and the job say when; nothing is
	// sent before then.
	at := ph.now().Add(12 * time.Hour)
	win := map[string]any{"window": map[string]any{"days": []int{0, 1, 2, 3, 4, 5, 6}, "start": at.Format("15:04"), "end": at.Add(time.Hour).Format("15:04"), "timeZone": "UTC"}}
	put := func(c *client, node string) resp {
		tag := ph.owner.do(http.MethodGet, "/management/v1/nodes/"+node, nil, nil).Hdr.Get("ETag")
		return c.do(http.MethodPut, "/management/v1/nodes/"+node+"/maintenance-window", win, map[string]string{"If-Match": tag})
	}
	if r := put(opB, a); r.Code/100 != 4 {
		t.Fatalf("another node's window: %d %s", r.Code, r.Raw)
	}
	if r := put(viewB, b); r.Code/100 != 4 {
		t.Fatalf("a viewer set the window: %d %s", r.Code, r.Raw)
	}
	if r := put(opB, b); r.Code != 200 {
		t.Fatalf("window: %d %s", r.Code, r.Raw)
	}
	later := plan(b)
	later["params"].(map[string]any)["when"] = "window"
	r = opB.do(http.MethodPost, plansPath, later, nil)
	p = planOf(r)
	when := at.Truncate(time.Minute).Format(time.RFC3339)
	if r.Code != http.StatusCreated || obj(p["schedule"])["notBefore"] != when {
		t.Fatalf("scheduled plan: %d %s", r.Code, r.Raw)
	}
	id, digest = p["id"].(string), p["digest"].(string)
	if r := opB.do(http.MethodPost, plansPath+"/"+id+"/approve", map[string]any{"digest": digest}, nil); r.Code != 200 {
		t.Fatalf("approve: %d %s", r.Code, r.Raw)
	}
	r = opB.do(http.MethodPost, plansPath+"/"+id+"/execute", map[string]any{"digest": digest, "requestId": "u2"}, nil)
	if r.Code != http.StatusAccepted {
		t.Fatalf("execute: %d %s", r.Code, r.Raw)
	}
	time.Sleep(200 * time.Millisecond)
	list := ph.owner.do(http.MethodGet, "/management/v1/jobs", nil, nil)
	if len(sent) != 0 || !strings.Contains(list.Raw, `"notBefore":"`+when+`"`) {
		t.Fatalf("sent %d before the time; jobs %s", len(sent), list.Raw)
	}
}
