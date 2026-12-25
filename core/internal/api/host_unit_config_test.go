package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
	"github.com/HazelnutParadise/hazelminx/core/internal/secrets"
	"github.com/HazelnutParadise/hazelminx/core/internal/store"
)

// SYS-005 over the API, with the real secret store: who may read and change
// settings, that an owner approves, and that the text is nowhere in clear.
func TestUnitSettingsOverTheAPI(t *testing.T) {
	ctx := context.Background()
	ph := newPlansHarness(t)
	pki, err := nodes.LoadOrCreatePKI(ctx, &pkiSecrets{vals: map[string][]byte{}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	st, err := store.Open(ctx, filepath.Join(dir, "nodes.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	kr, err := secrets.LoadOrCreateKeyring(filepath.Join(dir, "master.key"))
	if err != nil {
		t.Fatal(err)
	}
	vault, err := secrets.Open(ctx, st, kr)
	if err != nil {
		t.Fatal(err)
	}
	reg, err := nodereg.New(nodereg.Options{DB: st.DB, PKI: pki, IssuerKeyPEM: []byte("pub"), Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err != nil {
		t.Fatal(err)
	}
	ph.srv.RegisterNodes(reg)
	hub, sent := &unitsHub{}, make(chan nodes.Action, 4)
	svc := &hostunits.Service{Hub: hub, Grants: unitsGrants{}, Steps: powerTestSteps{sent}, Vault: vault, Node: func(ctx context.Context, id string) (hostunits.Node, error) {
		n, err := reg.GetNode(ctx, id)
		if err != nil {
			return hostunits.Node{}, hostunits.ErrNoNode
		}
		return hostunits.Node{ID: n.ID, Name: n.Name, Fingerprint: n.Fingerprint, State: n.State}, nil
	}}
	ph.srv.RegisterHostUnits(reg, svc)
	if err := ph.plans.Register(hostunits.ConfigPlanKind{S: svc}); err != nil {
		t.Fatal(err)
	}
	if err := ph.engine.Register(hostunits.ConfigHandler{S: svc}); err != nil {
		t.Fatal(err)
	}
	claim := func(code string) { claimAs(t, reg, code, "h", "") }
	a, b := approveNode(t, ph.owner, claim, "a"), approveNode(t, ph.owner, claim, "b")
	opB := ph.createUser(ph.owner, "op-b", iam.RoleHostOperator, iam.Scope{Kind: iam.ScopeNode, ID: b}, "10.0.8.2")
	reader := ph.createUser(ph.owner, "auditor", iam.RoleAuditor, iam.Global, "10.0.8.3")
	path := func(node string) string { return "/management/v1/nodes/" + node + "/units/nginx.service/config" }
	const plansPath, text = "/management/v1/change-plans", "[Service]\nEnvironment=DB_PASSWORD=hunter2\nExecStartPre=/usr/bin/id\n"
	body := map[string]any{"expected": nil, "content": text}
	plan := func(node, draft string) map[string]any {
		return map[string]any{"kind": hostunits.ConfigKind, "params": map[string]any{"nodeId": node, "unit": "nginx.service", "draft": draft}}
	}

	// Reading services is not enough, and another node looks like none.
	if r := reader.do(http.MethodGet, path(b), nil, nil); r.Code != http.StatusForbidden {
		t.Fatalf("an auditor reads settings: %d %s", r.Code, r.Raw)
	}
	for _, m := range []string{http.MethodGet, http.MethodPost} {
		p := func(n string) string { return path(n) + map[string]string{http.MethodPost: "/drafts"}[m] }
		other, missing := opB.do(m, p(a), body, nil), opB.do(m, p("nod_zzz"), body, nil)
		if other.Code != missing.Code || other.Body["code"] != missing.Body["code"] || other.Code/100 == 2 {
			t.Fatalf("%s another node %d %s, no node %d %s", m, other.Code, other.Raw, missing.Code, missing.Raw)
		}
	}
	mine := ph.owner.do(http.MethodPost, path(a)+"/drafts", body, nil)
	draftA, _ := mine.Body["draft"].(string)
	if mine.Code != http.StatusCreated || draftA == "" {
		t.Fatalf("draft: %d %s", mine.Code, mine.Raw)
	}
	asked := hub.asked.Load()
	if r := opB.do(http.MethodPost, plansPath, plan(a, draftA), nil); r.Code/100 == 2 || hub.asked.Load() != asked {
		t.Fatalf("plan for another node: %d %s", r.Code, r.Raw)
	}
	// Another node's draft under one's own node tells nothing about it.
	stolen, none := opB.do(http.MethodPost, plansPath, plan(b, draftA), nil), opB.do(http.MethodPost, plansPath, plan(b, "sec_none"), nil)
	if stolen.Code/100 == 2 || stolen.Code != none.Code || stolen.Body["message"] != none.Body["message"] {
		t.Fatalf("another node's draft %s, no draft %s", stolen.Raw, none.Raw)
	}

	r := opB.do(http.MethodPost, path(b)+"/drafts", body, nil)
	draft, _ := r.Body["draft"].(string)
	if r.Code != http.StatusCreated {
		t.Fatalf("draft: %d %s", r.Code, r.Raw)
	}
	created := opB.do(http.MethodPost, plansPath, plan(b, draft), nil)
	p := planOf(created)
	if created.Code != http.StatusCreated || p["state"] != "awaiting_approval" || p["risk"] != "high" || strings.Contains(created.Raw, "hunter2") || !strings.Contains(created.Raw, "DB_PASSWORD") {
		t.Fatalf("plan: %d %s", created.Code, created.Raw)
	}
	id, digest := p["id"].(string), map[string]any{"digest": p["digest"]}
	if r := opB.do(http.MethodPost, plansPath+"/"+id+"/approve", digest, nil); r.Code/100 == 2 {
		t.Fatal("an operator approved running a program as root")
	}
	// Somebody edits the file before the owner approves.
	edit := "[Service]\nNice=9\n"
	sum := sha256.Sum256([]byte(edit))
	hub.own.Store(&protocol.UnitFile{Path: "/etc/x", SHA256: hex.EncodeToString(sum[:]), Content: &edit})
	if r := ph.owner.do(http.MethodPost, plansPath+"/"+id+"/approve", digest, nil); r.Body["code"] != CodeChangePlanChanged || !strings.Contains(r.Raw, "Nice=9") {
		t.Fatalf("approve after an edit: %d %s", r.Code, r.Raw)
	}
	late := opB.do(http.MethodPost, path(b)+"/drafts", body, nil)
	if late.Body["code"] != CodeVersionMismatch || !strings.Contains(late.Raw, "Nice=9") {
		t.Fatalf("draft after an edit: %d %s", late.Code, late.Raw)
	}
	hub.own.Store(nil)

	p = planOf(opB.do(http.MethodPost, plansPath, plan(b, draft), nil))
	id, digest = p["id"].(string), map[string]any{"digest": p["digest"]}
	if r := ph.owner.do(http.MethodPost, plansPath+"/"+id+"/approve", digest, nil); r.Code != 200 {
		t.Fatalf("approve: %d %s", r.Code, r.Raw)
	}
	run := ph.owner.do(http.MethodPost, plansPath+"/"+id+"/execute", map[string]any{"digest": p["digest"], "requestId": "c1"}, nil)
	if run.Code != http.StatusAccepted {
		t.Fatalf("execute: %d %s", run.Code, run.Raw)
	}
	select {
	case got := <-sent:
		if c, _ := got.Params["content"].(*string); got.Name != hostunits.ConfigKind || c == nil || *c != text {
			t.Fatalf("sent %+v", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the approved plan sent nothing")
	}
	direct := ph.owner.do(http.MethodPost, "/management/v1/jobs", map[string]any{"requestId": "d", "kind": hostunits.ConfigKind, "node": "fp",
		"params": map[string]any{"nodeId": b, "unit": "nginx.service", "draft": draft, "fingerprint": "fp"}}, nil)
	if direct.Body["code"] != CodeChangePlanRequired {
		t.Fatalf("direct job: %d %s", direct.Code, direct.Raw)
	}
	for _, q := range []string{"/management/v1/jobs", "/management/v1/audit-events", plansPath} {
		if r := ph.owner.do(http.MethodGet, q, nil, nil); r.Code != 200 || strings.Contains(r.Raw, "hunter2") {
			t.Fatalf("%s: %d, or it holds the password", q, r.Code)
		}
	}
	if r := ph.owner.do(http.MethodGet, "/management/v1/audit-events", nil, nil); !strings.Contains(r.Raw, "units.config.draft") {
		t.Fatal("saving settings is not in the audit log")
	}
}
