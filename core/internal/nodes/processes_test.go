package nodes

import (
	"context"
	"errors"
	"testing"

	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

func TestRequestProcesses(t *testing.T) {
	core := startCore(t, HubOptions{})
	a, n := connect(t, core, agentOpts{caps: []protocol.Capability{{Name: protocol.CapJobs, Version: 1}, {Name: protocol.CapHostProcesses, Version: 1}}})
	a.serve(t, func(m any) []any {
		r, ok := m.(*protocol.ProcessesRequest)
		if !ok {
			return nil
		}
		if r.PID != nil {
			return []any{protocol.ProcessesUnavailable{Type: protocol.TypeProcessesUnavailable, RequestID: r.RequestID, Code: "MEASURE_FAILED", Message: "read /proc"}}
		}
		return []any{protocol.ProcessesReport{Type: protocol.TypeProcessesReport, RequestID: r.RequestID, Report: protocol.ProcessReport{Skipped: 7,
			Processes: []protocol.Process{{Process: protocol.ProcessRef{PID: 42, StartTicks: 7, BootID: "b"}, Name: "x", State: "S"}}}}}
	})
	r, err := core.hub.RequestProcesses(context.Background(), n.fp, testGrant(), nil)
	if err != nil || r.Skipped != 7 || r.Processes[0].Process.PID != 42 {
		t.Fatalf("%+v %v", r, err)
	}
	pid := uint32(42)
	var u *ProcessesUnavailableError
	if _, err := core.hub.RequestProcesses(context.Background(), n.fp, testGrant(), &pid); !errors.As(err, &u) || u.Message != "read /proc" {
		t.Fatalf("%v", err)
	}
	if _, err := core.hub.RequestProcesses(context.Background(), "nobody", testGrant(), nil); !errors.Is(err, ErrNodeOffline) {
		t.Fatalf("%v", err)
	}
}

func TestRequestProcessesNeedsTheCapability(t *testing.T) {
	core := startCore(t, HubOptions{})
	_, n := connect(t, core, agentOpts{caps: ledgerCaps})
	if _, err := core.hub.RequestProcesses(context.Background(), n.fp, testGrant(), nil); !errors.Is(err, ErrProcessesUnsupported) {
		t.Fatalf("%v", err)
	}
}
