package iam

import (
	"sync"
	"time"
)

// guessBudget caps how many guessable second-factor answers (six-digit
// codes) are checked for one account in a window, across every source
// (ticket 118, decision 0041). The per-source cool-down bounds one address;
// this bounds an attacker who has many.
//
// It is a window, not a lock: once the window that started with the first
// counted guess is over, the count starts again. Like Limiter it lives in
// memory; a restart clears it, which can only let people in sooner.
type guessBudget struct {
	limit  int
	window time.Duration
	now    func() time.Time

	mu      sync.Mutex
	entries map[string]*guessEntry
}

type guessEntry struct {
	failures    int
	windowStart time.Time
	// pending are guesses admitted and not yet judged; they count as
	// failures that have not happened yet, so a burst gets no more guesses
	// checked than one at a time would.
	pending int
}

func newGuessBudget(limit int, window time.Duration, now func() time.Time) *guessBudget {
	return &guessBudget{limit: limit, window: window, now: now, entries: map[string]*guessEntry{}}
}

// guess is one admitted guess; settle it with failed or done.
type guess struct {
	b       *guessBudget
	key     string
	settled bool
}

// take admits a guess for key, or returns nil and how long until the
// window is over. A limit of zero or less admits everything.
func (b *guessBudget) take(key string) (*guess, time.Duration) {
	if b.limit <= 0 {
		return &guess{}, 0
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	now := b.now()
	e := b.entries[key]
	if e == nil {
		e = &guessEntry{}
		b.entries[key] = e
	}
	if e.failures > 0 && now.Sub(e.windowStart) >= b.window {
		e.failures = 0
	}
	if e.failures+e.pending >= b.limit {
		wait := time.Duration(0)
		if e.failures >= b.limit {
			wait = e.windowStart.Add(b.window).Sub(now)
		}
		// Refused only because of guesses still being judged: they may be
		// right and free the budget, so there is no time to wait for.
		return nil, wait
	}
	e.pending++
	return &guess{b: b, key: key}, 0
}

// failed counts the guess as a wrong one.
func (g *guess) failed() { g.settle(true) }

// done settles the guess without counting it (it was right, or it was
// never judged). Safe to defer next to failed.
func (g *guess) done() { g.settle(false) }

func (g *guess) settle(wrong bool) {
	if g == nil || g.b == nil {
		return
	}
	b := g.b
	b.mu.Lock()
	defer b.mu.Unlock()
	if g.settled {
		return
	}
	g.settled = true
	e := b.entries[g.key]
	if e == nil {
		return
	}
	e.pending--
	if wrong {
		now := b.now()
		if e.failures == 0 || now.Sub(e.windowStart) >= b.window {
			e.failures, e.windowStart = 0, now
		}
		e.failures++
	}
	if e.failures == 0 && e.pending == 0 {
		delete(b.entries, g.key)
	}
}
