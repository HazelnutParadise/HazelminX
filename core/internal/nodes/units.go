package nodes

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"

	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// ErrUnitsUnsupported: the agent did not declare host.units v1; nothing was
// sent.
var ErrUnitsUnsupported = errors.New("nodes: agent does not support host.units v1")

// UnitsUnavailableError is the agent's units_unavailable answer.
type UnitsUnavailableError struct {
	Code    string
	Message string
}

func (e *UnitsUnavailableError) Error() string {
	return fmt.Sprintf("agent could not read systemd units: %s: %s", e.Code, e.Message)
}

// RequestUnits asks node's agent for the host's services and timers, or for
// unit alone when it is not empty. grant must carry host.services.read.
//
// Expected results: no session is ErrNodeOffline and an agent without
// host.units is ErrUnitsUnsupported (nothing sent in either case); the
// agent's units_unavailable is a *UnitsUnavailableError; a session or ctx
// that ends first is ErrSessionClosed or ctx.Err().
func (h *Hub) RequestUnits(ctx context.Context, nodeID string, grant protocol.ExecutorGrant, unit string) (*protocol.UnitReport, error) {
	s, ok := h.Session(nodeID)
	if !ok {
		return nil, ErrNodeOffline
	}
	if !s.Supports(protocol.CapHostUnits, 1) {
		return nil, ErrUnitsUnsupported
	}
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return nil, err
	}
	reqID := "unr_" + hex.EncodeToString(b)
	msg := protocol.UnitsRequest{Type: protocol.TypeUnitsRequest, RequestID: reqID, Grant: grant}
	if unit != "" {
		msg.Unit = &unit
	}
	p := &pending{result: make(chan any, 1)}
	if err := s.request(reqID, p, msg); err != nil {
		return nil, err
	}
	defer s.forget(reqID)
	select {
	case v := <-p.result:
		switch m := v.(type) {
		case *protocol.UnitsReport:
			return &m.Report, nil
		case *protocol.UnitsUnavailable:
			return nil, &UnitsUnavailableError{Code: m.Code, Message: m.Message}
		}
		return nil, fmt.Errorf("nodes: unexpected answer %T to units_request", v)
	case <-s.Done():
		return nil, ErrSessionClosed
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
