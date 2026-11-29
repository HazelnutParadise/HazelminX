package main

import (
	"bytes"
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/api"
	"github.com/HazelnutParadise/hazelminx/core/internal/config"
	"github.com/HazelnutParadise/hazelminx/core/internal/control"
	"github.com/HazelnutParadise/hazelminx/core/internal/store"
)

func controlStore(t *testing.T, path string) *control.Store {
	t.Helper()
	st, err := store.Open(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	return control.New(st.DB, nil)
}

func TestTakeOverControlIsAFlagAndOffByDefault(t *testing.T) {
	cfg, err := config.Load(nil, func(string) string { return "" })
	if err != nil || cfg.TakeOverControl {
		t.Fatalf("default: %+v %v", cfg.TakeOverControl, err)
	}
	cfg, err = config.Load([]string{"--take-over-control"}, func(string) string { return "" })
	if err != nil || !cfg.TakeOverControl {
		t.Fatalf("flag: %+v %v", cfg.TakeOverControl, err)
	}
}

// A start without the flag never changes the generation, however often.
func TestAStartWithoutTheFlagKeepsTheGeneration(t *testing.T) {
	ctx := context.Background()
	s := controlStore(t, filepath.Join(t.TempDir(), "core.db"))
	var out bytes.Buffer
	for range 3 {
		if err := takeOverControl(ctx, s, false, &out); err != nil {
			t.Fatal(err)
		}
	}
	if g, _ := s.Generation(ctx); g != 1 || out.Len() != 0 {
		t.Fatalf("generation %d, output %q", g, out.String())
	}
}

func TestTakeOverPrintsBothGenerationsAndWhatHappensToOldJobs(t *testing.T) {
	ctx := context.Background()
	s := controlStore(t, filepath.Join(t.TempDir(), "core.db"))
	var out bytes.Buffer
	if err := takeOverControl(ctx, s, true, &out); err != nil {
		t.Fatal(err)
	}
	g, _ := s.Generation(ctx)
	if g <= 1 || g < time.Now().Unix()-5 {
		t.Fatalf("generation after takeover: %d", g)
	}
	for _, want := range []string{"generation 1 -> ", "lower generation", "submit them again"} {
		if !strings.Contains(out.String(), want) {
			t.Fatalf("output lacks %q: %s", want, out.String())
		}
	}
}

// A superseded Core says so at every start until someone takes over.
func TestASupersededStartSaysWhatToDoAndTakeOverClearsIt(t *testing.T) {
	ctx := context.Background()
	s := controlStore(t, filepath.Join(t.TempDir(), "core.db"))
	if current, err := s.MarkRefused(ctx, "node-a", 1); err != nil || !current {
		t.Fatal(current, err)
	}
	var out bytes.Buffer
	if err := takeOverControl(ctx, s, false, &out); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"node-a", "1 node(s)", "No work is sent to them", "--take-over-control"} {
		if !strings.Contains(out.String(), want) {
			t.Fatalf("output lacks %q: %s", want, out.String())
		}
	}
	if err := takeOverControl(ctx, s, true, &out); err != nil {
		t.Fatal(err)
	}
	if list, _ := s.Refusals(ctx); len(list) != 0 {
		t.Fatalf("still refused: %+v", list)
	}
}

func TestANodeIsSentOneClaimPerConnectionUntilItAccepts(t *testing.T) {
	ctx := context.Background()
	s := controlStore(t, filepath.Join(t.TempDir(), "core.db"))
	g := &control.Guard{Store: s}
	var requests []string
	submit := func(_ context.Context, fp, requestID string) error {
		requests = append(requests, fp+" "+requestID)
		return nil
	}
	at := time.Unix(1764410400, 0)
	claimNode(ctx, g, "node-a", at, submit)
	claimNode(ctx, g, "node-a", at, submit) // the hook ran twice for one connection
	claimNode(ctx, g, "node-a", at.Add(time.Minute), submit)
	if len(requests) != 3 || requests[0] != requests[1] || requests[1] == requests[2] || !strings.HasPrefix(requests[0], "node-a control-claim:1:node-a:") {
		t.Fatalf("requests: %q", requests)
	}
	g.OnAccepted(ctx, "node-a", 1)
	claimNode(ctx, g, "node-a", at.Add(2*time.Minute), submit)
	if len(requests) != 3 {
		t.Fatalf("a claimed node was asked again: %q", requests)
	}
	// A failing submit is logged, not fatal.
	claimNode(ctx, g, "node-b", at, func(context.Context, string, string) error { return errors.New("engine stopped") })
	// A node that refused this Core is not claimed; another node still is.
	g.OnStale(ctx, "node-c", 1)
	claimNode(ctx, g, "node-c", at, submit)
	if len(requests) != 3 {
		t.Fatalf("a node that refused this Core was sent a claim: %q", requests)
	}
	claimNode(ctx, g, "node-d", at, submit)
	if len(requests) != 4 {
		t.Fatalf("another node was not claimed: %q", requests)
	}
}

func TestPlatformStateReportsReadOnlyFirstThenSuperseded(t *testing.T) {
	ctx := context.Background()
	s := controlStore(t, filepath.Join(t.TempDir(), "core.db"))
	g := &control.Guard{Store: s}
	var db *api.PlatformDegradation
	state := platformState(func() *api.PlatformDegradation { return db }, g)
	if d := state(); d != nil {
		t.Fatalf("healthy: %+v", d)
	}
	g.OnStale(ctx, "node-a", 1)
	if d := state(); d == nil || d.Mode != control.ModeSuperseded || !d.NodeWorkOnly {
		t.Fatalf("superseded: %+v", d)
	}
	db = &api.PlatformDegradation{Mode: api.PlatformDBReadOnly}
	if d := state(); d == nil || d.Mode != api.PlatformDBReadOnly {
		t.Fatalf("read-only wins: %+v", d)
	}
}

func TestNodeControlStates(t *testing.T) {
	ctx := context.Background()
	s := controlStore(t, filepath.Join(t.TempDir(), "core.db"))
	get := nodeControl(s)
	state := func(node string) string {
		t.Helper()
		c, err := get(ctx, node)
		if err != nil {
			t.Fatal(err)
		}
		return c.State
	}
	if got := state("node-a"); got != api.NodeControlPending {
		t.Fatalf("a node that accepted nothing yet: %s", got)
	}
	_ = s.RecordClaim(ctx, "node-a", 1)
	_, _ = s.MarkRefused(ctx, "node-b", 1)
	if a, b := state("node-a"), state("node-b"); a != api.NodeControlConfirmed || b != api.NodeControlRefused {
		t.Fatalf("a %s b %s", a, b)
	}
	if c, _ := get(ctx, "node-b"); c.RefusedAt == nil || c.CurrentGeneration != 1 {
		t.Fatalf("refused node: %+v", c)
	}
	if _, _, err := s.TakeOver(ctx); err != nil {
		t.Fatal(err)
	}
	if a, b := state("node-a"), state("node-b"); a != api.NodeControlPending || b != api.NodeControlPending {
		t.Fatalf("after takeover: a %s b %s", a, b)
	}
}
