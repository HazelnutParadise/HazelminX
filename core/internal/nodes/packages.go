package nodes

import (
	"context"
	"errors"
	"fmt"

	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// ErrPackagesUnsupported: the agent did not declare host.packages; nothing
// was sent.
var ErrPackagesUnsupported = errors.New("nodes: agent does not support host.packages")

// PackagesUnavailableError is the agent's packages_unavailable answer.
type PackagesUnavailableError struct {
	Code    string
	Message string
}

func (e *PackagesUnavailableError) Error() string {
	return fmt.Sprintf("agent could not read packages: %s: %s", e.Code, e.Message)
}

// RequestPackages asks node's agent one question about its packages. grant
// must carry host.packages.read.
//
// Expected results: no session is ErrNodeOffline and an agent without
// host.packages is ErrPackagesUnsupported (nothing sent in either case); the
// agent's packages_unavailable is a *PackagesUnavailableError; a session or
// ctx that ends first is ErrSessionClosed or ctx.Err().
func (h *Hub) RequestPackages(ctx context.Context, nodeID string, grant protocol.ExecutorGrant, q protocol.PackageQuestion) (*protocol.PackagesReport, error) {
	v, err := h.ask(ctx, nodeID, protocol.CapHostPackages, 1, ErrPackagesUnsupported, "pkr_", func(reqID string) any {
		return protocol.PackagesRequest{Type: protocol.TypePackagesRequest, RequestID: reqID, Grant: grant, Question: q}
	})
	if err != nil {
		return nil, err
	}
	switch m := v.(type) {
	case *protocol.PackagesReport:
		return m, nil
	case *protocol.PackagesUnavailable:
		return nil, &PackagesUnavailableError{Code: m.Code, Message: m.Message}
	default:
		return nil, fmt.Errorf("nodes: unexpected answer %T to packages_request", v)
	}
}
