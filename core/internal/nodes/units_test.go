package nodes

import (
	"context"
	"errors"
	"testing"

	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

func TestRequestUnits(t *testing.T) {
	core := startCore(t, HubOptions{})
	a, n := connect(t, core, agentOpts{caps: []protocol.Capability{{Name: protocol.CapJobs, Version: 1}, {Name: protocol.CapHostUnits, Version: 1}}})
	a.serve(t, func(m any) []any {
		r, ok := m.(*protocol.UnitsRequest)
		if !ok {
			return nil
		}
		if r.Unit != nil {
			return []any{protocol.UnitsUnavailable{Type: protocol.TypeUnitsUnavailable, RequestID: r.RequestID, Code: "MEASURE_FAILED", Message: "this host has no unit " + *r.Unit}}
		}
		return []any{protocol.UnitsReport{Type: protocol.TypeUnitsReport, RequestID: r.RequestID, Report: protocol.UnitReport{Skipped: 7,
			Units: []protocol.HostUnit{{Name: "a.service", Triggers: []string{}, TriggeredBy: []string{}}}}}}
	})
	r, err := core.hub.RequestUnits(context.Background(), n.fp, testGrant(), "")
	if err != nil || r.Skipped != 7 || r.Units[0].Name != "a.service" {
		t.Fatalf("%+v %v", r, err)
	}
	var u *UnitsUnavailableError
	if _, err := core.hub.RequestUnits(context.Background(), n.fp, testGrant(), "b.service"); !errors.As(err, &u) || u.Message != "this host has no unit b.service" {
		t.Fatalf("%v", err)
	}
	if _, err := core.hub.RequestUnits(context.Background(), "nobody", testGrant(), ""); !errors.Is(err, ErrNodeOffline) {
		t.Fatalf("%v", err)
	}
}

func TestRequestUnitsNeedsTheCapability(t *testing.T) {
	core := startCore(t, HubOptions{})
	_, n := connect(t, core, agentOpts{caps: ledgerCaps})
	if _, err := core.hub.RequestUnits(context.Background(), n.fp, testGrant(), ""); !errors.Is(err, ErrUnitsUnsupported) {
		t.Fatalf("%v", err)
	}
}
