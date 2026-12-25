package nodes

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

func TestRequestSSH(t *testing.T) {
	core := startCore(t, HubOptions{})
	a, n := connect(t, core, agentOpts{caps: []protocol.Capability{{Name: protocol.CapJobs, Version: 1}, {Name: protocol.CapHostSSH, Version: 1}}})
	a.serve(t, func(m any) []any {
		r, ok := m.(*protocol.SSHRequest)
		if !ok {
			return nil
		}
		if r.Name != nil {
			return []any{protocol.SSHUnavailable{Type: protocol.TypeSSHUnavailable, RequestID: r.RequestID, Code: "MEASURE_FAILED", Message: "no account " + *r.Name}}
		}
		return []any{protocol.SSHReportMessage{Type: protocol.TypeSSHReport, RequestID: r.RequestID, Report: protocol.SSHReport{Installed: true,
			Accounts: []protocol.AccountKeys{{Name: "ann", Files: []protocol.KeyFile{}}}}}}
	})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	r, err := core.hub.RequestSSH(ctx, n.fp, testGrant(), nil)
	if err != nil || !r.Installed || r.Accounts[0].Name != "ann" {
		t.Fatalf("%+v %v", r, err)
	}
	name := "bob"
	var u *SSHUnavailableError
	if _, err := core.hub.RequestSSH(ctx, n.fp, testGrant(), &name); !errors.As(err, &u) || u.Message != "no account bob" {
		t.Fatalf("%v", err)
	}
	if _, err := core.hub.RequestSSH(ctx, "nobody", testGrant(), nil); !errors.Is(err, ErrNodeOffline) {
		t.Fatalf("%v", err)
	}
}

func TestRequestSSHNeedsTheCapability(t *testing.T) {
	core := startCore(t, HubOptions{})
	_, n := connect(t, core, agentOpts{caps: ledgerCaps})
	if _, err := core.hub.RequestSSH(context.Background(), n.fp, testGrant(), nil); !errors.Is(err, ErrSSHUnsupported) {
		t.Fatalf("%v", err)
	}
}
