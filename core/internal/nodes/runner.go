package nodes

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// Step error codes the runner reports.
const (
	CodeNodeOffline           = "NODE_OFFLINE"
	CodeCapabilityUnsupported = "CAPABILITY_UNSUPPORTED"
	CodeStepRejected          = "STEP_REJECTED"
	// CodeResourceUnnamed: a resource the job reserves cannot be named to the
	// agent (no path, device, mount or id), so the step is not sent.
	CodeResourceUnnamed = "RESOURCE_UNNAMED"
)

// JobsProtocolVersion is the jobs capability version the runner needs:
// version 2 carries the job's resources in step_execute (SEC-004).
const JobsProtocolVersion = 2

// StepRunner executes job steps on agents. Job handlers for host-changing
// kinds call it from Execute and Reconcile.
type StepRunner struct {
	hub *Hub
	// StepTTL is how long a step_execute stays valid; the agent refuses it
	// after expiresAt. Default 5 minutes.
	StepTTL time.Duration
	// ReconcileTimeout bounds a step_reconcile round trip. Default 30 s.
	ReconcileTimeout time.Duration
	// Gate, when set, may refuse a step before anything is sent: the node
	// registry refuses revoked nodes and new jobs on nodes in maintenance.
	Gate func(ctx context.Context, job *jobs.Job) *jobs.StepError
	// OnStale, when set, is told that node refused a step stamped with
	// generation because it has journaled a newer one. It answers whether
	// that is this Core's current generation, in which case a newer Core is
	// in control; otherwise the job was stamped before a takeover.
	OnStale func(ctx context.Context, node string, generation int64) bool
	// OnAccepted, when set, is told that node accepted (and so journaled) a
	// step stamped with generation.
	OnAccepted func(ctx context.Context, node string, generation int64)
}

// Step errors for a step a node refused as stale (ENG-010).
const (
	// CodeControlSuperseded: the node has accepted work from a newer Core.
	CodeControlSuperseded = "CONTROL_SUPERSEDED"
	// CodeJobPredatesTakeover: the job was submitted before this Core took
	// over; its generation is no longer accepted.
	CodeJobPredatesTakeover = "JOB_PREDATES_TAKEOVER"
)

// NewStepRunner returns a runner on hub.
func NewStepRunner(hub *Hub) *StepRunner {
	return &StepRunner{hub: hub, StepTTL: 5 * time.Minute, ReconcileTimeout: 30 * time.Second}
}

// Action names what a step asks the agent to do.
type Action struct {
	Name    string
	Version int
	Params  map[string]any
}

// Execute sends one step to job.Node and waits for its outcome.
//
//   - node not connected: *jobs.StepError NODE_OFFLINE (retryable; nothing
//     was sent, nothing happened);
//   - agent lacks the jobs capability or the action at that version:
//     CAPABILITY_UNSUPPORTED, nothing sent (NOD-011);
//   - agent refuses the step: the agent's code (UNSUPPORTED_ACTION,
//     INVALID_PARAMS, WRONG_NODE, EXPIRED, STALE_CONTROL_GENERATION), except
//     OUTCOME_UNKNOWN, which is jobs.ErrDisconnected so the job waits for
//     reconciliation;
//   - session ends or ctx ends before the outcome: jobs.ErrDisconnected;
//   - failed event: *jobs.StepError with the agent's code and evidence;
//   - completed event: the step's result, evidence attached to rep.
func (r *StepRunner) Execute(ctx context.Context, job *jobs.Job, step *jobs.Step, rep jobs.Reporter, a Action) (json.RawMessage, error) {
	if r.Gate != nil {
		if se := r.Gate(ctx, job); se != nil {
			return nil, se
		}
	}
	s, ok := r.hub.Session(job.Node)
	if !ok {
		return nil, &jobs.StepError{Code: CodeNodeOffline, Summary: fmt.Sprintf("node %s is not connected; nothing was sent", short(job.Node)), Retryable: true, NothingChanged: true,
			SuggestedActions: []string{"check-node-connection", "retry"}}
	}
	if !s.Supports(protocol.CapJobs, JobsProtocolVersion) || !s.Supports(a.Name, a.Version) {
		return nil, &jobs.StepError{Code: CodeCapabilityUnsupported, NothingChanged: true,
			Summary:          fmt.Sprintf("agent %s does not support %s v%d (it declares %s); nothing was sent", s.agentVersion, a.Name, a.Version, capList(s.caps)),
			SuggestedActions: []string{"upgrade-agent"}}
	}
	params := map[string]json.RawMessage{}
	for k, v := range a.Params {
		b, err := json.Marshal(v)
		if err != nil {
			return nil, &jobs.StepError{Code: "INVALID_PARAMS", Summary: fmt.Sprintf("param %q: %v", k, err), NothingChanged: true}
		}
		params[k] = b
	}
	resources, err := stepResources(job)
	if err != nil {
		return nil, err
	}
	reqID, err := requestID("stp", job.ID, step.Index)
	if err != nil {
		return nil, err
	}
	p := &pending{jobID: job.ID, step: step.Index, result: make(chan any, 1),
		event: func(*protocol.Event) { rep.Heartbeat() },
		progress: func(m *protocol.StepProgress) {
			for _, l := range m.Log {
				rep.Log(l)
			}
			if m.LogsDropped > 0 {
				rep.Log(fmt.Sprintf("[agent dropped %d log lines under back-pressure]", m.LogsDropped))
			}
			if m.Progress != nil {
				rep.Progress(*m.Progress)
			}
			rep.Heartbeat()
		}}
	msg := protocol.StepExecute{Type: protocol.TypeStepExecute, RequestID: reqID, JobID: job.ID, Step: step.Index, StepName: step.Name,
		Action: a.Name, ActionVersion: a.Version, Params: params, TargetNode: job.Node, Resources: resources, ControlGeneration: job.ControlGeneration,
		ExpiresAt: r.hub.opts.Now().UTC().Add(r.StepTTL).Truncate(time.Second), Retryable: step.Retryable, Irreversible: step.Irreversible}
	if err := s.request(reqID, p, msg); err != nil {
		return nil, fmt.Errorf("%w: %v", jobs.ErrDisconnected, err)
	}
	defer s.forget(reqID)
	select {
	case v := <-p.result:
		switch m := v.(type) {
		case *protocol.Event:
			for _, ev := range m.Evidence {
				rep.Evidence(ev)
			}
			// A result means the agent accepted the step, so its journal
			// now holds this generation.
			if r.OnAccepted != nil {
				r.OnAccepted(ctx, job.Node, job.ControlGeneration)
			}
			if m.Kind == protocol.EventCompleted {
				return m.Result, nil
			}
			se := &jobs.StepError{Code: "AGENT_STEP_FAILED", Summary: "agent reported failure", Evidence: m.Evidence}
			if m.Error != nil {
				se.Code, se.Summary, se.Retryable = m.Error.Code, m.Error.Summary, m.Error.Retryable
			}
			return nil, se
		case *protocol.StepRejected:
			if m.Code == protocol.StepRejectOutcomeUnknown {
				return nil, fmt.Errorf("%w: agent record shows the step began but did not finish: %s", jobs.ErrDisconnected, m.Message)
			}
			if m.Code == protocol.StepRejectStaleControlGeneration {
				if r.OnStale != nil && r.OnStale(ctx, job.Node, job.ControlGeneration) {
					return nil, &jobs.StepError{Code: CodeControlSuperseded, NothingChanged: true,
						Summary: "the node refused the step without running it: another HazelminX server has taken over control of it (" + m.Message + "). This server sends no more work to nodes until an operator decides which server is in control and takes over again"}
				}
				return nil, &jobs.StepError{Code: CodeJobPredatesTakeover, NothingChanged: true,
					Summary: "the node refused the step without running it: the job was submitted before control was taken over (" + m.Message + "). If it is still wanted, submit it again"}
			}
			// Nothing ran. Only a journal the agent cannot write is worth a
			// retry; the other refusals need a different request.
			return nil, &jobs.StepError{Code: m.Code, Summary: "agent refused the step without running it: " + m.Message,
				Retryable: m.Code == protocol.StepRejectJournalUnavailable, NothingChanged: true}
		}
		return nil, fmt.Errorf("%w: unexpected answer %T", jobs.ErrDisconnected, v)
	case <-s.Done():
		return nil, fmt.Errorf("%w: session %s ended", jobs.ErrDisconnected, s.sessionID)
	case <-ctx.Done():
		// v1 has no remote cancel: the step may still run on the agent.
		return nil, fmt.Errorf("%w: %v", jobs.ErrDisconnected, ctx.Err())
	}
}

// Reconcile asks the agent's journal what happened to a step, without
// running anything. A step the agent recorded as failed is reported as
// started and not completed: the engine then re-runs it only if it is
// retryable, rolls it back if it can, and otherwise asks a person.
func (r *StepRunner) Reconcile(ctx context.Context, job *jobs.Job, step *jobs.Step) (jobs.StepReport, error) {
	rep := jobs.StepReport{Index: step.Index}
	s, ok := r.hub.Session(job.Node)
	if !ok {
		return rep, fmt.Errorf("%w: node %s is not connected", jobs.ErrDisconnected, short(job.Node))
	}
	reqID, err := requestID("rec", job.ID, step.Index)
	if err != nil {
		return rep, err
	}
	p := &pending{jobID: job.ID, step: step.Index, result: make(chan any, 1)}
	if err := s.request(reqID, p, protocol.StepReconcile{Type: protocol.TypeStepReconcile, RequestID: reqID, JobID: job.ID, Step: step.Index, TargetNode: job.Node}); err != nil {
		return rep, fmt.Errorf("%w: %v", jobs.ErrDisconnected, err)
	}
	defer s.forget(reqID)
	ctx, cancel := context.WithTimeout(ctx, r.ReconcileTimeout)
	defer cancel()
	select {
	case v := <-p.result:
		switch m := v.(type) {
		case *protocol.ReconcileReport:
			rep.Started, rep.Completed, rep.Evidence = m.Started, m.Completed && !m.Failed, m.Evidence
			if m.Failed && m.Error != nil {
				rep.Evidence = append(rep.Evidence, fmt.Sprintf("agent-error:%s: %s", m.Error.Code, m.Error.Summary))
			}
			return rep, nil
		case *protocol.StepRejected:
			return rep, fmt.Errorf("agent refused reconcile: %s: %s", m.Code, m.Message)
		}
		return rep, fmt.Errorf("unexpected answer %T", v)
	case <-s.Done():
		return rep, fmt.Errorf("%w: session ended", jobs.ErrDisconnected)
	case <-ctx.Done():
		return rep, fmt.Errorf("%w: %w", jobs.ErrDisconnected, ctx.Err())
	}
}

// stepResources names the job's resources on its node for the agent; refs
// of other nodes are left out. Always a list, never null.
func stepResources(job *jobs.Job) ([]protocol.Resource, error) {
	out := make([]protocol.Resource, 0, len(job.Resources))
	for _, r := range job.Resources {
		if r.Node != "" && r.Node != job.Node {
			continue
		}
		kind, id, ok := jobs.WireResource(r)
		if !ok {
			return nil, &jobs.StepError{Code: CodeResourceUnnamed, NothingChanged: true,
				Summary: fmt.Sprintf("the job reserves a %q resource without a path, device, mount or id; the agent could not check it, so nothing was sent", r.Kind)}
		}
		out = append(out, protocol.Resource{Kind: kind, ID: id})
	}
	return out, nil
}

func requestID(prefix, jobID string, step int) (string, error) {
	b := make([]byte, 6)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return fmt.Sprintf("%s_%s_%d_%s", prefix, jobID, step, hex.EncodeToString(b)), nil
}

func capList(caps []protocol.Capability) string {
	if len(caps) == 0 {
		return "nothing"
	}
	parts := make([]string, len(caps))
	for i, c := range caps {
		parts[i] = fmt.Sprintf("%s v%d", c.Name, c.Version)
	}
	return strings.Join(parts, ", ")
}

func short(node string) string {
	if len(node) > 12 {
		return node[:12]
	}
	return node
}
