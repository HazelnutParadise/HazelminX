package jobs

import (
	"context"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/store"
)

type countingStore struct {
	Store
	lists atomic.Int64
}

func (s *countingStore) ListJobs(ctx context.Context, o ListOptions) ([]*Job, error) {
	s.lists.Add(1)
	return s.Store.ListJobs(ctx, o)
}

// A job that cannot start yet waits for the next poll or for a job that
// ends. It does not wake the dispatcher itself, which would keep a processor
// and the database busy for as long as it waits.
func TestAWaitingJobDoesNotKeepTheDispatcherBusy(t *testing.T) {
	release := make(chan struct{})
	h := &fakeHandler{kind: "k", steps: simpleSteps(1), execute: func(ctx context.Context, _ *Job, _ *Step, _ Reporter) error {
		waitOn(ctx, release)
		return nil
	}}
	ctx, stop := context.WithCancel(context.Background())
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	cs := &countingStore{Store: NewSQLStore(st.DB)}
	env := &testEnv{t: t, ctx: ctx, cancel: stop, st: st, engine: New(cs, Options{PollInterval: time.Hour})}
	if err := env.engine.Register(h); err != nil {
		t.Fatal(err)
	}
	env.engine.Start(ctx)
	t.Cleanup(env.close)
	res := []ResourceRef{{Kind: "db", ID: "1"}}
	submit := func(id string) string {
		j, _, err := env.engine.Submit(env.ctx, SubmitRequest{RequestID: id, Kind: "k", Resources: res})
		if err != nil {
			t.Fatal(err)
		}
		return j.ID
	}
	in := func(s State) func(*Job) bool { return func(j *Job) bool { return j.State == s } }
	a := submit("a")
	if _, err := env.engine.Wait(env.ctx, a, in(StateRunning)); err != nil {
		t.Fatal(err)
	}
	b := submit("b")
	if _, err := env.engine.Wait(env.ctx, b, in(StateQueued)); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	before := cs.lists.Load()
	time.Sleep(300 * time.Millisecond)
	if n := cs.lists.Load() - before; n > 3 {
		t.Errorf("the dispatcher looked %d times in 0.3 s for one waiting job", n)
	}
	// The end of the first still starts the second at once.
	close(release)
	soon, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if _, err := env.engine.Wait(soon, b, in(StateSucceeded)); err != nil {
		t.Fatalf("the waiting job never ran: %v", err)
	}
}
