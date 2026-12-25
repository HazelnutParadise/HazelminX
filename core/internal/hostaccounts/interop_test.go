package hostaccounts

// End to end on a real Linux host: Core (hub, grants, job engine) ← real
// hazelminx-agent ← real hazelminx-privileged ← the kernel. Setup as in
// internal/hostunits/interop_test.go; it needs root, systemd and
// HAZELMINX_DISPOSABLE_HOST=1.

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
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
	s := secrets.Secret{ID: "sec_" + rand.Text(), Kind: in.Kind, Name: in.Name, Scope: in.Scope, ExpiresAt: in.ExpiresAt}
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

func (m *memSecrets) Erase(_ context.Context, id, _ string) error {
	delete(m.vals, id)
	m.list = slices.DeleteFunc(m.list, func(s secrets.Secret) bool { return s.ID == id })
	return nil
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

func TestInteropAccountsOnARealHost(t *testing.T) {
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
	const secret = "S3cret-Horse-Battery"
	clean := func() {
		sh("systemctl stop hzx-a-shop; rm -f /etc/systemd/system/hzx-a-shop.service /etc/cron.d/hzx-a /etc/sudoers.d/90-hazelminx-hzx-*; userdel -rf hzx-ann; userdel -rf hzx-ops; systemctl daemon-reload")
	}
	clean()
	t.Cleanup(clean)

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
		// A new home is a copy of /etc/skel, which is gigabytes on some hosts.
		for end := time.Now().Add(3 * time.Minute); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
			if ok() {
				return
			}
		}
		out := logs.b.String()
		t.Fatalf("%s did not happen\n%s", what, out[max(0, len(out)-3000):])
	}
	work := t.TempDir()
	base := fmt.Sprintf("/var/lib/hzx-accounts-interop-%d", os.Getpid())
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
	eventually("agent session", func() bool { s, ok := hub.Session(fp); return ok && s.Supports(protocol.CapHostAccounts, 1) })

	st, err := store.Open(ctx, filepath.Join(work, "core.db"))
	must(err)
	t.Cleanup(func() { st.Close() })
	svc := &Service{Hub: hub, Grants: issuer, Steps: nodes.NewStepRunner(hub), Vault: sec, Node: func(context.Context, string) (hostunits.Node, error) {
		return hostunits.Node{ID: "nod_1", Name: "host", Fingerprint: fp, State: "active"}, nil
	}}
	engine := jobs.New(jobs.NewSQLStore(st.DB), jobs.Options{PollInterval: 10 * time.Millisecond})
	must(engine.Register(Handler{svc}))
	engine.Start(ctx)
	t.Cleanup(engine.Stop)

	draft := func(raw json.RawMessage) *plans.Draft {
		t.Helper()
		d, err := PlanKind{svc}.Draft(ctx, raw)
		must(err)
		return d
	}
	refused := func(what string, raw json.RawMessage, want ...string) {
		t.Helper()
		if got := checks(draft(raw), plans.CheckFailed); !slices.Equal(got, want) {
			t.Fatalf("%s: failed %v, want %v", what, got, want)
		}
	}
	n := 0
	// run submits the job as an approved plan would, whatever its checks say.
	run := func(what string, raw json.RawMessage, want jobs.State) *jobs.Job {
		t.Helper()
		n++
		r, err := PlanKind{svc}.Job(&plans.Plan{Params: raw, Targets: []plans.Target{{Node: fp}}})
		must(err)
		r.RequestID, r.Requester = fmt.Sprintf("r%d", n), "user-interop"
		sub, _, err := engine.Submit(ctx, r)
		must(err)
		var j *jobs.Job
		sent := time.Now()
		defer func() {
			if t.Failed() && j != nil {
				t.Logf("%s: %s after %s, steps %+v", what, j.State, time.Since(sent).Round(time.Millisecond), j.Steps)
			}
		}()
		eventually(what, func() bool {
			j, err = engine.Get(ctx, sub.ID)
			must(err)
			return j.State == jobs.StateSucceeded || j.State == jobs.StateFailed || j.State == jobs.StateNeedsAttention
		})
		if b, _ := json.Marshal(j); j.State != want || strings.Contains(string(b), secret) {
			t.Fatalf("%s: %s, want %s\n%s", what, j.State, want, b)
		}
		return j
	}
	// do is a change whose plan has no failed check.
	do := func(what string, raw json.RawMessage) {
		t.Helper()
		refused(what, raw)
		run(what, raw, jobs.StateSucceeded)
	}
	uid := func(name string) uint32 {
		t.Helper()
		r, err := svc.View(ctx, fp)
		must(err)
		i := slices.IndexFunc(r.Accounts, func(a protocol.Account) bool { return a.Name == name })
		if i < 0 {
			t.Fatalf("%s is not listed", name)
		}
		return r.Accounts[i].UID
	}

	began := time.Now()
	do("create", raw("hzx-ann", nil, `"verb":"create","shell":"/bin/bash","fullName":"Ann Lee","groups":["video"]`))
	t.Logf("creating an account took %s; /etc/skel is %s", time.Since(began).Round(time.Millisecond), sh("du -sh /etc/skel | cut -f1"))
	do("create", raw("hzx-ops", nil, `"verb":"create","shell":"/bin/bash"`))
	ann, ops := uid("hzx-ann"), uid("hzx-ops")
	if got := sh("getent passwd hzx-ann; id -nG hzx-ann; stat -c %U /home/hzx-ann"); !strings.Contains(got, ":Ann Lee:/home/hzx-ann:/bin/bash") || !strings.Contains(got, "video") || !strings.HasSuffix(got, "hzx-ann") {
		t.Fatalf("created %q", got)
	}
	refused("the same name again", raw("hzx-ann", nil, `"verb":"create","shell":"/bin/bash"`), "name-free")

	// A password: the host has it, and nothing of HazelminX does.
	setPassword := func(name string, uid uint32) {
		t.Helper()
		id, err := svc.SavePassword(ctx, hostunits.Node{ID: "nod_1", Fingerprint: fp}, name, NewPassword{uid, secret}, "user-interop")
		must(err)
		do("password", raw(name, uid, `"verb":"password","draft":"`+id+`"`))
		if sec.vals[id] != nil {
			t.Fatal("the password was not erased after its use")
		}
	}
	setPassword("hzx-ann", ann)
	setPassword("hzx-ops", ops)
	// crypt(3) of the password with the stored salt is the stored hash.
	if got := sh(`h=$(getent shadow hzx-ann | cut -d: -f2); PW=` + secret + ` H="$h" perl -e 'print crypt($ENV{PW}, $ENV{H}) eq $ENV{H} ? "same" : "other"'`); got != "same" {
		t.Fatalf("the password on the host: %s", got)
	}

	// sudo is root: an owner approves it. sudo itself says who has it.
	give := raw("hzx-ann", ann, `"verb":"sudo","allow":true`)
	if got := checks(draft(give), plans.CheckHighRisk); !slices.Equal(got, []string{"gives-root"}) {
		t.Fatalf("sudo is not high risk: %v", got)
	}
	do("give sudo", give)
	if got := sh("su hzx-ann -c 'echo " + secret + " | sudo -S -p \"\" id -u'"); got != "0" {
		t.Fatalf("sudo as hzx-ann: %q", got)
	}
	// Logging in started her own systemd, which stays for a while.
	idle := func() bool { return sh("find /proc -maxdepth 1 -user hzx-ann") == "" }
	eventually("her session's end", idle)
	// With root locked she is the only way in, planned or sent anyway.
	rootWas := sh("getent shadow root | cut -d: -f2")
	sh("usermod -p '!' root")
	t.Cleanup(func() { sh("usermod -p '" + rootWas + "' root") })
	for _, v := range []string{`"verb":"disable"`, `"verb":"delete"`, `"verb":"sudo","allow":false`} {
		refused("the only way in: "+v, raw("hzx-ann", ann, v), "way-in")
		run("the only way in: "+v, raw("hzx-ann", ann, v), jobs.StateFailed)
	}
	if got := sh("getent shadow hzx-ann | cut -d: -f8"); got != "" {
		t.Fatalf("she was disabled: %q", got)
	}
	do("give another one sudo", raw("hzx-ops", ops, `"verb":"sudo","allow":true`))
	do("take sudo back", raw("hzx-ann", ann, `"verb":"sudo","allow":false`))
	if got := sh("su hzx-ann -c 'echo " + secret + " | sudo -S -p \"\" id -u'"); strings.HasSuffix(got, "0") {
		t.Fatalf("sudo after it was taken back: %q", got)
	}
	eventually("her session's end", idle)
	do("groups", raw("hzx-ann", ann, `"verb":"groups","add":["audio"],"remove":["video"]`))
	if got := strings.Fields(sh("id -nG hzx-ann")); !slices.Contains(got, "audio") || slices.Contains(got, "video") {
		t.Fatalf("groups %v", got)
	}

	// What still uses her: a running service and a schedule.
	must(os.WriteFile("/etc/systemd/system/hzx-a-shop.service", []byte("[Service]\nUser=hzx-ann\nExecStart=/bin/sleep infinity\n"), 0o644))
	must(os.MkdirAll("/etc/cron.d", 0o755))
	must(os.WriteFile("/etc/cron.d/hzx-a", []byte("0 3 * * * hzx-ann /bin/true\n"), 0o644))
	sh("systemctl daemon-reload; systemctl start hzx-a-shop")
	eventually("the service", func() bool { return !idle() })
	del := raw("hzx-ann", ann, `"verb":"delete","home":"/home/hzx-ann"`)
	d := draft(del)
	b, _ := json.Marshal(d)
	if !slices.Equal(checks(d, plans.CheckFailed), []string{"still-running"}) || !strings.Contains(string(b), "hzx-a-shop.service") || !strings.Contains(string(b), "/etc/cron.d/hzx-a") {
		t.Fatalf("delete while in use: %s", b)
	}
	run("delete while in use", del, jobs.StateFailed)
	do("disable", raw("hzx-ann", ann, `"verb":"disable"`))
	if got := sh("getent shadow hzx-ann | cut -d: -f2,8"); !strings.HasPrefix(got, "!") || !strings.HasSuffix(got, ":1") || sh("systemctl is-active hzx-a-shop") != "active" {
		t.Fatalf("disabled %q", got)
	}
	do("enable", raw("hzx-ann", ann, `"verb":"enable"`))
	refused("another uid", raw("hzx-ann", ann+5000, `"verb":"disable"`), "account-there")
	run("another uid", raw("hzx-ann", ann+5000, `"verb":"disable"`), jobs.StateFailed)
	sh("systemctl stop hzx-a-shop")
	eventually("the service's end", idle)
	do("delete", del)
	if got := sh("getent passwd hzx-ann; ls -d /home/hzx-ann"); !strings.Contains(got, "No such file") || strings.Contains(got, "/bin/bash") {
		t.Fatalf("deleted %q", got)
	}
	refused("root", raw("root", 0, `"verb":"disable"`), "account-protected")
	run("root", raw("root", 0, `"verb":"disable"`), jobs.StateFailed)

	// Nowhere in what HazelminX keeps: logs, database, agent journal, ledger.
	if strings.Contains(logs.b.String(), secret) {
		t.Fatal("the password is in a log")
	}
	files := 0
	for _, dir := range []string{work, base} {
		must(filepath.WalkDir(dir, func(p string, e os.DirEntry, err error) error {
			if err != nil || !e.Type().IsRegular() {
				return err
			}
			b, err := os.ReadFile(p)
			files++
			if bytes.Contains(b, []byte(secret)) || bytes.Contains(b, []byte(shaOf(secret))) {
				t.Errorf("the password or its digest is in %s", p)
			}
			return err
		}))
	}
	t.Logf("looked through %d files", files)
}
