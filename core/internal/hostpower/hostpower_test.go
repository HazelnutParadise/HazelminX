package hostpower

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

var t0 = time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)

type fakeHosts struct {
	node    Node
	nodeErr error
	boot    []string // one answer per call; the last one repeats
	calls   int
	impact  Impact
	impErr  error
}

func (f *fakeHosts) Node(context.Context, string) (Node, error) { return f.node, f.nodeErr }
func (f *fakeHosts) BootID(context.Context, string) (string, error) {
	i := f.calls
	f.calls++
	if len(f.boot) == 0 {
		return "", nil
	}
	if i >= len(f.boot) {
		i = len(f.boot) - 1
	}
	return f.boot[i], nil
}
func (f *fakeHosts) Impact(context.Context, string) (Impact, error) { return f.impact, f.impErr }

type fakeGrants struct {
	perms   []string
	binding string
	life    time.Duration
	err     error
}

func (g *fakeGrants) IssueBound(_ string, perms []string, life time.Duration, binding string) (protocol.ExecutorGrant, error) {
	g.perms, g.binding, g.life = perms, binding, life
	return protocol.ExecutorGrant{ID: "g1", Permissions: perms}, g.err
}

type fakeSteps struct {
	action nodes.Action
	err    error
	n      int
}

func (s *fakeSteps) Execute(_ context.Context, _ *jobs.Job, _ *jobs.Step, _ jobs.Reporter, a nodes.Action) (json.RawMessage, error) {
	s.action, s.n = a, s.n+1
	return json.RawMessage(`{"mode":"reboot","requested":true}`), s.err
}
func (s *fakeSteps) Reconcile(context.Context, *jobs.Job, *jobs.Step) (jobs.StepReport, error) {
	return jobs.StepReport{}, nil
}

type nopReporter struct{ logs []string }

func (r *nopReporter) Log(s string)    { r.logs = append(r.logs, s) }
func (r *nopReporter) Progress(int)    {}
func (r *nopReporter) Heartbeat()      {}
func (r *nopReporter) Evidence(string) {}

func online(at time.Time) Node {
	return Node{ID: "nod_1", Name: "hazel-tw-01", Fingerprint: "fp-1", State: "active", Connection: "online", ConnectedAt: &at}
}

func svc(h *fakeHosts) (*Service, *fakeGrants, *fakeSteps) {
	g, s := &fakeGrants{}, &fakeSteps{}
	return &Service{Hosts: h, Grants: g, Steps: s, Wait: 50 * time.Millisecond, Poll: time.Millisecond, OffGrace: time.Nanosecond}, g, s
}

func raw(v any) json.RawMessage { b, _ := json.Marshal(v); return b }

func TestBindingMatchesTheExecutor(t *testing.T) {
	// The same values are asserted in agent/crates/privileged/src/action.rs.
	if got := Binding(ModeReboot); got != "eaae0fef3e70f99c9c34f3ada0a3e2aaffd9f2e89d9cce3a25ace4b865d017d7" {
		t.Fatalf("reboot: %s", got)
	}
	if got := Binding(ModePoweroff); got != "837b44c0046970e1fb76d6f743cb636cff5169959c55789974199f835367204e" {
		t.Fatalf("poweroff: %s", got)
	}
}

func TestDraftNamesTheHostAndWhatItCutsOff(t *testing.T) {
	h := &fakeHosts{node: online(t0), boot: []string{"57b7b7e7-2aa5-4632-b0e7-4bd354389af7"}, impact: Impact{
		Jobs:          []ImpactJob{{ID: "job_b", Kind: "compose.deploy"}, {ID: "job_a", Kind: "node.recheck"}},
		Applications:  []ImpactApp{{ID: "unit_1", Name: "shop"}},
		HostsPlatform: "yes"}}
	s, _, _ := svc(h)
	k := PlanKind{S: s}
	if k.Action() != iam.ActionHostWrite || k.Name() != Kind || k.JobKind() != Kind {
		t.Fatalf("kind: %s %s %s", k.Name(), k.JobKind(), k.Action())
	}
	d, err := k.Draft(context.Background(), raw(map[string]string{"nodeId": "nod_1", "mode": "reboot"}))
	if err != nil {
		t.Fatal(err)
	}
	if !d.RequireApproval {
		t.Fatal("restarting a host always needs approval")
	}
	if len(d.Targets) != 1 || d.Targets[0].Scope != (iam.Scope{Kind: iam.ScopeNode, ID: "nod_1"}) || d.Targets[0].Node != "fp-1" || d.Targets[0].NodeName != "hazel-tw-01" {
		t.Fatalf("target: %+v", d.Targets)
	}
	if !strings.Contains(d.Summary, "restart") || !strings.Contains(d.Summary, "hazel-tw-01") {
		t.Fatalf("summary: %q", d.Summary)
	}
	if len(d.Affected) != 1 || d.Affected[0].Name != "shop" || d.Affected[0].Relation != "direct" {
		t.Fatalf("affected: %+v", d.Affected)
	}
	byID := map[string]plans.Check{}
	for _, c := range d.Checks {
		byID[c.ID] = c
	}
	if c := byID["unfinished-jobs"]; c.Status != plans.CheckWarning || len(c.Evidence) != 2 || c.Evidence[0] != "job_a node.recheck" {
		t.Fatalf("unfinished jobs must be listed in a stable order, without their state: %+v", c)
	}
	if c := byID["hosts-platform"]; c.Status != plans.CheckHighRisk {
		t.Fatalf("the server's own host: %+v", c)
	}

	// The same question a moment later, with a job that moved on to another
	// state: the plan reads the same, so an approval stays valid.
	d2, _ := k.Draft(context.Background(), raw(map[string]string{"nodeId": "nod_1", "mode": "reboot"}))
	if string(raw(d)) != string(raw(d2)) {
		t.Fatal("the draft changed without anything on the host changing")
	}
}

func TestDraftRefusesWhatCannotBeDoneOrVerified(t *testing.T) {
	ctx := context.Background()
	for name, params := range map[string]any{
		"no mode":            map[string]string{"nodeId": "nod_1"},
		"halt":               map[string]string{"nodeId": "nod_1", "mode": "halt"},
		"mode with a flag":   map[string]string{"nodeId": "nod_1", "mode": "reboot --force"},
		"no node":            map[string]string{"mode": "reboot"},
		"unknown field":      map[string]any{"nodeId": "nod_1", "mode": "reboot", "force": true},
		"caller's boot id":   map[string]string{"nodeId": "nod_1", "mode": "reboot", "bootIdBefore": "3ae1aba8-396e-41f2-94df-0804f40df66e"},
		"caller's step time": map[string]string{"nodeId": "nod_1", "mode": "reboot", "fingerprint": "fp-x"},
	} {
		s, _, _ := svc(&fakeHosts{node: online(t0), boot: []string{"57b7b7e7-2aa5-4632-b0e7-4bd354389af7"}})
		if _, err := (PlanKind{S: s}).Draft(ctx, raw(params)); !errors.Is(err, plans.ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	s, _, _ := svc(&fakeHosts{nodeErr: ErrNoNode})
	if _, err := (PlanKind{S: s}).Draft(ctx, raw(map[string]string{"nodeId": "nod_x", "mode": "reboot"})); !errors.Is(err, plans.ErrNotFound) || strings.Contains(err.Error(), "nod_x") {
		t.Fatalf("unknown node: %v", err)
	}

	failed := func(h *fakeHosts, mode, id string) {
		t.Helper()
		s, _, _ := svc(h)
		d, err := (PlanKind{S: s}).Draft(ctx, raw(map[string]string{"nodeId": "nod_1", "mode": mode}))
		if err != nil {
			t.Fatalf("%s: %v", id, err)
		}
		for _, c := range d.Checks {
			if c.ID == id && c.Status == plans.CheckFailed {
				return
			}
		}
		t.Fatalf("%s: no failed check in %+v", id, d.Checks)
	}
	off := online(t0)
	off.Connection = "offline"
	failed(&fakeHosts{node: off, boot: []string{"57b7b7e7-2aa5-4632-b0e7-4bd354389af7"}}, ModeReboot, "node-online")
	revoked := online(t0)
	revoked.State = "revoked"
	failed(&fakeHosts{node: revoked, boot: []string{"57b7b7e7-2aa5-4632-b0e7-4bd354389af7"}}, ModeReboot, "node-active")
	// Without a boot time now there is nothing to compare with afterwards.
	failed(&fakeHosts{node: online(t0)}, ModeReboot, "boot-id-known")
	// The lists that say what is cut off must be readable.
	failed(&fakeHosts{node: online(t0), boot: []string{"57b7b7e7-2aa5-4632-b0e7-4bd354389af7"}, impErr: errors.New("down")}, ModeReboot, "impact-readable")
}

func planFor(mode string) *plans.Plan {
	return &plans.Plan{Params: raw(map[string]string{"nodeId": "nod_1", "mode": mode}),
		Targets: []plans.Target{{Key: "node:nod_1", Kind: "node", ID: "nod_1", Name: "hazel-tw-01", Node: "fp-1"}}}
}

func TestJobCarriesTheBootItStartedFrom(t *testing.T) {
	s, _, _ := svc(&fakeHosts{node: online(t0), boot: []string{"57b7b7e7-2aa5-4632-b0e7-4bd354389af7"}})
	req, err := (PlanKind{S: s}).Job(planFor(ModeReboot))
	if err != nil {
		t.Fatal(err)
	}
	var p Params
	if json.Unmarshal(req.Params, &p) != nil || p.BootIDBefore != "57b7b7e7-2aa5-4632-b0e7-4bd354389af7" || p.Fingerprint != "fp-1" || p.Mode != ModeReboot {
		t.Fatalf("params: %s", req.Params)
	}
	if req.Kind != Kind || req.Node != "fp-1" || len(req.Resources) != 1 || req.Resources[0].Kind != "host" || req.Resources[0].ID != "self" || req.Resources[0].Node != "fp-1" {
		t.Fatalf("request: %+v", req)
	}
	// The node was replaced between the plan and its execution.
	other := online(t0)
	other.Fingerprint = "fp-2"
	s, _, _ = svc(&fakeHosts{node: other, boot: []string{"57b7b7e7-2aa5-4632-b0e7-4bd354389af7"}})
	if _, err := (PlanKind{S: s}).Job(planFor(ModeReboot)); !errors.Is(err, plans.ErrPrecheck) {
		t.Fatalf("replaced node: %v", err)
	}
}

func job(mode, before string, started time.Time) *jobs.Job {
	return &jobs.Job{ID: "job_1", Kind: Kind, Node: "fp-1", Requester: "usr_1", StartedAt: &started,
		Params: raw(Params{NodeID: "nod_1", Mode: mode, BootIDBefore: before, Fingerprint: "fp-1"}),
		Steps:  []jobs.Step{{Status: jobs.StepDone, StartedAt: &started}}}
}

func TestExecuteAsksOnceWithAGrantForThatModeOnly(t *testing.T) {
	s, g, steps := svc(&fakeHosts{node: online(t0), boot: []string{"57b7b7e7-2aa5-4632-b0e7-4bd354389af7"}})
	h := Handler{S: s}
	j := job(ModeReboot, "57b7b7e7-2aa5-4632-b0e7-4bd354389af7", t0)
	spec, err := h.Plan(context.Background(), j)
	if err != nil || len(spec) != 1 || spec[0].Retryable || !spec[0].Irreversible || spec[0].Cancellable {
		t.Fatalf("plan: %+v %v (asking twice would restart the host twice)", spec, err)
	}
	if err := h.Execute(context.Background(), j, &j.Steps[0], &nopReporter{}); err != nil {
		t.Fatal(err)
	}
	if len(g.perms) != 1 || g.perms[0] != PermPower || g.binding != Binding(ModeReboot) || g.life > 5*time.Minute {
		t.Fatalf("grant: %v %s %s", g.perms, g.binding, g.life)
	}
	if steps.n != 1 || steps.action.Name != ActionName || steps.action.Version != 1 || steps.action.Params["mode"] != ModeReboot || len(steps.action.Params) != 2 {
		t.Fatalf("action: %+v", steps.action)
	}
	if _, ok := steps.action.Params["grant"].(protocol.ExecutorGrant); !ok {
		t.Fatalf("grant param: %T", steps.action.Params["grant"])
	}

	// Params that did not come through a plan are refused before anything is sent.
	bad := job("halt", "57b7b7e7-2aa5-4632-b0e7-4bd354389af7", t0)
	s, _, steps = svc(&fakeHosts{node: online(t0)})
	var se *jobs.StepError
	if err := (Handler{S: s}).Execute(context.Background(), bad, &bad.Steps[0], &nopReporter{}); !errors.As(err, &se) || !se.NothingChanged || steps.n != 0 {
		t.Fatalf("bad mode: %v sent=%d", err, steps.n)
	}
}

func check(t *testing.T, rep jobs.CompletionReport, name string) jobs.Check {
	t.Helper()
	for _, c := range rep.Checks {
		if c.Name == name {
			return c
		}
	}
	t.Fatalf("no check %q in %+v", name, rep.Checks)
	return jobs.Check{}
}

func TestARestartSucceedsOnlyWhenTheSameNodeComesBackFromANewBoot(t *testing.T) {
	ctx := context.Background()
	const before, after = "57b7b7e7-2aa5-4632-b0e7-4bd354389af7", "3ae1aba8-396e-41f2-94df-0804f40df66e"
	back := t0.Add(40 * time.Second)

	// Back: another boot, a session that began after the request, the same key.
	h := &fakeHosts{node: online(back), boot: []string{before, before, after}}
	s, _, _ := svc(h)
	rep, err := Handler{S: s}.Verify(ctx, job(ModeReboot, before, t0))
	if err != nil || !rep.RequiredPassed() {
		t.Fatalf("came back: %+v %v", rep, err)
	}
	if c := check(t, rep, "restarted"); !strings.Contains(c.Detail, after) || !strings.Contains(c.Detail, before) {
		t.Fatalf("the check names both boots: %+v", c)
	}

	// The agent reconnected (a restart of the agent, a network drop) but the
	// host is in the same boot.
	h = &fakeHosts{node: online(back), boot: []string{before}}
	s, _, _ = svc(h)
	rep, err = Handler{S: s}.Verify(ctx, job(ModeReboot, before, t0))
	if c := check(t, rep, "restarted"); err != nil || c.Passed || !strings.Contains(c.Detail, "did not restart") {
		t.Fatalf("a new session in the same boot is not a restart: %+v %v", c, err)
	}

	// Another boot id, but the session is the one from before the request:
	// the facts on record are not from after the restart.
	h = &fakeHosts{node: online(t0.Add(-time.Hour)), boot: []string{after}}
	s, _, _ = svc(h)
	if rep, _ = (Handler{S: s}).Verify(ctx, job(ModeReboot, before, t0)); rep.RequiredPassed() {
		t.Fatalf("without a new session nothing shows the host went down: %+v", rep)
	}

	// Back, but it no longer says which boot it is in.
	h = &fakeHosts{node: online(back), boot: []string{""}}
	s, _, _ = svc(h)
	if rep, _ = (Handler{S: s}).Verify(ctx, job(ModeReboot, before, t0)); rep.RequiredPassed() {
		t.Fatalf("an unknown boot passed: %+v", rep)
	}

	// Another machine answers under this node id.
	imp := online(back)
	imp.Fingerprint = "fp-2"
	h = &fakeHosts{node: imp, boot: []string{after}}
	s, _, _ = svc(h)
	rep, _ = Handler{S: s}.Verify(ctx, job(ModeReboot, before, t0))
	if rep.RequiredPassed() || check(t, rep, "same-node").Passed {
		t.Fatalf("another key: %+v", rep)
	}

	// Still down when the wait runs out.
	down := online(back)
	down.Connection, down.ConnectedAt = "offline", nil
	h = &fakeHosts{node: down, boot: []string{before}}
	s, _, _ = svc(h)
	rep, _ = Handler{S: s}.Verify(ctx, job(ModeReboot, before, t0))
	if c := check(t, rep, "restarted"); c.Passed || !strings.Contains(c.Detail, "has not come back") {
		t.Fatalf("still down: %+v", c)
	}
}

func TestAPowerOffSucceedsWhenTheNodeGoesAwayAndStaysAway(t *testing.T) {
	ctx := context.Background()
	const boot = "57b7b7e7-2aa5-4632-b0e7-4bd354389af7"
	gone := online(t0)
	gone.Connection, gone.ConnectedAt = "offline", nil
	s, _, _ := svc(&fakeHosts{node: gone})
	rep, err := Handler{S: s}.Verify(ctx, job(ModePoweroff, boot, t0))
	if err != nil || !rep.RequiredPassed() || !strings.Contains(check(t, rep, "powered-off").Detail, "by hand") {
		t.Fatalf("gone: %+v %v", rep, err)
	}
	// Gone, but not for long enough yet: a dropped connection looks the same.
	s, _, _ = svc(&fakeHosts{node: gone})
	s.OffGrace = time.Hour
	recent := job(ModePoweroff, boot, time.Now())
	rep, _ = Handler{S: s}.Verify(ctx, recent)
	if c := check(t, rep, "powered-off"); c.Passed || !strings.Contains(c.Detail, "stays gone") {
		t.Fatalf("gone for a moment must not pass: %+v", c)
	}
	// The agent connected again after the request: the host is up.
	s, _, _ = svc(&fakeHosts{node: online(t0.Add(time.Minute))})
	rep, _ = Handler{S: s}.Verify(ctx, job(ModePoweroff, boot, t0))
	if c := check(t, rep, "powered-off"); c.Passed || !strings.Contains(c.Detail, "not off") {
		t.Fatalf("reconnected: %+v", c)
	}
	// Still answering on the session it had before.
	s, _, _ = svc(&fakeHosts{node: online(t0.Add(-time.Hour))})
	if rep, _ = (Handler{S: s}).Verify(ctx, job(ModePoweroff, boot, t0)); rep.RequiredPassed() {
		t.Fatalf("still online: %+v", rep)
	}
}

// The agent restarted with the host before it could say the step finished:
// its record says "started". That is the expected end of this step, and the
// boot time decides the outcome.
func TestReconcileLeavesTheOutcomeToTheBootID(t *testing.T) {
	s, _, _ := svc(&fakeHosts{node: online(t0)})
	s.Steps = &startedOnly{}
	j := job(ModeReboot, "57b7b7e7-2aa5-4632-b0e7-4bd354389af7", t0)
	rep, err := Handler{S: s}.Reconcile(context.Background(), j, &j.Steps[0])
	if err != nil || !rep.Completed || len(rep.Evidence) == 0 {
		t.Fatalf("started only: %+v %v", rep, err)
	}
	s.Steps = &neverStarted{}
	if rep, _ = (Handler{S: s}).Reconcile(context.Background(), j, &j.Steps[0]); rep.Completed {
		t.Fatalf("a step the agent never began is not completed: %+v", rep)
	}
}

type startedOnly struct{ fakeSteps }

func (*startedOnly) Reconcile(context.Context, *jobs.Job, *jobs.Step) (jobs.StepReport, error) {
	return jobs.StepReport{Started: true}, nil
}

type neverStarted struct{ fakeSteps }

func (*neverStarted) Reconcile(context.Context, *jobs.Job, *jobs.Step) (jobs.StepReport, error) {
	return jobs.StepReport{}, nil
}

// The executor is stopped by systemd before it can answer and the agent's
// report of that reaches Core before the connection drops: the step is not a
// failure, the host's next report decides. Any other failure stays one.
func TestAnExecutorThatWentAwayIsLeftToVerification(t *testing.T) {
	s, _, steps := svc(&fakeHosts{node: online(t0)})
	j := job(ModeReboot, "57b7b7e7-2aa5-4632-b0e7-4bd354389af7", t0)
	steps.err = &jobs.StepError{Code: CodeExecutorWentAway, Summary: "closed without an answer"}
	rep := &nopReporter{}
	if err := (Handler{S: s}).Execute(context.Background(), j, &j.Steps[0], rep); err != nil {
		t.Fatalf("went away: %v", err)
	}
	if len(rep.logs) == 0 || !strings.Contains(rep.logs[len(rep.logs)-1], "went away") {
		t.Fatalf("the log says what happened: %v", rep.logs)
	}
	for _, code := range []string{"EXECUTOR_UNREACHABLE", "EXECUTOR_PERMISSION_DENIED", "NODE_OFFLINE"} {
		steps.err = &jobs.StepError{Code: code, Summary: "no"}
		if err := (Handler{S: s}).Execute(context.Background(), j, &j.Steps[0], &nopReporter{}); err == nil {
			t.Fatalf("%s was taken as the host going down", code)
		}
	}
}

// A host that powers off never reconnects, so nothing would ever reconcile a
// job left unknown by the lost connection: the step ends there and Verify
// decides. Found by powering off a real machine: the job stayed unknown.
func TestALostConnectionAfterTheRequestGoesOnToVerification(t *testing.T) {
	s, _, steps := svc(&fakeHosts{node: online(t0)})
	j := job(ModePoweroff, "57b7b7e7-2aa5-4632-b0e7-4bd354389af7", t0)
	steps.err = jobs.ErrDisconnected
	if err := (Handler{S: s}).Execute(context.Background(), j, &j.Steps[0], &nopReporter{}); err != nil {
		t.Fatalf("lost connection: %v", err)
	}
	// The server itself is stopping: the job must wait to be picked up again.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := (Handler{S: s}).Execute(ctx, j, &j.Steps[0], &nopReporter{}); !errors.Is(err, jobs.ErrDisconnected) {
		t.Fatalf("server stopping: %v", err)
	}
	// Nothing was sent: that is still a failure.
	steps.err = &jobs.StepError{Code: "NODE_OFFLINE", Summary: "not connected", NothingChanged: true}
	if err := (Handler{S: s}).Execute(context.Background(), j, &j.Steps[0], &nopReporter{}); err == nil {
		t.Fatal("a request that was never sent passed")
	}
}

// The server stops while it waits for the host (it runs on the host being
// restarted): that is not the check failing. The job must be left for the
// server that starts next to verify again.
func TestVerifyInterruptedByTheServerStoppingIsNotAFailure(t *testing.T) {
	down := online(t0)
	down.Connection, down.ConnectedAt = "offline", nil
	s, _, _ := svc(&fakeHosts{node: down, boot: []string{"57b7b7e7-2aa5-4632-b0e7-4bd354389af7"}})
	s.Wait = time.Hour
	ctx, cancel := context.WithCancel(context.Background())
	go func() { time.Sleep(20 * time.Millisecond); cancel() }()
	_, err := Handler{S: s}.Verify(ctx, job(ModeReboot, "57b7b7e7-2aa5-4632-b0e7-4bd354389af7", t0))
	if !errors.Is(err, jobs.ErrDisconnected) {
		t.Fatalf("a stopping server must leave the job to be verified again, got %v", err)
	}
}
