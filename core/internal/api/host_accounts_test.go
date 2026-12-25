package api

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostaccounts"
	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
	"github.com/HazelnutParadise/hazelminx/core/internal/secrets"
	"github.com/HazelnutParadise/hazelminx/core/internal/store"
)

type accountsHub struct {
	asked   atomic.Int32
	bobSudo atomic.Bool
}

func (h *accountsHub) RequestAccounts(context.Context, string, protocol.ExecutorGrant) (*protocol.AccountReport, error) {
	h.asked.Add(1)
	acc := func(name string, uid uint32) protocol.Account {
		return protocol.Account{Name: name, UID: uid, GID: uid, Groups: []string{name}, Shell: "/bin/bash", Password: protocol.PasswordSet, Sudo: []protocol.SudoRule{}}
	}
	bob, ops := acc("bob", 1002), acc("ops", 1001)
	ops.Sudo, ops.ReachesRoot = []protocol.SudoRule{{All: true}}, true
	if h.bobSudo.Load() {
		bob.Sudo, bob.ReachesRoot = ops.Sudo, true
	}
	return &protocol.AccountReport{CollectedAt: time.Now().UTC(), Accounts: []protocol.Account{bob, ops}, Groups: []protocol.AccountGroup{}, Shells: []string{"/bin/bash"}}, nil
}

func (h *accountsHub) RequestAccountUse(context.Context, string, protocol.ExecutorGrant, string) (*protocol.AccountUse, error) {
	h.asked.Add(1)
	return nil, nodes.ErrNodeOffline
}

// SYS-007 over the API, with the real secret store: who may read, save a
// password and plan, that what leads to root takes an owner, that no job
// goes past the plan, and that a password is told to nobody.
func TestHostAccountsOverTheAPI(t *testing.T) {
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
	hub, sent := &accountsHub{}, make(chan nodes.Action, 4)
	svc := &hostaccounts.Service{Hub: hub, Grants: unitsGrants{}, Steps: powerTestSteps{sent}, Vault: vault, Node: func(ctx context.Context, id string) (hostunits.Node, error) {
		n, err := reg.GetNode(ctx, id)
		if err != nil {
			return hostunits.Node{}, hostunits.ErrNoNode
		}
		return hostunits.Node{ID: n.ID, Name: n.Name, Fingerprint: n.Fingerprint, State: n.State}, nil
	}}
	ph.srv.RegisterHostAccounts(reg, svc)
	if err := ph.plans.Register(hostaccounts.PlanKind{S: svc}); err != nil {
		t.Fatal(err)
	}
	if err := ph.engine.Register(hostaccounts.Handler{S: svc}); err != nil {
		t.Fatal(err)
	}
	claim := func(code string) { claimAs(t, reg, code, "h", "") }
	a, b := approveNode(t, ph.owner, claim, "a"), approveNode(t, ph.owner, claim, "b")
	opB := ph.createUser(ph.owner, "op-b", iam.RoleHostOperator, iam.Scope{Kind: iam.ScopeNode, ID: b}, "10.0.8.2")
	auditor := ph.createUser(ph.owner, "auditor-b", iam.RoleAuditor, iam.Scope{Kind: iam.ScopeNode, ID: b}, "10.0.8.3")
	const plansPath, pw = "/management/v1/change-plans", "hunter2-hunter2"
	list := func(node string) string { return "/management/v1/nodes/" + node + "/accounts" }
	save := func(node, name string) string { return list(node) + "/" + name + "/password-drafts" }
	pass := func(uid int) map[string]any { return map[string]any{"uid": uid, "password": pw} }
	plan := func(node, name string, uid int, verb string, more map[string]any) map[string]any {
		p := map[string]any{"nodeId": node, "name": name, "uid": uid, "verb": verb}
		for k, v := range more {
			p[k] = v
		}
		return map[string]any{"kind": hostaccounts.Kind, "params": p}
	}

	for name, call := range map[string]func(node string) apiResult{
		"list": func(node string) apiResult {
			r := opB.do(http.MethodGet, list(node), nil, nil)
			return apiResult{r.Code, r.Body["code"]}
		},
		"password": func(node string) apiResult {
			r := opB.do(http.MethodPost, save(node, "bob"), pass(1002), nil)
			return apiResult{r.Code, r.Body["code"]}
		},
		"plan": func(node string) apiResult {
			r := opB.do(http.MethodPost, plansPath, plan(node, "bob", 1002, "enable", nil), nil)
			return apiResult{r.Code, r.Body["code"]}
		},
	} {
		if other, missing := call(a), call("nod_zzz"); other != missing || other.status/100 == 2 {
			t.Fatalf("%s: another node %v, no node %v", name, other, missing)
		}
	}
	if r := auditor.do(http.MethodPost, save(b, "bob"), pass(1002), nil); r.Code != http.StatusForbidden {
		t.Fatalf("an auditor saved a password: %d %s", r.Code, r.Raw)
	}
	if r := auditor.do(http.MethodPost, plansPath, plan(b, "bob", 1002, "sudo", map[string]any{"allow": true}), nil); r.Code/100 != 4 {
		t.Fatalf("an auditor planned: %d %s", r.Code, r.Raw)
	}
	if n := hub.asked.Load(); n != 0 {
		t.Fatalf("a caller without permission made the server ask the host %d times", n)
	}
	if r := auditor.do(http.MethodGet, list(b), nil, nil); r.Code != 200 || len(obj(r.Body["report"])["accounts"].([]any)) != 2 {
		t.Fatalf("list: %d %s", r.Code, r.Raw)
	}

	for path, body := range map[string]map[string]any{save(b, "bob"): {"uid": 1002, "password": "a\nroot:" + pw}, save(b, "nobody-here"): pass(1), save(b, "-rf"): pass(1)} {
		if r := opB.do(http.MethodPost, path, body, nil); r.Code/100 != 4 || strings.Contains(r.Raw, pw) {
			t.Fatalf("%s: %d %s", path, r.Code, r.Raw)
		}
	}
	draft := func(name string, uid int) string {
		t.Helper()
		r := opB.do(http.MethodPost, save(b, name), pass(uid), nil)
		id, _ := r.Body["draft"].(string)
		if r.Code != http.StatusCreated || id == "" || strings.Contains(r.Raw, pw) {
			t.Fatalf("save: %d %s", r.Code, r.Raw)
		}
		return id
	}
	approve := func(p map[string]any) string { return plansPath + "/" + p["id"].(string) + "/approve" }

	// An operator may plan what leads to root, never approve it: neither
	// sudo nor the password of somebody who has it.
	opsDraft := draft("ops", 1001)
	for name, body := range map[string]map[string]any{
		"sudo":     plan(b, "bob", 1002, "sudo", map[string]any{"allow": true}),
		"password": plan(b, "ops", 1001, "password", map[string]any{"draft": opsDraft}),
	} {
		made := opB.do(http.MethodPost, plansPath, body, nil)
		p := planOf(made)
		if made.Code != http.StatusCreated || p["state"] != "awaiting_approval" || p["risk"] != "high" || strings.Contains(made.Raw, pw) {
			t.Fatalf("%s: %d %s", name, made.Code, made.Raw)
		}
		if r := opB.do(http.MethodPost, approve(p), map[string]any{"digest": p["digest"]}, nil); r.Code/100 == 2 {
			t.Fatalf("%s: an operator approved root", name)
		}
	}
	stolen := opB.do(http.MethodPost, plansPath, plan(b, "bob", 1002, "password", map[string]any{"draft": opsDraft}), nil)
	if stolen.Code/100 == 2 {
		t.Fatalf("another account's draft: %d %s", stolen.Code, stolen.Raw)
	}

	// Bob gets sudo after an operator approved his password: that approval
	// was not for a password that leads to root.
	early := planOf(opB.do(http.MethodPost, plansPath, plan(b, "bob", 1002, "password", map[string]any{"draft": draft("bob", 1002)}), nil))
	if r := opB.do(http.MethodPost, approve(early), map[string]any{"digest": early["digest"]}, nil); r.Code != 200 {
		t.Fatalf("an operator approves what does not lead to root: %d %s", r.Code, r.Raw)
	}
	hub.bobSudo.Store(true)
	if r := opB.do(http.MethodPost, plansPath+"/"+early["id"].(string)+"/execute", map[string]any{"digest": early["digest"], "requestId": "c0"}, nil); r.Code/100 == 2 || len(sent) != 0 {
		t.Fatalf("an old approval set the password of an account with sudo: %d %s", r.Code, r.Raw)
	}
	hub.bobSudo.Store(false)

	id := draft("bob", 1002)
	made := opB.do(http.MethodPost, plansPath, plan(b, "bob", 1002, "password", map[string]any{"draft": id}), nil)
	p := planOf(made)
	if r := ph.owner.do(http.MethodPost, approve(p), map[string]any{"digest": p["digest"]}, nil); r.Code != 200 {
		t.Fatalf("approve: %d %s", r.Code, r.Raw)
	}
	run := ph.owner.do(http.MethodPost, plansPath+"/"+p["id"].(string)+"/execute", map[string]any{"digest": p["digest"], "requestId": "c1"}, nil)
	if run.Code != http.StatusAccepted || strings.Contains(run.Raw, pw) {
		t.Fatalf("execute: %d %s", run.Code, run.Raw)
	}
	select {
	case act := <-sent:
		if m, _ := act.Params["act"].(map[string]any); m["password"] != pw {
			t.Fatalf("sent %v", act.Params)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("nothing was sent")
	}
	left := 1
	for end := time.Now().Add(10 * time.Second); left != 0 && time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		if err := st.DB.QueryRow(`SELECT count(*) FROM secret_versions WHERE secret_id=?`, id).Scan(&left); err != nil {
			t.Fatal(err)
		}
	}
	if left != 0 {
		t.Fatal("the used password is still stored")
	}

	direct := ph.owner.do(http.MethodPost, "/management/v1/jobs", map[string]any{"requestId": "d", "kind": hostaccounts.Kind, "node": "fp",
		"params": map[string]any{"nodeId": b, "name": "bob", "uid": 1002, "verb": "sudo", "allow": true, "fingerprint": "fp"}}, nil)
	if direct.Code != http.StatusConflict || direct.Body["code"] != CodeChangePlanRequired || len(sent) != 0 {
		t.Fatalf("direct job: %d %s", direct.Code, direct.Raw)
	}
	for _, path := range []string{"/management/v1/jobs", "/management/v1/audit-events", plansPath} {
		if r := ph.owner.do(http.MethodGet, path, nil, nil); strings.Contains(r.Raw, pw) {
			t.Fatalf("%s tells the password", path)
		}
	}
}
