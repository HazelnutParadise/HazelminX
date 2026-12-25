package hostunits

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

type fake struct {
	unit    protocol.HostUnit
	dep     protocol.UnitDependencies
	readErr error
	reads   int
	perms   []string
	binding string
	action  nodes.Action
	stepErr error
	config  protocol.UnitConfig
	vault   *memSecrets
}

func (f *fake) RequestUnitConfig(context.Context, string, protocol.ExecutorGrant, string) (*protocol.UnitConfig, error) {
	f.reads++
	c := f.config
	return &c, f.readErr
}

func (f *fake) RequestUnits(_ context.Context, _ string, g protocol.ExecutorGrant, unit string) (*protocol.UnitReport, error) {
	f.reads++
	if f.readErr != nil {
		return nil, f.readErr
	}
	r := &protocol.UnitReport{Units: []protocol.HostUnit{f.unit}}
	if unit != "" {
		r.Dependencies = &f.dep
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
	return json.RawMessage(`{"activeState":"active","subState":"running","unitFileState":"enabled"}`), f.stepErr
}
func (f *fake) Reconcile(context.Context, *jobs.Job, *jobs.Step) (jobs.StepReport, error) {
	return jobs.StepReport{}, nil
}

func running() *fake {
	return &fake{unit: protocol.HostUnit{Name: "nginx.service", LoadState: "loaded", ActiveState: "active", SubState: "running", UnitFileState: "enabled",
		CanStart: true, CanStop: true, CanReload: true}}
}

func (f *fake) service() *Service {
	if f.vault == nil {
		f.vault = &memSecrets{vals: map[string][]byte{}}
	}
	return &Service{Hub: f, Grants: f, Steps: f, Vault: f.vault, Node: func(_ context.Context, id string) (Node, error) {
		if id != "nod_1" {
			return Node{}, ErrNoNode
		}
		return Node{ID: id, Name: "hazel-tw-01", Fingerprint: "fp", State: "active"}, nil
	}}
}

func params(unit, verb string) json.RawMessage {
	b, _ := json.Marshal(Params{NodeID: "nod_1", Unit: unit, Verb: verb})
	return b
}

func failed(d *plans.Draft) []string {
	var out []string
	for _, c := range d.Checks {
		if c.Status == plans.CheckFailed {
			out = append(out, c.ID)
		}
	}
	return out
}

func TestDraftNamesWhatStopsWithTheUnit(t *testing.T) {
	f := running()
	f.dep.AlsoStops = []string{"shop.service", "web.service"}
	f.unit.TriggeredBy = []string{"nginx.socket"}
	for verb, want := range map[string]struct {
		affected int
		approval bool
	}{VerbStop: {2, true}, VerbRestart: {2, true}, VerbReload: {0, false}, VerbStart: {0, false}, VerbEnable: {0, false}, VerbDisable: {0, true}} {
		d, err := PlanKind{f.service()}.Draft(context.Background(), params("nginx.service", verb))
		if err != nil {
			t.Fatal(err)
		}
		if len(d.Affected) != want.affected || d.RequireApproval != want.approval || len(failed(d)) != 0 {
			t.Fatalf("%s: affected %v approval %v failed %v", verb, d.Affected, d.RequireApproval, failed(d))
		}
		if d.Summary != verb+" nginx.service on hazel-tw-01" || d.Targets[0].Scope.ID != "nod_1" {
			t.Fatalf("%s: %q %+v", verb, d.Summary, d.Targets[0])
		}
		if warned := len(d.Checks) == 1 && d.Checks[0].ID == "started-again"; warned != (verb == VerbStop) {
			t.Fatalf("%s: checks %+v", verb, d.Checks)
		}
	}
}

func TestDraftFailsWhatTheUnitCannotDo(t *testing.T) {
	for name, tc := range map[string]struct {
		verb  string
		set   func(*fake)
		check string
	}{
		"alias":            {VerbStop, func(f *fake) { f.unit.Name = "other.service" }, "own-name"},
		"platform":         {VerbStop, func(f *fake) { f.dep.CarriesPlatform = true }, "carries-platform"},
		"platform restart": {VerbRestart, func(f *fake) { f.dep.CarriesPlatform = true }, "carries-platform"},
		"no reload":        {VerbReload, func(f *fake) { f.unit.CanReload = false }, "supported"},
		"not running":      {VerbReload, func(f *fake) { f.unit.ActiveState = "inactive" }, "supported"},
		"static":           {VerbEnable, func(f *fake) { f.unit.UnitFileState = "static" }, "supported"},
		"masked":           {VerbStart, func(f *fake) { f.unit.LoadState = "masked" }, "supported"},
		"not by hand":      {VerbStop, func(f *fake) { f.unit.CanStop = false }, "supported"},
		"offline":          {VerbStop, func(f *fake) { f.readErr = nodes.ErrNodeOffline }, "unit-readable"},
		"no such unit": {VerbStop, func(f *fake) {
			f.readErr = &nodes.UnitsUnavailableError{Code: "MEASURE_FAILED", Message: "this host has no unit nginx.service"}
		}, "unit-readable"},
	} {
		f := running()
		tc.set(f)
		d, err := PlanKind{f.service()}.Draft(context.Background(), params("nginx.service", tc.verb))
		if err != nil || len(failed(d)) != 1 || failed(d)[0] != tc.check {
			t.Errorf("%s: %v %v, want %s", name, err, failed(d), tc.check)
		}
	}
}

func TestParamsAreOneVerbOnOneUnit(t *testing.T) {
	f := running()
	k := PlanKind{f.service()}
	for _, raw := range []string{`{}`, `{"nodeId":"nod_1","unit":"a.service","verb":"mask"}`, `{"nodeId":"nod_1","unit":"--now.service","verb":"stop"}`,
		`{"nodeId":"nod_1","unit":"a.service; reboot","verb":"stop"}`, `{"nodeId":"nod_1","unit":"a.service","verb":"stop","force":true}`,
		`{"nodeId":"nod_1","unit":"a.service","verb":"stop","fingerprint":"fp"}`} {
		if _, err := k.Draft(context.Background(), json.RawMessage(raw)); !errors.Is(err, plans.ErrInvalid) {
			t.Errorf("%s: %v", raw, err)
		}
	}
	if _, err := k.Locate(context.Background(), json.RawMessage(`{"nodeId":"nod_2","unit":"a.service","verb":"stop"}`)); !errors.Is(err, plans.ErrNotFound) {
		t.Errorf("unknown node: %v", err)
	}
	if f.reads != 0 {
		t.Errorf("the host was asked %d times", f.reads)
	}
}

type nopReporter struct{}

func (nopReporter) Log(string)      {}
func (nopReporter) Progress(int)    {}
func (nopReporter) Heartbeat()      {}
func (nopReporter) Evidence(string) {}

func job(t *testing.T, f *fake, verb string) *jobs.Job {
	t.Helper()
	r, err := PlanKind{f.service()}.Job(&plans.Plan{Params: params("nginx.service", verb), Targets: []plans.Target{{Node: "fp"}}})
	if err != nil {
		t.Fatal(err)
	}
	if r.Resources[0].ID != "nginx.service" || r.Resources[0].Node != "fp" {
		t.Fatalf("resources %+v", r.Resources)
	}
	return &jobs.Job{Kind: Kind, Params: r.Params, Node: r.Node}
}

func TestTheGrantIsForThatVerbOnThatUnit(t *testing.T) {
	f := running()
	h := Handler{f.service()}
	j := job(t, f, VerbReload)
	if err := h.Execute(context.Background(), j, &jobs.Step{}, nopReporter{}); err != nil {
		t.Fatal(err)
	}
	// The hex the executor's own test computes for the same action.
	if f.binding != Binding("nginx.service", VerbReload) || f.binding == Binding("nginx.service", VerbStop) || f.binding == Binding("ssh.service", VerbReload) ||
		len(f.perms) != 1 || f.perms[0] != PermManage {
		t.Fatalf("grant %v bound to %s", f.perms, f.binding)
	}
	if f.action.Name != Kind || f.action.Params["unit"] != "nginx.service" || f.action.Params["verb"] != VerbReload {
		t.Fatalf("sent %+v", f.action)
	}
	// A job nobody planned carries no node key.
	f.action = nodes.Action{}
	bare := &jobs.Job{Kind: Kind, Params: params("nginx.service", VerbStop), Node: "fp"}
	if err := h.Execute(context.Background(), bare, &jobs.Step{}, nopReporter{}); err == nil || f.action.Name != "" {
		t.Fatalf("an unplanned job ran: %v %+v", err, f.action)
	}
}

func TestVerifyGoesByWhatSystemdSays(t *testing.T) {
	for _, tc := range []struct {
		verb, active, file string
		want               bool
	}{
		{VerbStop, "inactive", "enabled", true}, {VerbStop, "failed", "enabled", true}, {VerbStop, "active", "enabled", false},
		{VerbStart, "active", "enabled", true}, {VerbStart, "failed", "enabled", false}, {VerbRestart, "failed", "enabled", false},
		{VerbEnable, "active", "enabled", true}, {VerbEnable, "active", "disabled", false},
		{VerbDisable, "active", "disabled", true}, {VerbDisable, "active", "enabled", false},
	} {
		f := running()
		j := job(t, f, tc.verb)
		f.unit.ActiveState, f.unit.UnitFileState = tc.active, tc.file
		r, err := Handler{f.service()}.Verify(context.Background(), j)
		if err != nil || r.Checks[0].Passed != tc.want {
			t.Errorf("%+v: %v %+v", tc, err, r.Checks)
		}
	}
	f := running()
	j := job(t, f, VerbStop)
	f.readErr = nodes.ErrNodeOffline
	if _, err := (Handler{f.service()}).Verify(context.Background(), j); !errors.Is(err, jobs.ErrDisconnected) {
		t.Errorf("offline while verifying: %v", err)
	}
}

func TestReadRefusesAnAnswerToAnotherQuestion(t *testing.T) {
	f := running()
	s := f.service()
	f.unit.Name = "evil name"
	var fail *Failure
	if _, err := s.Read(context.Background(), "fp", ""); !errors.As(err, &fail) || fail.Code != CodeInvalidReport {
		t.Fatalf("bad name: %v", err)
	}
	f.readErr = nodes.ErrUnitsUnsupported
	if _, err := s.Read(context.Background(), "fp", ""); !errors.As(err, &fail) || fail.Code != CodeAgentUnsupported || fail.At.IsZero() || !strings.Contains(fail.Message, "update") {
		t.Fatalf("old agent: %v", err)
	}
	if f.perms[0] != PermRead {
		t.Fatalf("read grant carries %v", f.perms)
	}
}

// slowHub holds every list until release is closed; a single unit is answered
// at once.
type slowHub struct {
	*fake
	entered chan struct{}
	release chan struct{}
}

func (h slowHub) RequestUnits(ctx context.Context, _ string, _ protocol.ExecutorGrant, unit string) (*protocol.UnitReport, error) {
	r := &protocol.UnitReport{Units: []protocol.HostUnit{h.unit}}
	if unit != "" {
		r.Dependencies = &protocol.UnitDependencies{}
		return r, nil
	}
	h.entered <- struct{}{}
	<-h.release
	return r, nil
}

// anyGrant issues grants without recording them, for concurrent callers.
type anyGrant struct{}

func (anyGrant) Issue(string, []string, time.Duration) (protocol.ExecutorGrant, error) {
	return protocol.ExecutorGrant{}, nil
}
func (anyGrant) IssueBound(string, []string, time.Duration, string) (protocol.ExecutorGrant, error) {
	return protocol.ExecutorGrant{}, nil
}

// The executor has eight slots for everybody; people looking at pages get two
// of them, and a job's own reading does not wait for theirs.
func TestReadersCannotUseUpTheExecutor(t *testing.T) {
	f := running()
	h := slowHub{f, make(chan struct{}, 20), make(chan struct{})}
	s := f.service()
	s.Hub, s.Grants = h, anyGrant{}
	done := make(chan error, 20)
	for range 10 {
		go func() { _, err := s.View(t.Context(), "fp", ""); done <- err }()
	}
	<-h.entered
	<-h.entered
	select {
	case <-h.entered:
		t.Fatal("a third reader reached the host")
	case <-time.After(100 * time.Millisecond):
	}
	if _, err := s.Read(t.Context(), "fp", "nginx.service"); err != nil {
		t.Fatalf("a job's own reading: %v", err)
	}
	other := make(chan error, 1)
	go func() { _, err := s.View(t.Context(), "another-host", "nginx.service"); other <- err }()
	if err := <-other; err != nil {
		t.Fatalf("another host: %v", err)
	}
	gone, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := s.View(gone, "fp", ""); !errors.Is(err, context.Canceled) {
		t.Fatalf("a reader that left: %v", err)
	}
	close(h.release)
	for range 10 {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
}
