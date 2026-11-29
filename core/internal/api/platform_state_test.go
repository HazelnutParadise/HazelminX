package api

import (
	"net/http"
	"testing"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
)

// ROB-004: every signed-in account can ask whether the platform is degraded,
// so the screen can say so before a write is refused.
func TestPlatformStateSaysWhetherThePlatformIsDegraded(t *testing.T) {
	hs, _ := nodesHarness(t)
	owner := hs.bootstrap()
	const path = "/management/v1/platform-state"

	if r := hs.client("10.0.0.70").do(http.MethodGet, path, nil, nil); r.Code != http.StatusUnauthorized {
		t.Fatalf("signed out: %d %s", r.Code, r.Raw)
	}
	// No probe installed, and a probe that reports nothing: not degraded.
	r := owner.do(http.MethodGet, path, nil, nil)
	if r.Code != http.StatusOK || r.Body["degraded"] != false || r.Body["mode"] != "" || r.Body["writable"] != true {
		t.Fatalf("healthy: %d %s", r.Code, r.Raw)
	}
	auditor := hs.createUser(owner, "aud-ps", iam.RoleAuditor, iam.Global, "10.0.0.71")
	var mode *PlatformDegradation
	hs.srv.SetPlatformState(func() *PlatformDegradation { return mode })
	if r = owner.do(http.MethodGet, path, nil, nil); r.Body["degraded"] != false {
		t.Fatalf("probe reporting nothing: %s", r.Raw)
	}

	mode = &PlatformDegradation{Mode: PlatformDBReadOnly}
	r = owner.do(http.MethodGet, path, nil, nil)
	if r.Body["degraded"] != true || r.Body["mode"] != PlatformDBReadOnly || r.Body["writable"] != false {
		t.Fatalf("database read-only: %s", r.Raw)
	}
	// An account that can only read gets the same answer: it is about to be told its screens are read-only.
	if ra := auditor.do(http.MethodGet, path, nil, nil); ra.Code != http.StatusOK || ra.Body["mode"] != PlatformDBReadOnly {
		t.Fatalf("auditor while read-only: %d %s", ra.Code, ra.Raw)
	}
	mode = &PlatformDegradation{Mode: "data-disk-low", AllowKinds: []string{"platform.cleanup"}}
	r = owner.do(http.MethodGet, path, nil, nil)
	if r.Body["degraded"] != true || r.Body["mode"] != "data-disk-low" || r.Body["writable"] != true {
		t.Fatalf("disk low: writes other than new work still go through: %s", r.Raw)
	}
	kinds, _ := r.Body["allowedJobKinds"].([]any)
	if len(kinds) != 1 || kinds[0] != "platform.cleanup" {
		t.Fatalf("allowed kinds: %s", r.Raw)
	}
	// Superseded by another server: shown as degraded, other changes go on.
	mode = &PlatformDegradation{Mode: "control-superseded", NodeWorkOnly: true}
	r = owner.do(http.MethodGet, path, nil, nil)
	if r.Body["degraded"] != true || r.Body["mode"] != "control-superseded" || r.Body["writable"] != true {
		t.Fatalf("superseded: %s", r.Raw)
	}
	// Recovery is seen on the next read.
	mode = nil
	if r = owner.do(http.MethodGet, path, nil, nil); r.Body["degraded"] != false {
		t.Fatalf("recovered: %s", r.Raw)
	}
}
