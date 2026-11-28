package composedeploy

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/HazelnutParadise/hazelminx/core/internal/grants"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/projects"
	"github.com/HazelnutParadise/hazelminx/core/internal/store"
)

type stepCall struct {
	step   int
	action nodes.Action
}

type fakeSteps struct {
	calls []stepCall
	err   error
}

func (f *fakeSteps) Execute(_ context.Context, _ *jobs.Job, s *jobs.Step, _ jobs.Reporter, a nodes.Action) (json.RawMessage, error) {
	f.calls = append(f.calls, stepCall{s.Index, a})
	return json.RawMessage(`{"restored":true}`), f.err
}

func (f *fakeSteps) Reconcile(context.Context, *jobs.Job, *jobs.Step) (jobs.StepReport, error) {
	return jobs.StepReport{}, nil
}

type rollbackFixture struct {
	d     *Deployer
	steps *fakeSteps
	unit  *projects.Unit
	job   func(id string) *jobs.Job
}

func newRollbackFixture(t *testing.T) *rollbackFixture {
	t.Helper()
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	seed(t, st.DB, "users", map[string]any{"id": "usr_a"})
	seed(t, st.DB, "nodes", map[string]any{"id": "node_a", "state": "active"})
	vault := gitVault{&memSecrets{vals: map[string][]byte{}}}
	units := projects.New(projects.Options{DB: st.DB, Vault: vault, Reveal: vault, Audit: nopAudit{}})
	actor := projects.Actor{UserID: "usr_a", Username: "a"}
	p, err := units.CreateProject(ctx, actor, projects.ProjectInput{Name: "shop"})
	if err != nil {
		t.Fatal(err)
	}
	env, err := units.CreateEnvironment(ctx, actor, p.ID, projects.EnvironmentInput{Name: "prod"})
	if err != nil {
		t.Fatal(err)
	}
	compose := "services:\n  web:\n    image: busybox:1.37\n"
	u, err := units.CreateUnit(ctx, actor, p.ID, env.ID, projects.UnitInput{Name: "web", Source: projects.SourceUpload, MainFile: "compose.yaml",
		Target: &projects.Target{NodeID: "node_a", EngineEnvironmentID: "env:/var/run/docker.sock"},
		Files:  []projects.FileInput{{Path: "compose.yaml", Content: &compose}}})
	if err != nil {
		t.Fatal(err)
	}
	issuer, err := grants.LoadOrCreate(ctx, &memSecrets{vals: map[string][]byte{}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	steps := &fakeSteps{}
	d := &Deployer{Units: units, Store: NewStore(st.DB, nil), Grants: issuer, Steps: steps, Nodes: oneNode{id: "node_a", fp: "fp_a"}}
	return &rollbackFixture{d: d, steps: steps, unit: u, job: func(id string) *jobs.Job {
		params, _ := json.Marshal(Params{ProjectID: p.ID, EnvironmentID: env.ID, UnitID: u.ID, UnitVersion: u.Version})
		return &jobs.Job{ID: id, Kind: KindDeploy, Node: "fp_a", Params: params, Requester: "usr_a",
			Steps: []jobs.Step{{Index: 0, Name: "check"}, {Index: 1, Name: "deploy"}}}
	}}
}

// record adds a deployment of the fixture's unit for job id in state.
func (f *rollbackFixture) record(t *testing.T, id, revision, digest, state string) *Deployment {
	t.Helper()
	ctx := context.Background()
	d, err := f.d.Store.Begin(ctx, Deployment{ID: "dep_" + id, UnitID: f.unit.ID, UnitVersion: f.unit.Version, ComposeProject: f.unit.ComposeProject,
		Revision: revision, ManifestDigest: digest, NodeID: "node_a", EngineEnvironmentID: "env:/var/run/docker.sock", JobID: id, CreatedBy: "usr_a"})
	if err != nil {
		t.Fatal(err)
	}
	if state != StateRunning {
		if err := f.d.Store.Finish(ctx, id, state, nil, "", ""); err != nil {
			t.Fatal(err)
		}
	}
	return d
}

func TestTheDeployStepRollsBackToTheLastHealthyRevisionOnlyWhenThereIsOne(t *testing.T) {
	f := newRollbackFixture(t)
	h := DeployHandler{D: f.d}
	specs, err := h.Plan(context.Background(), f.job("job_new"))
	if err != nil {
		t.Fatal(err)
	}
	if len(specs) != 2 || specs[0].RollbackMethod != checkRollback || specs[1].RollbackMethod != "" {
		t.Fatalf("first deployment: %+v", specs)
	}
	f.record(t, "job_ok", "job_ok", strings.Repeat("a", 64), StateSucceeded)
	f.record(t, "job_bad", "job_bad", strings.Repeat("b", 64), StateFailed)
	specs, err = h.Plan(context.Background(), f.job("job_new"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(specs[1].RollbackMethod, RestoreMethodPrefix+" revision job_ok ") {
		t.Fatalf("with a healthy deployment: %q", specs[1].RollbackMethod)
	}
}

func TestRollbackRestoresThePreviousHealthyRevisionAndRecordsIt(t *testing.T) {
	f := newRollbackFixture(t)
	ctx := context.Background()
	f.record(t, "job_ok", "job_ok", strings.Repeat("a", 64), StateSucceeded)
	f.record(t, "job_later_ok", "job_later_ok", strings.Repeat("c", 64), StateSucceeded)
	// The failed one came after both; the newer healthy one is the target.
	failed := f.record(t, "job_new", "job_new", strings.Repeat("d", 64), StateRunning)
	job := f.job("job_new")
	job.Steps[1].Error = &jobs.StepError{Code: "EXECUTOR_ACTION_FAILED", Summary: "docker compose up exited with 1"}
	h := DeployHandler{D: f.d}

	if err := h.Rollback(ctx, job, &job.Steps[0], &logRep{}); err != nil || len(f.steps.calls) != 0 {
		t.Fatalf("the check step needs no undoing: %v %v", err, f.steps.calls)
	}
	rep := &logRep{}
	if err := h.Rollback(ctx, job, &job.Steps[1], rep); err != nil {
		t.Fatal(err)
	}
	if len(f.steps.calls) != 1 {
		t.Fatalf("calls: %+v", f.steps.calls)
	}
	c := f.steps.calls[0]
	if c.action.Name != ActionRestore || c.step != 3 {
		t.Fatalf("the restore runs as its own step: %+v", c)
	}
	r := c.action.Params["restore"].(map[string]string)
	if r["revision"] != "job_later_ok" || r["digest"] != strings.Repeat("c", 64) || r["project"] != f.unit.ComposeProject ||
		r["environment"] != "env:/var/run/docker.sock" {
		t.Fatalf("restore params: %v", r)
	}
	g := c.action.Params["grant"]
	b, _ := json.Marshal(g)
	if !strings.Contains(string(b), RestoreBinding(strings.Repeat("c", 64))) || !strings.Contains(string(b), PermDeploy) {
		t.Fatalf("grant: %s", b)
	}
	got, _ := f.d.Store.ByJob(ctx, failed.JobID)
	if got.State != StateFailed || got.ErrorCode != "EXECUTOR_ACTION_FAILED" || got.RolledBackTo != "dep_job_later_ok" {
		t.Fatalf("failed deployment: %+v", got)
	}
	if !strings.Contains(rep.String(), "rolled back to revision job_later_ok") {
		t.Fatalf("log: %s", rep.String())
	}
	// The history still names the healthy one as the latest.
	if prev, err := f.d.Store.LatestHealthy(ctx, f.unit.ID, "node_a", "env:/var/run/docker.sock", f.unit.ComposeProject); err != nil || prev.ID != "dep_job_later_ok" {
		t.Fatalf("latest healthy: %+v %v", prev, err)
	}
}

func TestRollbackWithoutAHealthyRevisionOrWithAFailedRestoreIsReported(t *testing.T) {
	f := newRollbackFixture(t)
	ctx := context.Background()
	f.record(t, "job_new", "job_new", strings.Repeat("d", 64), StateRunning)
	job := f.job("job_new")
	h := DeployHandler{D: f.d}
	var se *jobs.StepError
	if err := h.Rollback(ctx, job, &job.Steps[1], &logRep{}); !errors.As(err, &se) || se.Code != "NO_HEALTHY_REVISION" {
		t.Fatalf("no earlier healthy deployment: %v", err)
	}

	// A deployment recorded after the failed one is not a target.
	f2 := newRollbackFixture(t)
	f2.record(t, "job_new", "job_new", strings.Repeat("a", 64), StateRunning)
	f2.record(t, "job_after", "job_after", strings.Repeat("e", 64), StateSucceeded)
	job2 := f2.job("job_new")
	if err := (DeployHandler{D: f2.d}).Rollback(ctx, job2, &job2.Steps[1], &logRep{}); !errors.As(err, &se) || se.Code != "NO_HEALTHY_REVISION" {
		t.Fatalf("only a later deployment: %v", err)
	}

	f3 := newRollbackFixture(t)
	f3.record(t, "job_ok", "job_ok", strings.Repeat("a", 64), StateSucceeded)
	f3.record(t, "job_new", "job_new", strings.Repeat("d", 64), StateRunning)
	f3.steps.err = &jobs.StepError{Code: "EXECUTOR_ACTION_FAILED", Summary: "revision job_ok is no longer on this host"}
	job3 := f3.job("job_new")
	if err := (DeployHandler{D: f3.d}).Rollback(ctx, job3, &job3.Steps[1], &logRep{}); !errors.As(err, &se) || !strings.Contains(se.Summary, "no longer") {
		t.Fatalf("failed restore: %v", err)
	}
	if got, _ := f3.d.Store.ByJob(ctx, "job_new"); got.State != StateFailed || got.RolledBackTo != "" {
		t.Fatalf("a failed restore is not recorded as a rollback: %+v", got)
	}
}

func TestRestoreBindingMatchesTheExecutor(t *testing.T) {
	// sha256("compose_restore:" + 64 × "a"), as action.rs computes it.
	if got := RestoreBinding(strings.Repeat("a", 64)); got != restoreBindingFixture {
		t.Fatalf("binding %s", got)
	}
}

const restoreBindingFixture = "9589d941761f0a8c83add835cb15af2e33d558c885db549e4677892a4d3605e6"
