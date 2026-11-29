package api

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/composedeploy"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
)

// jobsOnNode answers the registry's question with fixed jobs, and records
// what it was asked.
type jobsOnNode struct {
	jobs []*jobs.Job
	err  error
	last *jobs.ListOptions
}

func (j *jobsOnNode) List(_ context.Context, o jobs.ListOptions) ([]*jobs.Job, error) {
	*j.last = o
	return j.jobs, j.err
}
func (*jobsOnNode) Get(_ context.Context, id string) (*jobs.Job, error) {
	return &jobs.Job{ID: id, State: jobs.StateSucceeded}, nil
}

// SYS-010: before a restart or a shutdown, the operator sees the work still
// running on the host and the applications deployed to it.
func TestPowerImpactListsUnfinishedJobsAndDeployedApplications(t *testing.T) {
	src := &jobsOnNode{last: &jobs.ListOptions{}, jobs: []*jobs.Job{
		{ID: "job_1", Kind: "compose.deploy", State: jobs.StateRunning},
		{ID: "job_2", Kind: "node.recheck", State: jobs.StateQueued},
	}}
	hs, reg := nodesHarnessWith(t, src)
	owner := hs.bootstrap()
	en := owner.do(http.MethodPost, "/management/v1/node-enrollments", map[string]any{}, nil)
	enID := claimAs(t, reg, en.Body["code"].(string), "pi", "machine-77")
	id := obj(owner.do(http.MethodPost, "/management/v1/node-enrollments/"+enID+"/approve", map[string]any{}, nil).Body["node"])["id"].(string)
	node, _ := reg.GetNode(context.Background(), id)
	hs.srv.nodeServices = func(_ context.Context, nodeID string) ([]composedeploy.OnNode, error) {
		if nodeID != id {
			t.Errorf("services asked for %q", nodeID)
		}
		return []composedeploy.OnNode{{UnitID: "unit_1", ComposeProject: "shop", Revision: "rev_3", DeployedAt: time.Unix(1700000000, 0).UTC()}}, nil
	}
	path := "/management/v1/nodes/" + id + "/power-impact"

	if r := hs.client("10.0.8.1").do(http.MethodGet, path, nil, nil); r.Code != http.StatusUnauthorized {
		t.Fatalf("signed out: %d %s", r.Code, r.Raw)
	}
	// An account with no right to this node learns nothing, not even that it exists.
	other := hs.createUser(owner, "pa-other", iam.RoleProjectAdmin, iam.Scope{Kind: iam.ScopeProject, ID: "p9"}, "10.0.8.2")
	missing := other.do(http.MethodGet, "/management/v1/nodes/nod_nope/power-impact", nil, nil)
	if r := other.do(http.MethodGet, path, nil, nil); r.Code != missing.Code || r.Body["code"] != missing.Body["code"] {
		t.Fatalf("no access (%d %s) must read like a node that is not there (%d %s)", r.Code, r.Raw, missing.Code, missing.Raw)
	}

	r := owner.do(http.MethodGet, path, nil, nil)
	if r.Code != http.StatusOK {
		t.Fatalf("owner: %d %s", r.Code, r.Raw)
	}
	if src.last.Node != node.Fingerprint || len(src.last.States) == 0 {
		t.Fatalf("jobs were asked for with %+v", *src.last)
	}
	for _, st := range src.last.States {
		if st.IsTerminal() {
			t.Fatalf("a finished state (%s) is not unfinished work", st)
		}
	}
	js := r.Body["unfinishedJobs"].([]any)
	if len(js) != 2 || obj(js[0])["id"] != "job_1" || obj(js[0])["kind"] != "compose.deploy" || obj(js[0])["state"] != "running" {
		t.Fatalf("jobs: %s", r.Raw)
	}
	svcs := r.Body["applications"].([]any)
	if len(svcs) != 1 || obj(svcs[0])["composeProject"] != "shop" {
		t.Fatalf("applications: %s", r.Raw)
	}
	if r.Body["nodeId"] != id || r.Body["connection"] != "never_connected" || r.Body["hostsPlatform"] != "unknown" {
		t.Fatalf("node facts: %s", r.Raw)
	}

	// The server knows which machine it runs on: the answer says whether a
	// restart of this host takes the platform down with it.
	hs.srv.SetOwnMachineID(node.MachineID)
	if r = owner.do(http.MethodGet, path, nil, nil); r.Body["hostsPlatform"] != "yes" {
		t.Fatalf("same machine: %s", r.Raw)
	}
	hs.srv.SetOwnMachineID("some-other-machine")
	if r = owner.do(http.MethodGet, path, nil, nil); r.Body["hostsPlatform"] != "no" {
		t.Fatalf("another machine: %s", r.Raw)
	}

	// A list that could not be read is an error, never an empty list that
	// reads as "nothing is affected".
	src.err = errors.New("jobs store unavailable")
	if r = owner.do(http.MethodGet, path, nil, nil); r.Code < 500 || r.Body["unfinishedJobs"] != nil {
		t.Fatalf("unreadable jobs: %d %s", r.Code, r.Raw)
	}
	src.err = nil
	hs.srv.nodeServices = func(context.Context, string) ([]composedeploy.OnNode, error) { return nil, errors.New("down") }
	if r = owner.do(http.MethodGet, path, nil, nil); r.Code < 500 {
		t.Fatalf("unreadable applications: %d %s", r.Code, r.Raw)
	}
}

func TestPowerImpactWithNothingOnTheNodeAnswersEmptyLists(t *testing.T) {
	hs, reg := nodesHarness(t)
	owner := hs.bootstrap()
	id := enrolledNode(t, owner, reg)
	r := owner.do(http.MethodGet, "/management/v1/nodes/"+id+"/power-impact", nil, nil)
	if r.Code != http.StatusOK {
		t.Fatalf("%d %s", r.Code, r.Raw)
	}
	if js, ok := r.Body["unfinishedJobs"].([]any); !ok || len(js) != 0 {
		t.Fatalf("jobs must be an empty list: %s", r.Raw)
	}
	if as, ok := r.Body["applications"].([]any); !ok || len(as) != 0 {
		t.Fatalf("applications must be an empty list: %s", r.Raw)
	}
}
