package nodes

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
	"github.com/HazelnutParadise/hazelminx/core/internal/store"
)

// recorder is a jobs.Reporter that keeps what it was told.
type recorder struct {
	mu       sync.Mutex
	logs     []string
	evidence []string
	beats    int
}

func (r *recorder) Log(l string)      { r.mu.Lock(); r.logs = append(r.logs, l); r.mu.Unlock() }
func (r *recorder) Progress(int)      {}
func (r *recorder) Heartbeat()        { r.mu.Lock(); r.beats++; r.mu.Unlock() }
func (r *recorder) Evidence(e string) { r.mu.Lock(); r.evidence = append(r.evidence, e); r.mu.Unlock() }

func testJob(node string) (*jobs.Job, *jobs.Step) {
	j := &jobs.Job{ID: "job_test", Node: node, ControlGeneration: 4, Steps: []jobs.Step{{Index: 0, Name: "collect agent info", Retryable: true}}}
	return j, &j.Steps[0]
}

func connect(t *testing.T, core *testCore, o agentOpts) (*fakeAgent, testNode) {
	t.Helper()
	n := newTestNode(t, core.pki)
	a, err := dialAgent(t, core, core.url, n, o)
	if err != nil || a.ready == nil {
		t.Fatalf("connect: %v %+v", err, a)
	}
	return a, n
}

func event(m *protocol.StepExecute, seq uint64, kind string, result any) *protocol.Event {
	ev := &protocol.Event{Type: protocol.TypeEvent, Seq: seq, Kind: kind, JobID: m.JobID, Step: m.Step, RequestID: m.RequestID,
		At: time.Now().UTC().Truncate(time.Second), Evidence: []string{"agent://journal/1"}}
	if result != nil {
		ev.Result, _ = json.Marshal(result)
	}
	return ev
}

func TestRunnerExecuteSendsStepAndReturnsResult(t *testing.T) {
	core := startCore(t, HubOptions{})
	a, n := connect(t, core, agentOpts{})
	var got *protocol.StepExecute
	a.serve(t, func(m any) []any {
		if s, ok := m.(*protocol.StepExecute); ok {
			got = s
			return []any{event(s, 1, protocol.EventStarted, nil), event(s, 2, protocol.EventCompleted, map[string]string{"fingerprint": n.fp})}
		}
		return nil
	})
	job, step := testJob(n.fp)
	rep := &recorder{}
	res, err := NewStepRunner(core.hub).Execute(context.Background(), job, step, rep, Action{Name: protocol.CapAgentInfo, Version: 1})
	if err != nil {
		t.Fatal(err)
	}
	var info AgentInfo
	if json.Unmarshal(res, &info) != nil || info.Fingerprint != n.fp {
		t.Fatalf("result %s", res)
	}
	if got.TargetNode != n.fp || got.ControlGeneration != 4 || got.Action != protocol.CapAgentInfo || got.ActionVersion != 1 ||
		!got.Retryable || got.JobID != job.ID || !got.ExpiresAt.After(time.Now()) {
		t.Fatalf("step_execute %+v", got)
	}
	if len(rep.evidence) != 1 || rep.beats == 0 {
		t.Fatalf("reporter %+v", rep)
	}
}

// NOD-011: an action the agent did not declare is refused before anything
// is sent.
func TestRunnerRefusesUndeclaredCapabilityWithoutSending(t *testing.T) {
	core := startCore(t, HubOptions{})
	a, n := connect(t, core, agentOpts{caps: []protocol.Capability{{Name: protocol.CapJobs, Version: 1}}})
	var sent atomic.Int32
	a.serve(t, func(m any) []any {
		if _, ok := m.(*protocol.StepExecute); ok {
			sent.Add(1)
		}
		return nil
	})
	job, step := testJob(n.fp)
	_, err := NewStepRunner(core.hub).Execute(context.Background(), job, step, &recorder{}, Action{Name: protocol.CapAgentInfo, Version: 1})
	var se *jobs.StepError
	if !errors.As(err, &se) || se.Code != CodeCapabilityUnsupported {
		t.Fatalf("want CAPABILITY_UNSUPPORTED, got %v", err)
	}
	mustContain(t, se.Summary, "jobs v1")
	// A newer action version than declared is also refused.
	_, err = NewStepRunner(core.hub).Execute(context.Background(), job, step, &recorder{}, Action{Name: protocol.CapJobs, Version: 2})
	if !errors.As(err, &se) || se.Code != CodeCapabilityUnsupported {
		t.Fatalf("want CAPABILITY_UNSUPPORTED for v2, got %v", err)
	}
	time.Sleep(100 * time.Millisecond)
	if sent.Load() != 0 {
		t.Fatalf("%d step_execute sent to an agent that cannot run them", sent.Load())
	}
}

func TestRunnerNodeOfflineIsKnownRetryableFailure(t *testing.T) {
	core := startCore(t, HubOptions{})
	job, step := testJob("0000")
	_, err := NewStepRunner(core.hub).Execute(context.Background(), job, step, &recorder{}, Action{Name: protocol.CapAgentInfo, Version: 1})
	var se *jobs.StepError
	if !errors.As(err, &se) || se.Code != CodeNodeOffline || !se.Retryable || errors.Is(err, jobs.ErrDisconnected) {
		t.Fatalf("want NODE_OFFLINE, got %v", err)
	}
}

func TestRunnerMapsAgentRefusals(t *testing.T) {
	core := startCore(t, HubOptions{})
	a, n := connect(t, core, agentOpts{})
	code := make(chan string, 1)
	a.serve(t, func(m any) []any {
		if s, ok := m.(*protocol.StepExecute); ok {
			return []any{&protocol.StepRejected{Type: protocol.TypeStepRejected, RequestID: s.RequestID, JobID: s.JobID, Step: s.Step, Code: <-code, Message: "no"}}
		}
		return nil
	})
	job, step := testJob(n.fp)
	r := NewStepRunner(core.hub)
	code <- protocol.StepRejectExpired
	_, err := r.Execute(context.Background(), job, step, &recorder{}, Action{Name: protocol.CapAgentInfo, Version: 1})
	var se *jobs.StepError
	if !errors.As(err, &se) || se.Code != protocol.StepRejectExpired {
		t.Fatalf("want EXPIRED step error, got %v", err)
	}
	// The agent's journal says the step began and never finished: the
	// outcome is unknown, so the job must wait for reconciliation.
	code <- protocol.StepRejectOutcomeUnknown
	_, err = r.Execute(context.Background(), job, step, &recorder{}, Action{Name: protocol.CapAgentInfo, Version: 1})
	if !errors.Is(err, jobs.ErrDisconnected) {
		t.Fatalf("want ErrDisconnected for OUTCOME_UNKNOWN, got %v", err)
	}
}

func TestRunnerSessionLossMidStepIsUnknown(t *testing.T) {
	core := startCore(t, HubOptions{})
	a, n := connect(t, core, agentOpts{})
	a.serve(t, func(m any) []any {
		if s, ok := m.(*protocol.StepExecute); ok {
			go func() { time.Sleep(50 * time.Millisecond); a.conn.CloseNow() }()
			return []any{event(s, 1, protocol.EventStarted, nil)}
		}
		return nil
	})
	job, step := testJob(n.fp)
	_, err := NewStepRunner(core.hub).Execute(context.Background(), job, step, &recorder{}, Action{Name: protocol.CapAgentInfo, Version: 1})
	if !errors.Is(err, jobs.ErrDisconnected) {
		t.Fatalf("want ErrDisconnected, got %v", err)
	}
}

func TestRunnerReconcileReadsAgentRecord(t *testing.T) {
	core := startCore(t, HubOptions{})
	a, n := connect(t, core, agentOpts{})
	a.serve(t, func(m any) []any {
		if s, ok := m.(*protocol.StepReconcile); ok {
			return []any{&protocol.ReconcileReport{Type: protocol.TypeReconcileReport, RequestID: s.RequestID, JobID: s.JobID, Step: s.Step,
				Started: true, Failed: true, Evidence: []string{"agent://journal/9"}, Error: &protocol.StepFailure{Code: "X", Summary: "broke"}}}
		}
		return nil
	})
	job, step := testJob(n.fp)
	rep, err := NewStepRunner(core.hub).Reconcile(context.Background(), job, step)
	if err != nil {
		t.Fatal(err)
	}
	// A failed record is not "completed"; the engine then retries only a
	// retryable step and never treats it as done.
	if !rep.Started || rep.Completed || len(rep.Evidence) != 2 {
		t.Fatalf("report %+v", rep)
	}
}

// journalAgent behaves like the real agent's journal for one node: it runs
// a step at most once, answers repeats with the recorded event, and answers
// reconciles from the record.
type journalAgent struct {
	mu       sync.Mutex
	fp       string
	ran      int
	seq      uint64
	done     map[int]*protocol.Event
	started  map[int]bool
	dropNext bool // close the session right after running, before reporting
	// diesNext: the step begins and the agent goes away with nothing more
	// on record, as when the step takes the host down.
	diesNext bool
	conn     func()
	// ignoreReconciles leaves this many reconciles unanswered (the step is
	// "still running"); unknownOnce refuses the first execute with
	// OUTCOME_UNKNOWN as an agent that restarted mid-step would.
	ignoreReconciles int
	unknownOnce      bool
}

func (j *journalAgent) handle(m any) []any {
	j.mu.Lock()
	defer j.mu.Unlock()
	switch s := m.(type) {
	case *protocol.StepExecute:
		if ev, ok := j.done[s.Step]; ok {
			return []any{ev}
		}
		if j.unknownOnce {
			j.unknownOnce = false
			j.started[s.Step] = true
			return []any{&protocol.StepRejected{Type: protocol.TypeStepRejected, RequestID: s.RequestID, JobID: s.JobID, Step: s.Step,
				Code: protocol.StepRejectOutcomeUnknown, Message: "began before a restart"}}
		}
		j.ran++
		j.seq++
		j.started[s.Step] = true
		start := event(s, j.seq, protocol.EventStarted, nil)
		if j.diesNext {
			j.diesNext = false
			go j.conn()
			return []any{start}
		}
		j.seq++
		ev := event(s, j.seq, protocol.EventCompleted, AgentInfo{Fingerprint: j.fp, AgentVersion: "fake-1"})
		j.done[s.Step] = ev
		if j.dropNext {
			j.dropNext = false
			go j.conn()
			return []any{start}
		}
		return []any{start, ev}
	case *protocol.StepReconcile:
		if j.ignoreReconciles > 0 {
			j.ignoreReconciles--
			return nil
		}
		_, done := j.done[s.Step]
		return []any{&protocol.ReconcileReport{Type: protocol.TypeReconcileReport, RequestID: s.RequestID, JobID: s.JobID, Step: s.Step,
			Started: j.started[s.Step], Completed: done}}
	}
	return nil
}

func newEngine(t *testing.T) *jobs.Engine { return newEngineWith(t, jobs.Options{}) }

func newEngineWith(t *testing.T, opts jobs.Options) *jobs.Engine {
	t.Helper()
	st, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	opts.Logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	return jobs.New(jobs.NewSQLStore(st.DB), opts)
}

// NOD-002 / T-028 / SEC-008: the agent did the step but the connection
// dropped before it reported. The job becomes unknown; when the agent
// reconnects the core reconciles first, accepts the recorded completion and
// finishes the job without running the step again.
func TestReconnectReconcilesInsteadOfRerunning(t *testing.T) {
	engine := newEngine(t)
	var reconciler *Reconciler
	core := startCore(t, HubOptions{OnReady: func(s *Session, inFlight []string) { reconciler.OnReady(s, inFlight) }})
	runner := NewStepRunner(core.hub)
	reconciler = &Reconciler{Engine: engine, Runner: runner, Logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	if err := engine.Register(&InspectHandler{Runner: runner}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	engine.Start(ctx)
	defer engine.Stop()

	n := newTestNode(t, core.pki)
	ja := &journalAgent{fp: n.fp, done: map[int]*protocol.Event{}, started: map[int]bool{}, dropNext: true}
	first, err := dialAgent(t, core, core.url, n, agentOpts{})
	if err != nil || first.ready == nil {
		t.Fatalf("%v %+v", err, first)
	}
	ja.conn = func() { time.Sleep(20 * time.Millisecond); first.conn.CloseNow() }
	first.serve(t, ja.handle)

	job, _, err := engine.Submit(ctx, jobs.SubmitRequest{RequestID: "req-1", Kind: KindNodeInspect, Node: n.fp})
	if err != nil {
		t.Fatal(err)
	}
	j, err := waitState(engine, job.ID, jobs.StateUnknown)
	if err != nil {
		t.Fatalf("job did not become unknown: %v (%s: %s)", err, j.State, j.StateReason)
	}

	second, err := dialAgent(t, core, core.url, n, agentOpts{})
	if err != nil || second.ready == nil {
		t.Fatalf("reconnect: %v %+v", err, second)
	}
	second.serve(t, ja.handle)
	j, err = waitState(engine, job.ID, jobs.StateSucceeded)
	if err != nil {
		t.Fatalf("job did not succeed after reconcile: %v (%s: %s)", err, j.State, j.StateReason)
	}
	ja.mu.Lock()
	defer ja.mu.Unlock()
	if ja.ran != 1 {
		t.Fatalf("step ran %d times; reconnect must not re-run a completed step", ja.ran)
	}
	if j.Completion == nil || !j.Completion.RequiredPassed() {
		t.Fatalf("completion %+v", j.Completion)
	}
}

func waitState(e *jobs.Engine, id string, st jobs.State) (*jobs.Job, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return e.Wait(ctx, id, func(j *jobs.Job) bool { return j.State == st })
}

// inspectEnv is an engine with node.inspect wired to a hub and reconciler
// that ask quickly, for the reconcile tests below.
func inspectEnv(t *testing.T) (*jobs.Engine, *testCore) {
	t.Helper()
	engine := newEngine(t)
	var rc *Reconciler
	core := startCore(t, HubOptions{OnReady: func(s *Session, inFlight []string) { rc.OnReady(s, inFlight) }})
	runner := NewStepRunner(core.hub)
	runner.ReconcileTimeout = 100 * time.Millisecond
	rc = &Reconciler{Engine: engine, Runner: runner, Interval: 100 * time.Millisecond, Logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	if err := engine.Register(&InspectHandler{Runner: runner}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	engine.Start(ctx)
	t.Cleanup(engine.Stop)
	return engine, core
}

// An agent still running the step answers a reconcile only when the step
// ends. The reconciler keeps asking while the session lives, so the job
// settles without waiting for another reconnect.
func TestReconcilerKeepsAskingWhileStepStillRuns(t *testing.T) {
	engine, core := inspectEnv(t)
	n := newTestNode(t, core.pki)
	ja := &journalAgent{fp: n.fp, done: map[int]*protocol.Event{}, started: map[int]bool{}, dropNext: true}
	first, err := dialAgent(t, core, core.url, n, agentOpts{})
	if err != nil || first.ready == nil {
		t.Fatalf("%v %+v", err, first)
	}
	ja.conn = func() { time.Sleep(20 * time.Millisecond); first.conn.CloseNow() }
	first.serve(t, ja.handle)
	job, _, err := engine.Submit(context.Background(), jobs.SubmitRequest{RequestID: "req-slow", Kind: KindNodeInspect, Node: n.fp})
	if err != nil {
		t.Fatal(err)
	}
	if j, err := waitState(engine, job.ID, jobs.StateUnknown); err != nil {
		t.Fatalf("not unknown: %v (%s)", err, j.State)
	}
	ja.mu.Lock()
	ja.ignoreReconciles = 3
	ja.mu.Unlock()
	second, err := dialAgent(t, core, core.url, n, agentOpts{})
	if err != nil || second.ready == nil {
		t.Fatalf("reconnect: %v %+v", err, second)
	}
	second.serve(t, ja.handle)
	if j, err := waitState(engine, job.ID, jobs.StateSucceeded); err != nil {
		t.Fatalf("did not settle while the session lived: %v (%s: %s)", err, j.State, j.StateReason)
	}
	ja.mu.Lock()
	defer ja.mu.Unlock()
	if ja.ran != 1 || ja.ignoreReconciles != 0 {
		t.Fatalf("ran %d times, %d reconciles left unanswered", ja.ran, ja.ignoreReconciles)
	}
}

// A job can turn unknown during a live session: the agent refuses a step
// whose earlier attempt it began before a restart. The next pass reconciles
// it; the step is retryable, so it runs again and the job succeeds.
func TestJobThatTurnsUnknownDuringASessionIsReconciled(t *testing.T) {
	engine, core := inspectEnv(t)
	n := newTestNode(t, core.pki)
	ja := &journalAgent{fp: n.fp, done: map[int]*protocol.Event{}, started: map[int]bool{}, unknownOnce: true}
	a, err := dialAgent(t, core, core.url, n, agentOpts{})
	if err != nil || a.ready == nil {
		t.Fatalf("%v %+v", err, a)
	}
	a.serve(t, ja.handle)
	job, _, err := engine.Submit(context.Background(), jobs.SubmitRequest{RequestID: "req-unknown", Kind: KindNodeInspect, Node: n.fp})
	if err != nil {
		t.Fatal(err)
	}
	if j, err := waitState(engine, job.ID, jobs.StateSucceeded); err != nil {
		t.Fatalf("job stuck: %v (%s: %s)", err, j.State, j.StateReason)
	}
	if _, ok := core.hub.Session(n.fp); !ok {
		t.Fatal("settling needed a reconnect")
	}
}

func TestRunnerJournalUnavailableIsRetryable(t *testing.T) {
	core := startCore(t, HubOptions{})
	a, n := connect(t, core, agentOpts{})
	a.serve(t, func(m any) []any {
		if s, ok := m.(*protocol.StepExecute); ok {
			return []any{&protocol.StepRejected{Type: protocol.TypeStepRejected, RequestID: s.RequestID, JobID: s.JobID, Step: s.Step, Code: protocol.StepRejectJournalUnavailable, Message: "disk full"}}
		}
		return nil
	})
	job, step := testJob(n.fp)
	_, err := NewStepRunner(core.hub).Execute(context.Background(), job, step, &recorder{}, Action{Name: protocol.CapAgentInfo, Version: 1})
	var se *jobs.StepError
	if !errors.As(err, &se) || se.Code != protocol.StepRejectJournalUnavailable || !se.Retryable {
		t.Fatalf("got %v", err)
	}
}

// ENG-010 / T-032: a node that has seen a newer generation refuses the step.
// When the job carried this Core's current generation, a newer Core is in
// control; when it was stamped before a takeover, the job is simply old.
func TestRunnerTellsASupersededCoreFromAJobThatPredatesATakeover(t *testing.T) {
	core := startCore(t, HubOptions{})
	a, n := connect(t, core, agentOpts{})
	a.serve(t, func(m any) []any {
		if s, ok := m.(*protocol.StepExecute); ok {
			return []any{&protocol.StepRejected{Type: protocol.TypeStepRejected, RequestID: s.RequestID, JobID: s.JobID, Step: s.Step,
				Code: protocol.StepRejectStaleControlGeneration, Message: "control generation 4 is below the journal's highest 9"}}
		}
		return nil
	})
	job, step := testJob(n.fp)
	r := NewStepRunner(core.hub)
	var asked []int64
	current := true
	r.OnStale = func(_ context.Context, node string, generation int64) bool {
		if node != n.fp {
			t.Errorf("node %q", node)
		}
		asked = append(asked, generation)
		return current
	}
	_, err := r.Execute(context.Background(), job, step, &recorder{}, Action{Name: protocol.CapAgentInfo, Version: 1})
	var se *jobs.StepError
	if !errors.As(err, &se) || se.Code != CodeControlSuperseded || se.Retryable || !se.NothingChanged {
		t.Fatalf("want CONTROL_SUPERSEDED, nothing changed, not retryable: %v", err)
	}
	mustContain(t, se.Summary, "another HazelminX server has taken over")
	current = false
	_, err = r.Execute(context.Background(), job, step, &recorder{}, Action{Name: protocol.CapAgentInfo, Version: 1})
	if !errors.As(err, &se) || se.Code != CodeJobPredatesTakeover || se.Retryable || !se.NothingChanged {
		t.Fatalf("want JOB_PREDATES_TAKEOVER: %v", err)
	}
	mustContain(t, se.Summary, "submit it again")
	if len(asked) != 2 || asked[0] != job.ControlGeneration {
		t.Fatalf("asked about %v, job generation %d", asked, job.ControlGeneration)
	}
}

// A step the agent accepted tells Core the node has journaled the job's
// generation; a refused step tells it nothing.
func TestRunnerReportsTheGenerationANodeAccepted(t *testing.T) {
	core := startCore(t, HubOptions{})
	a, n := connect(t, core, agentOpts{})
	refuse := false
	a.serve(t, func(m any) []any {
		if s, ok := m.(*protocol.StepExecute); ok {
			if refuse {
				return []any{&protocol.StepRejected{Type: protocol.TypeStepRejected, RequestID: s.RequestID, JobID: s.JobID, Step: s.Step, Code: protocol.StepRejectExpired, Message: "late"}}
			}
			return []any{event(s, 1, protocol.EventStarted, nil), event(s, 2, protocol.EventCompleted, nil)}
		}
		return nil
	})
	job, step := testJob(n.fp)
	r := NewStepRunner(core.hub)
	type claim struct {
		node string
		gen  int64
	}
	var got []claim
	r.OnAccepted = func(_ context.Context, node string, generation int64) { got = append(got, claim{node, generation}) }
	if _, err := r.Execute(context.Background(), job, step, &recorder{}, Action{Name: protocol.CapAgentInfo, Version: 1}); err != nil {
		t.Fatal(err)
	}
	refuse = true
	_, _ = r.Execute(context.Background(), job, step, &recorder{}, Action{Name: protocol.CapAgentInfo, Version: 1})
	if len(got) != 1 || got[0] != (claim{n.fp, job.ControlGeneration}) {
		t.Fatalf("claims: %+v", got)
	}
}

// startedMeansDone is a kind whose one step normally ends without a record:
// it takes the agent down. Its Reconcile reads "began" as done and leaves
// the outcome to Verify.
type startedMeansDone struct {
	Runner   *StepRunner
	verified chan struct{}
}

func (*startedMeansDone) Kind() string { return "test.takes-the-agent-down" }
func (*startedMeansDone) Plan(context.Context, *jobs.Job) ([]jobs.StepSpec, error) {
	return []jobs.StepSpec{{Name: "take the host down", Irreversible: true}}, nil
}
func (*startedMeansDone) Recheck(context.Context, *jobs.Job, *jobs.Step) error { return nil }
func (h *startedMeansDone) Execute(ctx context.Context, job *jobs.Job, step *jobs.Step, rep jobs.Reporter) error {
	_, err := h.Runner.Execute(ctx, job, step, rep, Action{Name: protocol.CapAgentInfo, Version: 1})
	return err
}
func (*startedMeansDone) Rollback(context.Context, *jobs.Job, *jobs.Step, jobs.Reporter) error {
	return nil
}
func (h *startedMeansDone) Reconcile(ctx context.Context, job *jobs.Job, step *jobs.Step) (jobs.StepReport, error) {
	r, err := h.Runner.Reconcile(ctx, job, step)
	if err == nil && r.Started {
		r.Completed = true
	}
	return r, err
}
func (h *startedMeansDone) Verify(context.Context, *jobs.Job) (jobs.CompletionReport, error) {
	close(h.verified)
	return jobs.CompletionReport{Checks: []jobs.Check{{Name: "came-back", Required: true, Passed: true}}}, nil
}

// The reconciler asks the job's kind what the agent's record means. An
// irreversible step that began and has no end on record needs a person for
// most kinds; a kind that says such a record is its normal end goes on to
// verification. Found by restarting a real host: the reconciler read the
// record itself and the job ended needs_attention although the host was back.
func TestReconcilerAsksTheJobKindWhatTheRecordMeans(t *testing.T) {
	engine, core := inspectEnv(t)
	h := &startedMeansDone{verified: make(chan struct{})}
	h.Runner = NewStepRunner(core.hub)
	h.Runner.ReconcileTimeout = 100 * time.Millisecond
	if err := engine.Register(h); err != nil {
		t.Fatal(err)
	}
	n := newTestNode(t, core.pki)
	ja := &journalAgent{fp: n.fp, done: map[int]*protocol.Event{}, started: map[int]bool{}, diesNext: true}
	first, err := dialAgent(t, core, core.url, n, agentOpts{})
	if err != nil || first.ready == nil {
		t.Fatalf("%v %+v", err, first)
	}
	ja.conn = func() { time.Sleep(20 * time.Millisecond); first.conn.CloseNow() }
	first.serve(t, ja.handle)
	job, _, err := engine.Submit(context.Background(), jobs.SubmitRequest{RequestID: "req-down", Kind: h.Kind(), Node: n.fp})
	if err != nil {
		t.Fatal(err)
	}
	if j, err := waitState(engine, job.ID, jobs.StateUnknown); err != nil {
		t.Fatalf("not unknown: %v (%s)", err, j.State)
	}
	second, err := dialAgent(t, core, core.url, n, agentOpts{})
	if err != nil || second.ready == nil {
		t.Fatalf("reconnect: %v %+v", err, second)
	}
	second.serve(t, ja.handle)
	j, err := waitState(engine, job.ID, jobs.StateSucceeded)
	if err != nil {
		t.Fatalf("the kind's reading of the record was not used: %v (%s: %s)", err, j.State, j.StateReason)
	}
	select {
	case <-h.verified:
	default:
		t.Fatal("succeeded without verification")
	}
	ja.mu.Lock()
	defer ja.mu.Unlock()
	if ja.ran != 1 {
		t.Fatalf("the irreversible step ran %d times", ja.ran)
	}
}

// plainIrreversible is a kind with one irreversible step and no reading of
// its own for a record that only says "began".
type plainIrreversible struct{ Runner *StepRunner }

func (*plainIrreversible) Kind() string { return "test.irreversible" }
func (*plainIrreversible) Plan(context.Context, *jobs.Job) ([]jobs.StepSpec, error) {
	return []jobs.StepSpec{{Name: "write once", Irreversible: true}}, nil
}
func (*plainIrreversible) Recheck(context.Context, *jobs.Job, *jobs.Step) error { return nil }
func (h *plainIrreversible) Execute(ctx context.Context, job *jobs.Job, step *jobs.Step, rep jobs.Reporter) error {
	_, err := h.Runner.Execute(ctx, job, step, rep, Action{Name: protocol.CapAgentInfo, Version: 1})
	return err
}
func (*plainIrreversible) Rollback(context.Context, *jobs.Job, *jobs.Step, jobs.Reporter) error {
	return nil
}
func (h *plainIrreversible) Reconcile(ctx context.Context, job *jobs.Job, step *jobs.Step) (jobs.StepReport, error) {
	return h.Runner.Reconcile(ctx, job, step)
}
func (*plainIrreversible) Verify(context.Context, *jobs.Job) (jobs.CompletionReport, error) {
	return jobs.CompletionReport{}, nil
}

// restartingHost is an agent whose host restarts while three jobs are on
// it. Before the restart every step begins and none ends; after it, the
// journal says "began" for each, and a step sent again runs to its end.
type restartingHost struct {
	mu        sync.Mutex
	fp        string
	seq       uint64
	began     map[string]bool
	ran       map[string]int
	restarted bool
	// down closes the first session once this many steps have begun.
	downAfter int
	down      func()
}

func (h *restartingHost) handle(m any) []any {
	h.mu.Lock()
	defer h.mu.Unlock()
	switch s := m.(type) {
	case *protocol.StepExecute:
		h.ran[s.JobID]++
		h.seq++
		start := event(s, h.seq, protocol.EventStarted, nil)
		if !h.restarted {
			h.began[s.JobID] = true
			if len(h.began) == h.downAfter {
				go h.down()
			}
			return []any{start}
		}
		h.seq++
		return []any{start, event(s, h.seq, protocol.EventCompleted, AgentInfo{Fingerprint: h.fp, AgentVersion: "fake-1"})}
	case *protocol.StepReconcile:
		return []any{&protocol.ReconcileReport{Type: protocol.TypeReconcileReport, RequestID: s.RequestID, JobID: s.JobID, Step: s.Step,
			Started: h.began[s.JobID]}}
	}
	return nil
}

// SYS-010: jobs that were at work on a host when it restarted each end with
// a result of their own once the host is back; none is left running or
// unknown. A step that is safe to repeat runs again, an irreversible one is
// handed to a person with the reason, and the restart itself goes on to its
// verification.
func TestJobsInterruptedByAHostRestartEachGetAResult(t *testing.T) {
	engine, core := inspectEnv(t)
	down := &startedMeansDone{verified: make(chan struct{})}
	down.Runner = NewStepRunner(core.hub)
	down.Runner.ReconcileTimeout = 100 * time.Millisecond
	once := &plainIrreversible{Runner: down.Runner}
	for _, h := range []jobs.Handler{down, once} {
		if err := engine.Register(h); err != nil {
			t.Fatal(err)
		}
	}
	n := newTestNode(t, core.pki)
	host := &restartingHost{fp: n.fp, began: map[string]bool{}, ran: map[string]int{}, downAfter: 3}
	first, err := dialAgent(t, core, core.url, n, agentOpts{})
	if err != nil || first.ready == nil {
		t.Fatalf("%v %+v", err, first)
	}
	host.down = func() { time.Sleep(30 * time.Millisecond); first.conn.CloseNow() }
	first.serve(t, host.handle)

	submit := func(req, kind string) string {
		t.Helper()
		j, _, err := engine.Submit(context.Background(), jobs.SubmitRequest{RequestID: req, Kind: kind, Node: n.fp})
		if err != nil {
			t.Fatal(err)
		}
		return j.ID
	}
	repeatable := submit("req-repeatable", KindNodeInspect)
	irreversible := submit("req-irreversible", once.Kind())
	restart := submit("req-restart", down.Kind())
	for _, id := range []string{repeatable, irreversible, restart} {
		if j, err := waitState(engine, id, jobs.StateUnknown); err != nil {
			t.Fatalf("%s not unknown after the host went down: %v (%s)", id, err, j.State)
		}
	}

	host.mu.Lock()
	host.restarted = true
	host.mu.Unlock()
	second, err := dialAgent(t, core, core.url, n, agentOpts{})
	if err != nil || second.ready == nil {
		t.Fatalf("reconnect: %v %+v", err, second)
	}
	second.serve(t, host.handle)

	if j, err := waitState(engine, repeatable, jobs.StateSucceeded); err != nil {
		t.Fatalf("a step that is safe to repeat: %v (%s: %s)", err, j.State, j.StateReason)
	}
	if j, err := waitState(engine, restart, jobs.StateSucceeded); err != nil {
		t.Fatalf("the restart itself: %v (%s: %s)", err, j.State, j.StateReason)
	}
	j, err := waitState(engine, irreversible, jobs.StateNeedsAttention)
	if err != nil {
		t.Fatalf("an irreversible step: %v (%s: %s)", err, j.State, j.StateReason)
	}
	if j.Diagnostics == nil || !strings.Contains(j.Diagnostics.ErrorSummary, "began but has no completion record") {
		t.Fatalf("the person is told why: %+v", j.Diagnostics)
	}
	host.mu.Lock()
	defer host.mu.Unlock()
	// The repeatable job is sent three times: before the restart, again after
	// it, and once more by node.inspect's own verification, which reads the
	// agent's identity. The other two are sent once and never again.
	if host.ran[repeatable] != 3 || host.ran[irreversible] != 1 || host.ran[restart] != 1 {
		t.Fatalf("runs: repeatable %d (want 3), irreversible %d (want 1), restart %d (want 1)", host.ran[repeatable], host.ran[irreversible], host.ran[restart])
	}
}

// waitsInVerify is a kind whose verification waits for something outside
// the server. While `hold` is set it waits until the server stops and then
// says it was interrupted, the way hostpower does.
type waitsInVerify struct {
	Runner   *StepRunner
	hold     bool
	verifies *int32
}

func (*waitsInVerify) Kind() string { return "test.waits-in-verify" }
func (*waitsInVerify) Plan(context.Context, *jobs.Job) ([]jobs.StepSpec, error) {
	return []jobs.StepSpec{{Name: "ask once", Irreversible: true}}, nil
}
func (*waitsInVerify) Recheck(context.Context, *jobs.Job, *jobs.Step) error { return nil }
func (h *waitsInVerify) Execute(ctx context.Context, job *jobs.Job, step *jobs.Step, rep jobs.Reporter) error {
	_, err := h.Runner.Execute(ctx, job, step, rep, Action{Name: protocol.CapAgentInfo, Version: 1})
	return err
}
func (*waitsInVerify) Rollback(context.Context, *jobs.Job, *jobs.Step, jobs.Reporter) error {
	return nil
}
func (h *waitsInVerify) Reconcile(ctx context.Context, job *jobs.Job, step *jobs.Step) (jobs.StepReport, error) {
	return h.Runner.Reconcile(ctx, job, step)
}
func (h *waitsInVerify) Verify(ctx context.Context, _ *jobs.Job) (jobs.CompletionReport, error) {
	atomic.AddInt32(h.verifies, 1)
	if h.hold {
		<-ctx.Done()
		return jobs.CompletionReport{}, jobs.ErrDisconnected
	}
	return jobs.CompletionReport{Checks: []jobs.Check{{Name: "seen", Required: true, Passed: true}}}, nil
}

// SYS-010: the server itself stops in the middle of a job's verification
// (it runs on the host that is restarting). The server that starts next on
// the same database verifies the job again once the node is back; the
// irreversible step is not sent a second time.
func TestAJobBeingVerifiedIsVerifiedAgainByTheNextServer(t *testing.T) {
	path := filepath.Join(t.TempDir(), "core.db")
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	var verifies int32
	pki := testPKI(t)
	n := newTestNode(t, pki)
	var sent int32
	agent := func(m any) []any {
		switch s := m.(type) {
		case *protocol.StepExecute:
			atomic.AddInt32(&sent, 1)
			return []any{event(s, 1, protocol.EventStarted, nil), event(s, 2, protocol.EventCompleted, AgentInfo{Fingerprint: n.fp, AgentVersion: "fake-1"})}
		case *protocol.StepReconcile:
			return []any{&protocol.ReconcileReport{Type: protocol.TypeReconcileReport, RequestID: s.RequestID, JobID: s.JobID, Step: s.Step, Started: true, Completed: true}}
		}
		return nil
	}
	// start brings up one server on the database: an engine, a hub and the
	// reconciler between them.
	start := func(hold bool) (*jobs.Engine, *testCore, func()) {
		st, err := store.Open(context.Background(), path)
		if err != nil {
			t.Fatal(err)
		}
		engine := jobs.New(jobs.NewSQLStore(st.DB), jobs.Options{Logger: quiet, PollInterval: 10 * time.Millisecond})
		var rc *Reconciler
		core := startCore(t, HubOptions{PKI: pki, OnReady: func(s *Session, inFlight []string) { rc.OnReady(s, inFlight) }})
		runner := NewStepRunner(core.hub)
		runner.ReconcileTimeout = 100 * time.Millisecond
		rc = &Reconciler{Engine: engine, Runner: runner, Interval: 100 * time.Millisecond, Logger: quiet}
		if err := engine.Register(&waitsInVerify{Runner: runner, hold: hold, verifies: &verifies}); err != nil {
			t.Fatal(err)
		}
		if _, err := engine.Recover(context.Background()); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		engine.Start(ctx)
		return engine, core, func() { cancel(); engine.Stop(); core.srv.Close(); st.Close() }
	}

	first, core1, stop1 := start(true)
	a1, err := dialAgent(t, core1, core1.url, n, agentOpts{})
	if err != nil || a1.ready == nil {
		t.Fatalf("%v %+v", err, a1)
	}
	a1.serve(t, agent)
	job, _, err := first.Submit(context.Background(), jobs.SubmitRequest{RequestID: "req-verify", Kind: "test.waits-in-verify", Node: n.fp})
	if err != nil {
		t.Fatal(err)
	}
	if j, err := waitState(first, job.ID, jobs.StateVerifying); err != nil {
		t.Fatalf("not verifying: %v (%s)", err, j.State)
	}
	stop1()

	second, core2, stop2 := start(false)
	defer stop2()
	// Before the node is back the job is not called failed, and not done either.
	j, err := second.Get(context.Background(), job.ID)
	if err != nil || j.State != jobs.StateUnknown {
		t.Fatalf("after the restart, before the node is back: %+v %v", j, err)
	}
	a2, err := dialAgent(t, core2, core2.url, n, agentOpts{})
	if err != nil || a2.ready == nil {
		t.Fatalf("reconnect: %v %+v", err, a2)
	}
	a2.serve(t, agent)
	if j, err := waitState(second, job.ID, jobs.StateSucceeded); err != nil {
		t.Fatalf("not verified again: %v (%s: %s)", err, j.State, j.StateReason)
	}
	if got := atomic.LoadInt32(&verifies); got != 2 {
		t.Fatalf("verified %d times, want once by each server", got)
	}
	if got := atomic.LoadInt32(&sent); got != 1 {
		t.Fatalf("the irreversible step was sent %d times", got)
	}
}
