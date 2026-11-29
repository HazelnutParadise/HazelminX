package api

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
)

// searchWorld is two hosts and two projects; accounts are scoped to one of
// each to show what a search may and may not answer (UI-004).
type searchWorld struct {
	*projectsHarness
	nodeShop, nodeDB string
	prjShop, prjLab  string
}

func newSearchWorld(t *testing.T) *searchWorld {
	t.Helper()
	ph := newProjectsHarness(t)
	ph.srv.MountSearch(ph.reg, ph.projects)
	ph.h = ph.srv.Handler()
	w := &searchWorld{projectsHarness: ph}
	node := func(name, hostname string, tags []string) string {
		r := ph.owner.do(http.MethodPost, "/management/v1/node-enrollments", map[string]any{"name": name, "tags": tags}, nil)
		if r.Code != http.StatusCreated {
			t.Fatalf("enrollment %s: %+v", name, r)
		}
		enID, code := obj(r.Body["enrollment"])["id"].(string), r.Body["code"].(string)
		claimAs(t, ph.reg, code, hostname, "")
		r = ph.owner.do(http.MethodPost, "/management/v1/node-enrollments/"+enID+"/approve", map[string]any{}, nil)
		if r.Code != http.StatusOK {
			t.Fatalf("approve %s: %+v", name, r)
		}
		return obj(r.Body["node"])["id"].(string)
	}
	w.nodeShop = node("shop-host", "shop-tw-01.internal", []string{"retail"})
	w.nodeDB = node("vault-host", "secretdb.internal", []string{"finance"})
	project := func(name string, envs ...string) string {
		r := ph.owner.do(http.MethodPost, "/management/v1/projects", map[string]any{"name": name, "displayName": "", "description": ""}, nil)
		if r.Code != http.StatusCreated {
			t.Fatalf("project %s: %+v", name, r)
		}
		id := obj(r.Body["project"])["id"].(string)
		for _, e := range envs {
			if r := ph.owner.do(http.MethodPost, "/management/v1/projects/"+id+"/environments", map[string]any{"name": e, "description": ""}, nil); r.Code != http.StatusCreated {
				t.Fatalf("environment %s/%s: %+v", name, e, r)
			}
		}
		return id
	}
	w.prjShop = project("shop", "production", "staging")
	w.prjLab = project("payroll", "production")
	return w
}

type searchHit struct{ Kind, ID, Title string }

func search(t *testing.T, c *client, q string) (hits []searchHit, raw string) {
	t.Helper()
	r := c.do(http.MethodGet, "/management/v1/search?q="+url.QueryEscape(q), nil, nil)
	if r.Code != http.StatusOK {
		t.Fatalf("search %q: %d %s", q, r.Code, r.Raw)
	}
	var body struct {
		Results []searchHit `json:"results"`
	}
	if err := json.Unmarshal([]byte(r.Raw), &body); err != nil {
		t.Fatal(err)
	}
	return body.Results, r.Raw
}

func titles(hits []searchHit) string {
	out := make([]string, len(hits))
	for i, h := range hits {
		out[i] = h.Kind + ":" + h.Title
	}
	return strings.Join(out, ", ")
}

func TestSearchFindsWhatTheCallerMayRead(t *testing.T) {
	w := newSearchWorld(t)
	hits, _ := search(t, w.owner, "shop")
	if got, want := titles(hits), "node:shop-host, project:shop, environment:shop / production, environment:shop / staging"; got != want {
		t.Fatalf("owner searching shop:\n got %s\nwant %s", got, want)
	}
	// Host name, tag and ID find a host; case does not matter.
	for _, q := range []string{"SHOP-TW-01", "retail", strings.ToUpper(w.nodeShop)} {
		hits, _ := search(t, w.owner, q)
		found := false
		for _, h := range hits {
			found = found || h.ID == w.nodeShop
		}
		if !found {
			t.Fatalf("owner searching %q must find the host, got %s", q, titles(hits))
		}
	}
	// An environment is found by its own name, under every project that has one.
	hits, _ = search(t, w.owner, "production")
	if got, want := titles(hits), "environment:payroll / production, environment:shop / production"; got != want {
		t.Fatalf("got %s want %s", got, want)
	}
}

// UI-004: a search answers nothing about what the caller may not read, and
// a name that exists but is out of reach reads exactly like a name that does
// not exist.
func TestSearchDoesNotRevealWhatTheCallerMayNotRead(t *testing.T) {
	w := newSearchWorld(t)
	hostOp := w.createUser(w.owner, "hostop", iam.RoleHostOperator, iam.Scope{Kind: iam.ScopeNode, ID: w.nodeShop}, "10.0.0.31")
	prjAdmin := w.createUser(w.owner, "prjadmin", iam.RoleProjectAdmin, iam.Scope{Kind: iam.ScopeProject, ID: w.prjShop}, "10.0.0.32")

	_, nothing := search(t, hostOp, "zzz-no-such-thing")
	// The other host by name, host name, tag, ID and address; the projects; their environments.
	for _, q := range []string{"vault-host", "vault", "secretdb", "finance", w.nodeDB, "payroll", "production", "staging"} {
		hits, raw := search(t, hostOp, q)
		if len(hits) != 0 {
			t.Fatalf("host operator of one host searching %q got %s", q, titles(hits))
		}
		if strings.ReplaceAll(raw, q, "") != strings.ReplaceAll(nothing, "zzz-no-such-thing", "") {
			t.Fatalf("an out-of-reach name must read like a missing one for %q:\n%s\n%s", q, raw, nothing)
		}
	}
	// Its own host is found, and text both hosts share does not bring the other one along.
	hits, _ := search(t, hostOp, "-host")
	if got := titles(hits); got != "node:shop-host" {
		t.Fatalf("host operator searching text both hosts share: %s", got)
	}

	for _, q := range []string{"payroll", "vault", "secretdb", "shop-host", "retail", w.nodeShop, w.prjLab} {
		if hits, _ := search(t, prjAdmin, q); len(hits) != 0 {
			t.Fatalf("project admin of one project searching %q got %s", q, titles(hits))
		}
	}
	hits, _ = search(t, prjAdmin, "production")
	if got := titles(hits); got != "environment:shop / production" {
		t.Fatalf("project admin searching production: %s", got)
	}

	// An auditor reads everything and changes nothing.
	auditor := w.createUser(w.owner, "aud", iam.RoleAuditor, iam.Global, "10.0.0.33")
	hits, _ = search(t, auditor, "vault")
	if got := titles(hits); got != "node:vault-host" {
		t.Fatalf("auditor: %s", got)
	}
}

func TestSearchStatusSaysWhetherItIsCurrent(t *testing.T) {
	w := newSearchWorld(t)
	r := w.owner.do(http.MethodGet, "/management/v1/search?q=shop-host", nil, nil)
	results := r.Body["results"].([]any)
	st := obj(obj(results[0])["status"])
	// The agent never connected: whatever the channel state is called, it is not a current reading.
	if st["state"] == "" || st["state"] == nodereg.ConnOnline || st["current"] != false {
		t.Fatalf("status of a host that never connected: %+v", st)
	}
	host := obj(obj(results[0])["host"])
	if host["state"] != nodereg.StateActive || host["maintenance"] != false || host["revocationPending"] != false || host["connection"] != st["state"] {
		t.Fatalf("what the status pill is made of: %+v", host)
	}
	if _, has := st["observedAt"]; !has {
		t.Fatalf("status must carry observedAt (null when never observed): %+v", st)
	}
}

func TestSearchRequestRules(t *testing.T) {
	w := newSearchWorld(t)
	anon := w.client("10.0.0.40")
	if r := anon.do(http.MethodGet, "/management/v1/search?q=shop", nil, nil); r.Code != http.StatusUnauthorized {
		t.Fatalf("signed out: %d", r.Code)
	}
	for _, bad := range []string{"", "q=", "q=%20%20", "q=" + strings.Repeat("a", 101), "q=shop&limit=0", "q=shop&limit=51", "q=shop&limit=x", "q=shop&other=1"} {
		r := w.owner.do(http.MethodGet, "/management/v1/search?"+bad, nil, nil)
		if r.Code != http.StatusBadRequest || r.Body["code"] != CodeValidationFailed {
			t.Fatalf("%q: %d %s", bad, r.Code, r.Raw)
		}
	}
	r := w.owner.do(http.MethodGet, "/management/v1/search?q=o&limit=2", nil, nil)
	if n := len(r.Body["results"].([]any)); n != 2 || r.Body["truncated"] != true {
		t.Fatalf("limit=2: %d results, truncated=%v", n, r.Body["truncated"])
	}
	// Wildcards and quotes are text, not patterns ("_" is left out: every ID contains one).
	for _, q := range []string{"%", "*", "'", `"`, "sh%p", "sh_p", ".*"} {
		if hits, _ := search(t, w.owner, q); len(hits) != 0 {
			t.Fatalf("%q matched %s", q, titles(hits))
		}
	}
}

// Ways around the filter that a caller might try: a second q, another
// method, or a name hidden behind one the caller may read.
func TestSearchCannotBeSteeredAroundTheFilter(t *testing.T) {
	w := newSearchWorld(t)
	hostOp := w.createUser(w.owner, "hostop2", iam.RoleHostOperator, iam.Scope{Kind: iam.ScopeNode, ID: w.nodeShop}, "10.0.0.41")
	for _, qs := range []string{"q=shop&q=vault", "q=vault&q=shop", "q=shop&limit=5&limit=50"} {
		r := hostOp.do(http.MethodGet, "/management/v1/search?"+qs, nil, nil)
		if r.Code != http.StatusBadRequest || r.Body["code"] != CodeValidationFailed {
			t.Fatalf("%s: a repeated parameter must be refused, got %d %s", qs, r.Code, r.Raw)
		}
	}
	for _, m := range []string{http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
		r := hostOp.do(m, "/management/v1/search?q=vault", map[string]any{"q": "vault"}, nil)
		if r.Code == http.StatusOK || strings.Contains(r.Raw, "vault-host") {
			t.Fatalf("%s must not search: %d %s", m, r.Code, r.Raw)
		}
	}
	// Nothing in an answer names a resource other than the results themselves.
	r := hostOp.do(http.MethodGet, "/management/v1/search?q=host", nil, nil)
	if strings.Contains(r.Raw, w.nodeDB) || strings.Contains(r.Raw, "vault") || strings.Contains(r.Raw, "secretdb") || strings.Contains(r.Raw, "finance") {
		t.Fatalf("answer mentions the other host: %s", r.Raw)
	}
}
