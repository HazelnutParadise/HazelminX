package nodes

import (
	"context"
	"errors"
	"testing"

	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

func TestRequestUnits(t *testing.T) {
	core := startCore(t, HubOptions{})
	a, n := connect(t, core, agentOpts{caps: []protocol.Capability{{Name: protocol.CapJobs, Version: 1}, {Name: protocol.CapHostUnits, Version: 2}}})
	a.serve(t, func(m any) []any {
		if r, ok := m.(*protocol.UnitConfigRequest); ok {
			if r.Unit == "gone.service" {
				return []any{protocol.UnitsUnavailable{Type: protocol.TypeUnitsUnavailable, RequestID: r.RequestID, Code: "MEASURE_FAILED", Message: "no such unit"}}
			}
			return []any{protocol.UnitConfigReport{Type: protocol.TypeUnitConfigReport, RequestID: r.RequestID, Report: protocol.UnitConfig{Unit: r.Unit, Files: []protocol.UnitFile{}, OwnPath: "/x"}}}
		}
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
	c, err := core.hub.RequestUnitConfig(context.Background(), n.fp, testGrant(), "b.service")
	if err != nil || c.Unit != "b.service" {
		t.Fatalf("%+v %v", c, err)
	}
	if _, err := core.hub.RequestUnitConfig(context.Background(), n.fp, testGrant(), "gone.service"); !errors.As(err, &u) || u.Message != "no such unit" {
		t.Fatalf("%v", err)
	}
}

// An agent from before ticket 022.3 lists units but is never asked for
// settings: it would end the session over a message it does not know.
func TestRequestUnitConfigNeedsVersion2(t *testing.T) {
	core := startCore(t, HubOptions{})
	_, n := connect(t, core, agentOpts{caps: []protocol.Capability{{Name: protocol.CapJobs, Version: 1}, {Name: protocol.CapHostUnits, Version: 1}}})
	if _, err := core.hub.RequestUnitConfig(context.Background(), n.fp, testGrant(), "a.service"); !errors.Is(err, ErrUnitsUnsupported) {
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
