package jobs

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type testClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *testClock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *testClock) set(t time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = t
}

var (
	noon = time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	from = noon.Add(2 * time.Hour)
	till = noon.Add(4 * time.Hour)
)

func scheduled(id string, res ...ResourceRef) SubmitRequest {
	f, t := from, till
	return SubmitRequest{RequestID: id, Kind: "k", Resources: res, NotBefore: &f, NotAfter: &t}
}

// SYS-003: nothing happens before the window; it survives a restart; then it runs.
func TestAScheduledJobWaitsForItsTimeAcrossARestart(t *testing.T) {
	clk := &testClock{t: noon}
	path := filepath.Join(t.TempDir(), "core.db")
	h := &fakeHandler{kind: "k", steps: simpleSteps(1)}
	env := openEnv(t, path, Options{Clock: clk.now}, h)
	j := env.submit(scheduled("a", ResourceRef{Kind: "db", ID: "1"}))
	got := env.waitState(j.ID, StateQueued)
	if !strings.Contains(got.StateReason, "2026-12-25T14:00:00Z") {
		t.Errorf("reason %q", got.StateReason)
	}
	// Waiting holds nothing: another job on the same resource runs.
	env.waitState(env.submit(SubmitRequest{RequestID: "b", Kind: "k", Resources: j.Resources}).ID, StateSucceeded)
	clk.set(from.Add(-time.Second))
	time.Sleep(100 * time.Millisecond)
	if n := len(h.executedStepsOf(j.ID)); n != 0 {
		t.Fatalf("%d steps ran before the window", n)
	}
	env.close()

	h2 := &fakeHandler{kind: "k", steps: simpleSteps(1)}
	env = openEnv(t, path, Options{Clock: clk.now}, h2)
	time.Sleep(100 * time.Millisecond)
	if got := env.waitState(j.ID, StateQueued); len(h2.executedStepsOf(j.ID)) != 0 || !got.NotBefore.Equal(from) || !got.NotAfter.Equal(till) {
		t.Fatalf("after the restart: %+v", got)
	}
	clk.set(from)
	env.waitState(j.ID, StateSucceeded)
}

func TestAScheduledJobThatMissesItsTimeDoesNothing(t *testing.T) {
	clk := &testClock{t: noon}
	h := &fakeHandler{kind: "k", steps: simpleSteps(1)}
	env := newEnv(t, Options{Clock: clk.now}, h)
	j := env.submit(scheduled("a"))
	env.waitState(j.ID, StateQueued)
	clk.set(till)
	got := env.waitState(j.ID, StateFailed)
	if got.ErrorCode != "WINDOW_MISSED" || !strings.Contains(got.StateReason, "nothing was changed") || len(h.executedStepsOf(j.ID)) != 0 {
		t.Fatalf("%s %q, steps %v", got.ErrorCode, got.StateReason, h.executedStepsOf(j.ID))
	}
}

// Another job holds the host for the whole window: the put-off one does not
// begin after it, though the lock is free by then.
func TestAScheduledJobHeldUpPastItsTimeDoesNothing(t *testing.T) {
	clk := &testClock{t: from}
	release := make(chan struct{})
	h := &fakeHandler{kind: "k", steps: simpleSteps(1), execute: func(ctx context.Context, _ *Job, _ *Step, _ Reporter) error {
		waitOn(ctx, release)
		return nil
	}}
	env := newEnv(t, Options{Clock: clk.now}, h)
	res := ResourceRef{Kind: "db", ID: "1"}
	long := env.submit(SubmitRequest{RequestID: "long", Kind: "k", Resources: []ResourceRef{res}})
	env.waitState(long.ID, StateRunning)
	j := env.submit(scheduled("a", res))
	env.waitState(j.ID, StateQueued)
	clk.set(till)
	got := env.waitState(j.ID, StateFailed)
	close(release)
	env.waitState(long.ID, StateSucceeded)
	if got.ErrorCode != "WINDOW_MISSED" || len(h.executedStepsOf(j.ID)) != 0 {
		t.Fatalf("%s, steps %v", got.ErrorCode, h.executedStepsOf(j.ID))
	}
}

// One that began in time is not cut off when the window ends.
func TestAScheduledJobThatBeganRunsToItsEnd(t *testing.T) {
	clk := &testClock{t: from}
	release := make(chan struct{})
	h := &fakeHandler{kind: "k", steps: simpleSteps(2), execute: func(ctx context.Context, _ *Job, s *Step, _ Reporter) error {
		if s.Name == "step-0" {
			waitOn(ctx, release)
		}
		return nil
	}}
	env := newEnv(t, Options{Clock: clk.now}, h)
	j := env.submit(scheduled("a"))
	env.waitState(j.ID, StateRunning)
	clk.set(till.Add(time.Hour))
	close(release)
	if got := env.waitFinished(j.ID); got.State != StateSucceeded || len(h.executedStepsOf(j.ID)) != 2 {
		t.Fatalf("%s %s", got.State, got.StateReason)
	}
}

func TestAScheduledJobIsLookedAtAgainBeforeItBegins(t *testing.T) {
	clk := &testClock{t: noon}
	h := &fakeHandler{kind: "k", steps: simpleSteps(1)}
	var asked sync.Map
	env := newEnv(t, Options{Clock: clk.now, BeforeScheduled: func(_ context.Context, j *Job) *StepError {
		asked.Store(j.ID, true)
		return &StepError{Code: "APPROVAL_NO_LONGER_VALID", Summary: "gone", NothingChanged: true}
	}}, h)
	j := env.submit(scheduled("a"))
	env.waitState(j.ID, StateQueued)
	env.waitState(env.submit(SubmitRequest{RequestID: "now", Kind: "k"}).ID, StateSucceeded)
	n := 0
	asked.Range(func(any, any) bool { n++; return true })
	if n != 0 {
		t.Fatal("asked before the time, or about a job that is not scheduled")
	}
	clk.set(from)
	if got := env.waitState(j.ID, StateFailed); got.ErrorCode != "APPROVAL_NO_LONGER_VALID" || len(h.executedStepsOf(j.ID)) != 0 {
		t.Fatalf("%s", got.ErrorCode)
	}
}

func TestAScheduledJobCanBeCancelledWhileItWaits(t *testing.T) {
	clk := &testClock{t: noon}
	h := &fakeHandler{kind: "k", steps: simpleSteps(1)}
	env := newEnv(t, Options{Clock: clk.now}, h)
	j := env.submit(scheduled("a"))
	env.waitState(j.ID, StateQueued)
	if _, err := env.engine.Cancel(env.ctx, j.ID); err != nil {
		t.Fatal(err)
	}
	clk.set(from)
	time.Sleep(50 * time.Millisecond)
	if got := env.waitState(j.ID, StateCancelled); len(h.executedStepsOf(got.ID)) != 0 {
		t.Fatal("it ran")
	}
}

func TestAScheduleNeedsBothTimesInOrder(t *testing.T) {
	env := newEnv(t, Options{}, &fakeHandler{kind: "k", steps: simpleSteps(1)})
	for i, r := range []SubmitRequest{{NotBefore: &from}, {NotAfter: &till}, {NotBefore: &till, NotAfter: &from}, {NotBefore: &from, NotAfter: &from}} {
		r.RequestID, r.Kind = "a", "k"
		if _, _, err := env.engine.Submit(env.ctx, r); !errors.Is(err, ErrInvalidRequest) {
			t.Errorf("%d: %v", i, err)
		}
	}
}

// Each look at the store reads a bounded number of jobs, oldest first. Those
// that wait for tonight must not take the places of those that can run now.
func TestScheduledJobsDoNotCrowdOutTheOthers(t *testing.T) {
	clk := &testClock{t: noon}
	env := newEnv(t, Options{Clock: clk.now, PollInterval: 200 * time.Millisecond, MaxReconcileReruns: 1}, &fakeHandler{kind: "k", steps: simpleSteps(1)})
	for i := range maxListed {
		f, l := from, till
		j := &Job{ID: fmt.Sprintf("job_%04d", i), RequestID: fmt.Sprint(i), Kind: "k", State: StateQueued, NotBefore: &f, NotAfter: &l, CreatedAt: noon.Add(-time.Hour), UpdatedAt: noon}
		if err := env.engine.store.CreateJob(env.ctx, j); err != nil {
			t.Fatal(err)
		}
	}
	env.waitState(env.submit(SubmitRequest{RequestID: "now", Kind: "k"}).ID, StateSucceeded)
}

// Nor may they hide, after a restart, a job that was running.
func TestScheduledJobsDoNotHideAnInterruptedOne(t *testing.T) {
	clk := &testClock{t: noon}
	env := newEnv(t, Options{Clock: clk.now, PollInterval: time.Hour}, &fakeHandler{kind: "k", steps: simpleSteps(1)})
	add := func(j *Job) {
		if err := env.engine.store.CreateJob(env.ctx, j); err != nil {
			t.Fatal(err)
		}
	}
	add(&Job{ID: "job_was_running", RequestID: "r", Kind: "k", State: StateRunning, CreatedAt: noon.Add(-2 * time.Hour), UpdatedAt: noon,
		Steps: []Step{{Name: "step-0", Status: StepRunning}}})
	for i := range maxListed {
		f, l := from, till
		add(&Job{ID: fmt.Sprintf("job_%04d", i), RequestID: fmt.Sprint(i), Kind: "k", State: StateQueued, NotBefore: &f, NotAfter: &l, CreatedAt: noon.Add(-time.Hour), UpdatedAt: noon})
	}
	if _, err := env.engine.Recover(env.ctx); err != nil {
		t.Fatal(err)
	}
	env.waitState("job_was_running", StateUnknown)
}
