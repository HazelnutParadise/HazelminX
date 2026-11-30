// Package hostpower restarts or powers off a managed host (ticket 025.2,
// SYS-010). The request goes through a change plan that names what the host
// is running; the job asks the node's executor once and then decides the
// outcome from what the host reports afterwards, because the agent that was
// asked goes down with the host (decision 0042).
package hostpower

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

const (
	// Kind is the change plan kind and the job kind.
	Kind = "host.power"
	// ActionName is the agent action; PermPower the executor permission.
	ActionName = "host.power"
	PermPower  = "host.power"

	ModeReboot   = "reboot"
	ModePoweroff = "poweroff"

	// CodeExecutorWentAway is the agent's failure code for an executor that
	// took the request and closed the connection without an answer.
	CodeExecutorWentAway = "EXECUTOR_WENT_AWAY"

	// ResourceKind and ResourceID name the host itself; the agent's action
	// declares the same pair as what it touches.
	ResourceKind = "host"
	ResourceID   = "self"

	// GrantLifetime is short: the executor does not remember which grants
	// were spent, so the grant must expire before the host is back.
	GrantLifetime = 2 * time.Minute
	// DefaultWait is how long a restart may take before the job says the
	// host has not come back.
	DefaultWait = 10 * time.Minute
	// DefaultOffGrace is how long a host must stay disconnected before it
	// counts as powered off. An agent that only lost its connection is back
	// within seconds; one whose host is off is not.
	DefaultOffGrace = 45 * time.Second
)

// ErrNoNode is what Hosts.Node returns for an id that is not a node.
var ErrNoNode = errors.New("hostpower: no such node")

// Binding is the value a grant for mode is bound to; the executor computes
// the same from the action it is asked to run.
func Binding(mode string) string {
	sum := sha256.Sum256([]byte("host_power:" + mode))
	return hex.EncodeToString(sum[:])
}

// Node is what this package needs to know about a node.
type Node struct {
	ID, Name, Fingerprint string
	// State is the registry state ("active", "revoked", …); Connection the
	// channel state ("online", "offline", …).
	State, Connection string
	// ConnectedAt is when the agent's current session began.
	ConnectedAt *time.Time
}

// ImpactJob is a job still at work on the host.
type ImpactJob struct{ ID, Kind string }

// ImpactApp is an application deployed to the host.
type ImpactApp struct{ ID, Name string }

// Impact is what a restart of the host cuts off.
type Impact struct {
	Jobs         []ImpactJob
	Applications []ImpactApp
	// HostsPlatform is yes, no or unknown.
	HostsPlatform string
}

// Hosts answers questions about a node id.
type Hosts interface {
	Node(ctx context.Context, id string) (Node, error)
	// BootID is the kernel's id of the boot the host last reported, "" when
	// it has not reported one. It is new after every restart.
	BootID(ctx context.Context, id string) (string, error)
	Impact(ctx context.Context, id string) (Impact, error)
}

// Grants issues executor grants (grants.Issuer).
type Grants interface {
	IssueBound(subject string, perms []string, lifetime time.Duration, binding string) (protocol.ExecutorGrant, error)
}

// Steps runs agent steps (nodes.Runner).
type Steps interface {
	Execute(ctx context.Context, job *jobs.Job, step *jobs.Step, rep jobs.Reporter, a nodes.Action) (json.RawMessage, error)
	Reconcile(ctx context.Context, job *jobs.Job, step *jobs.Step) (jobs.StepReport, error)
}

// Service holds what the plan kind and the job handler share.
type Service struct {
	Hosts  Hosts
	Grants Grants
	Steps  Steps
	// Wait and Poll bound the wait for the host; zero means DefaultWait and
	// two seconds.
	Wait, Poll time.Duration
	// OffGrace is how long a host must stay disconnected before a power-off
	// counts; zero means DefaultOffGrace.
	OffGrace time.Duration
}

// Params are a plan's and a job's parameters. A caller gives NodeID and
// Mode; the other two are filled in when the plan becomes a job.
type Params struct {
	NodeID string `json:"nodeId"`
	Mode   string `json:"mode"`
	// BootIDBefore is the id of the boot the host was in when the job was
	// created.
	BootIDBefore string `json:"bootIdBefore,omitempty"`
	// Fingerprint is the node key the job was created for.
	Fingerprint string `json:"fingerprint,omitempty"`
}

func parse(raw json.RawMessage) (Params, error) {
	var p Params
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return p, fmt.Errorf("%w: params are nodeId and mode", plans.ErrInvalid)
	}
	if p.NodeID == "" || (p.Mode != ModeReboot && p.Mode != ModePoweroff) {
		return p, fmt.Errorf("%w: nodeId is required and mode is reboot or poweroff", plans.ErrInvalid)
	}
	return p, nil
}

func verb(mode string) string {
	if mode == ModePoweroff {
		return "power off"
	}
	return "restart"
}

// PlanKind is the change plan for restarting or powering off a host.
type PlanKind struct{ S *Service }

func (PlanKind) Name() string       { return Kind }
func (PlanKind) Action() iam.Action { return iam.ActionHostWrite }
func (PlanKind) JobKind() string    { return Kind }

// Draft names the host and everything on it that stops. It reads the same
// for as long as the same jobs and applications are on the host: job states
// are left out, so a job moving from queued to running does not undo an
// approval, while a job that appears or ends does.
func (k PlanKind) Draft(ctx context.Context, raw json.RawMessage) (*plans.Draft, error) {
	p, err := parse(raw)
	if err != nil {
		return nil, err
	}
	if p.BootIDBefore != "" || p.Fingerprint != "" {
		return nil, fmt.Errorf("%w: params are nodeId and mode", plans.ErrInvalid)
	}
	n, err := k.S.Hosts.Node(ctx, p.NodeID)
	if errors.Is(err, ErrNoNode) {
		return nil, fmt.Errorf("%w: no such node", plans.ErrNotFound)
	}
	if err != nil {
		return nil, err
	}
	t := plans.Target{Key: "node:" + n.ID, Kind: "node", ID: n.ID, Name: n.Name, Node: n.Fingerprint, NodeName: n.Name,
		Scope: iam.Scope{Kind: iam.ScopeNode, ID: n.ID}, Version: 1}
	d := &plans.Draft{Summary: fmt.Sprintf("%s host %s", verb(p.Mode), n.Name), Targets: []plans.Target{t}, RequireApproval: true,
		Changes: []plans.Change{{Target: t.Key, Path: "power", Op: "change", Before: "running", After: p.Mode}}}
	fail := func(id, detail string) {
		d.Checks = append(d.Checks, plans.Check{ID: id, Status: plans.CheckFailed, Title: id, Target: t.Key, Detail: detail})
	}
	if n.State != "active" {
		fail("node-active", "the node is "+n.State+": it takes no work")
	}
	if n.Connection != "online" {
		fail("node-online", "the node's agent is not connected, so the request cannot reach the host")
	}
	if p.Mode == ModeReboot {
		boot, err := k.S.Hosts.BootID(ctx, n.ID)
		if err != nil || boot == "" {
			fail("boot-id-known", "the host has not reported which boot it is in, so a restart could not be told from no restart afterwards; its agent may need an update")
		}
	}
	imp, err := k.S.Hosts.Impact(ctx, n.ID)
	if err != nil {
		fail("impact-readable", "what is running on the host could not be read; try again")
		return d, nil
	}
	for _, a := range imp.Applications {
		d.Affected = append(d.Affected, plans.Affected{Kind: "compose-project", ID: a.ID, Name: a.Name,
			Effect: "stops with the host; comes back only if its containers are set to restart", Relation: "direct"})
	}
	sort.Slice(d.Affected, func(i, j int) bool { return d.Affected[i].ID < d.Affected[j].ID })
	if len(imp.Jobs) > 0 {
		var ev []string
		for _, j := range imp.Jobs {
			ev = append(ev, j.ID+" "+j.Kind)
		}
		sort.Strings(ev)
		d.Checks = append(d.Checks, plans.Check{ID: "unfinished-jobs", Status: plans.CheckWarning, Title: "unfinished-jobs", Target: t.Key, Evidence: ev,
			Detail: fmt.Sprintf("%d job(s) are still at work on this host and are cut off; each one is reconciled when the host is back", len(imp.Jobs))})
	}
	switch imp.HostsPlatform {
	case "yes":
		d.Checks = append(d.Checks, plans.Check{ID: "hosts-platform", Status: plans.CheckHighRisk, Title: "hosts-platform", Target: t.Key,
			Detail: "the HazelminX server runs on this host: the platform stops answering until the host is back"})
	case "no":
	default:
		d.Checks = append(d.Checks, plans.Check{ID: "hosts-platform", Status: plans.CheckWarning, Title: "hosts-platform", Target: t.Key,
			Detail: "it is not known whether the HazelminX server runs on this host"})
	}
	return d, nil
}

// Job is the host.power job for an approved plan. It records the boot id and
// the node key the outcome is later compared with.
func (k PlanKind) Job(pl *plans.Plan) (jobs.SubmitRequest, error) {
	p, err := parse(pl.Params)
	if err != nil {
		return jobs.SubmitRequest{}, err
	}
	if len(pl.Targets) != 1 || pl.Targets[0].Node == "" {
		return jobs.SubmitRequest{}, fmt.Errorf("%w: the plan names no node", plans.ErrPrecheck)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	n, err := k.S.Hosts.Node(ctx, p.NodeID)
	if err != nil || n.Fingerprint != pl.Targets[0].Node {
		return jobs.SubmitRequest{}, fmt.Errorf("%w: the node is not the one the plan was made for", plans.ErrPrecheck)
	}
	boot, err := k.S.Hosts.BootID(ctx, p.NodeID)
	if err != nil || (boot == "" && p.Mode == ModeReboot) {
		return jobs.SubmitRequest{}, fmt.Errorf("%w: it is not known which boot the host is in", plans.ErrPrecheck)
	}
	p.BootIDBefore, p.Fingerprint = boot, n.Fingerprint
	b, err := json.Marshal(p)
	if err != nil {
		return jobs.SubmitRequest{}, err
	}
	return jobs.SubmitRequest{Kind: Kind, Params: b, Node: n.Fingerprint,
		Resources: []jobs.ResourceRef{{Kind: ResourceKind, ID: ResourceID, Node: n.Fingerprint}}}, nil
}

// Handler runs host.power jobs.
type Handler struct{ S *Service }

func (Handler) Kind() string { return Kind }

func (Handler) load(job *jobs.Job) (Params, *jobs.StepError) {
	p, err := parse(job.Params)
	if err != nil || p.Fingerprint == "" || job.Node == "" || p.Fingerprint != job.Node {
		return p, &jobs.StepError{Code: "INVALID_PARAMS", Summary: "nothing was changed: a host.power job is created from an approved plan", NothingChanged: true}
	}
	return p, nil
}

// Plan: one step that is never sent twice. Asking again after an unknown
// outcome would restart a host that has just come back.
func (h Handler) Plan(_ context.Context, job *jobs.Job) ([]jobs.StepSpec, error) {
	p, se := h.load(job)
	if se != nil {
		return nil, se
	}
	return []jobs.StepSpec{{Name: "ask the host to " + verb(p.Mode), Irreversible: true}}, nil
}

func (Handler) Recheck(context.Context, *jobs.Job, *jobs.Step) error { return nil }

func (h Handler) Execute(ctx context.Context, job *jobs.Job, step *jobs.Step, rep jobs.Reporter) error {
	p, se := h.load(job)
	if se != nil {
		return se
	}
	subject := job.Requester
	if subject == "" {
		subject = "system:hostpower"
	}
	g, err := h.S.Grants.IssueBound(subject, []string{PermPower}, GrantLifetime, Binding(p.Mode))
	if err != nil {
		return &jobs.StepError{Code: "GRANT_FAILED", Summary: "cannot issue the executor grant: " + err.Error(), NothingChanged: true}
	}
	rep.Log("asking the host to " + verb(p.Mode))
	_, err = h.S.Steps.Execute(ctx, job, step, rep, nodes.Action{Name: ActionName, Version: 1, Params: map[string]any{"grant": g, "mode": p.Mode}})
	var stepErr *jobs.StepError
	if errors.As(err, &stepErr) && stepErr.Code == CodeExecutorWentAway {
		// systemd stopped the executor before it could answer: the request
		// was taken. Whether the host went down is for Verify to read.
		rep.Log("the executor went away before answering, as it does when the host goes down; waiting for what the host reports next")
		return nil
	}
	if errors.Is(err, jobs.ErrDisconnected) && ctx.Err() == nil {
		// The agent's connection ended after the step was sent. That is how
		// this step ends when the host goes down, and a host that powers off
		// never reconnects to be reconciled, so the job goes on to Verify
		// here. Verify does not take the lost connection as proof.
		rep.Log("the connection to the host ended after the request was sent; waiting for what the host shows next")
		return nil
	}
	if err != nil {
		return err
	}
	rep.Log("the host accepted the request; waiting for what it reports next")
	return nil
}

func (Handler) Rollback(context.Context, *jobs.Job, *jobs.Step, jobs.Reporter) error { return nil }

// Reconcile: an agent record that says the step began and never finished is
// how this step normally ends, because the agent stops with the host. The
// step counts as done and Verify decides from the boot id whether the host
// went down.
func (h Handler) Reconcile(ctx context.Context, job *jobs.Job, step *jobs.Step) (jobs.StepReport, error) {
	r, err := h.S.Steps.Reconcile(ctx, job, step)
	if err != nil || r.Completed || !r.Started {
		return r, err
	}
	r.Completed = true
	r.Evidence = append(r.Evidence, "the agent stopped before recording the step's end; the outcome is read from what the host reports")
	return r, nil
}

// Verify waits for the host to show what happened.
func (h Handler) Verify(ctx context.Context, job *jobs.Job) (jobs.CompletionReport, error) {
	p, se := h.load(job)
	if se != nil {
		return jobs.CompletionReport{}, se
	}
	wait, poll := h.S.Wait, h.S.Poll
	if wait <= 0 {
		wait = DefaultWait
	}
	if poll <= 0 {
		poll = 2 * time.Second
	}
	asked := job.CreatedAt
	if len(job.Steps) > 0 && job.Steps[0].StartedAt != nil {
		asked = *job.Steps[0].StartedAt
	}
	deadline := time.Now().Add(wait)
	var rep jobs.CompletionReport
	for {
		var done bool
		if rep, done = h.look(ctx, p, asked); done || !time.Now().Before(deadline) {
			return rep, nil
		}
		select {
		case <-ctx.Done():
			// The server is stopping, most likely because it runs on the
			// host being restarted. That is not the check failing: the job
			// is left unknown, and the server that starts next verifies it
			// again once the node is back.
			return rep, jobs.ErrDisconnected
		case <-time.After(poll):
		}
	}
}

// look reads the host once. done is false while waiting longer could still
// change the answer.
func (h Handler) look(ctx context.Context, p Params, asked time.Time) (jobs.CompletionReport, bool) {
	n, err := h.S.Hosts.Node(ctx, p.NodeID)
	if err != nil {
		return jobs.CompletionReport{Checks: []jobs.Check{{Name: "same-node", Required: true, Detail: "the node could not be read"}}}, false
	}
	same := jobs.Check{Name: "same-node", Required: true, Passed: n.Fingerprint == p.Fingerprint && n.State == "active",
		Detail: "the node answering is the one that was asked"}
	if !same.Passed {
		same.Detail = "the node now has another key or is no longer active; what answers under its name is not the host that was asked"
		return jobs.CompletionReport{Checks: []jobs.Check{same}}, true
	}
	newSession := n.Connection == "online" && n.ConnectedAt != nil && n.ConnectedAt.After(asked)
	if p.Mode == ModePoweroff {
		c := jobs.Check{Name: "powered-off", Required: true}
		grace := h.S.OffGrace
		if grace <= 0 {
			grace = DefaultOffGrace
		}
		switch {
		case n.Connection != "online" && time.Since(asked) < grace:
			c.Detail = "the host's agent is gone; waiting to see that it stays gone"
		case n.Connection != "online":
			c.Passed, c.Detail = true, "the host's agent is gone and stayed gone; the host has to be switched on by hand"
		case newSession:
			c.Detail = "the host's agent connected again after the request: the host is not off"
			return jobs.CompletionReport{Checks: []jobs.Check{same, c}}, true
		default:
			c.Detail = "the host's agent is still connected: the host has not gone down"
		}
		return jobs.CompletionReport{Checks: []jobs.Check{same, c}}, c.Passed
	}
	c := jobs.Check{Name: "restarted", Required: true}
	boot, _ := h.S.Hosts.BootID(ctx, p.NodeID)
	switch {
	case !newSession:
		c.Detail = "the host has not come back: its agent has no session newer than the request"
	case boot == "" || p.BootIDBefore == "":
		c.Detail = "the host is back, but which boot it is in cannot be read, so a restart is not shown"
	case boot == p.BootIDBefore:
		c.Detail = fmt.Sprintf("the host is back in the boot it was in before (%s): it did not restart", p.BootIDBefore)
	default:
		c.Passed, c.Detail = true, fmt.Sprintf("the host is in a new boot (%s, before: %s) and the same node reconnected", boot, p.BootIDBefore)
	}
	return jobs.CompletionReport{Checks: []jobs.Check{same, c}}, c.Passed
}
