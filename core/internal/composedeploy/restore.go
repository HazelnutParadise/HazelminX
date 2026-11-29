package composedeploy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/projects"
	"github.com/HazelnutParadise/hazelminx/core/internal/purpose"
)

// KindRestore brings a unit's Compose project back to a revision deployed
// earlier, on purpose (ticket 046.2, CMP-011). The revision's files and the
// manifest saved with them are on the host (decision 0039); Core does not
// hold old versions of a unit's files, so it changes nothing in the unit.
const KindRestore = "compose.restore"

// RestoreParams name the unit and the deployment to bring back.
type RestoreParams struct {
	ProjectID     string `json:"projectId"`
	EnvironmentID string `json:"environmentId"`
	DeploymentID  string `json:"deploymentId"`
	// UnitID and UnitVersion are filled by the plan.
	UnitID      string `json:"unitId,omitempty"`
	UnitVersion int64  `json:"unitVersion,omitempty"`
}

func parseRestoreParams(raw json.RawMessage) (RestoreParams, error) {
	var p RestoreParams
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return p, fmt.Errorf("%w: %v", plans.ErrInvalid, err)
	}
	if p.ProjectID == "" || p.EnvironmentID == "" || p.DeploymentID == "" {
		return p, fmt.Errorf("%w: projectId, environmentId and deploymentId are required", plans.ErrInvalid)
	}
	return p, nil
}

// errNoSuchDeployment is the one answer for a deployment that does not
// exist and for one of another unit: Draft runs before the caller's
// permissions are known.
var errNoSuchDeployment = fmt.Errorf("%w: no such deployment of this unit", plans.ErrNotFound)

// restorable is what makes dep something u can be brought back to now.
type restorable struct {
	// Problems are the reasons it cannot be, each with a check id.
	Problems []plans.Check
	// Running is the revision the records say runs now; RunningKnown is
	// false when they cannot say.
	Running      string
	RunningKnown bool
}

// examine checks dep against u as it is now. The plan shows the result as
// checks; the job refuses when any problem is left.
func (d *Deployer) examine(ctx context.Context, u *projects.Unit, dep *Deployment) (restorable, error) {
	var r restorable
	add := func(id, detail string) {
		r.Problems = append(r.Problems, plans.Check{ID: id, Status: plans.CheckFailed, Title: id, Detail: detail, Target: "compose-unit:" + u.ID})
	}
	if dep.State != StateSucceeded {
		add("deployment-healthy", "only a deployment that succeeded can be brought back; this one is "+dep.State)
	}
	if dep.ManifestDigest == "" {
		add("manifest-kept", "this deployment was made before revisions were kept on the host, so there is nothing to bring back")
	}
	switch {
	case u.Target == nil:
		add("same-target", "the unit has no target now; choose the node it was deployed to before restoring")
	case u.Target.NodeID != dep.NodeID || u.Target.EngineEnvironmentID != dep.EngineEnvironmentID || u.ComposeProject != dep.ComposeProject:
		add("same-target", "the unit now targets another node, engine environment or Compose project than this deployment did; the revision is on the earlier host")
	case !slices.Contains(RootfulEnvironments, u.Target.EngineEnvironmentID):
		add("target-rootful", "only the root-owned Docker or Podman engine of a host can be deployed to; this environment belongs to a user")
	default:
		var err error
		if r.Running, r.RunningKnown, err = d.Store.RunningRevision(ctx, u.ID, dep.NodeID, dep.EngineEnvironmentID, dep.ComposeProject); err != nil {
			return r, err
		}
		if r.RunningKnown && r.Running == dep.Revision {
			add("not-current", "revision "+dep.Revision+" is the one running now")
		}
	}
	return r, nil
}

// RestoreKind adapts the restore to plans.Kind.
type RestoreKind struct{ D *Deployer }

func (RestoreKind) Name() string       { return KindRestore }
func (RestoreKind) Action() iam.Action { return iam.ActionProjectsDeploy }
func (RestoreKind) JobKind() string    { return KindRestore }

// Draft is the restore of one earlier deployment. It always needs approval:
// the revision runs with the settings it had then, which Core can no longer
// read and check, and the unit's stored files stay as they are now.
func (k RestoreKind) Draft(ctx context.Context, raw json.RawMessage) (*plans.Draft, error) {
	p, err := parseRestoreParams(raw)
	if err != nil {
		return nil, err
	}
	u, err := k.D.Units.GetUnit(ctx, p.ProjectID, p.EnvironmentID, false)
	if errors.Is(err, projects.ErrNotFound) {
		return nil, fmt.Errorf("%w: no such Compose unit", plans.ErrNotFound)
	}
	if err != nil {
		return nil, err
	}
	env, err := k.D.Units.GetEnvironment(ctx, p.ProjectID, p.EnvironmentID)
	if err != nil {
		return nil, err
	}
	dep, err := k.D.Store.ByID(ctx, p.DeploymentID)
	if errors.Is(err, ErrNotFound) || (err == nil && dep.UnitID != u.ID) {
		return nil, errNoSuchDeployment
	}
	if err != nil {
		return nil, err
	}
	t := plans.Target{Key: "compose-unit:" + u.ID, Kind: "compose-unit", ID: u.ID, Name: u.ComposeProject,
		Environment: env.Name, Scope: projects.Scope(p.ProjectID), Version: u.Version}
	var checks []plans.Check
	nodeLevel := purpose.Unset
	if u.Target != nil {
		fp, name, err := k.D.Nodes.Node(ctx, u.Target.NodeID)
		if err != nil {
			checks = append(checks, plans.Check{ID: "target-node", Status: plans.CheckFailed, Title: "target node", Detail: "the target node is not registered"})
		} else {
			t.Node, t.NodeName = fp, name
		}
		if np, ok := k.D.Nodes.(NodePurposes); ok {
			nodeLevel, _ = np.NodePurpose(ctx, u.Target.NodeID)
		}
	}
	t.Purpose = purpose.Effective(env.Purpose, nodeLevel)
	r, err := k.D.examine(ctx, u, dep)
	if err != nil {
		return nil, err
	}
	checks = append(checks, r.Problems...)
	checks = append(checks,
		plans.Check{ID: "unit-files-unchanged", Status: plans.CheckWarning, Title: "unit-files-unchanged", Target: t.Key,
			Detail: fmt.Sprintf("the host goes back to revision %s; the unit's files in HazelminX stay as they are now (version %d), and the next deployment deploys them as they are then",
				dep.Revision, u.Version)},
		plans.Check{ID: "settings-as-deployed", Status: plans.CheckWarning, Title: "settings-as-deployed", Target: t.Key,
			Detail: "the revision runs with the settings it was deployed with, including any high-risk ones approved then; they are not checked again"})
	var before any
	if r.RunningKnown {
		before = r.Running
	}
	changes := []plans.Change{{Target: t.Key, Path: "revision", Op: "change", Before: before, After: dep.Revision}}
	affected := []plans.Affected{{Kind: "compose-project", ID: u.ComposeProject, Name: u.ComposeProject,
		Effect: "services are recreated from the restored revision by docker compose up", Relation: "direct"}}
	where := "no target"
	if t.NodeName != "" {
		where = t.NodeName
	}
	return &plans.Draft{Summary: fmt.Sprintf("restore %s on %s · %s to revision %s (deployed %s)", u.ComposeProject, where, env.Name, dep.Revision,
		dep.StartedAt.UTC().Format("2006-01-02 15:04 UTC")),
		Targets: []plans.Target{t}, Changes: changes, Affected: affected, Checks: checks, RequireApproval: true}, nil
}

// Job is the compose.restore job for an approved plan.
func (k RestoreKind) Job(pl *plans.Plan) (jobs.SubmitRequest, error) {
	p, err := parseRestoreParams(pl.Params)
	if err != nil {
		return jobs.SubmitRequest{}, err
	}
	if len(pl.Targets) != 1 || pl.Targets[0].Node == "" {
		return jobs.SubmitRequest{}, fmt.Errorf("%w: the unit has no target node", plans.ErrPrecheck)
	}
	t := pl.Targets[0]
	p.UnitID, p.UnitVersion = t.ID, t.Version
	b, err := json.Marshal(p)
	if err != nil {
		return jobs.SubmitRequest{}, err
	}
	return jobs.SubmitRequest{Kind: KindRestore, Params: b, Node: t.Node,
		Labels:    map[string]string{jobs.LabelProject: p.ProjectID, jobs.LabelEnvironment: p.EnvironmentID},
		Resources: []jobs.ResourceRef{{Kind: ResourceKind, ID: t.Name, Node: t.Node}}}, nil
}

// RestoreHandler runs compose.restore jobs.
type RestoreHandler struct{ D *Deployer }

func (RestoreHandler) Kind() string { return KindRestore }

// load reads the unit and the deployment a job names, and what stands in
// the way of restoring it now.
func (h RestoreHandler) load(ctx context.Context, job *jobs.Job) (*projects.Unit, *Deployment, restorable, *jobs.StepError) {
	refuse := func(why string) *jobs.StepError {
		return &jobs.StepError{Code: "NOT_RESTORABLE", Summary: "nothing was changed: " + why, NothingChanged: true}
	}
	p, err := parseRestoreParams(job.Params)
	if err != nil || p.UnitID == "" {
		return nil, nil, restorable{}, &jobs.StepError{Code: "INVALID_PARAMS", Summary: "a restore job needs projectId, environmentId, deploymentId and unitId", NothingChanged: true}
	}
	if job.Node == "" {
		return nil, nil, restorable{}, &jobs.StepError{Code: "NODE_REQUIRED", Summary: "a restore job runs on the unit's target node", NothingChanged: true}
	}
	u, err := h.D.Units.GetUnitByID(ctx, p.UnitID)
	if err != nil {
		return nil, nil, restorable{}, refuse("the Compose unit no longer exists")
	}
	dep, err := h.D.Store.ByID(ctx, p.DeploymentID)
	if err != nil || dep.UnitID != u.ID {
		return nil, nil, restorable{}, refuse("there is no such deployment of this unit")
	}
	r, err := h.D.examine(ctx, u, dep)
	if err != nil {
		return nil, nil, restorable{}, &jobs.StepError{Code: "RESTORE_CHECK_FAILED", Summary: err.Error(), Retryable: true, NothingChanged: true}
	}
	if len(r.Problems) > 0 {
		return nil, nil, restorable{}, refuse(r.Problems[0].Detail)
	}
	if fp, _, err := h.D.Nodes.Node(ctx, dep.NodeID); err != nil || fp != job.Node {
		return nil, nil, restorable{}, refuse("the job's node is not the node this deployment ran on")
	}
	return u, dep, r, nil
}

// Plan: one step. A restore that fails has no earlier state to return to by
// itself; the job ends failed with the containers as the step left them.
func (h RestoreHandler) Plan(ctx context.Context, job *jobs.Job) ([]jobs.StepSpec, error) {
	_, dep, _, se := h.load(ctx, job)
	if se != nil {
		return nil, se
	}
	return []jobs.StepSpec{{Name: fmt.Sprintf("bring back revision %s with docker compose up and wait until every service is running and healthy", dep.Revision),
		Retryable: true}}, nil
}

func (RestoreHandler) Recheck(context.Context, *jobs.Job, *jobs.Step) error { return nil }

func (h RestoreHandler) Execute(ctx context.Context, job *jobs.Job, step *jobs.Step, rep jobs.Reporter) error {
	u, dep, _, se := h.load(ctx, job)
	if se != nil {
		return se
	}
	subject := job.Requester
	if subject == "" {
		subject = "system:compose"
	}
	g, err := h.D.Grants.IssueBound(subject, []string{PermDeploy}, GrantLifetime, RestoreBinding(dep.ManifestDigest))
	if err != nil {
		return &jobs.StepError{Code: "GRANT_FAILED", Summary: "cannot issue the executor grant: " + err.Error(), NothingChanged: true}
	}
	rec := Deployment{ID: "dep_" + strings.TrimPrefix(job.ID, "job_"), UnitID: u.ID, UnitVersion: dep.UnitVersion, ComposeProject: dep.ComposeProject,
		Revision: dep.Revision, ManifestDigest: dep.ManifestDigest, NodeID: dep.NodeID, EngineEnvironmentID: dep.EngineEnvironmentID,
		JobID: job.ID, PlanID: job.ChangePlanID, CreatedBy: job.Requester, SourceRepo: dep.SourceRepo, SourceRef: dep.SourceRef,
		SourceCommit: dep.SourceCommit, RestoredFrom: dep.ID}
	if _, err := h.D.Store.Begin(ctx, rec); err != nil {
		return err
	}
	// Core no longer holds this revision's files, so it has no secret
	// content of its own to look for in the output; the executor never
	// prints file content.
	r := newRedactor()
	rep.Log(fmt.Sprintf("restoring revision %s (deployment %s)", dep.Revision, dep.ID))
	res, err := h.D.Steps.Execute(ctx, job, step, rep, actionRestore(g, dep))
	if err != nil {
		var se *jobs.StepError
		if errors.As(err, &se) {
			se.Summary = r.clean(se.Summary)
			for i, e := range se.Evidence {
				se.Evidence[i] = r.clean(e)
			}
			if ferr := h.D.Store.Finish(ctx, job.ID, StateFailed, nil, se.Code, se.Summary); ferr != nil {
				return ferr
			}
		}
		// A lost connection is reconciled by the engine; the row stays
		// running until the outcome is known.
		return err
	}
	rep.Log("restored revision " + dep.Revision)
	return h.D.Store.Finish(ctx, job.ID, StateSucceeded, json.RawMessage(r.clean(string(res))), "", "")
}

func (RestoreHandler) Rollback(context.Context, *jobs.Job, *jobs.Step, jobs.Reporter) error {
	return nil
}

func (h RestoreHandler) Reconcile(ctx context.Context, job *jobs.Job, step *jobs.Step) (jobs.StepReport, error) {
	return h.D.Steps.Reconcile(ctx, job, step)
}

// Verify: the deployment row of this job says succeeded.
func (h RestoreHandler) Verify(ctx context.Context, job *jobs.Job) (jobs.CompletionReport, error) {
	d, err := h.D.Store.ByJob(ctx, job.ID)
	if err != nil {
		return jobs.CompletionReport{}, err
	}
	// The step's outcome came from the agent's record after a lost
	// connection: the row still says running.
	if d.State == StateRunning && len(job.Steps) > 0 && job.Steps[0].Status == jobs.StepDone {
		if err := h.D.Store.Finish(ctx, job.ID, StateSucceeded, json.RawMessage(`{"reconciled":true}`), "", ""); err != nil {
			return jobs.CompletionReport{}, err
		}
		if d, err = h.D.Store.ByJob(ctx, job.ID); err != nil {
			return jobs.CompletionReport{}, err
		}
	}
	return jobs.CompletionReport{Checks: []jobs.Check{{Name: "restore-recorded", Required: true, Passed: d.State == StateSucceeded,
		Detail: "deployment " + d.ID + " (revision " + d.Revision + ") is " + d.State}}}, nil
}
