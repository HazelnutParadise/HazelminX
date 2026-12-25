package hostprocesses

// End to end on a real Linux host: Core (hub, grants, job engine) ← real
// hazelminx-agent ← real hazelminx-privileged ← the kernel. Setup as in
// internal/hostunits/interop_test.go; it needs root, systemd and
// HAZELMINX_DISPOSABLE_HOST=1.

import (
	"context"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/grants"
	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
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

func TestInteropProcessesOnARealHost(t *testing.T) {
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
	// systemd is the parent, so an ended process is gone at once. polite ends
	// when asked, deaf ignores that, and kept is started again by its service.
	const secret = "S3cretArgument"
	must(os.WriteFile("/usr/local/bin/hzx-deaf", []byte("#!/bin/sh\ntrap '' TERM\nwhile :; do sleep 0.2; done\n"), 0o755))
	unit := func(name, body string) {
		must(os.WriteFile("/etc/systemd/system/"+name, []byte("[Service]\n"+body), 0o644))
	}
	unit("hzx-p-polite.service", "ExecStart=/bin/sleep infinity\n")
	unit("hzx-p-deaf.service", "ExecStart=/usr/local/bin/hzx-deaf "+secret+"\nTimeoutStopSec=1\n")
	unit("hzx-p-kept.service", "ExecStart=/bin/sleep infinity\nRestart=always\nRestartSec=0\n")
	sh("systemctl daemon-reload; systemctl start hzx-p-polite hzx-p-deaf hzx-p-kept")
	t.Cleanup(func() {
		sh("systemctl stop hzx-p-polite hzx-p-deaf hzx-p-kept; rm -f /etc/systemd/system/hzx-p-*.service /usr/local/bin/hzx-deaf; systemctl daemon-reload; systemctl reset-failed")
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
	base := fmt.Sprintf("/var/lib/hzx-processes-interop-%d", os.Getpid())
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
	eventually("agent session", func() bool { s, ok := hub.Session(fp); return ok && s.Supports(protocol.CapHostProcesses, 1) })

	st, err := store.Open(ctx, filepath.Join(work, "core.db"))
	must(err)
	t.Cleanup(func() { st.Close() })
	svc := &Service{Hub: hub, Grants: issuer, Steps: nodes.NewStepRunner(hub), Node: func(context.Context, string) (hostunits.Node, error) {
		return hostunits.Node{ID: "nod_1", Name: "host", Fingerprint: fp, State: "active"}, nil
	}}
	engine := jobs.New(jobs.NewSQLStore(st.DB), jobs.Options{PollInterval: 10 * time.Millisecond})
	must(engine.Register(Handler{svc}))
	engine.Start(ctx)
	t.Cleanup(engine.Stop)

	mainPID := func(unit string) uint32 {
		t.Helper()
		n, err := strconv.ParseUint(sh("systemctl show -p MainPID --value "+unit), 10, 32)
		if err != nil || n == 0 {
			t.Fatalf("%s is not running", unit)
		}
		return uint32(n)
	}
	list, err := svc.View(ctx, fp)
	must(err)
	find := func(pid uint32) protocol.Process {
		t.Helper()
		i := slices.IndexFunc(list.Processes, func(p protocol.Process) bool { return p.Process.PID == pid })
		if i < 0 {
			t.Fatalf("PID %d is not listed", pid)
		}
		return list.Processes[i]
	}
	if b, _ := json.Marshal(list); strings.Contains(string(b), secret) {
		t.Fatal("an argument is in the list")
	}
	deaf := find(mainPID("hzx-p-deaf"))
	if !strings.Contains(deaf.Name, "hzx-deaf") || deaf.Unit == nil || *deaf.Unit != "hzx-p-deaf.service" || deaf.User == nil || *deaf.User != "root" ||
		deaf.StartedAt == nil || time.Since(*deaf.StartedAt).Abs() > 10*time.Minute || deaf.MemoryBytes == 0 || deaf.Protection != nil {
		t.Fatalf("listed %+v", deaf)
	}
	t.Logf("listed %d processes and %d kernel threads", len(list.Processes), list.KernelThreads)

	raw := func(p protocol.Process, verb string, nice *int) json.RawMessage {
		b, _ := json.Marshal(Params{NodeID: "nod_1", ProcessRef: p.Process, Verb: verb, Nice: nice})
		return b
	}
	refused := func(raw json.RawMessage) []string {
		t.Helper()
		d, err := PlanKind{svc}.Draft(ctx, raw)
		must(err)
		return checks(d, plans.CheckFailed)
	}
	n := 0
	do := func(raw json.RawMessage) *jobs.Job {
		t.Helper()
		n++
		r, err := PlanKind{svc}.Job(&plans.Plan{Params: raw, Targets: []plans.Target{{Node: fp}}})
		must(err)
		r.RequestID, r.Requester = fmt.Sprintf("r%d", n), "user-interop"
		sub, _, err := engine.Submit(ctx, r)
		must(err)
		var j *jobs.Job
		eventually("job", func() bool {
			j, err = engine.Get(ctx, sub.ID)
			must(err)
			return j.State == jobs.StateSucceeded || j.State == jobs.StateFailed || j.State == jobs.StateNeedsAttention
		})
		if b, _ := json.Marshal(j); strings.Contains(string(b), secret) {
			t.Fatal("an argument is in the job")
		}
		return j
	}
	want := func(what string, j *jobs.Job, s jobs.State) {
		t.Helper()
		if j.State != s {
			b, _ := json.Marshal(j)
			t.Fatalf("%s: %s, want %s\n%s", what, j.State, s, b)
		}
	}

	// A reused PID: the same number with another start time. The job is sent
	// although the plan would refuse, and the executor sends no signal.
	other := deaf
	other.Process.StartTicks++
	if got := refused(raw(other, VerbKill, nil)); !slices.Equal(got, []string{"process-there"}) {
		t.Fatalf("a reused PID: %v", got)
	}
	want("a reused PID", do(raw(other, VerbKill, nil)), jobs.StateFailed)
	if mainPID("hzx-p-deaf") != deaf.Process.PID {
		t.Fatal("the other process was ended")
	}

	want("priority", do(raw(deaf, VerbPriority, ptr(7))), jobs.StateSucceeded)
	if got := sh(fmt.Sprintf("cut -d' ' -f19 /proc/%d/stat", deaf.Process.PID)); got != "7" {
		t.Fatalf("priority on the host: %q", got)
	}
	// Asked to end, it stays: the job says so and nothing goes further.
	want("a process that does not end", do(raw(deaf, VerbTerminate, nil)), jobs.StateFailed)
	if mainPID("hzx-p-deaf") != deaf.Process.PID {
		t.Fatal("it was ended without being asked to by force")
	}
	want("by force", do(raw(deaf, VerbKill, nil)), jobs.StateSucceeded)
	if got := sh("systemctl is-active hzx-p-deaf"); got != "failed" {
		t.Fatalf("after kill: %s", got)
	}
	polite := find(mainPID("hzx-p-polite"))
	want("a process that ends", do(raw(polite, VerbTerminate, nil)), jobs.StateSucceeded)
	if got := sh("systemctl is-active hzx-p-polite"); got != "inactive" {
		t.Fatalf("after terminate: %s", got)
	}
	// The service starts another one: the one that was named has ended.
	kept := find(mainPID("hzx-p-kept"))
	d, err := PlanKind{svc}.Draft(ctx, raw(kept, VerbTerminate, nil))
	must(err)
	if got := checks(d, plans.CheckWarning); !slices.Equal(got, []string{"service-restarts-it"}) {
		t.Fatalf("warned %v", got)
	}
	want("a process its service starts again", do(raw(kept, VerbTerminate, nil)), jobs.StateSucceeded)
	eventually("the service's next process", func() bool {
		return sh("systemctl is-active hzx-p-kept") == "active" && mainPID("hzx-p-kept") != kept.Process.PID
	})

	// PID 1 and HazelminX itself, planned or sent anyway.
	own := []protocol.Process{find(1)}
	for _, p := range list.Processes {
		if strings.HasPrefix(p.Name, "hazelminx-") {
			own = append(own, p)
		}
	}
	if len(own) < 3 {
		t.Fatalf("HazelminX's own processes are not listed: %d", len(own))
	}
	for _, p := range own {
		if got := refused(raw(p, VerbKill, nil)); !slices.Equal(got, []string{"process-protected"}) {
			t.Fatalf("%s: %v", p.Name, got)
		}
		want(p.Name, do(raw(p, VerbKill, nil)), jobs.StateFailed)
		want(p.Name, do(raw(p, VerbPriority, ptr(19))), jobs.StateFailed)
	}
	if strings.Contains(logs.b.String(), secret) {
		t.Fatal("an argument is in a log")
	}
}
