package control

import (
	"context"
	"log/slog"
	"sync"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
)

// CodeSuperseded is the error a job gets when its node has refused this
// Core's current generation.
const CodeSuperseded = "CONTROL_SUPERSEDED"

// Guard connects the control state to the job engine and the step runner.
// It keeps what it needs on every request in memory: refusals change only
// through OnStale, and a takeover is a start.
type Guard struct {
	Store  *Store
	Logger *slog.Logger

	mu      sync.Mutex
	claims  map[string]int64   // node → generation already recorded, to skip the write
	refused map[string]Refusal // nodes that refused the current generation
}

func (g *Guard) log() *slog.Logger {
	if g.Logger != nil {
		return g.Logger
	}
	return slog.Default()
}

// Load reads the stored refusals into memory. Call it once before use.
func (g *Guard) Load(ctx context.Context) error {
	list, err := g.Store.Refusals(ctx)
	if err != nil {
		return err
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	g.refused = map[string]Refusal{}
	for _, r := range list {
		g.refused[r.Node] = r
	}
	return nil
}

// Refused reports whether node has refused this Core's current generation.
func (g *Guard) Refused(node string) (Refusal, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	r, ok := g.refused[node]
	return r, ok
}

// Superseded reports whether any node has refused the current generation.
func (g *Guard) Superseded() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.refused) > 0
}

// Precheck refuses a job for a node that has refused this Core's current
// generation. Other nodes and jobs that stay on Core go on: the answer of
// one node, which may be wrong or hostile, decides only for that node.
func (g *Guard) Precheck(_ context.Context, j *jobs.Job) *jobs.StepError {
	if j.Node == "" {
		return nil
	}
	r, ok := g.Refused(j.Node)
	if !ok {
		return nil
	}
	return &jobs.StepError{Code: CodeSuperseded, NothingChanged: true,
		Summary: "another HazelminX server has taken over control of this node (it refused this server at " + r.At.UTC().Format("2006-01-02T15:04:05Z") +
			"). This server sends it no work until an operator decides which server is in control and starts that one with --take-over-control"}
}

// OnStale is the step runner's hook for a step refused as stale. When
// generation is the current one it records the node as refusing this Core,
// and it reports whether it is.
func (g *Guard) OnStale(ctx context.Context, node string, generation int64) bool {
	current, err := g.Store.MarkRefused(ctx, node, generation)
	if err != nil {
		g.log().Error("control: mark refused", "error", err, "node", node)
		return false
	}
	if !current {
		return false
	}
	g.mu.Lock()
	_, known := g.refused[node]
	if !known {
		if g.refused == nil {
			g.refused = map[string]Refusal{}
		}
		g.refused[node] = Refusal{Node: node, At: g.Store.now().UTC()}
	}
	g.mu.Unlock()
	if !known {
		g.log().Error("control: a node refused this server's current control generation; another server has taken it over. No more work is sent to that node",
			"node", node, "generation", generation)
	}
	return true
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
// it journals the current generation: it has not accepted one yet and has
// not refused this Core. generation is the current one.
func (g *Guard) NeedsClaim(ctx context.Context, node string) (need bool, generation int64, err error) {
	if _, refused := g.Refused(node); refused {
		return false, 0, nil
	}
	st, err := g.Store.Current(ctx)
	if err != nil {
		return false, 0, err
	}
	claimed, err := g.Store.Claimed(ctx, node)
	if err != nil {
		return false, 0, err
	}
	return claimed < st.Generation, st.Generation, nil
}
