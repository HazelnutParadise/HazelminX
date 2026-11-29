package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/api"
	"github.com/HazelnutParadise/hazelminx/core/internal/control"
)

// takeOverControl issues a new control generation when the start asked for
// it, and says on w what changed. Without the flag it only warns when this
// Core has been refused by nodes, since nothing will reach those until
// someone decides.
func takeOverControl(ctx context.Context, s *control.Store, takeOver bool, w io.Writer) error {
	if !takeOver {
		st, err := s.Current(ctx)
		if err != nil {
			return fmt.Errorf("refusing to start, control state: %w", err)
		}
		refused, err := s.Refusals(ctx)
		if err != nil {
			return fmt.Errorf("refusing to start, control state: %w", err)
		}
		if len(refused) > 0 {
			nodes := make([]string, len(refused))
			for i, r := range refused {
				nodes[i] = r.Node
			}
			fmt.Fprintf(w, "hazelminx-core: another HazelminX server has taken over control of %d node(s): %s (first refusal at %s). No work is sent to them. If this server is the one that should be in control, stop the other one and start this one once with --take-over-control\n",
				len(refused), strings.Join(nodes, ", "), refused[0].At.UTC().Format(time.RFC3339))
		}
		slog.Info("control generation", "generation", st.Generation, "nodesRefusing", len(refused))
		return nil
	}
	before, after, err := s.TakeOver(ctx)
	if err != nil {
		return fmt.Errorf("--take-over-control: %w", err)
	}
	fmt.Fprintf(w, "hazelminx-core: took over control: generation %d -> %d. Nodes refuse commands from a server with a lower generation once they have connected to this one. Unfinished jobs submitted before this takeover will be refused by the nodes; submit them again if they are still wanted\n",
		before.Generation, after.Generation)
	slog.Info("control generation", "generation", after.Generation, "previous", before.Generation, "takeover", true)
	return nil
}

// claimNode submits one read-only re-check for a node that has not accepted
// the current control generation yet.
func claimNode(ctx context.Context, g *control.Guard, node string, connectedAt time.Time, submit func(ctx context.Context, fp, requestID string) error) {
	need, generation, err := g.NeedsClaim(ctx, node)
	if err != nil {
		slog.Error("control: read claim", "error", err, "node", node)
		return
	}
	if !need {
		return
	}
	// One request per connection: a re-check that failed is tried again on
	// the next connection, and a duplicate hook call is the same request.
	requestID := fmt.Sprintf("control-claim:%d:%s:%d", generation, node, connectedAt.UnixNano())
	if err := submit(ctx, node, requestID); err != nil {
		slog.Error("control: submit claim re-check", "error", err, "node", node)
	}
}

// platformState reports database-read-only first (nothing can be written at
// all), then control-superseded.
func platformState(db func() *api.PlatformDegradation, g *control.Guard) func() *api.PlatformDegradation {
	return func() *api.PlatformDegradation {
		if d := db(); d != nil {
			return d
		}
		if g.Superseded() {
			return &api.PlatformDegradation{Mode: control.ModeSuperseded, NodeWorkOnly: true}
		}
		return nil
	}
}

// nodeControl answers the node page's question: has this node accepted the
// current control generation, not yet, or refused this server.
func nodeControl(s *control.Store) func(ctx context.Context, fingerprint string) (*api.NodeControl, error) {
	return func(ctx context.Context, fingerprint string) (*api.NodeControl, error) {
		st, err := s.NodeStatus(ctx, fingerprint)
		if err != nil {
			return nil, err
		}
		out := &api.NodeControl{State: api.NodeControlPending, CurrentGeneration: st.Current, ClaimedGeneration: st.Claimed, RefusedAt: st.RefusedAt}
		switch {
		case st.RefusedAt != nil:
			out.State = api.NodeControlRefused
		case st.Claimed >= st.Current:
			out.State = api.NodeControlConfirmed
		}
		return out, nil
	}
}
