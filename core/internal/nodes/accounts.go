package nodes

import (
	"context"
	"errors"
	"fmt"

	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// ErrAccountsUnsupported: the agent did not declare host.accounts; nothing
// was sent.
var ErrAccountsUnsupported = errors.New("nodes: agent does not support host.accounts")

// AccountsUnavailableError is the agent's accounts_unavailable answer.
type AccountsUnavailableError struct {
	Code    string
	Message string
}

func (e *AccountsUnavailableError) Error() string {
	return fmt.Sprintf("agent could not read accounts: %s: %s", e.Code, e.Message)
}

// RequestAccounts asks node's agent for the host's accounts and groups. grant
// must carry host.accounts.read. Expected results are those of
// RequestProcesses, with ErrAccountsUnsupported and *AccountsUnavailableError.
func (h *Hub) RequestAccounts(ctx context.Context, nodeID string, grant protocol.ExecutorGrant) (*protocol.AccountReport, error) {
	v, err := h.askAccounts(ctx, nodeID, grant, nil)
	if err != nil {
		return nil, err
	}
	m, ok := v.(*protocol.AccountsReport)
	if !ok {
		return nil, fmt.Errorf("nodes: unexpected answer %T to accounts_request", v)
	}
	return &m.Report, nil
}

// RequestAccountUse asks what still uses the account called name.
func (h *Hub) RequestAccountUse(ctx context.Context, nodeID string, grant protocol.ExecutorGrant, name string) (*protocol.AccountUse, error) {
	v, err := h.askAccounts(ctx, nodeID, grant, &name)
	if err != nil {
		return nil, err
	}
	m, ok := v.(*protocol.AccountUseReport)
	if !ok {
		return nil, fmt.Errorf("nodes: unexpected answer %T to accounts_request with a name", v)
	}
	return &m.Report, nil
}

func (h *Hub) askAccounts(ctx context.Context, nodeID string, grant protocol.ExecutorGrant, name *string) (any, error) {
	v, err := h.ask(ctx, nodeID, protocol.CapHostAccounts, 1, ErrAccountsUnsupported, "acr_", func(reqID string) any {
		return protocol.AccountsRequest{Type: protocol.TypeAccountsRequest, RequestID: reqID, Grant: grant, Name: name}
	})
	if m, ok := v.(*protocol.AccountsUnavailable); ok {
		return nil, &AccountsUnavailableError{Code: m.Code, Message: m.Message}
	}
	return v, err
}
