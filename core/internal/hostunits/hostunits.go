// Package hostunits reads a host's systemd services and timers and starts,
// stops and configures them (ticket 022.2, SYS-004). Reading is live: nothing
// is stored, so what is shown is what systemd said just now or a reason why
// it could not be asked. Every action goes through a change plan that names
// what stops with the unit.
package hostunits

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

const (
	// Kind is the change plan kind, the job kind and the agent action.
	Kind = "host.unit"
	// ResourceKind is what a job reserves; the agent's action declares the
	// same kind with the unit's name.
	ResourceKind = "systemd-unit"

	PermRead   = "host.services.read"
	PermManage = "host.services.manage"
	// ReadSubject is who the read grants are issued to.
	ReadSubject = "system:units"

	VerbStart   = "start"
	VerbStop    = "stop"
	VerbRestart = "restart"
	VerbReload  = "reload"
	VerbEnable  = "enable"
	VerbDisable = "disable"

	// readTimeout bounds one reading; systemctl answers within a second.
	readTimeout = 20 * time.Second
	// maxViews is how many readings for people run at once on one host.
	maxViews = 2
	// grantLifetime covers the executor's two-minute wait for systemd.
	grantLifetime = 5 * time.Minute
)

// Failure codes of a reading.
const (
	CodeNodeOffline      = "NODE_OFFLINE"
	CodeAgentUnsupported = "AGENT_UNSUPPORTED"
	CodeNoAnswer         = "NO_ANSWER"
	CodeInvalidReport    = "INVALID_REPORT"
	CodeBusy             = "BUSY"
)

// ErrNoNode is what Service.Node returns for an id that is not a node.
var ErrNoNode = errors.New("hostunits: no such node")

// Node is what this package needs to know about a node.
type Node struct{ ID, Name, Fingerprint, State string }

// Hub asks an agent (nodes.Hub).
type Hub interface {
	RequestUnits(ctx context.Context, fingerprint string, grant protocol.ExecutorGrant, unit string) (*protocol.UnitReport, error)
	RequestUnitConfig(ctx context.Context, fingerprint string, grant protocol.ExecutorGrant, unit string) (*protocol.UnitConfig, error)
}

// Grants issues executor grants (grants.Issuer).
type Grants interface {
	Issue(subject string, perms []string, lifetime time.Duration) (protocol.ExecutorGrant, error)
	IssueBound(subject string, perms []string, lifetime time.Duration, binding string) (protocol.ExecutorGrant, error)
}

// Steps runs agent steps (nodes.Runner).
type Steps interface {
	Execute(ctx context.Context, job *jobs.Job, step *jobs.Step, rep jobs.Reporter, a nodes.Action) (json.RawMessage, error)
	Reconcile(ctx context.Context, job *jobs.Job, step *jobs.Step) (jobs.StepReport, error)
}

// Service holds what the API, the plan kind and the job handler share.
type Service struct {
	Node   func(ctx context.Context, id string) (Node, error)
	Hub    Hub
	Grants Grants
	Steps  Steps
	// Vault keeps the settings people wrote (host.unit-config).
	Vault Vault

	views sync.Map // fingerprint → chan struct{}, the slots of View
}

// Failure is why a host could not be read.
type Failure struct {
	Code    string    `json:"code"`
	Message string    `json:"message"`
	At      time.Time `json:"at"`
}

func (f *Failure) Error() string { return f.Code + ": " + f.Message }

var unitName = regexp.MustCompile(`^[A-Za-z0-9:_.\\@][A-Za-z0-9:_.\\@-]{0,254}$`)

// ValidName: shaped like a unit name. The executor checks again.
func ValidName(s string) bool { return unitName.MatchString(s) && strings.Contains(s, ".") }

func failure(code, msg string) error {
	return &Failure{Code: code, Message: msg, At: time.Now().UTC().Truncate(time.Second)}
}

// readFailure turns the hub's error into the *Failure people see. ctx is the
// caller's: when it ended there is nobody to tell.
func readFailure(ctx context.Context, err error) error {
	var unavailable *nodes.UnitsUnavailableError
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case errors.Is(err, nodes.ErrNodeOffline), errors.Is(err, nodes.ErrSessionClosed):
		return failure(CodeNodeOffline, "the node's agent is not connected")
	case errors.Is(err, nodes.ErrUnitsUnsupported):
		return failure(CodeAgentUnsupported, "the node's agent is too old for this; update it")
	case errors.As(err, &unavailable):
		return failure(unavailable.Code, unavailable.Message)
	default:
		return failure(CodeNoAnswer, "the node did not answer in time")
	}
}

// Read asks the node for its services and timers, or for unit alone when it
// is not empty. A node that could not be read is a *Failure.
func (s *Service) Read(ctx context.Context, fingerprint, unit string) (*protocol.UnitReport, error) {
	g, err := s.Grants.Issue(ReadSubject, []string{PermRead}, time.Minute)
	if err != nil {
		return nil, err
	}
	rctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	r, err := s.Hub.RequestUnits(rctx, fingerprint, g, unit)
	if err != nil {
		return nil, readFailure(ctx, err)
	}
	// The report comes from the node: it must answer what was asked.
	if (unit == "") != (r.Dependencies == nil) || (unit != "" && len(r.Units) != 1) {
		return nil, failure(CodeInvalidReport, "the node answered something else than what was asked")
	}
	for _, u := range r.Units {
		if !ValidName(u.Name) {
			return nil, failure(CodeInvalidReport, "the node reported a unit without a valid name")
		}
	}
	return r, nil
}

// View is Read for people looking at a page: at most maxViews at a time per
// host. The executor runs eight actions at once for everybody, so without a
// limit an account that may only read could keep deployments waiting. One
// that waits longer than readTimeout is a *Failure like any other.
func (s *Service) View(ctx context.Context, fingerprint, unit string) (*protocol.UnitReport, error) {
	release, err := s.slot(ctx, fingerprint)
	if err != nil {
		return nil, err
	}
	defer release()
	return s.Read(ctx, fingerprint, unit)
}

func (s *Service) slot(ctx context.Context, fingerprint string) (release func(), err error) {
	v, _ := s.views.LoadOrStore(fingerprint, make(chan struct{}, maxViews))
	slots := v.(chan struct{})
	wait := time.NewTimer(readTimeout)
	defer wait.Stop()
	select {
	case slots <- struct{}{}:
		return func() { <-slots }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-wait.C:
		return nil, failure(CodeBusy, "too many people are reading this host's services; try again")
	}
}

// Binding is the value a grant for one verb on one unit is bound to; the
// executor computes the same from the action it is asked to run.
func Binding(unit, verb string) string {
	sum := sha256.Sum256([]byte("unit_control:" + verb + ":" + unit))
	return hex.EncodeToString(sum[:])
}

// Params are a plan's and a job's parameters. Fingerprint is filled in when
// the plan becomes a job.
type Params struct {
	NodeID      string `json:"nodeId"`
	Unit        string `json:"unit"`
	Verb        string `json:"verb"`
	Fingerprint string `json:"fingerprint,omitempty"`
}

func parse(raw json.RawMessage) (Params, error) {
	var p Params
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return p, fmt.Errorf("%w: params are nodeId, unit and verb", plans.ErrInvalid)
	}
	switch p.Verb {
	case VerbStart, VerbStop, VerbRestart, VerbReload, VerbEnable, VerbDisable:
	default:
		return p, fmt.Errorf("%w: verb is start, stop, restart, reload, enable or disable", plans.ErrInvalid)
	}
	if p.NodeID == "" || !ValidName(p.Unit) {
		return p, fmt.Errorf("%w: nodeId and unit are required, and unit is a systemd unit name", plans.ErrInvalid)
	}
	return p, nil
}

// PlanKind is the change plan for one verb on one unit.
type PlanKind struct{ S *Service }

func (PlanKind) Name() string       { return Kind }
func (PlanKind) Action() iam.Action { return iam.ActionHostWrite }
func (PlanKind) JobKind() string    { return Kind }

func (k PlanKind) target(ctx context.Context, raw json.RawMessage) (Params, Node, plans.Target, error) {
	p, err := parse(raw)
	if err == nil && p.Fingerprint != "" {
		err = fmt.Errorf("%w: params are nodeId, unit and verb", plans.ErrInvalid)
	}
	if err != nil {
		return p, Node{}, plans.Target{}, err
	}
	n, t, err := k.S.target(ctx, p.NodeID, p.Unit)
	return p, n, t, err
}

// target names a unit from what Core already knows.
func (s *Service) target(ctx context.Context, nodeID, unit string) (Node, plans.Target, error) {
	n, err := s.Node(ctx, nodeID)
	if errors.Is(err, ErrNoNode) {
		return n, plans.Target{}, fmt.Errorf("%w: no such node", plans.ErrNotFound)
	}
	if err != nil {
		return n, plans.Target{}, err
	}
	id := nodeID + "/" + unit
	return n, plans.Target{Key: ResourceKind + ":" + id, Kind: ResourceKind, ID: id, Name: unit, Node: n.Fingerprint, NodeName: n.Name,
		Scope: iam.Scope{Kind: iam.ScopeNode, ID: n.ID}, Version: 1}, nil
}

// Locate names the target without asking the host (plans.Locator).
func (k PlanKind) Locate(ctx context.Context, raw json.RawMessage) ([]plans.Target, error) {
	_, _, t, err := k.target(ctx, raw)
	return []plans.Target{t}, err
}

// Draft reads the unit from the host. What the unit cannot do is a failed
// check here; the executor decides again when the job runs.
func (k PlanKind) Draft(ctx context.Context, raw json.RawMessage) (*plans.Draft, error) {
	p, n, t, err := k.target(ctx, raw)
	if err != nil {
		return nil, err
	}
	interrupts := p.Verb == VerbStop || p.Verb == VerbRestart
	d := &plans.Draft{Summary: fmt.Sprintf("%s %s on %s", p.Verb, p.Unit, n.Name), Targets: []plans.Target{t},
		RequireApproval: interrupts || p.Verb == VerbDisable}
	check := func(id string, st plans.CheckStatus, detail string, ev ...string) {
		d.Checks = append(d.Checks, plans.Check{ID: id, Status: st, Title: id, Target: t.Key, Detail: detail, Evidence: ev})
	}
	change := plans.Change{Target: t.Key, Path: "activeState", Op: "change", After: p.Verb}
	if p.Verb == VerbEnable || p.Verb == VerbDisable {
		change.Path = "startAtBoot"
	}
	if n.State != "active" {
		check("node-active", plans.CheckFailed, "the node is "+n.State+": it takes no work")
		d.Changes = []plans.Change{change}
		return d, nil
	}
	r, err := k.S.Read(ctx, n.Fingerprint, p.Unit)
	var f *Failure
	if errors.As(err, &f) {
		check("unit-readable", plans.CheckFailed, f.Message, f.Code)
		d.Changes = []plans.Change{change}
		return d, nil
	}
	if err != nil {
		return nil, err
	}
	u, dep := r.Units[0], r.Dependencies
	change.Before = u.ActiveState
	if change.Path == "startAtBoot" {
		change.Before = u.UnitFileState
	}
	d.Changes = []plans.Change{change}
	masked := u.LoadState == "masked" || strings.HasPrefix(u.UnitFileState, "masked")
	switch {
	case u.Name != p.Unit:
		// One name per unit, so that two plans for it exclude each other.
		check("own-name", plans.CheckFailed, p.Unit+" is another name for "+u.Name+"; make the plan for that one", u.Name)
	case interrupts && dep.CarriesPlatform:
		check("carries-platform", plans.CheckFailed, "HazelminX reaches this host through this unit or one that needs it; it is not stopped from here")
	case p.Verb == VerbReload && !u.CanReload:
		check("supported", plans.CheckFailed, "the unit does not support reload; restart it instead")
	case p.Verb == VerbReload && u.ActiveState != "active":
		check("supported", plans.CheckFailed, "the unit is not running, so there is nothing to reload")
	case (p.Verb == VerbStart || p.Verb == VerbRestart || p.Verb == VerbEnable) && masked:
		check("supported", plans.CheckFailed, "the unit is masked: it cannot be started")
	case (p.Verb == VerbStart || p.Verb == VerbRestart) && !u.CanStart, p.Verb == VerbStop && !u.CanStop:
		check("supported", plans.CheckFailed, "systemd does not let this unit be started or stopped by hand")
	case (p.Verb == VerbEnable || p.Verb == VerbDisable) && !strings.HasPrefix(u.UnitFileState, "enabled") && u.UnitFileState != "disabled":
		check("supported", plans.CheckFailed, "the unit has no start-at-boot setting to change", u.UnitFileState)
	}
	if interrupts {
		effect := "stops with it"
		if p.Verb == VerbRestart {
			effect = "restarts with it"
		}
		for _, name := range dep.AlsoStops {
			d.Affected = append(d.Affected, plans.Affected{Kind: ResourceKind, ID: n.ID + "/" + name, Name: name, Effect: effect, Relation: "direct"})
		}
	}
	if p.Verb == VerbStop && len(u.TriggeredBy) > 0 {
		check("started-again", plans.CheckWarning, "the unit can be started again by what triggers it; stop that too to keep it stopped", u.TriggeredBy...)
	}
	return d, nil
}

// Job is the host.unit job for an approved plan.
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
		Resources: []jobs.ResourceRef{{Kind: ResourceKind, ID: p.Unit, Node: p.Fingerprint}}}, nil
}

// Handler runs host.unit jobs.
type Handler struct{ S *Service }

func (Handler) Kind() string { return Kind }

func (Handler) load(job *jobs.Job) (Params, *jobs.StepError) {
	p, err := parse(job.Params)
	if err != nil || p.Fingerprint == "" || p.Fingerprint != job.Node {
		return p, &jobs.StepError{Code: "INVALID_PARAMS", Summary: "nothing was changed: a host.unit job is created from a change plan", NothingChanged: true}
	}
	return p, nil
}

// Plan: one step. A restart whose outcome is unknown is not sent again, since
// that would interrupt the service twice; the other verbs name a state, and
// asking for it again changes nothing more.
func (h Handler) Plan(_ context.Context, job *jobs.Job) ([]jobs.StepSpec, error) {
	p, se := h.load(job)
	if se != nil {
		return nil, se
	}
	return []jobs.StepSpec{{Name: p.Verb + " " + p.Unit, Irreversible: p.Verb == VerbRestart}}, nil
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
	g, err := h.S.Grants.IssueBound(subject, []string{PermManage}, grantLifetime, Binding(p.Unit, p.Verb))
	if err != nil {
		return &jobs.StepError{Code: "GRANT_FAILED", Summary: "cannot issue the executor grant: " + err.Error(), NothingChanged: true}
	}
	raw, err := h.S.Steps.Execute(ctx, job, step, rep, nodes.Action{Name: Kind, Version: 1, Params: map[string]any{"grant": g, "unit": p.Unit, "verb": p.Verb}})
	if err != nil {
		return err
	}
	var out struct{ ActiveState, SubState, UnitFileState string }
	if json.Unmarshal(raw, &out) == nil && out.ActiveState != "" {
		rep.Log(fmt.Sprintf("systemd reports %s: %s (%s), unit file %s", p.Unit, out.ActiveState, out.SubState, out.UnitFileState))
	}
	return nil
}

func (Handler) Rollback(context.Context, *jobs.Job, *jobs.Step, jobs.Reporter) error { return nil }

func (h Handler) Reconcile(ctx context.Context, job *jobs.Job, step *jobs.Step) (jobs.StepReport, error) {
	return h.S.Steps.Reconcile(ctx, job, step)
}

// Verify reads the unit again: the job succeeds on what systemd says, not on
// the step having ended.
func (h Handler) Verify(ctx context.Context, job *jobs.Job) (jobs.CompletionReport, error) {
	p, se := h.load(job)
	if se != nil {
		return jobs.CompletionReport{}, se
	}
	c := jobs.Check{Name: "unit-state", Required: true}
	r, err := h.S.Read(ctx, p.Fingerprint, p.Unit)
	var f *Failure
	switch {
	case ctx.Err() != nil, errors.As(err, &f) && f.Code == CodeNodeOffline:
		// Not a failed check: it is read again once the node is back.
		return jobs.CompletionReport{}, jobs.ErrDisconnected
	case err != nil:
		c.Detail = "the unit could not be read after the action: " + err.Error()
	default:
		u := r.Units[0]
		c.Detail = fmt.Sprintf("systemd reports %s (%s), unit file %s", u.ActiveState, u.SubState, u.UnitFileState)
		switch p.Verb {
		case VerbStop:
			c.Passed = u.ActiveState != "active" && u.ActiveState != "reloading"
		case VerbEnable:
			c.Passed = strings.HasPrefix(u.UnitFileState, "enabled")
		case VerbDisable:
			c.Passed = !strings.HasPrefix(u.UnitFileState, "enabled")
		default:
			// A oneshot service is inactive again when it is done.
			c.Passed = u.ActiveState != "failed"
		}
	}
	return jobs.CompletionReport{Checks: []jobs.Check{c}}, nil
}
