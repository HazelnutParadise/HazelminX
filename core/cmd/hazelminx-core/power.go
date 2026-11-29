package main

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/HazelnutParadise/hazelminx/core/internal/composedeploy"
	"github.com/HazelnutParadise/hazelminx/core/internal/hostmetrics"
	"github.com/HazelnutParadise/hazelminx/core/internal/hostpower"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
)

// powerHosts answers hostpower's questions from the node registry, the host
// facts and the deployment records.
type powerHosts struct {
	node  func(ctx context.Context, id string) (nodereg.Node, error)
	facts func(ctx context.Context, id string) (*hostmetrics.Facts, error)
	jobs  func(ctx context.Context, id string) ([]*jobs.Job, error)
	apps  func(ctx context.Context, id string) ([]composedeploy.OnNode, error)
	// machineID is this server's own machine-id, "" when unknown.
	machineID string
}

func (p powerHosts) Node(ctx context.Context, id string) (hostpower.Node, error) {
	n, err := p.node(ctx, id)
	if errors.Is(err, nodereg.ErrNotFound) {
		return hostpower.Node{}, hostpower.ErrNoNode
	}
	if err != nil {
		return hostpower.Node{}, err
	}
	return hostpower.Node{ID: n.ID, Name: n.Name, Fingerprint: n.Fingerprint, State: n.State,
		Connection: n.Connection.State, ConnectedAt: n.Connection.ConnectedAt}, nil
}

func (p powerHosts) BootID(ctx context.Context, id string) (string, error) {
	f, err := p.facts(ctx, id)
	if err != nil || f == nil || f.Facts.BootID == nil || f.Facts.BootID.Value == nil {
		return "", err
	}
	// The value comes from the node and ends up in job records: anything
	// that is not shaped like a boot id counts as not reported.
	if id := *f.Facts.BootID.Value; bootIDShape.MatchString(id) {
		return id, nil
	}
	return "", nil
}

var bootIDShape = regexp.MustCompile(`^[0-9a-fA-F-]{8,64}$`)

func (p powerHosts) Impact(ctx context.Context, id string) (hostpower.Impact, error) {
	n, err := p.node(ctx, id)
	if err != nil {
		return hostpower.Impact{}, err
	}
	out := hostpower.Impact{HostsPlatform: "unknown"}
	if own := strings.TrimSpace(p.machineID); own != "" && n.MachineID != "" {
		out.HostsPlatform = "no"
		if own == n.MachineID {
			out.HostsPlatform = "yes"
		}
	}
	js, err := p.jobs(ctx, id)
	if err != nil {
		return hostpower.Impact{}, err
	}
	for _, j := range js {
		out.Jobs = append(out.Jobs, hostpower.ImpactJob{ID: j.ID, Kind: j.Kind})
	}
	apps, err := p.apps(ctx, id)
	if err != nil {
		return hostpower.Impact{}, err
	}
	for _, a := range apps {
		out.Applications = append(out.Applications, hostpower.ImpactApp{ID: a.UnitID, Name: a.ComposeProject})
	}
	return out, nil
}
