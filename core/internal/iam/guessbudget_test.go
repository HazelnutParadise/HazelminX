package iam

import (
	"sync"
	"testing"
	"time"
)

func TestGuessBudgetCountsOnlyWrongGuessesAndStartsAgainAfterTheWindow(t *testing.T) {
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	b := newGuessBudget(3, time.Hour, func() time.Time { return now })
	// Right answers and unjudged attempts use nothing.
	for range 10 {
		g, _ := b.take("u1")
		if g == nil {
			t.Fatal("a guess that was never wrong was refused")
		}
		g.done()
	}
	for i := range 3 {
		g, _ := b.take("u1")
		if g == nil {
			t.Fatalf("guess %d refused before the cap", i)
		}
		g.failed()
		g.failed() // settling twice counts once
		now = now.Add(10 * time.Minute)
	}
	g, wait := b.take("u1")
	// The window began with the first wrong guess, 30 minutes ago.
	if g != nil || wait != 30*time.Minute {
		t.Fatalf("past the cap: %v, wait %v", g, wait)
	}
	// Another account is not affected.
	if g, _ := b.take("u2"); g == nil {
		t.Fatal("another account was refused")
	}
	now = now.Add(31 * time.Minute)
	if g, _ := b.take("u1"); g == nil {
		t.Fatal("still refused after the window")
	}
}

// A burst of guesses sent at the same moment gets no more of them checked
// than sending them one at a time would.
func TestGuessBudgetHoldsUnderABurst(t *testing.T) {
	b := newGuessBudget(30, time.Hour, time.Now)
	var wg sync.WaitGroup
	var mu sync.Mutex
	admitted := 0
	start := make(chan struct{})
	for range 500 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			if g, _ := b.take("u1"); g != nil {
				mu.Lock()
				admitted++
				mu.Unlock()
				g.failed()
			}
		}()
	}
	close(start)
	wg.Wait()
	if admitted != 30 {
		t.Fatalf("%d guesses were checked, cap 30", admitted)
	}
}

func TestGuessBudgetWithoutACapAdmitsEverything(t *testing.T) {
	b := newGuessBudget(0, time.Hour, time.Now)
	for range 100 {
		g, _ := b.take("u1")
		if g == nil {
			t.Fatal("refused without a cap")
		}
		g.failed()
	}
}
