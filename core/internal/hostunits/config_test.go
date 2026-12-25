package hostunits

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
	"github.com/HazelnutParadise/hazelminx/core/internal/secrets"
)

func ptr[T any](v T) *T { return &v }

func ownFile(c string) *protocol.UnitFile {
	return &protocol.UnitFile{Path: "/etc/x", SHA256: shaOf(c), Content: &c}
}

func configured(own string) *fake {
	f := running()
	f.config = protocol.UnitConfig{Unit: "nginx.service", OwnPath: "/etc/x"}
	if own != "" {
		f.config.Own = ownFile(own)
	}
	return f
}

// plan saves content over what the host holds and drafts the plan.
func (f *fake) plan(t *testing.T, content *string) (json.RawMessage, *plans.Draft) {
	t.Helper()
	s := f.service()
	id, _, err := s.SaveDraft(context.Background(), Node{ID: "nod_1", Fingerprint: "fp"}, "nginx.service", Settings{Expected: ownDigest(&f.config), Content: content}, "u")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(ConfigParams{NodeID: "nod_1", Unit: "nginx.service", Draft: id})
	d, err := ConfigPlanKind{s}.Draft(context.Background(), raw)
	if err != nil {
		t.Fatal(err)
	}
	return raw, d
}

// SYS-005: whoever approves sees every line but no password, and a variable
// that is really code cannot hide behind one.
func TestThePlanShowsEveryLineButNoSecret(t *testing.T) {
	f := configured("[Service]\nNice=5\nEnvironment=DB_PASSWORD=old-hunter2\n")
	raw, d := f.plan(t, ptr("[Service]\nNice=5\nEnvironment=DB_PASSWORD=new-hunter2 \\\n  # a comment does not end it\n  \"LD_PRELOAD=/tmp/evil hunter2.so\"\nExecStartPre=/usr/bin/id\n#Environment=TOKEN=hunter2\nSetCredential=db:hunter2\n"))
	var shown []plans.Change
	for _, c := range d.Changes {
		if c.Secret { // what plans.maskSecrets does
			c.Before, c.After = nil, nil
		}
		shown = append(shown, c)
	}
	d.Changes = shown
	b, _ := json.Marshal(d)
	if text := string(b) + string(raw); strings.Contains(text, "hunter2") {
		t.Fatalf("a secret is in the plan: %s", text)
	}
	paths := ""
	for _, c := range shown {
		paths += c.Op + " " + c.Path + "\n"
	}
	for _, want := range []string{"remove Service.Environment[DB_PASSWORD]", "add Service.Environment[DB_PASSWORD, LD_PRELOAD]", "add Service.ExecStartPre", "add Service.SetCredential[db]", "add comment"} {
		if !strings.Contains(paths, want+"\n") {
			t.Errorf("no %q in\n%s", want, paths)
		}
	}
	if strings.Contains(paths, "Nice") {
		t.Errorf("an unchanged line is listed:\n%s", paths)
	}
	i := slices.IndexFunc(d.Checks, func(c plans.Check) bool { return c.ID == "runs-programs" })
	if i < 0 || d.Checks[i].Status != plans.CheckHighRisk || !slices.Contains(d.Checks[i].Evidence, "+ ExecStartPre=/usr/bin/id") ||
		!slices.Contains(d.Checks[i].Evidence, "+ Service.Environment[DB_PASSWORD, LD_PRELOAD] (value not shown)") || !d.RequireApproval {
		t.Errorf("checks %+v", d.Checks)
	}
	if len(failed(d)) != 0 {
		t.Errorf("failed %v", failed(d))
	}
}

func TestSettingsCannotHideBehindAMaskedOne(t *testing.T) {
	for name, tc := range map[string]struct{ text, want string }{
		"escaped backslash does not join": {"[Service]\nEnvironment=A=x\\\\\nExecStart=/bin/evil\n", "Service.ExecStart"},
		"blank after the backslash":       {"[Service]\nEnvironment=A=x\\ \nExecStart=/bin/evil\n", "Service.ExecStart"},
		"empty line ends it":              {"[Service]\nEnvironment=A=x \\\n\nExecStart=/bin/evil\n", "Service.ExecStart"},
		"comment ends in a backslash":     {"[Service]\n# x \\\nExecStart=/bin/evil\n", "Service.ExecStart"},
		"indented":                        {"[Service]\n\t ExecStart = /bin/evil\n", "Service.ExecStart"},
		"odd name":                        {"[Service]\nEnvironment=A=1 $(x)=2\n", "Service.Environment[A, ?]"},
		"open quote":                      {"[Service]\nEnvironment=A=1 \"LD_PRELOAD=2\n", "Service.Environment[A, ?]"},
		"not a setting":                   {"[Service]\nhello hunter2\n", "Service.?"},
		"last line joined to nothing":     {"[Service]\nExecStart=/bin/evil \\", "Service.ExecStart"},
	} {
		var got []string
		for _, l := range settingLines(tc.text) {
			got = append(got, l.path)
		}
		if !slices.Contains(got, tc.want) {
			t.Errorf("%s: %v, want %s", name, got, tc.want)
		}
	}
}

func TestTheComparisonStaysCheap(t *testing.T) {
	// Another tool's file can be 64 KiB of one-letter lines.
	long, mine := strings.Repeat("a\n", 32<<10), strings.Repeat("b\n", maxLines)
	start := time.Now()
	c, _ := diff(long, mine)
	if len(c) != 32<<10+maxLines || time.Since(start) > 5*time.Second {
		t.Fatalf("%d changes in %s", len(c), time.Since(start))
	}
}

func TestSettingsThatAreNotTaken(t *testing.T) {
	f := configured("")
	for name, s := range map[string]Settings{
		"empty":           {Content: ptr(" \n")},
		"nothing to drop": {},
		"escape":          {Content: ptr("[Service]\nNice=5\x1b[0m\n")},
		"carriage return": {Content: ptr("[Service]\rExecStart=/x\n")},
		"nul":             {Content: ptr("a\x00")},
		"too long":        {Content: ptr(strings.Repeat("#", maxSettings+1))},
		"too many lines":  {Content: ptr(strings.Repeat("\n", maxLines+1) + "a=b")},
		"bad digest":      {Expected: ptr("ABC"), Content: ptr("a=b")},
	} {
		if _, _, err := f.service().SaveDraft(context.Background(), Node{ID: "nod_1"}, "nginx.service", s, "u"); !errors.Is(err, ErrBadSettings) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if f.reads != 0 {
		t.Errorf("the host was asked %d times", f.reads)
	}
	f.config.Refusal = ptr("nginx.service is another name for web.service")
	if _, _, err := f.service().SaveDraft(context.Background(), Node{ID: "nod_1"}, "nginx.service", Settings{Content: ptr("a=b")}, "u"); !errors.Is(err, ErrNotChangeable) {
		t.Errorf("refused unit: %v", err)
	}
}

// SYS-005: somebody edits the file between reading and applying.
func TestAFileChangedMeanwhileStopsTheChange(t *testing.T) {
	f := configured("[Service]\nNice=5\n")
	raw, before := f.plan(t, ptr("[Service]\nNice=7\n"))
	f.config.Own = ownFile("[Service]\nNice=9\n")
	_, now, err := f.service().SaveDraft(context.Background(), Node{ID: "nod_1"}, "nginx.service", Settings{Expected: ptr(shaOf("[Service]\nNice=5\n")), Content: ptr("[Service]\nNice=7\n")}, "u")
	if !errors.Is(err, ErrChangedOnHost) || *now.Own.Content != "[Service]\nNice=9\n" {
		t.Fatalf("saving over another edit: %v %+v", err, now)
	}
	after, err := ConfigPlanKind{f.service()}.Draft(context.Background(), raw)
	if err != nil || !slices.Contains(failed(after), "unchanged-on-host") {
		t.Fatalf("%v %v", err, failed(after))
	}
	// Both sides are there for the person: what was planned, what is now.
	if a, b := fmt.Sprint(before.Changes), fmt.Sprint(after.Changes); !strings.Contains(a, "Nice=5") || !strings.Contains(b, "Nice=9") {
		t.Fatalf("planned %s\nnow %s", a, b)
	}
}

func TestADraftIsForOneUnitAndNoOtherSecretIsRead(t *testing.T) {
	f := configured("")
	raw, _ := f.plan(t, ptr("[Service]\nNice=5\n"))
	var p ConfigParams
	_ = json.Unmarshal(raw, &p)
	other, _ := f.vault.Create(context.Background(), secrets.CreateInput{Name: "pki", Value: []byte(`{"nodeId":"nod_1","unit":"nginx.service","content":"a=b"}`), Scope: []string{"core:pki"}})
	for name, q := range map[string]ConfigParams{
		"another unit":   {NodeID: "nod_1", Unit: "ssh.service", Draft: p.Draft},
		"another secret": {NodeID: "nod_1", Unit: "nginx.service", Draft: other.ID},
		"no draft":       {NodeID: "nod_1", Unit: "nginx.service", Draft: "sec_x"},
		"own node key":   {NodeID: "nod_1", Unit: "nginx.service", Draft: p.Draft, Fingerprint: "fp"},
	} {
		b, _ := json.Marshal(q)
		if _, err := (ConfigPlanKind{f.service()}).Draft(context.Background(), b); !errors.Is(err, plans.ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestTheSettingsGrantAndResult(t *testing.T) {
	f := configured("")
	raw, _ := f.plan(t, ptr("[Service]\nNice=5\n"))
	r, err := ConfigPlanKind{f.service()}.Job(&plans.Plan{Params: raw, Targets: []plans.Target{{Node: "fp"}}})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(r.Params), "Nice") {
		t.Fatalf("the job holds the settings: %s", r.Params)
	}
	h, j := ConfigHandler{f.service()}, &jobs.Job{Kind: ConfigKind, Params: r.Params, Node: r.Node}
	if err := h.Execute(context.Background(), j, &jobs.Step{}, nopReporter{}); err != nil {
		t.Fatal(err)
	}
	// The value the executor's own test computes.
	want := shaOf("unit_config_write:nginx.service:none:" + shaOf("[Service]\nNice=5\n"))
	if f.binding != want || !slices.Equal(f.perms, []string{PermConfigure}) || f.action.Name != ConfigKind {
		t.Fatalf("grant %v bound to %s, sent %s", f.perms, f.binding, f.action.Name)
	}
	for _, tc := range []struct {
		own    string
		reload bool
		want   bool
	}{{"", false, false}, {"[Service]\nNice=5\n", false, true}, {"[Service]\nNice=5\n", true, false}, {"[Service]\nNice=6\n", false, false}} {
		f.config.Own, f.config.NeedsReload = nil, tc.reload
		if tc.own != "" {
			f.config.Own = ownFile(tc.own)
		}
		c, err := h.Verify(context.Background(), j)
		if err != nil || c.Checks[0].Passed != tc.want {
			t.Errorf("%+v: %v %+v", tc, err, c.Checks)
		}
	}
	if err := h.Execute(context.Background(), &jobs.Job{Kind: ConfigKind, Params: raw, Node: "fp"}, &jobs.Step{}, nopReporter{}); err == nil {
		t.Fatal("an unplanned job ran")
	}
}

// A refused change says nothing was changed only when the host shows it.
func TestARefusedChangeSaysWhatIsOnTheHost(t *testing.T) {
	const old, mine = "[Service]\nNice=1\n", "[Service]\nNice=5\n"
	f := configured(old)
	raw, _ := f.plan(t, ptr(mine))
	r, err := ConfigPlanKind{f.service()}.Job(&plans.Plan{Params: raw, Targets: []plans.Target{{Node: "fp"}}})
	if err != nil {
		t.Fatal(err)
	}
	h, j := ConfigHandler{f.service()}, &jobs.Job{Kind: ConfigKind, Params: r.Params, Node: r.Node}
	f.stepErr = &jobs.StepError{Code: "UNIT_ACTION_FAILED", Summary: "refused"}
	for name, tc := range map[string]struct {
		own     string
		reload  bool
		readErr error
		want    bool
	}{
		"as before":             {own: old, want: true},
		"somebody else's":       {own: "[Service]\nNice=3\n", reload: true, want: true},
		"could not be put back": {own: mine},
		"put back, not read":    {own: old, reload: true},
		"cannot be read":        {own: old, readErr: nodes.ErrNodeOffline},
	} {
		f.config.Own, f.config.NeedsReload, f.readErr = ownFile(tc.own), tc.reload, tc.readErr
		var se *jobs.StepError
		if err := h.Execute(context.Background(), j, &jobs.Step{}, nopReporter{}); !errors.As(err, &se) || se.NothingChanged != tc.want || se.Summary != "refused" {
			t.Errorf("%s: %+v", name, err)
		}
	}
}

func TestAReportWhoseDigestDoesNotFitIsRefused(t *testing.T) {
	f := configured("")
	f.config.Own = &protocol.UnitFile{Path: "/etc/x", SHA256: shaOf("a"), Content: ptr("b")}
	var fail *Failure
	if _, err := f.service().ReadConfig(context.Background(), "fp", "nginx.service"); !errors.As(err, &fail) || fail.Code != CodeInvalidReport {
		t.Fatalf("%v", err)
	}
}
