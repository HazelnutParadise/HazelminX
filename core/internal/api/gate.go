package api

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
)

// PlatformDegradation is a platform-level degraded mode (addendum 03 機制四):
// "database-read-only", "data-disk-low", … AllowKinds are the job kinds
// still accepted in this mode (cleanup and move kinds when the disk is low).
// PlatformDBReadOnly is the degraded mode in which the platform database
// takes no writes.
const PlatformDBReadOnly = "database-read-only"

type PlatformDegradation struct {
	Mode       string
	AllowKinds []string
	// NodeWorkOnly marks a mode in which only work sent to nodes is
	// refused, by the job engine's precheck with its own reason
	// (control-superseded). Requests are not refused here by kind.
	NodeWorkOnly bool
}

// SetPlatformState installs the platform degradation probe. Ticket 017
// connects it to the store write probe and the disk monitor.
func (s *Server) SetPlatformState(f func() *PlatformDegradation) { s.platform = f }

// WritableProbe is what DatabaseWriteProbe asks: nil when the platform
// database takes writes.
type WritableProbe func(ctx context.Context) error

// DatabaseWriteProbe turns a write probe of the platform database into a
// platform-state function for SetPlatformState: while the probe fails the
// platform is in database-read-only. The answer is kept for ttl, so a burst
// of requests costs one probe; a probe that times out leaves the earlier
// answer in place. now may be nil for time.Now.
func DatabaseWriteProbe(probe WritableProbe, ttl time.Duration, now func() time.Time) func() *PlatformDegradation {
	if now == nil {
		now = time.Now
	}
	var mu sync.Mutex
	var checked time.Time
	var degraded bool
	return func() *PlatformDegradation {
		mu.Lock()
		defer mu.Unlock()
		if t := now(); checked.IsZero() || t.Sub(checked) >= ttl {
			// A probe that ran out of time says the writer connection is busy
			// (a long transaction), not that the database refuses writes: the
			// earlier answer stands.
			if err := probe(context.Background()); !errors.Is(err, context.DeadlineExceeded) {
				degraded = err != nil
			}
			checked = t
		}
		if degraded {
			return &PlatformDegradation{Mode: PlatformDBReadOnly}
		}
		return nil
	}
}

// selfGated are the routes whose handlers call writeBlockers themselves and
// have answers of their own to give while degraded, keyed like gin's
// "METHOD FullPath".
var selfGated = map[string]bool{
	"POST /management/v1/jobs":                     true,
	"POST /management/v1/list-queries":             true,
	"POST /management/v1/change-plans":             true,
	"POST /management/v1/change-plans/:id/execute": true,
	"POST /management/v1/confirmations/:id":        true,
}

// readOnlyGate refuses every state-changing request of the authenticated
// API while the platform database takes no writes, with PLATFORM_DEGRADED
// (addendum 03 機制四, T-160) instead of whatever error the failed write
// would have surfaced as. Reads go on working. Other degraded modes are not
// blanket refusals: routes that submit work ask writeBlockers, which knows
// which kinds a mode still accepts.
//
// Routes in selfGated are left to their handlers, which already
// ask writeBlockers and have answers of their own to give while degraded: a
// request that was accepted earlier still replays its job, and a dryRun
// lists every blocker instead of failing on the first.
func (s *Server) readOnlyGate() gin.HandlerFunc {
	return func(c *gin.Context) {
		switch c.Request.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			c.Next()
			return
		}
		if selfGated[c.Request.Method+" "+c.FullPath()] {
			c.Next()
			return
		}
		if s.platform != nil {
			if d := s.platform(); d != nil && d.Mode == PlatformDBReadOnly {
				e := newError(CodePlatformDegraded, "the platform database is read-only; nothing can be changed until it recovers")
				e.Details = map[string]any{"mode": d.Mode}
				respond(c, e)
				return
			}
		}
		c.Next()
	}
}

// writeBlockers collects every refusal for a write of kind that touches res
// on a resource in state st (51.1): platform degradation, the resource's own
// write gate and pending ROB-010 confirmations. The caller picks the one to
// send with pickBlocking, or lists them all in a dryRun preview.
func (s *Server) writeBlockers(ctx context.Context, kind string, st ResourceState, res []jobs.ResourceRef) ([]apiError, error) {
	var out []apiError
	if s.platform != nil {
		if d := s.platform(); d != nil && !d.NodeWorkOnly && !slices.Contains(d.AllowKinds, kind) {
			e := newError(CodePlatformDegraded, "the platform is degraded ("+d.Mode+"); this operation is not available until it recovers")
			e.Details = map[string]any{"mode": d.Mode}
			out = append(out, e)
		}
	}
	if s.confirm != nil && len(res) > 0 && st.PendingConfirmation == "" {
		p, err := s.confirm.PendingFor(ctx, res)
		if err != nil {
			return nil, err
		}
		if p != nil {
			e := newError(CodeConfirmRequired, "a change on the same resource is waiting for its operator's confirmation; try again after it is confirmed or reverted")
			// The confirmation id stays out: only its operator may see it.
			e.Details = map[string]any{"expiresAt": p.ExpiresAt.UTC().Format(time.RFC3339)}
			e.RetryAfter = max(1, int(time.Until(p.ExpiresAt).Seconds())+1)
			out = append(out, e)
		}
	}
	out = append(out, WriteBlockers(st)...)
	return out, nil
}
