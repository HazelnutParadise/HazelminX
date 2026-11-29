package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
)

// T-160 (API part): while the platform database takes no writes, the account
// and host write endpoints answer PLATFORM_DEGRADED with the mode, not
// INTERNAL; reads go on; when the database recovers they work again.
func TestDatabaseReadOnlyRefusesAccountAndHostWrites(t *testing.T) {
	hs, _ := nodesHarness(t)
	owner := hs.bootstrap()
	created := owner.do(http.MethodPost, "/management/v1/users", map[string]string{"username": "before", "password": "before-password-123"}, nil)
	if created.Code != http.StatusCreated {
		t.Fatalf("before degradation: %d %s", created.Code, created.Raw)
	}
	uid := created.Body["user"].(map[string]any)["id"].(string)

	degraded := true
	hs.srv.SetPlatformState(func() *PlatformDegradation {
		if degraded {
			return &PlatformDegradation{Mode: PlatformDBReadOnly}
		}
		return nil
	})
	writes := []struct {
		method, path string
		body         any
	}{
		// IAM (tickets 009, 015).
		{"POST", "/management/v1/users", map[string]string{"username": "during", "password": "during-password-123"}},
		{"PATCH", "/management/v1/users/" + uid, map[string]string{"displayName": "x"}},
		{"POST", "/management/v1/users/" + uid + "/roles", map[string]any{"role": iam.RoleAuditor, "scope": iam.Global}},
		{"DELETE", "/management/v1/users/" + uid + "/roles/some-assignment", nil},
		{"POST", "/management/v1/users/" + uid + "/disable", nil},
		{"POST", "/management/v1/tokens", map[string]any{"name": "t"}},
		{"POST", "/management/v1/invitations", map[string]any{"label": "x"}},
		{"POST", "/management/v1/me/password", map[string]string{"current": "a", "new": "b"}},
		// Hosts (ticket 019).
		{"PATCH", "/management/v1/nodes/some-node", map[string]string{"name": "x"}},
		{"POST", "/management/v1/nodes/some-node/revoke", nil},
		{"POST", "/management/v1/nodes/some-node/rotate-certificate", nil},
		{"PUT", "/management/v1/nodes/some-node/maintenance", map[string]any{"enabled": true}},
		{"POST", "/management/v1/nodes/some-node/recheck", nil},
		{"POST", "/management/v1/nodes/some-node/remove", map[string]string{"mode": "unmanage"}},
		{"POST", "/management/v1/node-enrollments", map[string]any{}},
		{"DELETE", "/management/v1/node-enrollments/some-code", nil},
		{"POST", "/management/v1/node-enrollments/some-code/approve", nil},
		{"POST", "/management/v1/node-enrollments/some-code/reject", nil},
	}
	for _, w := range writes {
		r := owner.do(w.method, w.path, w.body, nil)
		if r.Code == http.StatusNotFound {
			t.Fatalf("%s %s is not a route; the test must name real ones", w.method, w.path)
		}
		if r.Code != http.StatusServiceUnavailable || r.Body["code"] != CodePlatformDegraded || r.Body["retryable"] != true {
			t.Fatalf("%s %s while read-only: %d %s", w.method, w.path, r.Code, r.Raw)
		}
		if r.Body["details"].(map[string]any)["mode"] != PlatformDBReadOnly {
			t.Fatalf("%s %s: details %v", w.method, w.path, r.Body["details"])
		}
	}
	// Reads go on working.
	for _, path := range []string{"/management/v1/users", "/management/v1/users/" + uid, "/management/v1/nodes", "/management/v1/auth/session", "/management/v1/audit-events"} {
		if r := owner.do(http.MethodGet, path, nil, nil); r.Code != http.StatusOK {
			t.Fatalf("GET %s while read-only: %d %s", path, r.Code, r.Raw)
		}
	}
	// Nothing was written.
	if list := owner.do(http.MethodGet, "/management/v1/users", nil, nil); len(list.Body["items"].([]any)) != 2 {
		t.Fatalf("accounts while read-only: %s", list.Raw)
	}
	// Signed out, the answer is still "sign in", not the platform's state.
	if r := hs.client("10.0.0.99").do(http.MethodPost, "/management/v1/users", map[string]string{"username": "anon"}, nil); r.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated write while read-only: %d", r.Code)
	}
	// A cross-site request is still refused as such.
	if r := owner.do(http.MethodPost, "/management/v1/users", map[string]string{"username": "csrf"}, map[string]string{CSRFHeader: "wrong"}); r.Code != http.StatusForbidden {
		t.Fatalf("CSRF check must come before the platform state: %d %s", r.Code, r.Raw)
	}

	degraded = false
	if r := owner.do(http.MethodPost, "/management/v1/users", map[string]string{"username": "after", "password": "after-password-123"}, nil); r.Code != http.StatusCreated {
		t.Fatalf("after recovery: %d %s", r.Code, r.Raw)
	}
}

// The probe is asked once per ttl however many requests come in, and its
// answer follows the database both ways.
func TestDatabaseWriteProbeCachesAndRecovers(t *testing.T) {
	now := time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC)
	calls, failing := 0, false
	state := DatabaseWriteProbe(func(context.Context) error {
		calls++
		if failing {
			return errors.New("attempt to write a readonly database")
		}
		return nil
	}, 5*time.Second, func() time.Time { return now })

	for i := 0; i < 100; i++ {
		if state() != nil {
			t.Fatal("healthy database reported as degraded")
		}
	}
	if calls != 1 {
		t.Fatalf("100 requests probed %d times", calls)
	}
	failing = true
	if state() != nil {
		t.Fatal("the cached answer changed before its ttl")
	}
	now = now.Add(5 * time.Second)
	d := state()
	if d == nil || d.Mode != PlatformDBReadOnly {
		t.Fatalf("read-only database: %+v", d)
	}
	failing = false
	now = now.Add(5 * time.Second)
	if state() != nil {
		t.Fatal("recovered database still reported as degraded")
	}
	if calls != 3 {
		t.Fatalf("probed %d times, want 3", calls)
	}
}

// A probe that times out because the writer connection is busy with a long
// transaction is not a read-only database: the earlier answer stands, in
// both directions.
func TestDatabaseWriteProbeTimeoutIsNotReadOnly(t *testing.T) {
	now := time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC)
	var answer error
	state := DatabaseWriteProbe(func(context.Context) error { return answer }, time.Second, func() time.Time { return now })
	step := func(err error) *PlatformDegradation {
		answer = err
		now = now.Add(time.Second)
		return state()
	}
	if step(nil) != nil {
		t.Fatal("healthy")
	}
	if step(fmt.Errorf("store: database does not take writes: %w", context.DeadlineExceeded)) != nil {
		t.Fatal("a busy writer connection was reported as a read-only database")
	}
	if step(errors.New("attempt to write a readonly database")) == nil {
		t.Fatal("read-only database not reported")
	}
	if step(context.DeadlineExceeded) == nil {
		t.Fatal("a timeout cleared a known read-only state")
	}
	if step(nil) != nil {
		t.Fatal("recovery not reported")
	}
}
