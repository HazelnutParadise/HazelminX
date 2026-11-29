package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/purpose"
)

// ROB-005: administrators label nodes and project environments with a
// purpose level; the label is stored, audited, and changes no permission.
func TestPurposeLevelOfNodesAndEnvironments(t *testing.T) {
	w := newSearchWorld(t)
	node := "/management/v1/nodes/" + w.nodeShop
	r := w.owner.do(http.MethodGet, node, nil, nil)
	if got := obj(r.Body["node"])["purpose"]; got != "" {
		t.Fatalf("a node starts unlabelled, got %v", got)
	}
	r = w.owner.do(http.MethodPatch, node, map[string]any{"purpose": purpose.Production}, etag(r))
	if r.Code != http.StatusOK || obj(r.Body["node"])["purpose"] != purpose.Production {
		t.Fatalf("label node: %d %s", r.Code, r.Raw)
	}
	// Only the level changed: name and tags stay.
	if obj(r.Body["node"])["name"] != "shop-host" {
		t.Fatalf("name changed: %s", r.Raw)
	}
	for _, bad := range []string{"prod", "Production", "staging", " test"} {
		if rr := w.owner.do(http.MethodPatch, node, map[string]any{"purpose": bad}, etag(r)); rr.Code != http.StatusBadRequest || rr.Body["code"] != CodeValidationFailed {
			t.Fatalf("%q must be refused: %d %s", bad, rr.Code, rr.Raw)
		}
	}
	// Empty removes the label.
	r = w.owner.do(http.MethodPatch, node, map[string]any{"purpose": ""}, etag(r))
	if r.Code != http.StatusOK || obj(r.Body["node"])["purpose"] != "" {
		t.Fatalf("remove label: %d %s", r.Code, r.Raw)
	}

	envs := "/management/v1/projects/" + w.prjShop + "/environments"
	r = w.owner.do(http.MethodPost, envs, map[string]any{"name": "lab", "description": "", "purpose": purpose.Experimental}, nil)
	if r.Code != http.StatusCreated || obj(r.Body["environment"])["purpose"] != purpose.Experimental {
		t.Fatalf("create labelled environment: %d %s", r.Code, r.Raw)
	}
	env := envs + "/" + obj(r.Body["environment"])["id"].(string)
	if rr := w.owner.do(http.MethodPost, envs, map[string]any{"name": "bad", "description": "", "purpose": "live"}, nil); rr.Code != http.StatusBadRequest {
		t.Fatalf("bad level on create: %d %s", rr.Code, rr.Raw)
	}
	r = w.owner.do(http.MethodPatch, env, map[string]any{"purpose": purpose.Test}, etag(r))
	if r.Code != http.StatusOK || obj(r.Body["environment"])["purpose"] != purpose.Test || obj(r.Body["environment"])["name"] != "lab" {
		t.Fatalf("relabel environment: %d %s", r.Code, r.Raw)
	}
	if rr := w.owner.do(http.MethodPatch, env, map[string]any{"purpose": "live"}, etag(r)); rr.Code != http.StatusBadRequest {
		t.Fatalf("bad level on update: %d %s", rr.Code, rr.Raw)
	}
	// An environment created without a level is unlabelled.
	r = w.owner.do(http.MethodGet, envs, nil, nil)
	for _, e := range r.Body["items"].([]any) {
		if m := obj(e); m["name"] == "staging" && m["purpose"] != "" {
			t.Fatalf("staging was never labelled: %+v", m)
		}
	}

	// The level changes no permission: a reader still cannot write, whatever the level.
	auditor := w.createUser(w.owner, "aud2", iam.RoleAuditor, iam.Global, "10.0.0.51")
	rn := auditor.do(http.MethodGet, node, nil, nil)
	if rr := auditor.do(http.MethodPatch, node, map[string]any{"purpose": purpose.Experimental}, etag(rn)); rr.Code != http.StatusForbidden {
		t.Fatalf("a reader labelling a node: %d %s", rr.Code, rr.Raw)
	}
	// A host operator of the node may label it; a project admin may not.
	prjAdmin := w.createUser(w.owner, "pa2", iam.RoleProjectAdmin, iam.Scope{Kind: iam.ScopeProject, ID: w.prjShop}, "10.0.0.52")
	if rr := prjAdmin.do(http.MethodPatch, node, map[string]any{"purpose": purpose.Test}, etag(rn)); rr.Code == http.StatusOK {
		t.Fatalf("a project admin labelled a node: %s", rr.Raw)
	}
}

// T-161: the node is production and the environment is test. The effective
// level is production, and both the deployment preview and the plan a person
// approves say so, with the environment and node names next to it.
func TestDeploymentNamesTheEffectivePurposeLevel(t *testing.T) {
	h := newComposeDeployHarness(t, webCompose)
	envPath := strings.TrimSuffix(h.ubase, "/compose")
	nodePath := "/management/v1/nodes/" + h.node
	preview := func() map[string]any {
		r := h.owner.do(http.MethodGet, h.ubase+"/preview", nil, nil)
		if r.Code != http.StatusOK {
			t.Fatalf("preview: %d %s", r.Code, r.Raw)
		}
		return obj(obj(r.Body["preview"])["purpose"])
	}
	target := func() map[string]any {
		return obj(h.plan(t)["targets"].([]any)[0])
	}

	// Nobody labelled anything: no level anywhere, so no badge and no extra wording.
	if p := preview(); p["effective"] != "" || p["environment"] != "" || p["node"] != "" {
		t.Fatalf("unlabelled preview: %+v", p)
	}
	if _, has := target()["purpose"]; has {
		t.Fatalf("an unlabelled target must carry no purpose: %+v", target())
	}

	r := h.owner.do(http.MethodGet, nodePath, nil, nil)
	if r = h.owner.do(http.MethodPatch, nodePath, map[string]any{"purpose": purpose.Production}, etag(r)); r.Code != http.StatusOK {
		t.Fatalf("label node: %d %s", r.Code, r.Raw)
	}
	r = h.owner.do(http.MethodGet, envPath, nil, nil)
	if r = h.owner.do(http.MethodPatch, envPath, map[string]any{"purpose": purpose.Test}, etag(r)); r.Code != http.StatusOK {
		t.Fatalf("label environment: %d %s", r.Code, r.Raw)
	}
	if p := preview(); p["effective"] != purpose.Production || p["environment"] != purpose.Test || p["node"] != purpose.Production {
		t.Fatalf("preview: %+v", p)
	}
	tg := target()
	if tg["purpose"] != purpose.Production || tg["environment"] != "production" || tg["nodeName"] != "tw-01" {
		t.Fatalf("plan target must name the level, the environment and the node: %+v", tg)
	}

	// The other way round: the stricter of the two still wins.
	r = h.owner.do(http.MethodGet, nodePath, nil, nil)
	h.owner.do(http.MethodPatch, nodePath, map[string]any{"purpose": purpose.Experimental}, etag(r))
	if p := preview(); p["effective"] != purpose.Test {
		t.Fatalf("environment test on an experimental node: %+v", p)
	}
	if tg := target(); tg["purpose"] != purpose.Test {
		t.Fatalf("plan target: %+v", tg)
	}

	// An account that may not see the node still learns what it is about to deploy to (the effective level),
	// but not the node's own label.
	pa := h.createUser(h.owner, "pa3", iam.RoleProjectAdmin, iam.Scope{Kind: iam.ScopeProject, ID: h.pid}, "10.0.0.61")
	r = h.owner.do(http.MethodGet, nodePath, nil, nil)
	h.owner.do(http.MethodPatch, nodePath, map[string]any{"purpose": purpose.Production}, etag(r))
	rr := pa.do(http.MethodGet, h.ubase+"/preview", nil, nil)
	p := obj(obj(rr.Body["preview"])["purpose"])
	if p["effective"] != purpose.Production || p["environment"] != purpose.Test {
		t.Fatalf("project admin preview: %+v", p)
	}
	if _, has := p["node"]; has {
		t.Fatalf("the node's own label must not be shown to an account that may not see the node: %+v", p)
	}
}

// A plan carries the level it was drafted with. Relabelling the host
// afterwards makes the plan differ from what would run, so it cannot be
// approved under the old level: a new plan is needed, and that one names
// the new level.
func TestRelabellingInvalidatesAPlanDraftedUnderTheOldLevel(t *testing.T) {
	h := newComposeDeployHarness(t, webCompose)
	pl := h.plan(t)
	nodePath := "/management/v1/nodes/" + h.node
	r := h.owner.do(http.MethodGet, nodePath, nil, nil)
	if r = h.owner.do(http.MethodPatch, nodePath, map[string]any{"purpose": purpose.Production}, etag(r)); r.Code != http.StatusOK {
		t.Fatalf("label node: %d %s", r.Code, r.Raw)
	}
	a := h.owner.do(http.MethodPost, "/management/v1/change-plans/"+pl["id"].(string)+"/approve", map[string]any{"digest": pl["digest"]}, nil)
	if a.Code != http.StatusConflict || a.Body["code"] != "CHANGE_PLAN_CHANGED" {
		t.Fatalf("approving the plan drafted before the relabel: %d %s", a.Code, a.Raw)
	}
	if tg := obj(h.plan(t)["targets"].([]any)[0]); tg["purpose"] != purpose.Production {
		t.Fatalf("the new plan must name the new level: %+v", tg)
	}
}
