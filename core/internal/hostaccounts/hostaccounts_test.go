package hostaccounts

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
	"github.com/HazelnutParadise/hazelminx/core/internal/secrets"
)

const pw = "correct horse battery"

type fake struct {
	memSecrets
	r       protocol.AccountReport
	u       protocol.AccountUse
	readErr error
	useErr  error
	stepErr error
	asked   int
	perms   []string
	binding string
	action  nodes.Action
}

func (f *fake) RequestAccounts(context.Context, string, protocol.ExecutorGrant) (*protocol.AccountReport, error) {
	f.asked++
	r := f.r
	return &r, f.readErr
}
func (f *fake) RequestAccountUse(_ context.Context, _ string, _ protocol.ExecutorGrant, name string) (*protocol.AccountUse, error) {
	f.asked++
	u := f.u
	if u.Account.Name == "" {
		u.Account = *f.acc(name)
	}
	return &u, f.useErr
}
func (f *fake) Issue(_ string, perms []string, _ time.Duration) (protocol.ExecutorGrant, error) {
	return protocol.ExecutorGrant{}, nil
}
func (f *fake) IssueBound(_ string, perms []string, _ time.Duration, b string) (protocol.ExecutorGrant, error) {
	f.perms, f.binding = perms, b
	return protocol.ExecutorGrant{}, nil
}
func (f *fake) Execute(_ context.Context, _ *jobs.Job, _ *jobs.Step, _ jobs.Reporter, a nodes.Action) (json.RawMessage, error) {
	f.action = a
	return json.RawMessage(`{"account":null,"homeKept":true}`), f.stepErr
}
func (f *fake) Reconcile(context.Context, *jobs.Job, *jobs.Step) (jobs.StepReport, error) {
	return jobs.StepReport{}, nil
}

func (f *fake) acc(name string) *protocol.Account {
	i := slices.IndexFunc(f.r.Accounts, func(a protocol.Account) bool { return a.Name == name })
	return &f.r.Accounts[i]
}

func ptr[T any](v T) *T { return &v }

// host has root (which nobody logs in as), ann with sudo, ops with sudo and
// bob without.
func host() *fake {
	person := func(name string, uid uint32, sudo bool) protocol.Account {
		a := protocol.Account{Name: name, UID: uid, GID: uid, Groups: []string{name}, Home: "/home/" + name, Shell: "/bin/bash", LoginShell: true,
			Password: protocol.PasswordSet, Sudo: []protocol.SudoRule{}, ReachesRoot: sudo}
		if sudo {
			a.Sudo = append(a.Sudo, protocol.SudoRule{File: ptr(ownRule(name)), All: true})
		}
		return a
	}
	root := protocol.Account{Name: "root", Groups: []string{"root"}, Home: "/root", Shell: "/bin/bash", LoginShell: true, Password: protocol.PasswordLocked,
		Sudo: []protocol.SudoRule{}, Protection: ptr(protocol.AccountRoot)}
	www := person("www-data", 33, false)
	www.Protection = ptr(protocol.AccountSystem)
	hzx := person("hazelminx", 990, false)
	hzx.Protection = ptr(protocol.AccountPlatform)
	return &fake{memSecrets: memSecrets{vals: map[string][]byte{}},
		u: protocol.AccountUse{FilesComplete: true},
		r: protocol.AccountReport{Accounts: []protocol.Account{root, person("ann", 1000, true), person("ops", 1001, true), person("bob", 1002, false), www, hzx},
			Groups: []protocol.AccountGroup{{Name: "ann", GID: 1000}, {Name: "bob", GID: 1002}, {Name: "sudo", GID: 27, GivesRoot: true}, {Name: "video", GID: 44}},
			Shells: []string{"/bin/bash"}}}
}

func (f *fake) service() *Service {
	return &Service{Hub: f, Grants: f, Steps: f, Vault: f, Node: func(_ context.Context, id string) (hostunits.Node, error) {
		if id != "nod_1" {
			return hostunits.Node{}, hostunits.ErrNoNode
		}
		return hostunits.Node{ID: id, Name: "hazel-tw-01", Fingerprint: "fp", State: "active"}, nil
	}}
}

func raw(name string, uid any, more string) json.RawMessage {
	if uid != nil {
		more = fmt.Sprintf(`"uid":%v,%s`, uid, more)
	}
	return json.RawMessage(fmt.Sprintf(`{"nodeId":"nod_1","name":%q,%s}`, name, more))
}

func (f *fake) save(t *testing.T, name string, uid uint32) string {
	t.Helper()
	id, err := f.service().SavePassword(context.Background(), hostunits.Node{ID: "nod_1", Fingerprint: "fp"}, name, NewPassword{UID: uid, Password: pw}, "usr_1")
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func checks(d *plans.Draft, st plans.CheckStatus) []string {
	out := []string{}
	for _, c := range d.Checks {
		if c.Status == st {
			out = append(out, c.ID)
		}
	}
	return out
}

func TestDraftSaysWhatAChangeMeans(t *testing.T) {
	const failed, high, warn = plans.CheckFailed, plans.CheckHighRisk, plans.CheckWarning
	only := func(f *fake) { f.acc("ops").ReachesRoot = false }
	none := func(f *fake) {}
	for name, tc := range map[string]struct {
		set  func(*fake)
		raw  json.RawMessage
		st   plans.CheckStatus
		want []string
	}{
		"disable one of two":        {none, raw("ann", 1000, `"verb":"disable"`), failed, nil},
		"disable the only way in":   {only, raw("ann", 1000, `"verb":"disable"`), failed, []string{"way-in"}},
		"delete the only way in":    {only, raw("ann", 1000, `"verb":"delete"`), failed, []string{"way-in"}},
		"take the only sudo":        {only, raw("ann", 1000, `"verb":"sudo","allow":false`), failed, []string{"way-in"}},
		"the only one leaves sudo":  {func(f *fake) { only(f); f.acc("ann").Groups = []string{"ann", "sudo"} }, raw("ann", 1000, `"verb":"groups","remove":["sudo"]`), failed, []string{"way-in"}},
		"the only one leaves video": {func(f *fake) { only(f); f.acc("ann").Groups = []string{"ann", "video"} }, raw("ann", 1000, `"verb":"groups","remove":["video"]`), failed, nil},
		"nobody can get in anyway":  {func(f *fake) { only(f); f.acc("ann").ReachesRoot = false }, raw("ann", 1000, `"verb":"disable"`), warn, []string{"way-in"}},
		"disabled already":          {func(f *fake) { f.acc("bob").Expired, f.acc("bob").Password = true, protocol.PasswordLocked }, raw("bob", 1002, `"verb":"disable"`), failed, []string{"changes-something"}},
		"enabled already":           {none, raw("bob", 1002, `"verb":"enable"`), failed, []string{"changes-something"}},
		"enable one with sudo":      {func(f *fake) { f.acc("ann").Expired = true }, raw("ann", 1000, `"verb":"enable"`), high, []string{"gives-root"}},
		"enable one without":        {func(f *fake) { f.acc("bob").Expired = true }, raw("bob", 1002, `"verb":"enable"`), high, nil},
		"give sudo":                 {none, raw("bob", 1002, `"verb":"sudo","allow":true`), high, []string{"gives-root"}},
		"sudo twice":                {none, raw("ann", 1000, `"verb":"sudo","allow":true`), failed, []string{"changes-something"}},
		"sudo from elsewhere":       {func(f *fake) { f.acc("ann").Sudo[0].File = ptr("/etc/sudoers") }, raw("ann", 1000, `"verb":"sudo","allow":false`), failed, []string{"sudo-is-ours"}},
		"no sudo on the host":       {func(f *fake) { f.acc("bob").Sudo = nil }, raw("bob", 1002, `"verb":"sudo","allow":true`), failed, []string{"sudo-readable"}},
		"sudo without a password":   {func(f *fake) { f.acc("bob").Password = protocol.PasswordNone }, raw("bob", 1002, `"verb":"sudo","allow":true`), warn, []string{"sudo-needs-password"}},
		"into the sudo group":       {none, raw("bob", 1002, `"verb":"groups","add":["sudo"]`), high, []string{"gives-root"}},
		"into another group":        {none, raw("bob", 1002, `"verb":"groups","add":["video"]`), high, nil},
		"no such group":             {none, raw("bob", 1002, `"verb":"groups","add":["nope"]`), failed, []string{"groups-there"}},
		"in no group it leaves":     {none, raw("bob", 1002, `"verb":"groups","remove":["video"]`), failed, []string{"changes-something"}},
		"its main group":            {none, raw("bob", 1002, `"verb":"groups","remove":["bob"]`), failed, []string{"main-group"}},
		"create":                    {none, raw("new", nil, `"verb":"create","shell":"/bin/bash"`), failed, nil},
		"create with sudo":          {none, raw("new", nil, `"verb":"create","shell":"/bin/bash","groups":["sudo"]`), high, []string{"gives-root"}},
		"create a taken name":       {none, raw("ann", nil, `"verb":"create","shell":"/bin/bash"`), failed, []string{"name-free"}},
		"create with a bad shell":   {none, raw("new", nil, `"verb":"create","shell":"/bin/evil"`), failed, []string{"shell-there"}},
		"another uid":               {none, raw("ann", 7, `"verb":"disable"`), failed, []string{"account-there"}},
		"root":                      {none, raw("root", 0, `"verb":"disable"`), failed, []string{"account-protected"}},
		"the system's":              {none, raw("www-data", 33, `"verb":"delete"`), failed, []string{"account-protected"}},
		"HazelminX's":               {none, raw("hazelminx", 990, `"verb":"disable"`), failed, []string{"account-protected"}},
		"two names":                 {func(f *fake) { f.acc("ops").UID = 1002 }, raw("bob", 1002, `"verb":"disable"`), failed, []string{"account-shared"}},
		"offline":                   {func(f *fake) { f.readErr = nodes.ErrNodeOffline }, raw("bob", 1002, `"verb":"enable"`), failed, []string{"accounts-readable"}},
		"use not readable":          {func(f *fake) { f.useErr = nodes.ErrNodeOffline }, raw("bob", 1002, `"verb":"delete"`), failed, []string{"accounts-readable"}},
		"use of another one":        {func(f *fake) { f.u.Account = *f.acc("ops") }, raw("bob", 1002, `"verb":"delete"`), failed, []string{"accounts-readable"}},
	} {
		f := host()
		tc.set(f)
		d, err := PlanKind{f.service()}.Draft(context.Background(), tc.raw)
		if err != nil || !slices.Equal(checks(d, tc.st), tc.want) || len(d.Changes) == 0 || !d.RequireApproval {
			t.Errorf("%s: %v %+v, want %s %v", name, err, d, tc.st, tc.want)
		}
	}
}

// SYS-007: the plan names the services, programs and schedules that still
// use the account.
func TestDraftNamesWhatStillUsesTheAccount(t *testing.T) {
	f := host()
	proc := func(pid uint32, name string, c *string) protocol.Process {
		return protocol.Process{Process: protocol.ProcessRef{PID: pid}, Name: name, ContainerID: c}
	}
	f.u = protocol.AccountUse{Processes: []protocol.Process{proc(42, "node server.js", nil), proc(43, "redis", ptr("4f"))}, Services: []string{"shop.service"},
		Schedules: []string{"/etc/cron.d/shop"}, Files: []protocol.OwnedFiles{{Directory: "/home/bob", Files: 9}, {Directory: "/srv", Files: 3}}}
	k := PlanKind{f.service()}
	d, err := k.Draft(context.Background(), raw("bob", 1002, `"verb":"delete","home":"/home/bob"`))
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(d)
	if !slices.Equal(checks(d, plans.CheckFailed), []string{"still-running"}) ||
		!slices.Equal(checks(d, plans.CheckWarning), []string{"services-use-it", "schedules-use-it", "home-is-lost", "files-stay", "files-complete"}) ||
		len(d.Affected) != 1 || d.Affected[0].Name != "shop.service" {
		t.Fatalf("%s", b)
	}
	for _, s := range []string{"node server.js (42)", "/etc/cron.d/shop", "/srv (3)"} {
		if !strings.Contains(string(b), s) {
			t.Errorf("the plan does not name %s", s)
		}
	}
	// What runs in a container is not the host's account.
	if strings.Contains(string(b), "redis") || strings.Contains(string(b), "/home/bob (9)") {
		t.Fatalf("%s", b)
	}
	d, err = k.Draft(context.Background(), raw("bob", 1002, `"verb":"disable"`))
	if err != nil || len(checks(d, plans.CheckFailed)) != 0 || !slices.Contains(checks(d, plans.CheckWarning), "still-running") {
		t.Fatalf("disable: %v %+v", err, d)
	}
	for home, set := range map[string]func(){"/home/other": func() {}, "/home/bob": func() { f.u.SharesHomeWith = []string{"ops"} }} {
		set()
		d, err = k.Draft(context.Background(), raw("bob", 1002, `"verb":"delete","home":"`+home+`"`))
		if err != nil || !slices.Contains(checks(d, plans.CheckFailed), "home-is-its-own") {
			t.Fatalf("home %s: %v %+v", home, err, d)
		}
	}
}

func TestParamsNameOneAccountAndOneChange(t *testing.T) {
	f := host()
	k := PlanKind{f.service()}
	for _, bad := range []json.RawMessage{json.RawMessage(`{}`), raw("ann", nil, `"verb":"disable"`), raw("ann", 1000, `"verb":"rename"`), raw("-rf", 1, `"verb":"disable"`), raw("a:b", 1, `"verb":"disable"`),
		raw("ann\n", 1, `"verb":"disable"`), raw(strings.Repeat("a", 33), 1, `"verb":"disable"`), raw("ann", 1000, `"verb":"disable","home":"/home/ann"`), raw("ann", 1000, `"verb":"disable","allow":true`),
		raw("ann", 1000, `"verb":"disable","draft":"sec_1"`), raw("ann", 1000, `"verb":"disable","fingerprint":"fp"`), raw("ann", 1000, `"verb":"password"`), raw("ann", 1000, `"verb":"password","password":"x"`),
		raw("ann", 1000, `"verb":"sudo"`), raw("ann", 1000, `"verb":"groups"`), raw("ann", 1000, `"verb":"groups","add":["a"],"remove":["a"]`), raw("ann", 1000, `"verb":"groups","add":["-G"]`),
		raw("ann", 1000, `"verb":"delete","home":"/home/../etc"`), raw("ann", 1000, `"verb":"delete","home":"home"`), raw("New", nil, `"verb":"create","shell":"/bin/bash"`),
		raw("hazelminx2", nil, `"verb":"create","shell":"/bin/bash"`), raw("new", nil, `"verb":"create"`), raw("new", 5, `"verb":"create","shell":"/bin/bash"`),
		raw("new", nil, `"verb":"create","shell":"/bin/bash","fullName":"a:0:0"`), raw("new", nil, `"verb":"create","shell":"/bin/bash","fullName":"a\nroot"`)} {
		if _, err := k.Draft(context.Background(), bad); !errors.Is(err, plans.ErrInvalid) {
			t.Errorf("%s: %v", bad, err)
		}
	}
	if f.asked != 0 {
		t.Errorf("the host was asked %d times", f.asked)
	}
}

// The values the executor's own test computes for the same changes.
func TestBindingIsTheExecutors(t *testing.T) {
	for in, want := range map[string]string{
		string(raw("ann", nil, `"verb":"create","shell":"/bin/bash","fullName":"Ann","groups":["ops","adm","ops"]`)): "ann:new:create:/bin/bash:adm,ops:Ann",
		string(raw("ann", 7, `"verb":"disable"`)):                   "ann:7:disable",
		string(raw("ann", 7, `"verb":"enable"`)):                    "ann:7:enable",
		string(raw("ann", 7, `"verb":"delete"`)):                    "ann:7:delete",
		string(raw("ann", 7, `"verb":"delete","home":"/home/ann"`)): "ann:7:delete:/home/ann",
		string(raw("ann", 7, `"verb":"groups","add":["b","a"]`)):    "ann:7:groups:a,b:",
		string(raw("ann", 7, `"verb":"groups","remove":["a","b"]`)): "ann:7:groups::a,b",
		string(raw("ann", 7, `"verb":"password","draft":"sec_1"`)):  "ann:7:password:" + shaOf("pw"),
		string(raw("ann", 7, `"verb":"sudo","allow":true`)):         "ann:7:sudo:true",
		string(raw("ann", 7, `"verb":"sudo","allow":false`)):        "ann:7:sudo:false",
	} {
		p, err := parse(json.RawMessage(in))
		if err != nil || p.Binding("pw") != shaOf("account_apply:"+want) {
			t.Errorf("%s: %v, not bound to %s", in, err, want)
		}
	}
}

type nopReporter struct{ log []string }

func (r *nopReporter) Log(s string)  { r.log = append(r.log, s) }
func (*nopReporter) Progress(int)    {}
func (*nopReporter) Heartbeat()      {}
func (*nopReporter) Evidence(string) {}

func (f *fake) job(t *testing.T, params json.RawMessage) *jobs.Job {
	t.Helper()
	r, err := PlanKind{f.service()}.Job(&plans.Plan{Params: params, Targets: []plans.Target{{Node: "fp"}}})
	if err != nil {
		t.Fatal(err)
	}
	return &jobs.Job{Kind: Kind, Params: r.Params, Node: r.Node}
}

func TestAPasswordIsForOneAccountAndErasedOnceUsed(t *testing.T) {
	ctx := context.Background()
	f := host()
	s := f.service()
	node := hostunits.Node{ID: "nod_1", Fingerprint: "fp"}
	for _, bad := range []string{"", "tiny7", "line\nroot:x-long", strings.Repeat("x", 512), "bad\xff-utf-eight"} {
		if _, err := s.SavePassword(ctx, node, "bob", NewPassword{1002, bad}, "u"); !errors.Is(err, ErrBadPassword) || bad != "" && strings.Contains(err.Error(), bad) {
			t.Errorf("%q: %v", bad, err)
		}
	}
	if _, err := s.SavePassword(ctx, node, "bob", NewPassword{7, pw}, "u"); !errors.Is(err, ErrNoAccount) {
		t.Errorf("another uid: %v", err)
	}
	pass := func(name string, uid int, id string) json.RawMessage {
		return raw(name, uid, `"verb":"password","draft":"`+id+`"`)
	}
	id := f.save(t, "bob", 1002)
	k := PlanKind{s}
	d, err := k.Draft(ctx, pass("bob", 1002, id))
	if err != nil || len(checks(d, plans.CheckFailed))+len(checks(d, plans.CheckHighRisk)) != 0 {
		t.Fatalf("%v %+v", err, d)
	}
	if b, _ := json.Marshal(d); strings.Contains(string(b), pw) || strings.Contains(string(b), shaOf(pw)) {
		t.Fatalf("the plan tells the password: %s", b)
	}
	// Bob's draft for ann, and a secret that is no draft.
	other, _ := f.Create(ctx, secrets.CreateInput{Value: []byte(`{}`), Scope: []string{"else"}})
	for _, bad := range []json.RawMessage{pass("ann", 1000, id), pass("bob", 1002, other.ID), pass("bob", 1002, "sec_none")} {
		if _, err := k.Draft(ctx, bad); !errors.Is(err, plans.ErrInvalid) {
			t.Errorf("%s: %v", bad, err)
		}
	}
	// The password of whoever can become root is as good as root.
	for name, set := range map[string]func(*fake){"ann": func(*fake) {}, "root": func(*fake) {},
		"bob": func(f *fake) {
			f.acc("bob").Groups = []string{"bob", "sudo"}
			f.acc("bob").Password = protocol.PasswordNone
		}, "ops": func(f *fake) { f.acc("ops").Sudo = nil }} {
		f := host()
		set(f)
		uid := f.acc(name).UID
		d, err := PlanKind{f.service()}.Draft(ctx, pass(name, int(uid), f.save(t, name, uid)))
		if err != nil || !slices.Equal(checks(d, plans.CheckHighRisk), []string{"gives-root"}) || len(checks(d, plans.CheckFailed)) != 0 {
			t.Errorf("%s: %v %+v", name, err, d)
		}
	}

	h := Handler{s}
	j := f.job(t, pass("bob", 1002, id))
	if strings.Contains(string(j.Params), pw) {
		t.Fatal("the job holds the password")
	}
	stored := func(id string) bool { return f.vals[id] != nil }
	for _, tc := range []struct {
		err  error
		left bool
	}{
		{jobs.ErrDisconnected, true}, // may not have run: it is sent again
		{&jobs.StepError{Code: "X", Retryable: true}, true},
		{&jobs.StepError{Code: "X"}, false},
	} {
		f.stepErr = tc.err
		if err := h.Execute(ctx, j, &jobs.Step{}, &nopReporter{}); !errors.Is(err, tc.err) {
			t.Fatal(err)
		}
		act, _ := f.action.Params["act"].(map[string]any)
		if act["password"] != pw || !slices.Equal(f.perms, []string{PermManage}) || stored(id) != tc.left {
			t.Fatalf("after %v: sent %v, kept %v", tc.err, act, stored(id))
		}
	}
	id = f.save(t, "bob", 1002)
	f.stepErr = nil
	// Stopped right after the change: it is erased all the same.
	stopped, cancel := context.WithCancel(ctx)
	cancel()
	_, _ = h.Verify(stopped, f.job(t, pass("bob", 1002, id)))
	if stored(id) {
		t.Fatal("a used password is still stored")
	}
	if err := h.Execute(ctx, f.job(t, pass("bob", 1002, id)), &jobs.Step{}, &nopReporter{}); err == nil {
		t.Fatal("it was used twice")
	}
	// Verify erases drafts only, whatever id the plan names.
	_, _ = h.Verify(ctx, f.job(t, pass("bob", 1002, other.ID)))
	if !stored(other.ID) {
		t.Fatal("another secret was erased")
	}
	old, fresh := f.save(t, "bob", 1002), f.save(t, "bob", 1002)
	for i := range f.list {
		if f.list[i].ID == old || f.list[i].ID == other.ID {
			f.list[i].ExpiresAt = ptr(time.Now().Add(-time.Second))
		}
	}
	if err := s.Purge(ctx); err != nil || stored(old) || !stored(fresh) || !stored(other.ID) {
		t.Fatalf("purge: %v, old %v fresh %v other %v", err, stored(old), stored(fresh), stored(other.ID))
	}
}

func TestVerifyGoesByWhatTheHostSays(t *testing.T) {
	ctx := context.Background()
	for name, tc := range map[string]struct {
		raw  json.RawMessage
		make func(*fake)
	}{
		"create": {raw("new", nil, `"verb":"create","shell":"/bin/bash","groups":["video"]`), func(f *fake) {
			f.r.Accounts = append(f.r.Accounts, protocol.Account{Name: "new", UID: 9, Shell: "/bin/bash", Groups: []string{"new", "video"}})
		}},
		"disable": {raw("bob", 1002, `"verb":"disable"`), func(f *fake) { f.acc("bob").Expired, f.acc("bob").Password = true, protocol.PasswordLocked }},
		"delete":  {raw("bob", 1002, `"verb":"delete"`), func(f *fake) { f.acc("bob").Name = "x" }},
		"groups":  {raw("bob", 1002, `"verb":"groups","add":["video"]`), func(f *fake) { f.acc("bob").Groups = []string{"bob", "video"} }},
		"sudo":    {raw("bob", 1002, `"verb":"sudo","allow":true`), func(f *fake) { f.acc("bob").Sudo = []protocol.SudoRule{{All: true}} }},
		"no sudo": {raw("ann", 1000, `"verb":"sudo","allow":false`), func(f *fake) { f.acc("ann").Sudo = []protocol.SudoRule{} }},
	} {
		f := host()
		h, j := Handler{f.service()}, f.job(t, tc.raw)
		if r, err := h.Verify(ctx, j); err != nil || r.Checks[0].Passed {
			t.Errorf("%s: passed before it was so: %v %+v", name, err, r)
		}
		tc.make(f)
		if r, err := h.Verify(ctx, j); err != nil || !r.Checks[0].Passed {
			t.Errorf("%s: %v %+v", name, err, r)
		}
		f.readErr = nodes.ErrNodeOffline
		if _, err := h.Verify(ctx, j); !errors.Is(err, jobs.ErrDisconnected) {
			t.Errorf("%s offline: %v", name, err)
		}
	}
	f := host()
	bare := &jobs.Job{Kind: Kind, Params: raw("bob", 1002, `"verb":"delete"`), Node: "fp"}
	if err := (Handler{f.service()}).Execute(ctx, bare, &jobs.Step{}, &nopReporter{}); err == nil || f.action.Name != "" {
		t.Fatalf("an unplanned job ran: %v", err)
	}
	rep := &nopReporter{}
	if err := (Handler{f.service()}).Execute(ctx, f.job(t, raw("bob", 1002, `"verb":"delete","home":"/home/bob"`)), &jobs.Step{}, rep); err != nil || len(rep.log) != 1 {
		t.Fatalf("a home that stayed is not told: %v %v", err, rep.log)
	}
}
