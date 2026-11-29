package api

import (
	"net/http"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
)

// metricLine is what every sample must look like: a fixed name, at most one
// label whose value comes from a fixed list, and a number. A name, URL or
// token that reached a label would not match.
var metricLine = regexp.MustCompile(`^hazelminx_[a-z_]+(\{[a-z_]+="[a-z_]+"\})? -?[0-9]+(\.[0-9]+)?$`)

func enrollNode(t *testing.T, hs *harness, owner *client, name, hostname, machine string) string {
	t.Helper()
	r := owner.do(http.MethodPost, "/management/v1/node-enrollments", map[string]any{"name": name}, nil)
	if r.Code != http.StatusCreated {
		t.Fatalf("create enrollment: %d %s", r.Code, r.Raw)
	}
	return obj(r.Body["enrollment"])["id"].(string) + "\x00" + r.Body["code"].(string) + "\x00" + hostname + "\x00" + machine
}

// MON-010: the metrics endpoint is protected, and nothing a user typed
// becomes a label.
func TestMetricsEndpointIsProtectedAndItsLabelsAreBounded(t *testing.T) {
	hs, reg := nodesHarness(t)
	owner := hs.bootstrap()
	const path = "/management/v1/metrics"

	if r := hs.client("10.0.9.1").do(http.MethodGet, path, nil, nil); r.Code != http.StatusUnauthorized {
		t.Fatalf("signed out: %d %s", r.Code, r.Raw)
	}
	// A role limited to one project has no platform-wide read.
	scoped := hs.createUser(owner, "scoped-m", iam.RoleProjectAdmin, iam.Scope{Kind: iam.ScopeProject, ID: "p1"}, "10.0.9.2")
	if r := scoped.do(http.MethodGet, path, nil, nil); r.Code != http.StatusForbidden {
		t.Fatalf("project-scoped viewer: %d %s", r.Code, r.Raw)
	}
	if r := scoped.do(http.MethodGet, "/management/v1/platform-health", nil, nil); r.Code != http.StatusForbidden {
		t.Fatalf("project-scoped viewer, health: %d %s", r.Code, r.Raw)
	}

	// A node whose names carry everything a label must never carry.
	const nasty = `evil"} 1 hazelminx_nodes{connection="online"} 999`
	parts := strings.Split(enrollNode(t, hs, owner, nasty, "https://token:s3cret@example.test/x", "m-1"), "\x00")
	claimAs(t, reg, parts[1], parts[2], parts[3])
	if r := owner.do(http.MethodPost, "/management/v1/node-enrollments/"+parts[0]+"/approve", map[string]any{}, nil); r.Code != http.StatusOK {
		t.Fatalf("approve: %d %s", r.Code, r.Raw)
	}

	r := owner.do(http.MethodGet, path, nil, nil)
	if r.Code != http.StatusOK {
		t.Fatalf("owner: %d %s", r.Code, r.Raw)
	}
	if ct := r.Hdr.Get("Content-Type"); !strings.HasPrefix(ct, "text/plain; version=0.0.4") {
		t.Fatalf("content type: %q", ct)
	}
	if cc := r.Hdr.Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("cache control: %q", cc)
	}
	samples := map[string]string{}
	for _, line := range strings.Split(strings.TrimRight(r.Raw, "\n"), "\n") {
		if strings.HasPrefix(line, "# HELP ") || strings.HasPrefix(line, "# TYPE ") {
			continue
		}
		if !metricLine.MatchString(line) {
			t.Fatalf("sample is not a fixed name, a fixed label and a number: %q", line)
		}
		i := strings.LastIndex(line, " ")
		samples[line[:i]] = line[i+1:]
	}
	if strings.Contains(r.Raw, "s3cret") || strings.Contains(r.Raw, "example.test") || strings.Contains(r.Raw, "999") {
		t.Fatalf("a name reached the output: %s", r.Raw)
	}
	for name, want := range map[string]string{
		`hazelminx_up`:                                  "1",
		`hazelminx_database_writable`:                   "1",
		`hazelminx_platform_degraded`:                   "0",
		`hazelminx_nodes{connection="never_connected"}`: "1",
		`hazelminx_nodes{connection="online"}`:          "0",
		`hazelminx_nodes{connection="offline"}`:         "0",
	} {
		if samples[name] != want {
			t.Errorf("%s = %q, want %q\n%s", name, samples[name], want, r.Raw)
		}
	}

	// An auditor reads the platform, so a scraper can run with a read-only account.
	auditor := hs.createUser(owner, "aud-m", iam.RoleAuditor, iam.Global, "10.0.9.3")
	if ra := auditor.do(http.MethodGet, path, nil, nil); ra.Code != http.StatusOK {
		t.Fatalf("auditor: %d %s", ra.Code, ra.Raw)
	}
}

// MON-009, ARC-008: each layer reports for itself, and a layer that is not
// installed is not reported as healthy.
func TestPlatformHealthReportsEachLayerForItself(t *testing.T) {
	hs, reg := nodesHarness(t)
	owner := hs.bootstrap()
	const path = "/management/v1/platform-health"
	layer := func(r resp, name string) map[string]any {
		t.Helper()
		for _, l := range r.Body["layers"].([]any) {
			if m := obj(l); m["layer"] == name {
				return m
			}
		}
		t.Fatalf("no layer %q in %s", name, r.Raw)
		return nil
	}

	r := owner.do(http.MethodGet, path, nil, nil)
	if r.Code != http.StatusOK {
		t.Fatalf("owner: %d %s", r.Code, r.Raw)
	}
	if got := layer(r, "control")["state"]; got != "ok" {
		t.Fatalf("control with nothing wrong: %v", got)
	}
	// No node yet, no proxy, no backup destination: absent, never "ok".
	for _, name := range []string{"execution", "proxy", "storage"} {
		if got := layer(r, name)["state"]; got != "absent" {
			t.Fatalf("%s with nothing installed: %v", name, got)
		}
	}

	// A node that has never connected is not a failure of the execution layer,
	// and it is not health either.
	parts := strings.Split(enrollNode(t, hs, owner, "n1", "n1", "m-9"), "\x00")
	claimAs(t, reg, parts[1], parts[2], parts[3])
	owner.do(http.MethodPost, "/management/v1/node-enrollments/"+parts[0]+"/approve", map[string]any{}, nil)
	r = owner.do(http.MethodGet, path, nil, nil)
	if got := layer(r, "execution")["state"]; got != "absent" {
		t.Fatalf("execution with one node that never connected: %v", got)
	}

	// The database stops taking writes: the control layer says so, the
	// execution layer does not change because of it.
	hs.srv.SetPlatformState(func() *PlatformDegradation { return &PlatformDegradation{Mode: PlatformDBReadOnly} })
	r = owner.do(http.MethodGet, path, nil, nil)
	control := layer(r, "control")
	if control["state"] != "down" {
		t.Fatalf("control with a read-only database: %v", control)
	}
	if got := layer(r, "execution")["state"]; got != "absent" {
		t.Fatalf("execution changed with the database: %v", got)
	}
	m := owner.do(http.MethodGet, "/management/v1/metrics", nil, nil)
	if !strings.Contains(m.Raw, "\nhazelminx_database_writable 0\n") || !strings.Contains(m.Raw, "\nhazelminx_platform_degraded 1\n") {
		t.Fatalf("metrics with a read-only database: %s", m.Raw)
	}
}

func TestExecutionLayerState(t *testing.T) {
	for _, c := range []struct {
		online, offline, never int
		want                   string
	}{
		{0, 0, 0, "absent"}, {0, 0, 3, "absent"}, {2, 0, 0, "ok"}, {2, 0, 1, "ok"},
		{1, 1, 0, "degraded"}, {0, 2, 0, "down"}, {0, 1, 4, "down"},
	} {
		if got := executionState(c.online, c.offline); got != c.want {
			t.Errorf("online=%d offline=%d never=%d: %q, want %q", c.online, c.offline, c.never, got, c.want)
		}
	}
}

// A scraper signs in with an API token: one with platform-wide read gets the
// metrics, and the job counts carry every state and nothing else.
func TestMetricsWithAnAPITokenAndJobCounts(t *testing.T) {
	ch := newContractHarness(t)
	hs, owner := ch.harness, ch.owner
	_, secret := mustToken(t, owner, hs.tokenBody("scraper", 24*time.Hour, globalAuditor))
	anon := hs.client("10.0.9.9")
	r := anon.do(http.MethodGet, "/management/v1/metrics", nil, bearer(secret))
	if r.Code != http.StatusOK {
		t.Fatalf("token with platform read: %d %s", r.Code, r.Raw)
	}
	for _, st := range jobs.States {
		if !strings.Contains(r.Raw, "\nhazelminx_jobs{state=\""+string(st)+"\"} ") {
			t.Errorf("no sample for job state %s:\n%s", st, r.Raw)
		}
	}
	if n := strings.Count(r.Raw, "\nhazelminx_jobs{"); n != len(jobs.States) {
		t.Fatalf("%d job samples for %d states", n, len(jobs.States))
	}
	if r := anon.do(http.MethodGet, "/management/v1/metrics", nil, bearer(secret+"x")); r.Code != http.StatusUnauthorized {
		t.Fatalf("wrong token: %d %s", r.Code, r.Raw)
	}
	// The token in the query string is not a way in: it would end up in logs.
	if r := anon.do(http.MethodGet, "/management/v1/metrics?token="+secret+"&access_token="+secret, nil, nil); r.Code != http.StatusUnauthorized {
		t.Fatalf("token in the query string: %d %s", r.Code, r.Raw)
	}
}

func TestJobQueueHealthFollowsJobsThatNeedSomeone(t *testing.T) {
	ok := selfHealth{dbWritable: true, jobs: map[jobs.State]int{jobs.StateRunning: 3, jobs.StateFailed: 9}}
	if got := ok.layers(true, false)[0]; got.State != HealthOK {
		t.Fatalf("running and failed jobs are ordinary: %+v", got)
	}
	for _, st := range []jobs.State{jobs.StateUnknown, jobs.StateNeedsAttention} {
		h := selfHealth{dbWritable: true, jobs: map[jobs.State]int{st: 1}}
		if got := h.layers(true, false)[0]; got.State != HealthDegraded || got.Components[2] != (componentHealth{"job_queue", HealthDegraded}) {
			t.Fatalf("a job in %s: %+v", st, got)
		}
	}
	// Counts that could not be read are not health.
	if got := (selfHealth{dbWritable: true}).layers(true, true); got[0].State != HealthDegraded || got[1].State != HealthDegraded {
		t.Fatalf("unreadable counts: %+v", got)
	}
}
