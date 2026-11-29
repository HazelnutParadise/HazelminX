package control

import (
	"context"
	"log/slog"
	"sync"
	"sync/atomic"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
)

// CodeSuperseded is the error a node job gets while this Core is superseded.
const CodeSuperseded = "CONTROL_SUPERSEDED"

// Guard connects the control state to the job engine and the step runner.
type Guard struct {
	Store  *Store
	Logger *slog.Logger

	mu     sync.Mutex
	claims map[string]int64 // node → generation already recorded, to skip the write
	// superseded mirrors the stored mark, so that asking on every request
	// costs no query. Only a takeover clears the mark, and that is a start.
	superseded atomic.Bool
}

// Load reads the stored mark into memory. Call it once before use.
func (g *Guard) Load(ctx context.Context) error {
	st, err := g.Store.Current(ctx)
	if err != nil {
		return err
	}
	g.superseded.Store(st.SupersededAt != nil)
	return nil
}

// Superseded reports whether a node has refused this Core's current
// generation.
func (g *Guard) Superseded() bool { return g.superseded.Load() }

func (g *Guard) log() *slog.Logger {
	if g.Logger != nil {
		return g.Logger
	}
	return slog.Default()
}

// Precheck refuses a job that would send work to a node while this Core is
// superseded. Jobs that stay on Core go on.
func (g *Guard) Precheck(ctx context.Context, j *jobs.Job) *jobs.StepError {
	if j.Node == "" {
		return nil
	}
	st, err := g.Store.Current(ctx)
	if err != nil {
		return &jobs.StepError{Code: "CONTROL_STATE_UNREADABLE", Summary: "the control state could not be read, so nothing is sent to the node: " + err.Error(), Retryable: true, NothingChanged: true}
	}
	if st.SupersededAt == nil {
		return nil
	}
	return &jobs.StepError{Code: CodeSuperseded, NothingChanged: true,
		Summary: "another HazelminX server has taken over control of the nodes (first refused by node " + st.SupersededByNode + " at " + st.SupersededAt.UTC().Format("2006-01-02T15:04:05Z") +
			"). This server sends no work to nodes until an operator decides which server is in control and starts it with --take-over-control"}
}

// OnStale is the step runner's hook for a step refused as stale. It marks
// the platform superseded when generation is the current one, and reports
// whether it is.
func (g *Guard) OnStale(ctx context.Context, node string, generation int64) bool {
	hit, err := g.Store.MarkSuperseded(ctx, node, generation)
	if err != nil {
		g.log().Error("control: mark superseded", "error", err, "node", node)
	}
	if hit {
		g.superseded.Store(true)
		g.log().Error("control: a node refused this server's current control generation; another server has taken over. No more work is sent to nodes",
			"node", node, "generation", generation)
		return true
	}
	st, err := g.Store.Current(ctx)
	if err != nil {
		g.log().Error("control: read state", "error", err)
		return false
	}
	if st.Generation == generation {
		g.superseded.Store(st.SupersededAt != nil)
		return true
	}
	return false
}

// OnAccepted is the step runner's hook for a step a node accepted.
func (g *Guard) OnAccepted(ctx context.Context, node string, generation int64) {
	g.mu.Lock()
	if g.claims == nil {
		g.claims = map[string]int64{}
	}
	known := g.claims[node] >= generation
	if !known {
		g.claims[node] = generation
	}
	g.mu.Unlock()
	if known {
		return
	}
	if err := g.Store.RecordClaim(ctx, node, generation); err != nil {
		g.log().Error("control: record claim", "error", err, "node", node)
		g.mu.Lock()
		delete(g.claims, node)
		g.mu.Unlock()
	}
}

// NeedsClaim reports whether node should be sent a read-only step so that
// it journals the current generation: it has not accepted one yet, and this
// Core is not superseded. generation is the current one.
func (g *Guard) NeedsClaim(ctx context.Context, node string) (need bool, generation int64, err error) {
	st, err := g.Store.Current(ctx)
	if err != nil || st.SupersededAt != nil {
		return false, 0, err
	}
	claimed, err := g.Store.Claimed(ctx, node)
	if err != nil {
		return false, 0, err
	}
	return claimed < st.Generation, st.Generation, nil
}
