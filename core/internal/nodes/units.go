package nodes

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"

	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// ErrUnitsUnsupported: the agent did not declare host.units at the version the
// question needs; nothing was sent.
var ErrUnitsUnsupported = errors.New("nodes: agent does not support this host.units version")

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
	v, err := h.askUnits(ctx, nodeID, 1, func(reqID string) any {
		msg := protocol.UnitsRequest{Type: protocol.TypeUnitsRequest, RequestID: reqID, Grant: grant}
		if unit != "" {
			msg.Unit = &unit
		}
		return msg
	})
	if err != nil {
		return nil, err
	}
	m, ok := v.(*protocol.UnitsReport)
	if !ok {
		return nil, fmt.Errorf("nodes: unexpected answer %T to units_request", v)
	}
	return &m.Report, nil
}

// RequestUnitConfig asks node's agent for the files unit's settings come
// from. grant must carry host.services.configure. Results as RequestUnits;
// an agent with host.units v1 is ErrUnitsUnsupported.
func (h *Hub) RequestUnitConfig(ctx context.Context, nodeID string, grant protocol.ExecutorGrant, unit string) (*protocol.UnitConfig, error) {
	v, err := h.askUnits(ctx, nodeID, 2, func(reqID string) any {
		return protocol.UnitConfigRequest{Type: protocol.TypeUnitConfigRequest, RequestID: reqID, Grant: grant, Unit: unit}
	})
	if err != nil {
		return nil, err
	}
	m, ok := v.(*protocol.UnitConfigReport)
	if !ok {
		return nil, fmt.Errorf("nodes: unexpected answer %T to unit_config_request", v)
	}
	return &m.Report, nil
}

// askUnits asks one host.units question.
func (h *Hub) askUnits(ctx context.Context, nodeID string, version int, question func(reqID string) any) (any, error) {
	v, err := h.ask(ctx, nodeID, protocol.CapHostUnits, version, ErrUnitsUnsupported, "unr_", question)
	if m, ok := v.(*protocol.UnitsUnavailable); ok {
		return nil, &UnitsUnavailableError{Code: m.Code, Message: m.Message}
	}
	return v, err
}

// ask sends one question to an agent that declares capability at version, or
// else returns unsupported, and waits for the answer.
func (h *Hub) ask(ctx context.Context, nodeID, capability string, version int, unsupported error, prefix string, question func(reqID string) any) (any, error) {
	s, ok := h.Session(nodeID)
	if !ok {
		return nil, ErrNodeOffline
	}
	if !s.Supports(capability, version) {
		return nil, unsupported
	}
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return nil, err
	}
	reqID := prefix + hex.EncodeToString(b)
	p := &pending{result: make(chan any, 1)}
	if err := s.request(reqID, p, question(reqID)); err != nil {
		return nil, err
	}
	defer s.forget(reqID)
	select {
	case v := <-p.result:
		return v, nil
	case <-s.Done():
		return nil, ErrSessionClosed
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
