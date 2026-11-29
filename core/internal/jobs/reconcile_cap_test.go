package jobs

import (
	"context"
	"strings"
	"testing"
)

// A node that can record a step's start but never its end (almost no disk
// space left) used to have the same retryable step re-run on every
// reconciliation, forever (ticket 124). After the limit the job stops in
// needs_attention and says why. The count lives in the job record, so a Core
// restart in the middle does not reset it.
func TestReconcileStopsRerunningAStepThatNeverRecordsItsEnd(t *testing.T) {
	steps := []StepSpec{{Name: "write", Retryable: true}}
	neverEnds := func(ctx context.Context, j *Job, s *Step, rep Reporter) error { return ErrDisconnected }
	h := &fakeHandler{kind: "k", steps: steps, execute: neverEnds}
	env := newEnv(t, Options{MaxReconcileReruns: 3}, h)
	j := env.submit(SubmitRequest{RequestID: "never-ends", Kind: "k", Resources: []ResourceRef{{Kind: "database", ID: "d"}}})
	env.waitState(j.ID, StateUnknown)

	started := []StepReport{{Index: 0, Started: true, Evidence: []string{"agent://journal/never-ends"}}}
	rerun := func(env *testEnv, want int) {
		t.Helper()
		rec, err := env.engine.Reconcile(env.ctx, j.ID, started)
		if err != nil {
			t.Fatal(err)
		}
		if rec.State != StateRunning || rec.Steps[0].ReconcileReruns != want {
			t.Fatalf("re-run %d: state %s, count %d", want, rec.State, rec.Steps[0].ReconcileReruns)
		}
		env.waitState(j.ID, StateUnknown)
	}
	rerun(env, 1)
	rerun(env, 2)

	// Core restarts between reconciliations.
	env.close()
	h2 := &fakeHandler{kind: "k", steps: steps, execute: neverEnds}
	env2 := openEnv(t, env.path, Options{MaxReconcileReruns: 3}, h2)
	if rec, _ := env2.engine.Get(env2.ctx, j.ID); rec.State != StateUnknown || rec.Steps[0].ReconcileReruns != 2 {
		t.Fatalf("after restart: state %s, count %d", rec.State, rec.Steps[0].ReconcileReruns)
	}
	rerun(env2, 3)

	rec, err := env2.engine.Reconcile(env2.ctx, j.ID, started)
	if err != nil {
		t.Fatal(err)
	}
	if rec.State != StateNeedsAttention || rec.ErrorCode != "RECONCILE_RERUN_LIMIT" {
		t.Fatalf("over the limit: state %s code %q (%s)", rec.State, rec.ErrorCode, rec.StateReason)
	}
	if !strings.Contains(rec.StateReason, `"write"`) || !strings.Contains(rec.StateReason, "again 3 times") {
		t.Fatalf("the reason must name the step and the count: %q", rec.StateReason)
	}
	d := rec.Diagnostics
	if d == nil || len(d.Residue) == 0 || len(d.SuggestedActions) == 0 || len(d.Evidence) == 0 {
		t.Fatalf("needs_attention must carry residue, evidence and what to do: %+v", d)
	}
	if got := len(h.executedStepsOf(j.ID)) + len(h2.executedStepsOf(j.ID)); got != 4 {
		t.Fatalf("the step ran %d times, want the first run plus 3 re-runs", got)
	}
	// The job is over: it holds no lock, and reconciling it again is refused.
	other := env2.submit(SubmitRequest{RequestID: "other", Kind: "k", Resources: []ResourceRef{{Kind: "database", ID: "d"}}})
	env2.waitState(other.ID, StateUnknown)
	if _, err := env2.engine.Reconcile(env2.ctx, j.ID, started); err == nil {
		t.Fatal("a job in needs_attention must not be reconciled again")
	}
}

// A step that was re-run and then finished normally is not penalised: the
// count only matters while the end keeps going missing.
func TestReconcileRerunThatFinishesSucceeds(t *testing.T) {
	calls := 0
	h := &fakeHandler{kind: "k", steps: []StepSpec{{Name: "write", Retryable: true}},
		execute: func(ctx context.Context, j *Job, s *Step, rep Reporter) error {
			calls++
			if calls <= 3 {
				return ErrDisconnected
			}
			return nil
		}}
	env := newEnv(t, Options{MaxReconcileReruns: 3}, h)
	j := env.submit(SubmitRequest{RequestID: "ends-late", Kind: "k"})
	for i := 0; i < 3; i++ {
		env.waitState(j.ID, StateUnknown)
		if _, err := env.engine.Reconcile(env.ctx, j.ID, []StepReport{{Index: 0, Started: true}}); err != nil {
			t.Fatal(err)
		}
	}
	if done := env.waitState(j.ID, StateSucceeded, StateNeedsAttention, StateFailed); done.State != StateSucceeded {
		t.Fatalf("state %s (%s)", done.State, done.StateReason)
	}
}

// The limit also covers the "never began" answer: an executor whose record
// says the step did not start, every time, would otherwise have the step
// (retryable or not) run again without end.
func TestReconcileStopsRerunningAStepTheExecutorSaysNeverBegan(t *testing.T) {
	h := &fakeHandler{kind: "k", steps: []StepSpec{{Name: "format", Irreversible: true}},
		execute: func(ctx context.Context, j *Job, s *Step, rep Reporter) error { return ErrDisconnected }}
	env := newEnv(t, Options{MaxReconcileReruns: 3}, h)
	j := env.submit(SubmitRequest{RequestID: "never-began", Kind: "k"})
	var rec *Job
	for i := 0; i < 10; i++ {
		env.waitState(j.ID, StateUnknown, StateNeedsAttention)
		var err error
		if rec, err = env.engine.Reconcile(env.ctx, j.ID, []StepReport{{Index: 0, Started: false}}); err != nil {
			break
		}
		if rec.State == StateNeedsAttention {
			break
		}
	}
	if rec == nil || rec.State != StateNeedsAttention || rec.ErrorCode != "RECONCILE_RERUN_LIMIT" {
		t.Fatalf("state %v, ran %d times", rec, len(h.executedStepsOf(j.ID)))
	}
	if got := len(h.executedStepsOf(j.ID)); got != 4 {
		t.Fatalf("the step ran %d times, want 4", got)
	}
}
