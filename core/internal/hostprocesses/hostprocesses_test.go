package hostprocesses

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

const boot = "0b1c2d3e-4f50-4162-8374-95a6b7c8d9e0"

type fake struct {
	report  protocol.ProcessReport
	readErr error
	asked   []*uint32
	perms   []string
	binding string
	action  nodes.Action
}

func (f *fake) RequestProcesses(_ context.Context, _ string, _ protocol.ExecutorGrant, pid *uint32) (*protocol.ProcessReport, error) {
	f.asked = append(f.asked, pid)
	r := f.report
	return &r, f.readErr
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
	return json.RawMessage(`{}`), nil
}
func (f *fake) Reconcile(context.Context, *jobs.Job, *jobs.Step) (jobs.StepReport, error) {
	return jobs.StepReport{}, nil
}

func ref(pid uint32, start uint64) protocol.ProcessRef {
	return protocol.ProcessRef{PID: pid, StartTicks: start, BootID: boot}
}

func running() *fake {
	return &fake{report: protocol.ProcessReport{Processes: []protocol.Process{{Process: ref(42, 7), Name: "node server.js", State: "S"}}}}
}

func (f *fake) proc() *protocol.Process { return &f.report.Processes[0] }

func (f *fake) service() *Service {
	return &Service{Hub: f, Grants: f, Steps: f, Node: func(_ context.Context, id string) (hostunits.Node, error) {
		if id != "nod_1" {
			return hostunits.Node{}, hostunits.ErrNoNode
		}
		return hostunits.Node{ID: id, Name: "hazel-tw-01", Fingerprint: "fp", State: "active"}, nil
	}}
}

func params(verb string) json.RawMessage {
	extra := ""
	if verb == VerbPriority {
		extra = `,"nice":10`
	}
	return json.RawMessage(fmt.Sprintf(`{"nodeId":"nod_1","pid":42,"startTicks":7,"bootId":%q,"verb":%q%s}`, boot, verb, extra))
}

func checks(d *plans.Draft, st plans.CheckStatus) []string {
	var out []string
	for _, c := range d.Checks {
		if c.Status == st {
			out = append(out, c.ID)
		}
	}
	return out
}

func ptr[T any](v T) *T { return &v }

func TestDraftNamesTheProcessAndItsService(t *testing.T) {
	for verb, approval := range map[string]bool{VerbTerminate: true, VerbKill: true, VerbPriority: false} {
		f := running()
		f.proc().Unit, f.proc().ContainerID = ptr("shop.service"), ptr(strings.Repeat("4f", 32))
		d, err := PlanKind{f.service()}.Draft(context.Background(), params(verb))
		if err != nil {
			t.Fatal(err)
		}
		if d.Summary != verb+" node server.js (PID 42) on hazel-tw-01" || d.RequireApproval != approval || len(checks(d, plans.CheckFailed)) != 0 || len(d.Changes) != 1 {
			t.Fatalf("%s: %+v", verb, d)
		}
		warned := checks(d, plans.CheckWarning)
		if verb == VerbPriority {
			if len(warned) != 0 || d.Changes[0].Before != int32(0) || d.Changes[0].After != 10 {
				t.Fatalf("priority: %v %+v", warned, d.Changes)
			}
			continue
		}
		if !slices.Equal(warned, []string{"service-restarts-it", "in-container"}) || len(d.Affected) != 1 || d.Affected[0].Name != "shop.service" {
			t.Fatalf("%s: warned %v affected %+v", verb, warned, d.Affected)
		}
		// Only this one PID was asked for: a long list may leave it out.
		if len(f.asked) != 1 || f.asked[0] == nil || *f.asked[0] != 42 {
			t.Fatalf("asked %v", f.asked)
		}
	}
}

func TestDraftFailsWhatMustNotBeTouched(t *testing.T) {
	for name, tc := range map[string]struct {
		set   func(*fake)
		check string
	}{
		"ended":         {func(f *fake) { f.report.Processes = nil }, "process-there"},
		"zombie":        {func(f *fake) { f.proc().State = "Z" }, "process-there"},
		"reused pid":    {func(f *fake) { f.proc().Process.StartTicks = 8 }, "process-there"},
		"other boot":    {func(f *fake) { f.proc().Process.BootID = strings.Replace(boot, "0b", "0c", 1) }, "process-there"},
		"init":          {func(f *fake) { f.proc().Protection = ptr(protocol.ProtectionInit) }, "process-protected"},
		"platform":      {func(f *fake) { f.proc().Protection = ptr(protocol.ProtectionPlatform) }, "process-protected"},
		"kernel thread": {func(f *fake) { f.report = protocol.ProcessReport{KernelThreads: 1} }, "process-protected"},
		"offline":       {func(f *fake) { f.readErr = nodes.ErrNodeOffline }, "process-readable"},
		"other pid":     {func(f *fake) { f.proc().Process.PID = 43 }, "process-readable"},
	} {
		for _, verb := range []string{VerbTerminate, VerbKill, VerbPriority} {
			f := running()
			tc.set(f)
			d, err := PlanKind{f.service()}.Draft(context.Background(), params(verb))
			if err != nil || !slices.Equal(checks(d, plans.CheckFailed), []string{tc.check}) || len(d.Changes) != 1 {
				t.Errorf("%s %s: %v %+v, want %s", name, verb, err, d, tc.check)
			}
		}
	}
}

func TestParamsNameOneProcessAndOneVerb(t *testing.T) {
	f := running()
	k := PlanKind{f.service()}
	good := string(params(VerbTerminate))
	for _, raw := range []string{`{}`, strings.Replace(good, "terminate", "hangup", 1), strings.Replace(good, `"pid":42,`, "", 1), strings.Replace(good, `"pid":42`, `"pid":-1`, 1),
		strings.Replace(good, boot, "", 1), strings.Replace(good, `"verb"`, `"nice":3,"verb"`, 1), strings.Replace(good, `"verb"`, `"fingerprint":"fp","verb"`, 1),
		strings.Replace(good, "terminate", "priority", 1), strings.Replace(string(params(VerbPriority)), ":10", ":-21", 1), strings.Replace(good, `"verb"`, `"argv":"x","verb"`, 1)} {
		if _, err := k.Draft(context.Background(), json.RawMessage(raw)); !errors.Is(err, plans.ErrInvalid) {
			t.Errorf("%s: %v", raw, err)
		}
	}
	if _, err := k.Locate(context.Background(), json.RawMessage(strings.Replace(good, "nod_1", "nod_2", 1))); !errors.Is(err, plans.ErrNotFound) {
		t.Errorf("unknown node: %v", err)
	}
	if len(f.asked) != 0 {
		t.Errorf("the host was asked %d times", len(f.asked))
	}
}

type nopReporter struct{}

func (nopReporter) Log(string)      {}
func (nopReporter) Progress(int)    {}
func (nopReporter) Heartbeat()      {}
func (nopReporter) Evidence(string) {}

func job(t *testing.T, f *fake, verb string) *jobs.Job {
	t.Helper()
	r, err := PlanKind{f.service()}.Job(&plans.Plan{Params: params(verb), Targets: []plans.Target{{Node: "fp"}}})
	if err != nil {
		t.Fatal(err)
	}
	if r.Resources[0].ID != "42" || r.Resources[0].Kind != ResourceKind || r.Resources[0].Node != "fp" {
		t.Fatalf("resources %+v", r.Resources)
	}
	return &jobs.Job{Kind: Kind, Params: r.Params, Node: r.Node}
}

func TestTheGrantIsForThatActOnThatProcess(t *testing.T) {
	// The value the executor's own test computes for the same action.
	if got := (Params{ProcessRef: protocol.ProcessRef{PID: 42, StartTicks: 7, BootID: "b1"}, Verb: VerbTerminate}).Binding(); got != "b993a7a7d50277b4538d996d8aa7710c1f17c2a08b6722ec8b776b46aa034a9d" {
		t.Fatalf("binding %s", got)
	}
	f := running()
	h := Handler{f.service()}
	seen := map[string]bool{}
	for _, verb := range []string{VerbTerminate, VerbKill, VerbPriority} {
		if err := h.Execute(context.Background(), job(t, f, verb), &jobs.Step{}, nopReporter{}); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(f.perms, []string{PermManage}) || seen[f.binding] || f.binding == "" {
			t.Fatalf("grant %v bound to %s", f.perms, f.binding)
		}
		seen[f.binding] = true
		b, _ := json.Marshal([]any{f.action.Params["process"], f.action.Params["act"]})
		want := fmt.Sprintf(`[{"pid":42,"startTicks":7,"bootId":%q},{"verb":%q}]`, boot, verb)
		if verb == VerbPriority {
			want = strings.Replace(want, `{"verb"`, `{"nice":10,"verb"`, 1)
		}
		if f.action.Name != Kind || string(b) != want {
			t.Fatalf("sent %s, want %s", b, want)
		}
	}
	f.action = nodes.Action{}
	bare := &jobs.Job{Kind: Kind, Params: params(VerbKill), Node: "fp"}
	if err := h.Execute(context.Background(), bare, &jobs.Step{}, nopReporter{}); err == nil || f.action.Name != "" {
		t.Fatalf("an unplanned job ran: %v %+v", err, f.action)
	}
}

func TestVerifyGoesByWhatTheHostSays(t *testing.T) {
	gone := func(f *fake) { f.report.Processes = nil }
	still := func(*fake) {}
	for name, tc := range map[string]struct {
		verb string
		set  func(*fake)
		want bool
	}{
		"ended": {VerbTerminate, gone, true}, "ignores it": {VerbTerminate, still, false},
		"zombie":     {VerbTerminate, func(f *fake) { f.proc().State = "Z" }, true},
		"pid reused": {VerbKill, func(f *fake) { f.proc().Process.StartTicks = 9 }, true},
		"killed":     {VerbKill, gone, true}, "not killed": {VerbKill, still, false},
		"set": {VerbPriority, func(f *fake) { f.proc().Nice = 10 }, true}, "not set": {VerbPriority, still, false}, "ended meanwhile": {VerbPriority, gone, false},
	} {
		f := running()
		j := job(t, f, tc.verb)
		tc.set(f)
		r, err := Handler{f.service()}.Verify(context.Background(), j)
		if err != nil || r.Checks[0].Passed != tc.want {
			t.Errorf("%s: %v %+v", name, err, r.Checks)
		}
	}
	f := running()
	j := job(t, f, VerbKill)
	f.readErr = nodes.ErrNodeOffline
	if _, err := (Handler{f.service()}).Verify(context.Background(), j); !errors.Is(err, jobs.ErrDisconnected) {
		t.Errorf("offline while verifying: %v", err)
	}
}
