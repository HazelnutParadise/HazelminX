package main

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/composedeploy"
	"github.com/HazelnutParadise/hazelminx/core/internal/hostmetrics"
	"github.com/HazelnutParadise/hazelminx/core/internal/hostpower"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

func TestPowerHostsReadTheRegistryFactsAndDeployments(t *testing.T) {
	ctx := context.Background()
	at := time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)
	boot := "57b7b7e7-2aa5-4632-b0e7-4bd354389af7"
	var facts *hostmetrics.Facts
	var listErr error
	p := powerHosts{machineID: "m-1\n",
		node: func(_ context.Context, id string) (nodereg.Node, error) {
			if id != "nod_1" {
				return nodereg.Node{}, nodereg.ErrNotFound
			}
			return nodereg.Node{ID: "nod_1", Name: "hazel", Fingerprint: "fp", MachineID: "m-1", State: nodereg.StateActive,
				Connection: nodereg.Connection{State: nodereg.ConnOnline, ConnectedAt: &at}}, nil
		},
		facts: func(context.Context, string) (*hostmetrics.Facts, error) { return facts, nil },
		jobs: func(context.Context, string) ([]*jobs.Job, error) {
			return []*jobs.Job{{ID: "job_1", Kind: "compose.deploy", State: jobs.StateRunning}}, listErr
		},
		apps: func(context.Context, string) ([]composedeploy.OnNode, error) {
			return []composedeploy.OnNode{{UnitID: "unit_1", ComposeProject: "shop"}}, nil
		}}

	if _, err := p.Node(ctx, "nod_x"); !errors.Is(err, hostpower.ErrNoNode) {
		t.Fatalf("unknown node: %v", err)
	}
	n, err := p.Node(ctx, "nod_1")
	if err != nil || n.Fingerprint != "fp" || n.State != "active" || n.Connection != "online" || n.ConnectedAt == nil || !n.ConnectedAt.Equal(at) {
		t.Fatalf("node: %+v %v", n, err)
	}
	// No facts yet, facts from an agent that sends no boot id, a boot id
	// that could not be read, then a boot id.
	if b, err := p.BootID(ctx, "nod_1"); b != "" || err != nil {
		t.Fatalf("no facts: %q %v", b, err)
	}
	facts = &hostmetrics.Facts{}
	if b, _ := p.BootID(ctx, "nod_1"); b != "" {
		t.Fatalf("an older agent: %q", b)
	}
	facts.Facts.BootID = &protocol.Fact[string]{Source: "/proc/sys/kernel/random/boot_id"}
	if b, _ := p.BootID(ctx, "nod_1"); b != "" {
		t.Fatalf("an unreadable boot id: %q", b)
	}
	facts.Facts.BootID.Value = &boot
	if b, _ := p.BootID(ctx, "nod_1"); b != boot {
		t.Fatalf("boot id: %q", b)
	}
	// A node can send anything in that field.
	for _, bad := range []string{"", "x", "<script>alert(1)</script>", "57b7b7e7\n\x1b[31m", "57b7b7e7 2aa5", string(make([]byte, 200))} {
		v := bad
		facts.Facts.BootID.Value = &v
		if b, _ := p.BootID(ctx, "nod_1"); b != "" {
			t.Fatalf("%q was taken as a boot id", bad)
		}
	}
	facts.Facts.BootID.Value = &boot
	imp, err := p.Impact(ctx, "nod_1")
	if err != nil || imp.HostsPlatform != "yes" || len(imp.Jobs) != 1 || imp.Jobs[0] != (hostpower.ImpactJob{ID: "job_1", Kind: "compose.deploy"}) ||
		len(imp.Applications) != 1 || imp.Applications[0] != (hostpower.ImpactApp{ID: "unit_1", Name: "shop"}) {
		t.Fatalf("impact: %+v %v", imp, err)
	}
	p.machineID = "m-2"
	if imp, _ = p.Impact(ctx, "nod_1"); imp.HostsPlatform != "no" {
		t.Fatalf("another machine: %+v", imp)
	}
	p.machineID = ""
	if imp, _ = p.Impact(ctx, "nod_1"); imp.HostsPlatform != "unknown" {
		t.Fatalf("unknown machine: %+v", imp)
	}
	// A list that cannot be read is an error, not an empty impact.
	listErr = errors.New("down")
	if _, err := p.Impact(ctx, "nod_1"); err == nil {
		t.Fatal("unreadable jobs must fail")
	}
}
