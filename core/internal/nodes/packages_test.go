package nodes

import (
	"context"
	"errors"
	"testing"

	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

func TestRequestPackages(t *testing.T) {
	core := startCore(t, HubOptions{})
	a, n := connect(t, core, agentOpts{caps: []protocol.Capability{{Name: protocol.CapJobs, Version: 1}, {Name: protocol.CapHostPackages, Version: 1}}})
	a.serve(t, func(m any) []any {
		r, ok := m.(*protocol.PackagesRequest)
		if !ok {
			return nil
		}
		if r.Question.Kind == protocol.PackageQuestionShow {
			return []any{protocol.PackagesUnavailable{Type: protocol.TypePackagesUnavailable, RequestID: r.RequestID, Code: "MEASURE_FAILED", Message: "no package " + r.Question.Name}}
		}
		return []any{protocol.PackagesReport{Type: protocol.TypePackagesReport, RequestID: r.RequestID,
			Answer: protocol.PackageAnswer{Search: &protocol.PackageSearch{Manager: "apt", Packages: []protocol.PackageSummary{{Name: r.Question.Query}}}}}}
	})
	ask := func(node string, q protocol.PackageQuestion) (*protocol.PackagesReport, error) {
		return core.hub.RequestPackages(context.Background(), node, testGrant(), q)
	}
	r, err := ask(n.fp, protocol.PackageQuestion{Kind: protocol.PackageQuestionSearch, Query: "jq"})
	if err != nil || r.Answer.Search.Packages[0].Name != "jq" {
		t.Fatalf("%+v %v", r, err)
	}
	var u *PackagesUnavailableError
	if _, err := ask(n.fp, protocol.PackageQuestion{Kind: protocol.PackageQuestionShow, Name: "zz"}); !errors.As(err, &u) || u.Message != "no package zz" {
		t.Fatalf("%v", err)
	}
	if _, err := ask("nobody", protocol.PackageQuestion{Kind: protocol.PackageQuestionSources}); !errors.Is(err, ErrNodeOffline) {
		t.Fatalf("%v", err)
	}
}

func TestRequestPackagesNeedsTheCapability(t *testing.T) {
	core := startCore(t, HubOptions{})
	_, n := connect(t, core, agentOpts{caps: ledgerCaps})
	if _, err := core.hub.RequestPackages(context.Background(), n.fp, testGrant(), protocol.PackageQuestion{Kind: protocol.PackageQuestionUpdates}); !errors.Is(err, ErrPackagesUnsupported) {
		t.Fatalf("%v", err)
	}
}
