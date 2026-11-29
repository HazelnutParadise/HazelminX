package composedeploy

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/projects"
)

func (f *rollbackFixture) restoreParams(deployment string) json.RawMessage {
	b, _ := json.Marshal(RestoreParams{ProjectID: f.unit.ProjectID, EnvironmentID: f.unit.EnvironmentID, DeploymentID: deployment})
	return b
}

func checkOf(d *plans.Draft, id string) *plans.Check {
	for i := range d.Checks {
		if d.Checks[i].ID == id {
			return &d.Checks[i]
		}
	}
	return nil
}

func failedChecks(d *plans.Draft) []string {
	var out []string
	for _, c := range d.Checks {
		if c.Status == plans.CheckFailed {
			out = append(out, c.ID)
		}
	}
	return out
}

// CMP-011: an earlier healthy deployment can be brought back through a
// plan that names the revision, says what it does not change, and always
// asks for approval.
func TestRestorePlanNamesTheRevisionAndAlwaysNeedsApproval(t *testing.T) {
	f := newRollbackFixture(t)
	ctx := context.Background()
	old := f.record(t, "job_1", "rev1", "digest1", StateSucceeded)
	f.record(t, "job_2", "rev2", "digest2", StateSucceeded)

	d, err := RestoreKind{D: f.d}.Draft(ctx, f.restoreParams(old.ID))
	if err != nil {
		t.Fatal(err)
	}
	if got := failedChecks(d); len(got) != 0 {
		t.Fatalf("failed checks: %v", got)
	}
	if !d.RequireApproval || len(d.Targets) != 1 || d.Targets[0].ID != f.unit.ID || d.Targets[0].Node != "fp_a" || d.Targets[0].Version != f.unit.Version {
		t.Fatalf("draft: %+v", d)
	}
	if !strings.Contains(d.Summary, "rev1") || !strings.Contains(d.Summary, f.unit.ComposeProject) {
		t.Fatalf("summary: %s", d.Summary)
	}
	// It says the stored files stay as they are now.
	if c := checkOf(d, "unit-files-unchanged"); c == nil || c.Status != plans.CheckWarning || !strings.Contains(c.Detail, "next deployment") {
		t.Fatalf("no word on the stored files: %+v", c)
	}
	// The change is the revision, from the one running to the one restored.
	var rev *plans.Change
	for i := range d.Changes {
		if d.Changes[i].Path == "revision" {
			rev = &d.Changes[i]
		}
	}
	if rev == nil || rev.Before != "rev2" || rev.After != "rev1" {
		t.Fatalf("revision change: %+v", rev)
	}
}

func TestRestorePlanRefusesWhatCannotBeBroughtBack(t *testing.T) {
	f := newRollbackFixture(t)
	ctx := context.Background()
	k := RestoreKind{D: f.d}
	first := f.record(t, "job_1", "rev1", "digest1", StateSucceeded)
	failed := f.record(t, "job_2", "rev2", "digest2", StateFailed)
	running := f.record(t, "job_3", "rev3", "digest3", StateRunning)
	current := f.record(t, "job_4", "rev4", "digest4", StateSucceeded)

	for name, dep := range map[string]*Deployment{"failed": failed, "still running": running} {
		d, err := k.Draft(ctx, f.restoreParams(dep.ID))
		if err != nil || checkOf(d, "deployment-healthy") == nil || checkOf(d, "deployment-healthy").Status != plans.CheckFailed {
			t.Errorf("%s deployment: %v %+v", name, err, d)
		}
	}
	// The revision that is running now.
	d, err := k.Draft(ctx, f.restoreParams(current.ID))
	if err != nil || checkOf(d, "not-current") == nil || checkOf(d, "not-current").Status != plans.CheckFailed {
		t.Fatalf("current revision: %v %+v", err, d)
	}
	// A deployment made before manifests were kept has no digest.
	nodigest := f.record(t, "job_0", "rev0", "", StateSucceeded)
	d, err = k.Draft(ctx, f.restoreParams(nodigest.ID))
	if err != nil || checkOf(d, "manifest-kept") == nil || checkOf(d, "manifest-kept").Status != plans.CheckFailed {
		t.Fatalf("no manifest: %v %+v", err, d)
	}
	// Unknown deployment and bad params.
	if _, err := k.Draft(ctx, f.restoreParams("dep_nope")); !errors.Is(err, plans.ErrNotFound) {
		t.Fatalf("unknown deployment: %v", err)
	}
	if _, err := k.Draft(ctx, json.RawMessage(`{"projectId":"x","environmentId":"y"}`)); !errors.Is(err, plans.ErrInvalid) {
		t.Fatalf("missing deploymentId: %v", err)
	}
	if _, err := k.Draft(ctx, json.RawMessage(`{"projectId":"x","environmentId":"y","deploymentId":"d","extra":1}`)); !errors.Is(err, plans.ErrInvalid) {
		t.Fatalf("unknown field: %v", err)
	}
	_ = first
}

// A deployment of another unit cannot be restored into this one: the
// answer is the same as for a deployment that does not exist.
func TestRestorePlanDoesNotReachAnotherUnitsDeployment(t *testing.T) {
	f := newRollbackFixture(t)
	ctx := context.Background()
	actor := projects.Actor{UserID: "usr_a", Username: "a"}
	units := f.d.Units
	p2, err := units.CreateProject(ctx, actor, projects.ProjectInput{Name: "other"})
	if err != nil {
		t.Fatal(err)
	}
	e2, err := units.CreateEnvironment(ctx, actor, p2.ID, projects.EnvironmentInput{Name: "prod"})
	if err != nil {
		t.Fatal(err)
	}
	compose := "services:\n  db:\n    image: busybox:1.37\n"
	u2, err := units.CreateUnit(ctx, actor, p2.ID, e2.ID, projects.UnitInput{Name: "db", Source: projects.SourceUpload, MainFile: "compose.yaml",
		Target: &projects.Target{NodeID: "node_a", EngineEnvironmentID: "env:/var/run/docker.sock"},
		Files:  []projects.FileInput{{Path: "compose.yaml", Content: &compose}}})
	if err != nil {
		t.Fatal(err)
	}
	theirs, err := f.d.Store.Begin(ctx, Deployment{ID: "dep_theirs", UnitID: u2.ID, UnitVersion: u2.Version, ComposeProject: u2.ComposeProject,
		Revision: "revX", ManifestDigest: "digestX", NodeID: "node_a", EngineEnvironmentID: "env:/var/run/docker.sock", JobID: "job_theirs", CreatedBy: "usr_a"})
	if err != nil {
		t.Fatal(err)
	}
	_ = f.d.Store.Finish(ctx, "job_theirs", StateSucceeded, nil, "", "")
	f.record(t, "job_1", "rev1", "digest1", StateSucceeded)

	_, err = RestoreKind{D: f.d}.Draft(ctx, f.restoreParams(theirs.ID))
	_, missing := RestoreKind{D: f.d}.Draft(ctx, f.restoreParams("dep_nope"))
	if !errors.Is(err, plans.ErrNotFound) || err.Error() != missing.Error() {
		t.Fatalf("another unit's deployment: %v (a missing one: %v)", err, missing)
	}
}

func restoreJob(f *rollbackFixture, id, deployment string) *jobs.Job {
	params, _ := json.Marshal(RestoreParams{ProjectID: f.unit.ProjectID, EnvironmentID: f.unit.EnvironmentID, DeploymentID: deployment,
		UnitID: f.unit.ID, UnitVersion: f.unit.Version})
	return &jobs.Job{ID: id, Kind: KindRestore, Node: "fp_a", Params: params, Requester: "usr_a", ChangePlanID: "pln_1",
		Steps: []jobs.Step{{Index: 0, Name: "restore"}}}
}

type quiet struct{}

func (quiet) Log(string)      {}
func (quiet) Progress(int)    {}
func (quiet) Evidence(string) {}
func (quiet) Heartbeat()      {}

// The job asks the executor for exactly that revision with a grant bound to
// its manifest, and records the outcome as a deployment of its own.
func TestRestoreJobBringsBackTheRevisionAndRecordsIt(t *testing.T) {
	f := newRollbackFixture(t)
	ctx := context.Background()
	old := f.record(t, "job_1", "rev1", "digest1", StateSucceeded)
	f.record(t, "job_2", "rev2", "digest2", StateSucceeded)
	h := RestoreHandler{D: f.d}
	job := restoreJob(f, "job_r", old.ID)
	specs, err := h.Plan(ctx, job)
	if err != nil || len(specs) != 1 || !strings.Contains(specs[0].Name, "rev1") || specs[0].RollbackMethod != "" {
		t.Fatalf("plan: %v %+v", err, specs)
	}
	if err := h.Execute(ctx, job, &job.Steps[0], quiet{}); err != nil {
		t.Fatal(err)
	}
	if len(f.steps.calls) != 1 || f.steps.calls[0].action.Name != ActionRestore {
		t.Fatalf("steps: %+v", f.steps.calls)
	}
	raw, _ := json.Marshal(f.steps.calls[0].action.Params)
	var sent struct {
		Grant struct {
			Binding     string   `json:"binding"`
			Permissions []string `json:"permissions"`
		} `json:"grant"`
		Restore map[string]string `json:"restore"`
	}
	if err := json.Unmarshal(raw, &sent); err != nil {
		t.Fatal(err)
	}
	if sent.Restore["revision"] != "rev1" || sent.Restore["digest"] != "digest1" || sent.Restore["project"] != f.unit.ComposeProject ||
		sent.Grant.Binding != RestoreBinding("digest1") || len(sent.Grant.Permissions) != 1 || sent.Grant.Permissions[0] != PermDeploy {
		t.Fatalf("sent: %s", raw)
	}
	rec, err := f.d.Store.ByJob(ctx, "job_r")
	if err != nil || rec.State != StateSucceeded || rec.Revision != "rev1" || rec.ManifestDigest != "digest1" || rec.RestoredFrom != old.ID ||
		rec.PlanID != "pln_1" || rec.UnitVersion != old.UnitVersion {
		t.Fatalf("recorded: %+v %v", rec, err)
	}
	// rev1 is now the running one: it is what a later failed deployment
	// rolls back to, and it cannot be "restored" again.
	latest, _ := f.d.Store.LatestHealthy(ctx, f.unit.ID, "node_a", "env:/var/run/docker.sock", f.unit.ComposeProject)
	if latest.Revision != "rev1" {
		t.Fatalf("latest healthy: %+v", latest)
	}
	d, err := RestoreKind{D: f.d}.Draft(ctx, f.restoreParams(old.ID))
	if err != nil || checkOf(d, "not-current").Status != plans.CheckFailed {
		t.Fatalf("restoring the running revision again: %v", err)
	}
	rep, err := h.Verify(ctx, job)
	if err != nil || !rep.Checks[0].Passed {
		t.Fatalf("verify: %+v %v", rep, err)
	}
}

// What was checked when the plan was made is checked again when the job
// runs: a deployment that is no longer restorable is refused before
// anything is sent, and a failure on the host is recorded as failed.
func TestRestoreJobChecksAgainAndRecordsAFailure(t *testing.T) {
	f := newRollbackFixture(t)
	ctx := context.Background()
	old := f.record(t, "job_1", "rev1", "digest1", StateSucceeded)
	h := RestoreHandler{D: f.d}
	// rev1 is the running revision: nothing to restore.
	job := restoreJob(f, "job_r1", old.ID)
	var se *jobs.StepError
	if err := h.Execute(ctx, job, &job.Steps[0], quiet{}); !errors.As(err, &se) || se.Code != "NOT_RESTORABLE" || !se.NothingChanged || len(f.steps.calls) != 0 {
		t.Fatalf("running revision: %v, steps %d", err, len(f.steps.calls))
	}
	if _, err := f.d.Store.ByJob(ctx, "job_r1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a refused restore was recorded: %v", err)
	}
	f.record(t, "job_2", "rev2", "digest2", StateSucceeded)
	// Another unit's deployment id in the job's params.
	alien := restoreJob(f, "job_r2", "dep_nope")
	if err := h.Execute(ctx, alien, &alien.Steps[0], quiet{}); !errors.As(err, &se) || se.Code != "NOT_RESTORABLE" {
		t.Fatalf("unknown deployment: %v", err)
	}
	// The host fails.
	f.steps.err = &jobs.StepError{Code: "COMPOSE_UP_FAILED", Summary: "service web is unhealthy"}
	job = restoreJob(f, "job_r3", old.ID)
	if err := h.Execute(ctx, job, &job.Steps[0], quiet{}); !errors.As(err, &se) || se.Code != "COMPOSE_UP_FAILED" {
		t.Fatalf("host failure: %v", err)
	}
	rec, err := f.d.Store.ByJob(ctx, "job_r3")
	if err != nil || rec.State != StateFailed || rec.ErrorCode != "COMPOSE_UP_FAILED" || rec.RestoredFrom != old.ID {
		t.Fatalf("recorded failure: %+v %v", rec, err)
	}
	// The failed restore did not become the running revision.
	latest, _ := f.d.Store.LatestHealthy(ctx, f.unit.ID, "node_a", "env:/var/run/docker.sock", f.unit.ComposeProject)
	if latest.Revision != "rev2" {
		t.Fatalf("latest healthy after a failed restore: %+v", latest)
	}
}

// The history is in the order deployments were recorded, also when several
// started within the same second: the first row is what decides which
// revision is shown as running.
func TestDeploymentsAreListedInTheOrderTheyWereRecorded(t *testing.T) {
	f := newRollbackFixture(t)
	for _, id := range []string{"job_z", "job_a", "job_m"} {
		f.record(t, id, "rev-"+id, "digest", StateSucceeded)
	}
	rows, err := f.d.Store.List(context.Background(), f.unit.ID)
	if err != nil || len(rows) != 3 || rows[0].JobID != "job_m" || rows[1].JobID != "job_a" || rows[2].JobID != "job_z" {
		t.Fatalf("order: %+v %v", rows, err)
	}
}
