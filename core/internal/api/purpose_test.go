package api

import (
	"net/http"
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
