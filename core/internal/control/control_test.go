package control

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/store"
)

func open(t *testing.T, now func() time.Time) *Store {
	t.Helper()
	st, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	return New(st.DB, now)
}

func TestANewPlatformStartsAtGenerationOne(t *testing.T) {
	s := open(t, nil)
	st, err := s.Current(context.Background())
	if err != nil || st.Generation != 1 {
		t.Fatalf("fresh state: %+v %v", st, err)
	}
}

// Two restores of one backup must not end up with the same generation: the
// later takeover is larger because the value is the takeover time.
func TestTakeOverIsLargerEveryTimeEvenFromTheSameStartingPoint(t *testing.T) {
	ctx := context.Background()
	at := time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)
	a := open(t, func() time.Time { return at })
	b := open(t, func() time.Time { return at.Add(time.Hour) })
	_, afterA, err := a.TakeOver(ctx)
	if err != nil {
		t.Fatal(err)
	}
	_, afterB, err := b.TakeOver(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if afterA.Generation != at.Unix() || afterB.Generation <= afterA.Generation {
		t.Fatalf("generations: first %d, later %d", afterA.Generation, afterB.Generation)
	}
	// Twice within the same second still moves forward.
	before, again, err := a.TakeOver(ctx)
	if err != nil || before.Generation != afterA.Generation || again.Generation != afterA.Generation+1 {
		t.Fatalf("second takeover: %+v -> %+v %v", before, again, err)
	}
}

// A clock far in the past cannot move the generation backwards.
func TestTakeOverWithAClockInThePastStillMovesForward(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)
	s := open(t, func() time.Time { return now })
	_, first, _ := s.TakeOver(ctx)
	now = time.Unix(100, 0)
	_, second, err := s.TakeOver(ctx)
	if err != nil || second.Generation != first.Generation+1 {
		t.Fatalf("after a clock jump back: %d -> %d %v", first.Generation, second.Generation, err)
	}
}

func TestOnlyARefusalOfTheCurrentGenerationIsRecordedAndPerNode(t *testing.T) {
	ctx := context.Background()
	s := open(t, nil)
	_, cur, _ := s.TakeOver(ctx)
	// A job stamped before the takeover was refused: that says nothing
	// about who controls the node now.
	if current, err := s.MarkRefused(ctx, "node-a", 1); err != nil || current {
		t.Fatalf("old job's refusal counted: %v %v", current, err)
	}
	if list, _ := s.Refusals(ctx); len(list) != 0 {
		t.Fatalf("refusals: %+v", list)
	}
	if current, err := s.MarkRefused(ctx, "node-a", cur.Generation); err != nil || !current {
		t.Fatalf("refusal of the current generation: %v %v", current, err)
	}
	first, _ := s.Refusals(ctx)
	// Told again: still current, the first time stays on record.
	if current, _ := s.MarkRefused(ctx, "node-a", cur.Generation); !current {
		t.Fatal("second refusal not current")
	}
	again, _ := s.Refusals(ctx)
	if len(first) != 1 || first[0].Node != "node-a" || len(again) != 1 || !again[0].At.Equal(first[0].At) {
		t.Fatalf("refusals: %+v then %+v", first, again)
	}
	// It is the node's own: a claim of another node is untouched by it.
	if err := s.RecordClaim(ctx, "node-b", cur.Generation); err != nil {
		t.Fatal(err)
	}
	if list, _ := s.Refusals(ctx); len(list) != 1 {
		t.Fatalf("refusals after another node's claim: %+v", list)
	}
	// Taking over again: the refusal was of the earlier generation.
	if _, _, err := s.TakeOver(ctx); err != nil {
		t.Fatal(err)
	}
	if list, _ := s.Refusals(ctx); len(list) != 0 {
		t.Fatalf("refusals after a takeover: %+v", list)
	}
}

// A refusal and a claim of the same node live in one row without wiping
// each other.
func TestARefusalKeepsTheNodesClaimAndTheOtherWayRound(t *testing.T) {
	ctx := context.Background()
	s := open(t, nil)
	if err := s.RecordClaim(ctx, "node-a", 1); err != nil {
		t.Fatal(err)
	}
	if current, err := s.MarkRefused(ctx, "node-a", 1); err != nil || !current {
		t.Fatal(current, err)
	}
	if g, _ := s.Claimed(ctx, "node-a"); g != 1 {
		t.Fatalf("claim lost: %d", g)
	}
	if list, _ := s.Refusals(ctx); len(list) != 1 {
		t.Fatalf("refusal lost: %+v", list)
	}
}

func TestClaimsRecordWhatEachNodeHasAccepted(t *testing.T) {
	ctx := context.Background()
	s := open(t, nil)
	if g, err := s.Claimed(ctx, "node-a"); err != nil || g != 0 {
		t.Fatalf("unknown node: %d %v", g, err)
	}
	if err := s.RecordClaim(ctx, "node-a", 7); err != nil {
		t.Fatal(err)
	}
	// An older claim arriving late does not lower it.
	if err := s.RecordClaim(ctx, "node-a", 3); err != nil {
		t.Fatal(err)
	}
	if g, _ := s.Claimed(ctx, "node-a"); g != 7 {
		t.Fatalf("claimed: %d", g)
	}
}

func TestNodeStatusSaysWhereANodeStandsAgainstTheCurrentGeneration(t *testing.T) {
	ctx := context.Background()
	s := open(t, nil)
	if st, err := s.NodeStatus(ctx, "node-a"); err != nil || st.Current != 1 || st.Claimed != 0 || st.RefusedAt != nil {
		t.Fatalf("unknown node: %+v %v", st, err)
	}
	_ = s.RecordClaim(ctx, "node-a", 1)
	_, _ = s.MarkRefused(ctx, "node-b", 1)
	a, _ := s.NodeStatus(ctx, "node-a")
	b, _ := s.NodeStatus(ctx, "node-b")
	if a.Claimed != 1 || a.RefusedAt != nil || b.RefusedAt == nil {
		t.Fatalf("a %+v b %+v", a, b)
	}
	// After a takeover: node-a has not accepted the new generation yet, and
	// node-b's refusal was of the earlier one.
	_, after, _ := s.TakeOver(ctx)
	a, _ = s.NodeStatus(ctx, "node-a")
	b, _ = s.NodeStatus(ctx, "node-b")
	if a.Current != after.Generation || a.Claimed != 1 || b.RefusedAt != nil {
		t.Fatalf("after takeover: a %+v b %+v", a, b)
	}
}
