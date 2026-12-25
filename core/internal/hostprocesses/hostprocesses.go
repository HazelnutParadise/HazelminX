// Package hostprocesses reads a host's processes and ends or reprioritises
// one of them (ticket 023.1, SYS-006). Reading is live: nothing is stored.
// Every action goes through a change plan and names the process by PID, start
// time and boot, so a PID that was reused meanwhile is never acted on.
package hostprocesses

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

const (
	// Kind is the change plan kind, the job kind and the agent action.
	Kind = "host.process"
	// ResourceKind is what a job reserves, by PID; the agent's action
	// declares the same.
	ResourceKind = "process"

	PermRead   = "host.processes.read"
	PermManage = "host.processes.manage"
	// ReadSubject is who the read grants are issued to.
	ReadSubject = "system:processes"

	// VerbTerminate asks the process to end; VerbKill ends it at once.
	VerbTerminate = "terminate"
	VerbKill      = "kill"
	VerbPriority  = "priority"

	// readTimeout bounds one reading, which measures for half a second.
	readTimeout = 20 * time.Second
	// maxViews is how many readings for people run at once on one host.
	maxViews      = 2
	grantLifetime = 5 * time.Minute
)

// Hub asks an agent (nodes.Hub).
type Hub interface {
	RequestProcesses(ctx context.Context, fingerprint string, grant protocol.ExecutorGrant, pid *uint32) (*protocol.ProcessReport, error)
}

// Service holds what the API, the plan kind and the job handler share.
type Service struct {
	Node   func(ctx context.Context, id string) (hostunits.Node, error)
	Hub    Hub
	Grants hostunits.Grants
	Steps  hostunits.Steps

	once  sync.Once
	views *hostunits.Slots
}

func readFailure(ctx context.Context, err error) error {
	var unavailable *nodes.ProcessesUnavailableError
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case errors.Is(err, nodes.ErrNodeOffline), errors.Is(err, nodes.ErrSessionClosed):
		return hostunits.NewFailure(hostunits.CodeNodeOffline, "the node's agent is not connected")
	case errors.Is(err, nodes.ErrProcessesUnsupported):
		return hostunits.NewFailure(hostunits.CodeAgentUnsupported, "the node's agent is too old for this; update it")
	case errors.As(err, &unavailable):
		return hostunits.NewFailure(unavailable.Code, unavailable.Message)
	default:
		return hostunits.NewFailure(hostunits.CodeNoAnswer, "the node did not answer in time")
	}
}

// Read asks the node for its processes, or for the one that has pid now when
// it is not nil; that list is empty when there is none. A node that could not
// be read is a *hostunits.Failure.
func (s *Service) Read(ctx context.Context, fingerprint string, pid *uint32) (*protocol.ProcessReport, error) {
	g, err := s.Grants.Issue(ReadSubject, []string{PermRead}, time.Minute)
	if err != nil {
		return nil, err
	}
	rctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	r, err := s.Hub.RequestProcesses(rctx, fingerprint, g, pid)
	if err != nil {
		return nil, readFailure(ctx, err)
	}
	// The report comes from the node: it must answer what was asked.
	if pid != nil && (len(r.Processes) > 1 || r.Skipped != 0) {
		return nil, hostunits.NewFailure(hostunits.CodeInvalidReport, "the node answered something else than what was asked")
	}
	for _, p := range r.Processes {
		if !validRef(p.Process) || (pid != nil && p.Process.PID != *pid) {
			return nil, hostunits.NewFailure(hostunits.CodeInvalidReport, "the node reported a process it did not identify, or another one than asked")
		}
	}
	return r, nil
}

// View is Read of the whole list for people looking at a page, at most
// maxViews at a time per host (see hostunits.Service.View).
func (s *Service) View(ctx context.Context, fingerprint string) (*protocol.ProcessReport, error) {
	s.once.Do(func() { s.views = &hostunits.Slots{Max: maxViews, Wait: readTimeout} })
	release, err := s.views.Take(ctx, fingerprint)
	if err != nil {
		return nil, err
	}
	defer release()
	return s.Read(ctx, fingerprint, nil)
}

var bootID = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

func validRef(r protocol.ProcessRef) bool { return r.PID > 0 && bootID.MatchString(r.BootID) }

// Params are a plan's and a job's parameters. Fingerprint is filled in when
// the plan becomes a job.
type Params struct {
	NodeID string `json:"nodeId"`
	protocol.ProcessRef
	Verb string `json:"verb"`
	// Nice is the new priority, -20 (first) to 19 (last); only with the verb
	// priority.
	Nice        *int   `json:"nice,omitempty"`
	Fingerprint string `json:"fingerprint,omitempty"`
}

func parse(raw json.RawMessage) (Params, error) {
	var p Params
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return p, fmt.Errorf("%w: params are nodeId, pid, startTicks, bootId, verb and, for priority, nice", plans.ErrInvalid)
	}
	switch p.Verb {
	case VerbTerminate, VerbKill:
		if p.Nice != nil {
			return p, fmt.Errorf("%w: nice goes with the verb priority", plans.ErrInvalid)
		}
	case VerbPriority:
		if p.Nice == nil || *p.Nice < -20 || *p.Nice > 19 {
			return p, fmt.Errorf("%w: nice is -20 to 19", plans.ErrInvalid)
		}
	default:
		return p, fmt.Errorf("%w: verb is terminate, kill or priority", plans.ErrInvalid)
	}
	if p.NodeID == "" || !validRef(p.ProcessRef) {
		return p, fmt.Errorf("%w: nodeId, pid, startTicks and bootId are required, as the process list gives them", plans.ErrInvalid)
	}
	return p, nil
}

// act is the executor's spelling of what is done.
func (p Params) act() (params map[string]any, binding string) {
	if p.Verb == VerbPriority {
		return map[string]any{"verb": p.Verb, "nice": *p.Nice}, fmt.Sprintf("priority=%d", *p.Nice)
	}
	return map[string]any{"verb": p.Verb}, p.Verb
}

func (p Params) pid() string { return strconv.FormatUint(uint64(p.PID), 10) }

// Binding is the value a grant is bound to: this act on this process. The
// executor computes the same from the action it is asked to run.
func (p Params) Binding() string {
	_, act := p.act()
	sum := sha256.Sum256(fmt.Appendf(nil, "process_control:%s:%d:%d:%s", act, p.PID, p.StartTicks, p.BootID))
	return hex.EncodeToString(sum[:])
}

// PlanKind is the change plan for one act on one process.
type PlanKind struct{ S *Service }

func (PlanKind) Name() string       { return Kind }
func (PlanKind) Action() iam.Action { return iam.ActionHostWrite }
func (PlanKind) JobKind() string    { return Kind }

func (k PlanKind) target(ctx context.Context, raw json.RawMessage) (Params, hostunits.Node, plans.Target, error) {
	p, err := parse(raw)
	if err == nil && p.Fingerprint != "" {
		err = fmt.Errorf("%w: fingerprint is not a parameter", plans.ErrInvalid)
	}
	if err != nil {
		return p, hostunits.Node{}, plans.Target{}, err
	}
	n, err := k.S.Node(ctx, p.NodeID)
	if errors.Is(err, hostunits.ErrNoNode) {
		return p, n, plans.Target{}, fmt.Errorf("%w: no such node", plans.ErrNotFound)
	}
	if err != nil {
		return p, n, plans.Target{}, err
	}
	id := n.ID + "/" + p.pid()
	return p, n, plans.Target{Key: ResourceKind + ":" + id, Kind: ResourceKind, ID: id, Name: "PID " + p.pid(), Node: n.Fingerprint, NodeName: n.Name,
		Scope: iam.Scope{Kind: iam.ScopeNode, ID: n.ID}, Version: 1}, nil
}

// Locate names the target without asking the host (plans.Locator).
func (k PlanKind) Locate(ctx context.Context, raw json.RawMessage) ([]plans.Target, error) {
	_, _, t, err := k.target(ctx, raw)
	return []plans.Target{t}, err
}

// Draft reads the process from the host. What cannot be done is a failed
// check here; the executor decides again when the job runs.
func (k PlanKind) Draft(ctx context.Context, raw json.RawMessage) (*plans.Draft, error) {
	p, n, t, err := k.target(ctx, raw)
	if err != nil {
		return nil, err
	}
	d := &plans.Draft{Summary: fmt.Sprintf("%s PID %d on %s", p.Verb, p.PID, n.Name), Targets: []plans.Target{t}, RequireApproval: p.Verb != VerbPriority}
	check := func(id string, st plans.CheckStatus, detail string, ev ...string) {
		d.Checks = append(d.Checks, plans.Check{ID: id, Status: st, Title: id, Target: t.Key, Detail: detail, Evidence: ev})
	}
	change := plans.Change{Target: t.Key, Path: "process", Op: "change", After: p.Verb}
	if p.Verb == VerbPriority {
		change.Path, change.After = "nice", *p.Nice
	}
	defer func() { d.Changes = []plans.Change{change} }()
	if n.State != "active" {
		check("node-active", plans.CheckFailed, "the node is "+n.State+": it takes no work")
		return d, nil
	}
	r, err := k.S.Read(ctx, n.Fingerprint, &p.PID)
	var f *hostunits.Failure
	if errors.As(err, &f) {
		check("process-readable", plans.CheckFailed, f.Message, f.Code)
		return d, nil
	}
	if err != nil {
		return nil, err
	}
	switch {
	case r.KernelThreads > 0:
		check("process-protected", plans.CheckFailed, "this is a kernel thread; it is not touched from here", "kernel")
		return d, nil
	case len(r.Processes) == 0 || ended(r.Processes[0]):
		check("process-there", plans.CheckFailed, "the process has ended")
		return d, nil
	case r.Processes[0].Process != p.ProcessRef:
		check("process-there", plans.CheckFailed, "the process has ended, and its PID belongs to another one now")
		return d, nil
	}
	proc := r.Processes[0]
	d.Summary = fmt.Sprintf("%s %s (PID %d) on %s", p.Verb, proc.Name, p.PID, n.Name)
	change.Before = proc.Name
	if p.Verb == VerbPriority {
		change.Before = proc.Nice
	}
	if proc.Protection != nil {
		check("process-protected", plans.CheckFailed, "the host or HazelminX depends on this process; it is not touched from here", *proc.Protection)
		return d, nil
	}
	if p.Verb == VerbPriority {
		return d, nil
	}
	if proc.Unit != nil {
		d.Affected = append(d.Affected, plans.Affected{Kind: hostunits.ResourceKind, ID: n.ID + "/" + *proc.Unit, Name: *proc.Unit, Effect: "loses this process", Relation: "direct"})
		check("service-restarts-it", plans.CheckWarning, "the process belongs to a service, which may start it again; stop the service to keep it stopped", *proc.Unit)
	}
	if proc.ContainerID != nil {
		check("in-container", plans.CheckWarning, "the process runs in a container, which may stop with it or be started again", (*proc.ContainerID)[:min(12, len(*proc.ContainerID))])
	}
	return d, nil
}

// ended: a process that ended and only waits for its parent to notice.
func ended(p protocol.Process) bool { return p.State == "Z" || p.State == "X" }

// Job is the host.process job for an approved plan.
func (k PlanKind) Job(pl *plans.Plan) (jobs.SubmitRequest, error) {
	p, err := parse(pl.Params)
	if err != nil {
		return jobs.SubmitRequest{}, err
	}
	if len(pl.Targets) != 1 || pl.Targets[0].Node == "" {
		return jobs.SubmitRequest{}, fmt.Errorf("%w: the plan names no node", plans.ErrPrecheck)
	}
	p.Fingerprint = pl.Targets[0].Node
	b, err := json.Marshal(p)
	if err != nil {
		return jobs.SubmitRequest{}, err
	}
	return jobs.SubmitRequest{Kind: Kind, Params: b, Node: p.Fingerprint,
		Resources: []jobs.ResourceRef{{Kind: ResourceKind, ID: p.pid(), Node: p.Fingerprint}}}, nil
}

// Handler runs host.process jobs.
type Handler struct{ S *Service }

func (Handler) Kind() string { return Kind }

func (Handler) load(job *jobs.Job) (Params, *jobs.StepError) {
	p, err := parse(job.Params)
	if err != nil || p.Fingerprint == "" || p.Fingerprint != job.Node {
		return p, &jobs.StepError{Code: "INVALID_PARAMS", Summary: "nothing was changed: a host.process job is created from a change plan", NothingChanged: true}
	}
	return p, nil
}

// Plan: one step. A request to end whose outcome is unknown is not sent
// again: some programs take a second one as "stop at once". The other verbs
// name a state.
func (h Handler) Plan(_ context.Context, job *jobs.Job) ([]jobs.StepSpec, error) {
	p, se := h.load(job)
	if se != nil {
		return nil, se
	}
	return []jobs.StepSpec{{Name: p.Verb + " PID " + p.pid(), Irreversible: p.Verb == VerbTerminate}}, nil
}

func (Handler) Recheck(context.Context, *jobs.Job, *jobs.Step) error { return nil }

func (h Handler) Execute(ctx context.Context, job *jobs.Job, step *jobs.Step, rep jobs.Reporter) error {
	p, se := h.load(job)
	if se != nil {
		return se
	}
	subject := job.Requester
	if subject == "" {
		subject = ReadSubject
	}
	g, err := h.S.Grants.IssueBound(subject, []string{PermManage}, grantLifetime, p.Binding())
	if err != nil {
		return &jobs.StepError{Code: "GRANT_FAILED", Summary: "cannot issue the executor grant: " + err.Error(), NothingChanged: true}
	}
	act, _ := p.act()
	_, err = h.S.Steps.Execute(ctx, job, step, rep, nodes.Action{Name: Kind, Version: 1, Params: map[string]any{"grant": g, "process": p.ProcessRef, "act": act}})
	return err
}

func (Handler) Rollback(context.Context, *jobs.Job, *jobs.Step, jobs.Reporter) error { return nil }

func (h Handler) Reconcile(ctx context.Context, job *jobs.Job, step *jobs.Step) (jobs.StepReport, error) {
	return h.S.Steps.Reconcile(ctx, job, step)
}

// Verify reads the process again: the job succeeds on what the host says, not
// on the step having ended.
func (h Handler) Verify(ctx context.Context, job *jobs.Job) (jobs.CompletionReport, error) {
	p, se := h.load(job)
	if se != nil {
		return jobs.CompletionReport{}, se
	}
	c := jobs.Check{Name: "process-state", Required: true}
	r, err := h.S.Read(ctx, p.Fingerprint, &p.PID)
	var f *hostunits.Failure
	switch {
	case ctx.Err() != nil, errors.As(err, &f) && f.Code == hostunits.CodeNodeOffline:
		// Not a failed check: it is read again once the node is back.
		return jobs.CompletionReport{}, jobs.ErrDisconnected
	case err != nil:
		c.Detail = "the process could not be read after the action: " + err.Error()
	default:
		there := len(r.Processes) == 1 && r.Processes[0].Process == p.ProcessRef && !ended(r.Processes[0])
		switch {
		case p.Verb == VerbPriority && there:
			c.Passed = int(r.Processes[0].Nice) == *p.Nice
			c.Detail = fmt.Sprintf("the host reports priority %d", r.Processes[0].Nice)
		case p.Verb == VerbPriority:
			c.Detail = "the process has ended"
		case there && p.Verb == VerbTerminate:
			c.Detail = "the process was asked to end and is still running; ending it at once takes a new plan"
		case there:
			c.Detail = "the process is still there"
		default:
			c.Passed, c.Detail = true, "the process has ended"
		}
	}
	return jobs.CompletionReport{Checks: []jobs.Check{c}}, nil
}
