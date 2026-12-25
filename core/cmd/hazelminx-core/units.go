package main

import (
	"context"
	"errors"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
)

// unitNode reads a node for hostunits from the registry.
func unitNode(get func(ctx context.Context, id string) (nodereg.Node, error)) func(context.Context, string) (hostunits.Node, error) {
	return func(ctx context.Context, id string) (hostunits.Node, error) {
		n, err := get(ctx, id)
		if errors.Is(err, nodereg.ErrNotFound) {
			return hostunits.Node{}, hostunits.ErrNoNode
		}
		if err != nil {
			return hostunits.Node{}, err
		}
		return hostunits.Node{ID: n.ID, Name: n.Name, Fingerprint: n.Fingerprint, State: n.State, Window: n.MaintenanceWindow}, nil
	}
}
