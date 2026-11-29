package hoststorage

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// The grant the agent passes to the privileged executor's disk_health.
const (
	HealthGrantSubject = "system:disk-health"
	// HealthInterval is how old the latest reading may get before a
	// connected node is asked again. Health changes slowly; temperature is
	// the part that moves, and half an hour is enough to see a hot disk.
	HealthInterval = 30 * time.Minute
	// HealthTimeout bounds one request: the executor's round stops after
	// five minutes.
	HealthTimeout = 7 * time.Minute
	// CodeInvalidHealth: the agent's reading failed Core's validation.
	CodeInvalidHealth = "INVALID_HEALTH"
)

// HealthHub asks an agent for a health reading (nodes.Hub implements it).
type HealthHub interface {
	RequestDiskHealth(ctx context.Context, fingerprint string, grant protocol.ExecutorGrant) (*protocol.DiskHealth, error)
}

// HealthProber asks agents for disk health readings and stores them.
type HealthProber struct {
	Store  *Store
	Grants GrantIssuer
	Hub    HealthHub
	// NodeID maps a session fingerprint to its node id.
	NodeID func(ctx context.Context, fingerprint string) (string, error)
	// Timeout bounds one request; default HealthTimeout.
	Timeout time.Duration
	// Interval is how old a reading may be before Due; default
	// HealthInterval.
	Interval time.Duration
	Logger   *slog.Logger
	Now      func() time.Time

	once sync.Once
	mu   sync.Mutex
	busy map[string]bool
}

func (p *HealthProber) defaults() {
	if p.Timeout <= 0 {
		p.Timeout = HealthTimeout
	}
	if p.Interval <= 0 {
		p.Interval = HealthInterval
	}
	if p.Logger == nil {
		p.Logger = slog.Default()
	}
	if p.Now == nil {
		p.Now = time.Now
	}
}

// Probe asks the node behind fingerprint for a reading. One request per
// node runs at a time; a second caller gets ErrBusy.
//
// Expected results:
//   - node offline or session ended: that error, nothing recorded;
//   - agent without host.storage v2: AGENT_UNSUPPORTED recorded;
//   - the agent's disk_health_unavailable: its code and message recorded;
//   - no answer within Timeout: NO_ANSWER recorded;
//   - a reading RecordHealth refuses: INVALID_HEALTH recorded;
//   - otherwise the reading is stored and the failure cleared.
func (p *HealthProber) Probe(ctx context.Context, fingerprint string) error {
	p.once.Do(p.defaults)
	p.mu.Lock()
	if p.busy == nil {
		p.busy = map[string]bool{}
	}
	if p.busy[fingerprint] {
		p.mu.Unlock()
		return ErrBusy
	}
	p.busy[fingerprint] = true
	p.mu.Unlock()
	defer func() { p.mu.Lock(); delete(p.busy, fingerprint); p.mu.Unlock() }()

	nodeID, err := p.NodeID(ctx, fingerprint)
	if err != nil {
		return fmt.Errorf("hoststorage: no node for %s: %w", fingerprint, err)
	}
	grant, err := p.Grants.Issue(HealthGrantSubject, []string{GrantPermission}, GrantLifetime)
	if err != nil {
		return p.fail(ctx, nodeID, CodeGrantFailed, err)
	}
	rctx, cancel := context.WithTimeout(ctx, p.Timeout)
	h, err := p.Hub.RequestDiskHealth(rctx, fingerprint, grant)
	cancel()
	var unavailable *nodes.DiskHealthUnavailableError
	switch {
	case err == nil:
	case errors.Is(err, nodes.ErrNodeOffline), errors.Is(err, nodes.ErrSessionClosed), ctx.Err() != nil:
		return err
	case errors.Is(err, nodes.ErrDiskHealthUnsupported):
		return p.fail(ctx, nodeID, CodeAgentUnsupported, err)
	case errors.As(err, &unavailable):
		return p.fail(ctx, nodeID, unavailable.Code, errors.New(unavailable.Message))
	default:
		return p.fail(ctx, nodeID, CodeNoAnswer, err)
	}
	if err := p.Store.RecordHealth(ctx, nodeID, h); err != nil {
		if errors.Is(err, ErrValidation) {
			return p.fail(ctx, nodeID, CodeInvalidHealth, err)
		}
		return err
	}
	return nil
}

func (p *HealthProber) fail(ctx context.Context, nodeID, code string, err error) error {
	p.Logger.Warn("disk health request failed", "node", nodeID, "code", code, "error", err.Error())
	if rerr := p.Store.RecordHealthError(ctx, nodeID, code, err.Error()); rerr != nil {
		p.Logger.Error("cannot record disk health failure", "node", nodeID, "error", rerr.Error())
	}
	return fmt.Errorf("hoststorage: %s: %w", code, err)
}

// Due reports whether the node needs a new reading: none yet, or the
// latest reading or the latest failure is older than Interval, by Core's
// clock. A failure does not retry sooner, so a host without the executor
// or without smartctl is not asked every few minutes.
func (p *HealthProber) Due(ctx context.Context, nodeID string) (bool, error) {
	p.once.Do(p.defaults)
	h, err := p.Store.DiskHealth(ctx, nodeID)
	if err != nil || h == nil {
		return h == nil, err
	}
	last := time.Time{}
	if h.Read {
		last = h.ReceivedAt
	}
	if h.Error != nil && h.Error.At.After(last) {
		last = h.Error.At
	}
	return p.Now().Sub(last) >= p.Interval, nil
}

// Run checks every connected node every tick and asks those that are Due,
// each on its own goroutine, until ctx ends.
func (p *HealthProber) Run(ctx context.Context, fingerprints func() []string, tick time.Duration) {
	p.once.Do(p.defaults)
	t := time.NewTicker(tick)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			for _, fp := range fingerprints() {
				id, err := p.NodeID(ctx, fp)
				if err != nil {
					continue
				}
				if due, err := p.Due(ctx, id); err != nil || !due {
					continue
				}
				go func() { _ = p.Probe(ctx, fp) }()
			}
		}
	}
}
