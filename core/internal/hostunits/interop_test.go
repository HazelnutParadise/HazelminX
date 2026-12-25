package hostunits

// End to end on a real Linux host: Core (hub, grants, job engine) ← real
// hazelminx-agent ← real hazelminx-privileged ← systemd. Setup as in
// internal/hostledger/interop_test.go; it needs root, systemd and
// HAZELMINX_DISPOSABLE_HOST=1.

import (
	"context"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/grants"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
	"github.com/HazelnutParadise/hazelminx/core/internal/secrets"
	"github.com/HazelnutParadise/hazelminx/core/internal/store"
)

type memSecrets struct {
	list []secrets.Secret
	vals map[string][]byte
}

func (m *memSecrets) List(context.Context) ([]secrets.Secret, error) { return m.list, nil }

func (m *memSecrets) Create(_ context.Context, in secrets.CreateInput) (secrets.Secret, error) {
	s := secrets.Secret{ID: fmt.Sprintf("sec_%d", len(m.list)+1), Kind: in.Kind, Name: in.Name, Scope: in.Scope}
	m.list = append(m.list, s)
	m.vals[s.ID] = append([]byte(nil), in.Value...)
	return s, nil
}

func (m *memSecrets) Reveal(_ context.Context, req secrets.RevealRequest) ([]byte, int, error) {
	for _, s := range m.list {
		if s.ID == req.ID {
			if !slices.Contains(s.Scope, req.Consumer) {
				return nil, 0, secrets.ErrOutOfScope
			}
			return append([]byte(nil), m.vals[s.ID]...), 1, nil
		}
	}
	return nil, 0, secrets.ErrNotFound
}

func (m *memSecrets) CreateAll(ctx context.Context, ins []secrets.CreateInput) ([]secrets.Secret, error) {
	var out []secrets.Secret
	for _, in := range ins {
		s, err := m.Create(ctx, in)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, nil
}

type syncLog struct {
	mu sync.Mutex
	b  strings.Builder
}

func (l *syncLog) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func TestInteropUnitsOnARealHost(t *testing.T) {
	agentBin, privBin := os.Getenv("HAZELMINX_AGENT_BIN"), os.Getenv("HAZELMINX_PRIVILEGED_BIN")
	if agentBin == "" || privBin == "" {
		t.Skip("HAZELMINX_AGENT_BIN and HAZELMINX_PRIVILEGED_BIN not set")
	}
	if os.Getenv("HAZELMINX_DISPOSABLE_HOST") != "1" || os.Geteuid() != 0 {
		t.Skip("changes the host: needs root and HAZELMINX_DISPOSABLE_HOST=1")
	}
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	sh := func(cmd string) string {
		out, _ := exec.Command("/bin/sh", "-c", cmd).CombinedOutput()
		return strings.TrimSpace(string(out))
	}
	// app needs base: stopping base stops app.
	unitFile := func(name, body string) {
		must(os.WriteFile("/etc/systemd/system/"+name, []byte(body), 0o644))
	}
	unitFile("hzx-i-base.service", "[Unit]\nDescription=interop base\n[Service]\nExecStart=/bin/sleep infinity\n[Install]\nWantedBy=multi-user.target\n")
	unitFile("hzx-i-app.service", "[Unit]\nRequires=hzx-i-base.service\nAfter=hzx-i-base.service\nStartLimitIntervalSec=0\n[Service]\nExecStart=/bin/sleep infinity\n")
	unitFile("hzx-i-broken.service", "[Service]\nType=oneshot\nExecStart=/bin/false\n")
	sh("systemctl daemon-reload; systemctl start hzx-i-app.service")
	t.Cleanup(func() {
		sh("systemctl disable --now hzx-i-base.service hzx-i-app.service; rm -rf /etc/systemd/system/hzx-i-*.service /etc/systemd/system/hzx-i-base.service.d; systemctl daemon-reload; systemctl reset-failed")
	})

	sec := &memSecrets{vals: map[string][]byte{}}
	pki, err := nodes.LoadOrCreatePKI(ctx, sec, nil)
	must(err)
	issuer, err := grants.LoadOrCreate(ctx, sec, nil)
	must(err)
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	hub := nodes.NewHub(nodes.HubOptions{PKI: pki, CoreVersion: "test", Heartbeat: time.Second, Logger: quiet})
	srv := httptest.NewUnstartedServer(hub)
	srv.TLS = pki.ServerTLSConfig()
	srv.StartTLS()
	t.Cleanup(func() { hub.Close(); srv.Close() })

	logs := &syncLog{}
	start := func(bin string, args ...string) *exec.Cmd {
		cmd := exec.Command(bin, args...)
		cmd.Stdout, cmd.Stderr = logs, logs
		must(cmd.Start())
		t.Cleanup(func() { _ = cmd.Process.Signal(syscall.SIGTERM); _ = cmd.Wait() })
		return cmd
	}
	eventually := func(what string, ok func() bool) {
		t.Helper()
		for end := time.Now().Add(15 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
			if ok() {
				return
			}
		}
		out := logs.b.String()
		t.Fatalf("%s did not happen\n%s", what, out[max(0, len(out)-3000):])
	}
	work := t.TempDir()
	base := fmt.Sprintf("/var/lib/hzx-units-interop-%d", os.Getpid())
	must(os.Mkdir(base, 0o755))
	must(os.Chmod(base, 0o755))
	t.Cleanup(func() { _ = os.RemoveAll(base) })
	sock, pub := filepath.Join(work, "privileged.sock"), filepath.Join(work, "issuer.pub")
	must(os.WriteFile(pub, issuer.PublicKeyPEM(), 0o644))
	start(privBin, "--config", "/nonexistent.toml", "--socket", sock, "--issuer-key", pub, "--allowed-uid", "0", "--ledger-dir", base+"/ledger", "run")
	eventually("executor socket", func() bool { _, err := os.Stat(sock); return err == nil })

	state := filepath.Join(work, "agent")
	if out, err := exec.Command(agentBin, "--config", "/nonexistent.toml", "--state-dir", state, "identity").CombinedOutput(); err != nil {
		t.Fatalf("identity: %v %s", err, out)
	}
	pubPEM, err := os.ReadFile(state + "/identity/node.pub")
	must(err)
	block, _ := pem.Decode(pubPEM)
	k, err := x509.ParsePKIXPublicKey(block.Bytes)
	must(err)
	fp := protocol.Fingerprint(k.(ed25519.PublicKey))
	cert, err := pki.IssueNodeCertificate(k.(ed25519.PublicKey), time.Hour)
	must(err)
	must(os.WriteFile(state+"/identity/node.crt", cert, 0o644))
	must(os.WriteFile(state+"/identity/core-ca.crt", pki.CACertificatePEM(), 0o644))
	cfg := filepath.Join(work, "agent.toml")
	must(os.WriteFile(cfg, fmt.Appendf(nil, "privileged_socket = %q\n", sock), 0o644))
	_, port, _ := net.SplitHostPort(srv.Listener.Addr().String())
	start(agentBin, "--config", cfg, "--state-dir", state, "--core-url", "https://127.0.0.1:"+port, "run")
	eventually("agent session", func() bool { s, ok := hub.Session(fp); return ok && s.Supports(protocol.CapHostUnits, 1) })

	st, err := store.Open(ctx, filepath.Join(work, "core.db"))
	must(err)
	t.Cleanup(func() { st.Close() })
	svc := &Service{Hub: hub, Grants: issuer, Steps: nodes.NewStepRunner(hub), Vault: sec, Node: func(context.Context, string) (Node, error) {
		return Node{ID: "nod_1", Name: "host", Fingerprint: fp, State: "active"}, nil
	}}
	engine := jobs.New(jobs.NewSQLStore(st.DB), jobs.Options{PollInterval: 10 * time.Millisecond})
	must(engine.Register(Handler{svc}))
	must(engine.Register(ConfigHandler{svc}))
	engine.Start(ctx)
	t.Cleanup(engine.Stop)

	list, err := svc.Read(ctx, fp, "")
	must(err)
	byName := map[string]protocol.HostUnit{}
	for _, u := range list.Units {
		byName[u.Name] = u
	}
	if u := byName["hzx-i-base.service"]; u.ActiveState != "active" || u.UnitFileState != "disabled" || u.CanReload || u.Description != "interop base" {
		t.Fatalf("listed %+v of %d", u, len(list.Units))
	}
	t.Logf("listed %d units", len(list.Units))

	draft := func(unit, verb string) *plans.Draft {
		t.Helper()
		b, _ := json.Marshal(Params{NodeID: "nod_1", Unit: unit, Verb: verb})
		d, err := PlanKind{svc}.Draft(ctx, b)
		must(err)
		return d
	}
	if d := draft("hzx-i-base.service", VerbStop); len(d.Affected) != 1 || d.Affected[0].Name != "hzx-i-app.service" {
		t.Fatalf("affected %+v", d.Affected)
	}
	if got := failed(draft("hzx-i-base.service", VerbReload)); len(got) != 1 {
		t.Fatalf("a unit without reload: %v", got)
	}
	if got := failed(draft("hzx-i-none.service", VerbStart)); len(got) != 1 {
		t.Fatalf("a unit that does not exist: %v", got)
	}

	n := 0
	do := func(unit, verb string) *jobs.Job {
		t.Helper()
		n++
		b, _ := json.Marshal(Params{NodeID: "nod_1", Unit: unit, Verb: verb})
		r, err := PlanKind{svc}.Job(&plans.Plan{Params: b, Targets: []plans.Target{{Node: fp}}})
		must(err)
		r.RequestID, r.Requester = fmt.Sprintf("r%d", n), "user-interop"
		sub, _, err := engine.Submit(ctx, r)
		must(err)
		var j *jobs.Job
		eventually(verb+" "+unit, func() bool {
			j, err = engine.Get(ctx, sub.ID)
			must(err)
			return j.State == jobs.StateSucceeded || j.State == jobs.StateFailed || j.State == jobs.StateNeedsAttention
		})
		t.Logf("%s %s: %s", verb, unit, j.State)
		return j
	}
	for _, step := range []struct{ verb, unit, probe, want string }{
		{VerbStop, "hzx-i-base.service", "systemctl is-active hzx-i-base hzx-i-app", "inactive\ninactive"},
		{VerbStart, "hzx-i-app.service", "systemctl is-active hzx-i-base hzx-i-app", "active\nactive"},
		{VerbRestart, "hzx-i-base.service", "systemctl is-active hzx-i-base hzx-i-app", "active\nactive"},
		{VerbEnable, "hzx-i-base.service", "systemctl is-enabled hzx-i-base", "enabled"},
		{VerbDisable, "hzx-i-base.service", "systemctl is-enabled hzx-i-base", "disabled"},
	} {
		if j := do(step.unit, step.verb); j.State != jobs.StateSucceeded {
			t.Fatalf("%s %s: %s %+v\n%s", step.verb, step.unit, j.State, j.Steps, logs.b.String())
		}
		if got := sh(step.probe); got != step.want {
			t.Fatalf("after %s %s systemd says %q", step.verb, step.unit, got)
		}
	}
	// SYS-005: settings are checked, written, kept and put back; the unit is
	// never restarted for it.
	const own = "/etc/systemd/system/hzx-i-base.service.d/90-hazelminx.conf"
	save := func(expected, content *string) (json.RawMessage, error) {
		id, _, err := svc.SaveDraft(ctx, Node{ID: "nod_1", Fingerprint: fp}, "hzx-i-base.service", Settings{Expected: expected, Content: content}, "u")
		b, _ := json.Marshal(ConfigParams{NodeID: "nod_1", Unit: "hzx-i-base.service", Draft: id})
		return b, err
	}
	apply := func(raw json.RawMessage) (*jobs.Job, string) {
		t.Helper()
		n++
		req, err := ConfigPlanKind{svc}.Job(&plans.Plan{Params: raw, Targets: []plans.Target{{Node: fp}}})
		must(err)
		req.RequestID, req.Requester = fmt.Sprintf("r%d", n), "user-interop"
		sub, _, err := engine.Submit(ctx, req)
		must(err)
		var j *jobs.Job
		eventually("settings job", func() bool {
			j, err = engine.Get(ctx, sub.ID)
			must(err)
			return j.State == jobs.StateSucceeded || j.State == jobs.StateFailed || j.State == jobs.StateNeedsAttention
		})
		b, _ := json.Marshal(j)
		return j, string(b)
	}
	pid := sh("systemctl show -p MainPID --value hzx-i-base")
	first := "[Service]\nNice=5\nEnvironment=HZX_A=hunter2 \\\n # not the end\n \"HZX_B=b c\" HZX_C=1\n"
	raw, err := save(nil, &first)
	must(err)
	d, err := ConfigPlanKind{svc}.Draft(ctx, raw)
	must(err)
	if len(failed(d)) != 0 {
		t.Fatalf("plan: %+v", d.Checks)
	}
	j, text := apply(raw)
	if j.State != jobs.StateSucceeded || strings.Contains(text+logs.b.String(), "hunter2") {
		t.Fatalf("good settings, or the password is in the job or a log: %s\n%s", text, logs.b.String())
	}
	if got := sh("cat " + own); got != strings.TrimSpace(first) {
		t.Fatalf("on the host: %q", got)
	}
	if got := sh("systemctl show -p Nice --value hzx-i-base; systemctl show -p MainPID --value hzx-i-base"); got != "5\n"+pid {
		t.Fatalf("after the change: %q, started as %s", got, pid)
	}
	// systemd reads the variables this package names in the plan.
	env := sh("systemctl show -p Environment --value hzx-i-base")
	if got := fmt.Sprint(names(env)); got != "[HZX_A HZX_B HZX_C]" || !slices.ContainsFunc(d.Changes, func(c plans.Change) bool { return c.Path == "Service.Environment[HZX_A, HZX_B, HZX_C]" }) {
		t.Fatalf("systemd says %q, the plan %+v", env, d.Changes)
	}
	// Settings systemd does not take never reach /etc.
	sum, bad := shaOf(first), "[Service]\nNice=5\nExecStartPre=relative/path\n"
	raw, err = save(&sum, &bad)
	must(err)
	if j, text := apply(raw); j.State == jobs.StateSucceeded || !strings.Contains(text, "does not accept") || sh("cat "+own) != strings.TrimSpace(first) {
		t.Fatalf("bad settings: %s", text)
	}
	// Somebody edits the file after the plan was approved.
	second := "[Service]\nNice=7\n"
	raw, err = save(&sum, &second)
	must(err)
	theirs := "[Service]\nNice=9\n"
	must(os.WriteFile(own, []byte(theirs), 0o644))
	if j, text := apply(raw); j.State == jobs.StateSucceeded || !strings.Contains(text, "changed by somebody else") || sh("cat "+own) != strings.TrimSpace(theirs) {
		t.Fatalf("over another edit: %s", text)
	}
	if _, err := save(&sum, &second); !errors.Is(err, ErrChangedOnHost) {
		t.Fatalf("draft over another edit: %v", err)
	}
	// Taking it away; what was there is kept where the job says.
	sum = shaOf(theirs)
	raw, err = save(&sum, nil)
	must(err)
	j, text = apply(raw)
	if j.State != jobs.StateSucceeded || !strings.Contains(text, "backup:"+base) {
		t.Fatalf("removal: %s", text)
	}
	if got := sh("ls " + own + "; cat " + base + "/ledger/backups/" + sum); !strings.Contains(got, "No such file") || !strings.Contains(got, "Nice=9") {
		t.Fatalf("after the removal: %q", got)
	}
	if got := sh("systemctl show -p MainPID --value hzx-i-base"); got != pid {
		t.Fatalf("the unit was restarted: %s, was %s", got, pid)
	}
	// People who may only read cannot use up the executor's slots: work still
	// gets through while many of them read at once.
	stop, readers := make(chan struct{}), sync.WaitGroup{}
	for range 60 {
		readers.Go(func() {
			for {
				select {
				case <-stop:
					return
				default:
					_, _ = svc.View(ctx, fp, "")
				}
			}
		})
	}
	refused := 0
	for range 10 {
		if j := do("hzx-i-app.service", VerbRestart); j.State != jobs.StateSucceeded {
			refused++
			b, _ := json.Marshal(j.Steps)
			t.Logf("steps: %s", b)
		}
	}
	close(stop)
	readers.Wait()
	if refused > 0 {
		t.Fatalf("%d of 10 jobs failed while others were reading", refused)
	}
	// A start that fails is a failed job that says why.
	j = do("hzx-i-broken.service", VerbStart)
	b, _ := json.Marshal(j)
	if j.State == jobs.StateSucceeded || !strings.Contains(string(b), "UNIT_ACTION_FAILED") || !strings.Contains(string(b), "failed (failed)") {
		t.Fatalf("broken unit: %s", b)
	}
	var f *Failure
	if _, err := svc.Read(ctx, "not-a-node", ""); !errors.As(err, &f) || f.Code != CodeNodeOffline {
		t.Fatalf("unknown node: %v", err)
	}
}
