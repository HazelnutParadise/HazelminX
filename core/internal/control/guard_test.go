package control

import (
	"context"
	"strings"
	"testing"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
)

// T-032 from the old Core's side: once a node refuses its current
// generation it sends that node no more work, and says why.
func TestACoreSendsNoMoreWorkToANodeThatRefusedIt(t *testing.T) {
	ctx := context.Background()
	s := open(t, nil)
	g := &Guard{Store: s}
	if err := g.Load(ctx); err != nil {
		t.Fatal(err)
	}
	job := &jobs.Job{Kind: "compose.deploy", Node: "node-a"}
	if e := g.Precheck(ctx, job); e != nil || g.Superseded() {
		t.Fatalf("in control, refused: %+v", e)
	}
	if !g.OnStale(ctx, "node-a", 1) {
		t.Fatal("a refusal of the current generation was not recognised")
	}
	e := g.Precheck(ctx, job)
	if e == nil || e.Code != CodeSuperseded || e.Retryable || !e.NothingChanged || !strings.Contains(e.Summary, "--take-over-control") {
		t.Fatalf("precheck for the refusing node: %+v", e)
	}
	if !g.Superseded() {
		t.Fatal("the platform does not show it")
	}
	// It survives a restart: a new guard on the same database loads it.
	again := &Guard{Store: s}
	if err := again.Load(ctx); err != nil || again.Precheck(ctx, job) == nil {
		t.Fatalf("the refusal is not kept: %v", err)
	}
	// Work that stays on Core is not affected.
	if e := g.Precheck(ctx, &jobs.Job{Kind: "list.query"}); e != nil {
		t.Fatalf("Core-side job refused: %+v", e)
	}
	if need, _, _ := g.NeedsClaim(ctx, "node-a"); need {
		t.Fatal("a node that refused this Core must not be claimed")
	}
	// The operator takes over again: a new guard, as after the restart.
	if _, _, err := s.TakeOver(ctx); err != nil {
		t.Fatal(err)
	}
	after := &Guard{Store: s}
	if err := after.Load(ctx); err != nil || after.Precheck(ctx, job) != nil || after.Superseded() {
		t.Fatalf("after takeover: %v", err)
	}
}

// One node's answer decides only for that node. A node that is wrong or
// hostile cannot stop work for the others by answering "stale".
func TestOneNodesRefusalDoesNotStopWorkForOtherNodes(t *testing.T) {
	ctx := context.Background()
	g := &Guard{Store: open(t, nil)}
	g.OnStale(ctx, "compromised-node", 1)
	if e := g.Precheck(ctx, &jobs.Job{Kind: "compose.deploy", Node: "healthy-node"}); e != nil {
		t.Fatalf("work for healthy-node refused because compromised-node said STALE: %s", e.Code)
	}
	if need, gen, err := g.NeedsClaim(ctx, "healthy-node"); err != nil || !need || gen != 1 {
		t.Fatalf("healthy-node is no longer claimed: %v %d %v", need, gen, err)
	}
	if e := g.Precheck(ctx, &jobs.Job{Node: "compromised-node"}); e == nil {
		t.Fatal("the refusing node still gets work")
	}
}

// A restored database holds unfinished jobs stamped before the takeover.
// Nodes refuse them; that must not look like being superseded.
func TestARefusedJobFromBeforeTheTakeoverDoesNotSupersede(t *testing.T) {
	ctx := context.Background()
	s := open(t, nil)
	g := &Guard{Store: s}
	if _, _, err := s.TakeOver(ctx); err != nil {
		t.Fatal(err)
	}
	if g.OnStale(ctx, "node-a", 1) {
		t.Fatal("an old job's refusal was read as a takeover by someone else")
	}
	if e := g.Precheck(ctx, &jobs.Job{Node: "node-a"}); e != nil || g.Superseded() {
		t.Fatalf("refused: %+v", e)
	}
}

func TestANodeIsClaimedOncePerGeneration(t *testing.T) {
	ctx := context.Background()
	s := open(t, nil)
	g := &Guard{Store: s}
	need, gen, err := g.NeedsClaim(ctx, "node-a")
	if err != nil || !need || gen != 1 {
		t.Fatalf("new node: %v %d %v", need, gen, err)
	}
	g.OnAccepted(ctx, "node-a", 1)
	g.OnAccepted(ctx, "node-a", 1)
	if need, _, _ := g.NeedsClaim(ctx, "node-a"); need {
		t.Fatal("claimed node asked again")
	}
	_, after, _ := s.TakeOver(ctx)
	if need, gen, _ := g.NeedsClaim(ctx, "node-a"); !need || gen != after.Generation {
		t.Fatalf("after takeover: %v %d", need, gen)
	}
	// A step of an old job accepted late does not count as the new claim.
	g.OnAccepted(ctx, "node-a", 1)
	if need, _, _ := g.NeedsClaim(ctx, "node-a"); !need {
		t.Fatal("old generation counted as the new claim")
	}
	g.OnAccepted(ctx, "node-a", after.Generation)
	if need, _, _ := g.NeedsClaim(ctx, "node-a"); need {
		t.Fatal("still unclaimed")
	}
}
