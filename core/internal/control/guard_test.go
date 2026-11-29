package control

import (
	"context"
	"strings"
	"testing"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
)

// T-032 from the old Core's side: once a node refuses its current
// generation it stops sending work to nodes, and says why.
func TestASupersededCoreSendsNoMoreWorkToNodes(t *testing.T) {
	ctx := context.Background()
	s := open(t, nil)
	g := &Guard{Store: s}
	nodeJob := &jobs.Job{Kind: "compose.deploy", Node: "node-a"}
	if e := g.Precheck(ctx, nodeJob); e != nil {
		t.Fatalf("in control, refused: %+v", e)
	}
	if g.Superseded() {
		t.Fatal("superseded before any refusal")
	}
	if !g.OnStale(ctx, "node-a", 1) {
		t.Fatal("a refusal of the current generation was not recognised")
	}
	// It survives a restart: a new guard on the same database loads it.
	if again := (&Guard{Store: s}); again.Load(ctx) != nil || !again.Superseded() || !g.Superseded() {
		t.Fatal("the mark is not kept")
	}
	e := g.Precheck(ctx, nodeJob)
	if e == nil || e.Code != CodeSuperseded || e.Retryable || !e.NothingChanged ||
		!strings.Contains(e.Summary, "node-a") || !strings.Contains(e.Summary, "--take-over-control") {
		t.Fatalf("superseded precheck: %+v", e)
	}
	// Work that stays on Core is not affected.
	if e := g.Precheck(ctx, &jobs.Job{Kind: "list.query"}); e != nil {
		t.Fatalf("Core-side job refused: %+v", e)
	}
	// A second refusal still answers "current".
	if !g.OnStale(ctx, "node-b", 1) {
		t.Fatal("second refusal")
	}
	if need, _, _ := g.NeedsClaim(ctx, "node-c"); need {
		t.Fatal("a superseded Core must not claim nodes")
	}
	// The operator takes over again: work resumes under a new generation.
	if _, _, err := s.TakeOver(ctx); err != nil {
		t.Fatal(err)
	}
	if e := g.Precheck(ctx, nodeJob); e != nil {
		t.Fatalf("after takeover: %+v", e)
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
	if e := g.Precheck(ctx, &jobs.Job{Node: "node-a"}); e != nil {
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
