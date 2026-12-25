package nodes

import (
	"context"
	"errors"
	"fmt"

	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// ErrProcessesUnsupported: the agent did not declare host.processes; nothing
// was sent.
var ErrProcessesUnsupported = errors.New("nodes: agent does not support host.processes")

// ProcessesUnavailableError is the agent's processes_unavailable answer.
type ProcessesUnavailableError struct {
	Code    string
	Message string
}

func (e *ProcessesUnavailableError) Error() string {
	return fmt.Sprintf("agent could not read processes: %s: %s", e.Code, e.Message)
}

// RequestProcesses asks node's agent for the host's processes, or for the one
// that has pid now when it is not nil. grant must carry host.processes.read.
//
// Expected results: no session is ErrNodeOffline and an agent without
// host.processes is ErrProcessesUnsupported (nothing sent in either case);
// the agent's processes_unavailable is a *ProcessesUnavailableError; a
// session or ctx that ends first is ErrSessionClosed or ctx.Err().
func (h *Hub) RequestProcesses(ctx context.Context, nodeID string, grant protocol.ExecutorGrant, pid *uint32) (*protocol.ProcessReport, error) {
	v, err := h.ask(ctx, nodeID, protocol.CapHostProcesses, 1, ErrProcessesUnsupported, "prr_", func(reqID string) any {
		return protocol.ProcessesRequest{Type: protocol.TypeProcessesRequest, RequestID: reqID, Grant: grant, PID: pid}
	})
	if err != nil {
		return nil, err
	}
	switch m := v.(type) {
	case *protocol.ProcessesReport:
		return &m.Report, nil
	case *protocol.ProcessesUnavailable:
		return nil, &ProcessesUnavailableError{Code: m.Code, Message: m.Message}
	default:
		return nil, fmt.Errorf("nodes: unexpected answer %T to processes_request", v)
	}
}
