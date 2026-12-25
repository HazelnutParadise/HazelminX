package nodes

import (
	"context"
	"errors"
	"fmt"

	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// ErrSSHUnsupported: the agent did not declare host.ssh; nothing was sent.
var ErrSSHUnsupported = errors.New("nodes: agent does not support host.ssh")

// SSHUnavailableError is the agent's ssh_unavailable answer.
type SSHUnavailableError struct {
	Code    string
	Message string
}

func (e *SSHUnavailableError) Error() string {
	return fmt.Sprintf("agent could not read SSH: %s: %s", e.Code, e.Message)
}

// RequestSSH asks node's agent how sshd is set and which public keys open the
// account called name, or every account when name is nil. grant must carry
// host.ssh.read. Expected results are those of RequestProcesses, with
// ErrSSHUnsupported and *SSHUnavailableError.
func (h *Hub) RequestSSH(ctx context.Context, nodeID string, grant protocol.ExecutorGrant, name *string) (*protocol.SSHReport, error) {
	v, err := h.ask(ctx, nodeID, protocol.CapHostSSH, 1, ErrSSHUnsupported, "ssr_", func(reqID string) any {
		return protocol.SSHRequest{Type: protocol.TypeSSHRequest, RequestID: reqID, Grant: grant, Name: name}
	})
	if err != nil {
		return nil, err
	}
	switch m := v.(type) {
	case *protocol.SSHReportMessage:
		return &m.Report, nil
	case *protocol.SSHUnavailable:
		return nil, &SSHUnavailableError{Code: m.Code, Message: m.Message}
	}
	return nil, fmt.Errorf("nodes: unexpected answer %T to ssh_request", v)
}
