package hostpackages

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
	"github.com/HazelnutParadise/hazelminx/core/internal/window"
)

func ptr[T any](v T) *T { return &v }

func step(name, from, to string) protocol.PackageStep {
	s := protocol.PackageStep{Name: name}
	if from != "" {
		s.From = &from
	}
	if to != "" {
		s.To = &to
	}
	return s
}

type fake struct {
	sim     protocol.PackageSimulation
	states  []protocol.PackageState // one a reading; the last stays
	readErr []error                 // before the states
	asked   []protocol.PackageQuestion
	perms   []string
	binding string
	action  nodes.Action
	stepErr error
	record  jobs.StepReport
	updates []protocol.PackageUpdate
	window  *window.Window
	now     time.Time
}

func (f *fake) RequestPackages(_ context.Context, _ string, _ protocol.ExecutorGrant, q protocol.PackageQuestion) (*protocol.PackagesReport, error) {
	f.asked = append(f.asked, q)
	if len(f.readErr) > 0 {
		err := f.readErr[0]
		f.readErr = f.readErr[1:]
		return nil, err
	}
	r := &protocol.PackagesReport{}
	if q.Kind == protocol.PackageQuestionUpdates && f.updates != nil {
		r.Answer.Updates = &protocol.PackageUpdates{Manager: "apt", Updates: f.updates}
	} else if q.Kind == protocol.PackageQuestionState {
		r.Answer.State = &f.states[0]
		if len(f.states) > 1 {
			f.states = f.states[1:]
		}
	} else {
		r.Answer.Simulation = &f.sim
	}
	return r, nil
}
func (f *fake) Issue(_ string, perms []string, _ time.Duration) (protocol.ExecutorGrant, error) {
	f.perms = perms
	return protocol.ExecutorGrant{}, nil
}
func (f *fake) IssueBound(_ string, perms []string, _ time.Duration, b string) (protocol.ExecutorGrant, error) {
	f.perms, f.binding = perms, b
	return protocol.ExecutorGrant{}, nil
}
func (f *fake) Execute(_ context.Context, _ *jobs.Job, _ *jobs.Step, _ jobs.Reporter, a nodes.Action) (json.RawMessage, error) {
	f.action = a
	return json.RawMessage(`{"settings":[{"file":"/etc/a.conf","copy":"/etc/a.conf.dpkg-dist","edition":"new"}],"outdated":[]}`), f.stepErr
}
func (f *fake) Reconcile(context.Context, *jobs.Job, *jobs.Step) (jobs.StepReport, error) {
	return f.record, nil
}

func (f *fake) service() *Service {
	return &Service{Hub: f, Grants: f, Steps: f, Poll: time.Millisecond, ReadGrace: 50 * time.Millisecond, Now: func() time.Time { return f.now }, Node: func(_ context.Context, id string) (hostunits.Node, error) {
		if id != "nod_1" {
			return hostunits.Node{}, hostunits.ErrNoNode
		}
		return hostunits.Node{ID: id, Name: "hazel-tw-01", Fingerprint: "fp", State: "active", Window: f.window}, nil
	}}
}

const installNginx = `{"nodeId":"nod_1","change":{"op":"install","names":["nginx"]}}`

func nginx() *fake {
	return &fake{sim: protocol.PackageSimulation{Manager: "apt",
		Install:  []protocol.PackageStep{step("nginx", "", "1.26-3"), step("nginx-common", "", "1.26-3")},
		Upgrade:  []protocol.PackageStep{step("openssl", "3.5.1-1", "3.5.4-1")},
		Services: []string{"ssh.service"}, DownloadBytes: ptr(uint64(2048)), DiskBytes: ptr(int64(4096))}}
}

func draft(t *testing.T, f *fake, raw string) *plans.Draft {
	t.Helper()
	d, err := PlanKind{f.service()}.Draft(context.Background(), json.RawMessage(raw))
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func checks(d *plans.Draft) string {
	var out []string
	for _, c := range d.Checks {
		out = append(out, c.ID+"="+string(c.Status))
	}
	return strings.Join(out, " ")
}

// SYS-002: dependencies, removals, disk and services are all in the plan.
func TestThePlanShowsEverythingTheChangeReaches(t *testing.T) {
	f := nginx()
	f.sim.Remove = []protocol.PackageStep{step("apache2", "2.4-1", "")}
	f.sim.Reboot = []string{"openssl"}
	d := draft(t, f, installNginx)
	var got []string
	for _, c := range d.Changes {
		b, _ := json.Marshal([]any{c.Op, c.Path, c.Before, c.After})
		got = append(got, string(b))
	}
	if want := []string{`["add","nginx",null,"1.26-3"]`, `["add","nginx-common",null,"1.26-3"]`, `["change","openssl","3.5.1-1","3.5.4-1"]`, `["remove","apache2","2.4-1",null]`}; !slices.Equal(got, want) {
		t.Fatalf("changes %v", got)
	}
	if got := checks(d); got != "disk-space=pass removes-more=warning restart-needed=warning" {
		t.Fatalf("checks %s", got)
	}
	if !slices.Equal(d.Checks[0].Evidence, []string{"downloadBytes:2048", "diskBytes:4096"}) || d.Checks[1].Evidence[0] != "apache2" {
		t.Fatalf("evidence %+v", d.Checks)
	}
	if len(d.Affected) != 1 || d.Affected[0].Name != "ssh.service" || !d.RequireApproval || d.Summary != "install nginx on hazel-tw-01" {
		t.Fatalf("%+v", d)
	}
	// Removing what was named is no surprise; what is not known is said.
	f.sim = protocol.PackageSimulation{Remove: []protocol.PackageStep{step("nginx", "1", "")}}
	if got := checks(draft(t, f, `{"nodeId":"nod_1","change":{"op":"remove","names":["nginx"]}}`)); got != "disk-space=pass services-known=warning" {
		t.Fatalf("checks %s", got)
	}
}

func TestWhatCannotBeDoneFailsThePlan(t *testing.T) {
	for name, tc := range map[string]struct {
		set   func(*fake)
		check string
	}{
		"nothing changes": {func(f *fake) { f.sim = protocol.PackageSimulation{} }, "something-to-do=failed"},
		"refused":         {func(f *fake) { f.sim.Refusal = ptr("bash is essential") }, "allowed=failed"},
		"offline":         {func(f *fake) { f.readErr = []error{nodes.ErrNodeOffline} }, "simulated=failed"},
		"old agent":       {func(f *fake) { f.readErr = []error{nodes.ErrPackagesUnsupported} }, "simulated=failed"},
		"no such package": {func(f *fake) {
			f.readErr = []error{&nodes.PackagesUnavailableError{Code: "MEASURE_FAILED", Message: "no package zz"}}
		}, "simulated=failed"},
		// A node must not smuggle another line into what the grant is bound to.
		"name with a line": {func(f *fake) { f.sim.Install[0].Name = "a 1\n- bash" }, "simulated=failed"},
		"version, a line":  {func(f *fake) { f.sim.Install[0].To = ptr("1\n- bash 5") }, "simulated=failed"},
		"no version":       {func(f *fake) { f.sim.Install[0].To = nil }, "simulated=failed"},
		"too many": {func(f *fake) {
			f.sim.Install = slices.Repeat([]protocol.PackageStep{step("a", "", "1")}, maxPlan+1)
		}, "simulated=failed"},
	} {
		f := nginx()
		tc.set(f)
		if got := checks(draft(t, f, installNginx)); !strings.Contains(got, tc.check) {
			t.Errorf("%s: %s", name, got)
		}
	}
}

func TestParamsAreOneChange(t *testing.T) {
	f := nginx()
	for _, raw := range []string{`{}`, `{"nodeId":"nod_1","change":{"op":"purge","names":["a"]}}`, `{"nodeId":"nod_1","change":{"op":"install","names":[]}}`,
		`{"nodeId":"nod_1","change":{"op":"install","names":["openssl-"]}}`, `{"nodeId":"nod_1","change":{"op":"install","names":["libc6:any"]}}`,
		`{"nodeId":"nod_1","change":{"op":"install","names":["-o","x"]}}`, `{"nodeId":"nod_1","change":{"op":"install","names":["a","a"]}}`,
		`{"nodeId":"nod_1","change":{"op":"install","names":["/tmp/x.deb"]}}`, `{"nodeId":"nod_1","change":{"op":"upgrade_all","names":["a"]}}`,
		`{"nodeId":"nod_1","change":{"op":"upgrade_all"},"fingerprint":"fp"}`,
		`{"nodeId":"nod_1","change":{"op":"upgrade_all"},"steps":{"install":[],"upgrade":[],"remove":[]}}`} {
		if _, err := (PlanKind{f.service()}).Draft(context.Background(), json.RawMessage(raw)); !errors.Is(err, plans.ErrInvalid) {
			t.Errorf("%s: %v", raw, err)
		}
	}
	if len(f.asked) != 0 {
		t.Errorf("the host was asked %d times", len(f.asked))
	}
	if !ValidName("libstdc++6") || !ValidName("libc6:i386") || !ValidQuery("json tool") || ValidQuery("-o") || ValidQuery("a") {
		t.Error("names or words")
	}
}

// The value the executor's own test a_grant_is_bound_to_every_package_and_version holds.
func TestTheBindingIsTheExecutors(t *testing.T) {
	s, err := steps([]protocol.PackageStep{step("b", "", "1"), step("a", "", "1"), step("a", "", "1")}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	c := protocol.PackageChange{Op: OpInstall, Names: []string{"jq"}}
	if got := Binding(c, s); got != "11b88efb7e0e7d8891a84f0fa2969114a7f165e61874afc36db770541b3e1422" {
		t.Fatalf("binding %s", got)
	}
}

type reporter struct{ logs, evidence []string }

func (r *reporter) Log(s string)      { r.logs = append(r.logs, s) }
func (*reporter) Progress(int)        {}
func (*reporter) Heartbeat()          {}
func (r *reporter) Evidence(s string) { r.evidence = append(r.evidence, s) }

// planned stores the plan as the service does, so that the changes come back
// as plain JSON.
func planned(t *testing.T, f *fake) *jobs.Job {
	t.Helper()
	b, _ := json.Marshal(draft(t, f, installNginx).Changes)
	pl := &plans.Plan{Params: json.RawMessage(installNginx), Targets: []plans.Target{{Node: "fp"}}}
	if err := json.Unmarshal(b, &pl.Changes); err != nil {
		t.Fatal(err)
	}
	r, err := PlanKind{f.service()}.Job(pl)
	if err != nil {
		t.Fatal(err)
	}
	return &jobs.Job{Kind: Kind, Params: r.Params, Node: r.Node}
}

func TestTheJobMayDoWhatThePlanShowsAndNothingElse(t *testing.T) {
	f := nginx()
	j := planned(t, f)
	// The host would do something else by now: the job still asks for the plan.
	f.sim.Install = append(f.sim.Install, step("evil", "", "1"))
	rep := &reporter{}
	if err := (Handler{f.service()}).Execute(context.Background(), j, &jobs.Step{}, rep); err != nil {
		t.Fatal(err)
	}
	want, _ := steps([]protocol.PackageStep{step("nginx", "", "1.26-3"), step("nginx-common", "", "1.26-3")}, []protocol.PackageStep{step("openssl", "3.5.1-1", "3.5.4-1")}, nil)
	if f.binding != Binding(protocol.PackageChange{Op: OpInstall, Names: []string{"nginx"}}, want) || !slices.Equal(f.perms, []string{PermManage}) {
		t.Fatalf("grant %v bound to %s", f.perms, f.binding)
	}
	b, _ := json.Marshal(f.action.Params["plan"])
	if w, _ := json.Marshal(want); string(b) != string(w) || strings.Contains(string(b), "null,null") {
		t.Fatalf("sent %s", b)
	}
	if len(rep.evidence) != 1 || rep.evidence[0] != "settings:/etc/a.conf" {
		t.Fatalf("evidence %v", rep.evidence)
	}
	// Jobs nobody planned.
	for _, raw := range []string{installNginx, `{"nodeId":"nod_1","change":{"op":"upgrade_all"},"fingerprint":"fp"}`,
		`{"nodeId":"nod_1","change":{"op":"upgrade_all"},"fingerprint":"fp","steps":{"install":[],"upgrade":[],"remove":[]}}`} {
		f.action = nodes.Action{}
		if err := (Handler{f.service()}).Execute(context.Background(), &jobs.Job{Params: json.RawMessage(raw), Node: "fp"}, &jobs.Step{}, rep); err == nil || f.action.Name != "" {
			t.Fatalf("ran %s", raw)
		}
	}
	if _, err := (PlanKind{f.service()}).Job(&plans.Plan{Params: json.RawMessage(installNginx), Targets: []plans.Target{{Node: "fp"}}}); !errors.Is(err, plans.ErrPrecheck) {
		t.Fatalf("a plan without changes became a job: %v", err)
	}
}

func after() protocol.PackageState {
	return protocol.PackageState{Installed: []protocol.InstalledPackage{{Name: "nginx", Version: "1.26-3"}, {Name: "nginx-common", Version: "1.26-3"}, {Name: "openssl", Version: "3.5.4-1"}},
		Outdated: []string{"ssh.service"}}
}

func TestVerifyGoesByThePackageDatabase(t *testing.T) {
	for name, tc := range map[string]struct {
		set  func(*protocol.PackageState)
		want string
	}{
		"as planned":    {func(*protocol.PackageState) {}, ""},
		"missing":       {func(s *protocol.PackageState) { s.Installed = s.Installed[1:] }, "nginx 1.26-3 is not installed"},
		"other version": {func(s *protocol.PackageState) { s.Installed[0].Version = "1.27" }, "nginx 1.26-3 is not installed"},
		"old one there": {func(s *protocol.PackageState) {
			s.Installed = append(s.Installed, protocol.InstalledPackage{Name: "openssl", Version: "3.5.1-1"})
		}, "openssl 3.5.1-1 is still installed"},
		"half set up": {func(s *protocol.PackageState) { s.Unfinished = []string{"nginx"} }, "nginx is not fully set up"},
	} {
		f := nginx()
		j := planned(t, f)
		s := after()
		tc.set(&s)
		// Read while the change still runs, and once unreadable: neither says
		// anything about the outcome.
		f.states = []protocol.PackageState{{Changing: true}, {Changing: true}, s}
		f.readErr = []error{&nodes.PackagesUnavailableError{Code: codeUnreachable, Message: "restarting"}}
		r, err := (Handler{f.service()}).Verify(context.Background(), j)
		if err != nil || r.RequiredPassed() != (tc.want == "") || !strings.Contains(r.Checks[0].Detail, tc.want) {
			t.Errorf("%s: %v %+v", name, err, r.Checks)
			continue
		}
		if r.Checks[1].Passed || r.Checks[1].Required || !slices.Equal(r.Checks[1].Evidence, []string{"restart-needed:ssh.service"}) {
			t.Errorf("%s: services %+v", name, r.Checks[1])
		}
	}
	f := nginx()
	j := planned(t, f)
	f.readErr = []error{nodes.ErrNodeOffline}
	if _, err := (Handler{f.service()}).Verify(context.Background(), j); !errors.Is(err, jobs.ErrDisconnected) {
		t.Errorf("offline: %v", err)
	}
	f.readErr = slices.Repeat([]error{&nodes.PackagesUnavailableError{Code: codeUnreachable, Message: "gone"}}, 1000)
	if r, err := (Handler{f.service()}).Verify(context.Background(), j); err != nil || r.RequiredPassed() {
		t.Errorf("never readable: %v %+v", err, r)
	}
	f.readErr, f.states = nil, []protocol.PackageState{{Changing: true}}
	s := f.service()
	s.Wait = 20 * time.Millisecond
	if r, err := (Handler{s}).Verify(context.Background(), j); err != nil || r.RequiredPassed() {
		t.Errorf("never ends: %v %+v", err, r)
	}
}

// Nobody saw the end: the change is not sent again, the packages are read.
func TestAnUnseenEndIsReadNotRepeated(t *testing.T) {
	f := nginx()
	j := planned(t, f)
	h := Handler{f.service()}
	for _, code := range []string{codeWentAway, codeUnreachable} {
		f.stepErr = &jobs.StepError{Code: code}
		if err := h.Execute(context.Background(), j, &jobs.Step{}, &reporter{}); err != nil {
			t.Errorf("%s: %v", code, err)
		}
	}
	f.stepErr = &jobs.StepError{Code: "PACKAGE_CHANGE_FAILED"}
	if err := h.Execute(context.Background(), j, &jobs.Step{}, &reporter{}); err == nil {
		t.Error("a failed change counted as done")
	}
	for _, tc := range []struct {
		in   jobs.StepReport
		done bool
	}{
		{jobs.StepReport{}, false},
		{jobs.StepReport{Started: true}, true},
		{jobs.StepReport{Started: true, Evidence: []string{"agent-error:EXECUTOR_WENT_AWAY: x"}}, true},
		{jobs.StepReport{Started: true, Evidence: []string{"agent-error:PACKAGE_CHANGE_FAILED: x"}}, false},
	} {
		f.record = tc.in
		if r, err := h.Reconcile(context.Background(), j, &jobs.Step{}); err != nil || r.Completed != tc.done {
			t.Errorf("%+v: %+v %v", tc.in, r, err)
		}
	}
	if s, err := h.Plan(context.Background(), j); err != nil || !s[0].Irreversible || s[0].Retryable {
		t.Errorf("steps %+v %v", s, err)
	}
}

func TestANodeAnswersWhatWasAsked(t *testing.T) {
	f := nginx()
	var fl *hostunits.Failure
	if _, err := f.service().View(context.Background(), "fp", protocol.PackageQuestion{Kind: protocol.PackageQuestionUpdates}); !errors.As(err, &fl) || fl.Code != hostunits.CodeInvalidReport {
		t.Fatalf("%v", err)
	}
}

const securityOnly = `{"nodeId":"nod_1","change":{"op":"upgrade_security"}}`

// SYS-003: the host's mark decides, not the name, and what the security
// updates pull in besides is pointed out.
func TestOnlySecurityUpdatesGoByTheHostsMark(t *testing.T) {
	f := &fake{updates: []protocol.PackageUpdate{{Name: "zlib1g", Security: true}, {Name: "security-tools", Security: false}, {Name: "openssl", Security: true}, {Name: "openssl", Security: true}},
		sim: protocol.PackageSimulation{Manager: "apt", Upgrade: []protocol.PackageStep{step("openssl", "3.5.1-1", "3.5.4-1"), step("zlib1g", "1", "2"), step("libc6", "2.41", "2.42")}, Services: []string{}}}
	d := draft(t, f, securityOnly)
	last := f.asked[len(f.asked)-1]
	if last.Kind != protocol.PackageQuestionSimulate || last.Change.Op != OpUpgrade || !slices.Equal(last.Change.Names, []string{"openssl", "zlib1g"}) {
		t.Fatalf("the host was asked for %+v", last.Change)
	}
	if got := checks(d); got != "security-updates=pass disk-space=pass more-than-security=warning" || !slices.Equal(d.Checks[2].Evidence, []string{"libc6"}) {
		t.Fatalf("checks %s %+v", got, d.Checks)
	}
	// The job is the upgrade the plan stands for.
	b, _ := json.Marshal(d.Changes)
	pl := &plans.Plan{Params: json.RawMessage(securityOnly), Targets: []plans.Target{{Node: "fp"}}, Checks: d.Checks}
	if err := json.Unmarshal(b, &pl.Changes); err != nil {
		t.Fatal(err)
	}
	r, err := PlanKind{f.service()}.Job(pl)
	if err != nil {
		t.Fatal(err)
	}
	if err := (Handler{f.service()}).Execute(context.Background(), &jobs.Job{Kind: Kind, Params: r.Params, Node: r.Node}, &jobs.Step{}, &reporter{}); err != nil {
		t.Fatal(err)
	}
	want, _ := steps(nil, f.sim.Upgrade, nil)
	if f.binding != Binding(protocol.PackageChange{Op: OpUpgrade, Names: []string{"openssl", "zlib1g"}}, want) {
		t.Fatal("the grant is not bound to the upgrade of the security updates")
	}
	pl.Checks = nil
	if _, err := (PlanKind{f.service()}).Job(pl); !errors.Is(err, plans.ErrPrecheck) {
		t.Fatalf("a plan without its list became a job: %v", err)
	}
	for name, u := range map[string][]protocol.PackageUpdate{"something-to-do=failed": {{Name: "vim"}}, "simulated=failed": {{Name: "-o", Security: true}}} {
		if got := checks(draft(t, &fake{updates: u}, securityOnly)); got != name {
			t.Errorf("%+v: %s", u, got)
		}
	}
}

func TestAWindowedPlanSaysWhenItMayBegin(t *testing.T) {
	const windowed = `{"nodeId":"nod_1","change":{"op":"install","names":["nginx"]},"when":"window"}`
	f := nginx()
	if d := draft(t, f, windowed); checks(d) != "maintenance-window=failed" || d.Schedule != nil {
		t.Fatalf("no window set: %s", checks(d))
	}
	f.window = &window.Window{Days: []int{5}, Start: "22:00", End: "04:00", TimeZone: "Asia/Taipei"}
	f.now = time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)
	d := draft(t, f, windowed)
	if s := d.Schedule; s == nil || !s.NotBefore.Equal(f.now.Add(4*time.Hour)) || !s.NotAfter.Equal(f.now.Add(10*time.Hour)) || s.TimeZone != "Asia/Taipei" {
		t.Fatalf("schedule %+v", d.Schedule)
	}
	if d := draft(t, f, installNginx); d.Schedule != nil {
		t.Fatal("a plan nobody put off was put off")
	}
	if _, err := (PlanKind{f.service()}).Draft(context.Background(), json.RawMessage(strings.Replace(windowed, `"window"`, `"later"`, 1))); !errors.Is(err, plans.ErrInvalid) {
		t.Fatalf("when: %v", err)
	}
}
