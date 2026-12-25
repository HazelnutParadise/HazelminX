package hostpackages

// End to end on a real Debian or Ubuntu host: Core (hub, grants, job engine)
// ← real hazelminx-agent ← real hazelminx-privileged ← apt and systemd. Needs
// root and HAZELMINX_DISPOSABLE_HOST=1. The packages are built here, so
// nothing is downloaded. What each distribution's package manager does is
// tested in the executor (agent/crates/privileged/tests/package_managers.rs).

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/ProtonMail/go-crypto/openpgp"
	"github.com/ProtonMail/go-crypto/openpgp/clearsign"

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

func (m *memSecrets) Create(_ context.Context, in secrets.CreateInput) (secrets.Secret, error) {
	s := secrets.Secret{ID: fmt.Sprintf("sec_%d", len(m.list)+1), Kind: in.Kind, Name: in.Name, Scope: in.Scope}
	m.list = append(m.list, s)
	m.vals[s.ID] = append([]byte(nil), in.Value...)
	return s, nil
}

func (m *memSecrets) Reveal(_ context.Context, req secrets.RevealRequest) ([]byte, int, error) {
	if v, ok := m.vals[req.ID]; ok {
		return append([]byte(nil), v...), 1, nil
	}
	return nil, 0, secrets.ErrNotFound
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

func (l *syncLog) tail() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	s := l.b.String()
	return s[max(0, len(s)-4000):]
}

func TestInteropPackagesOnARealHost(t *testing.T) {
	agentBin, privBin := os.Getenv("HAZELMINX_AGENT_BIN"), os.Getenv("HAZELMINX_PRIVILEGED_BIN")
	if agentBin == "" || privBin == "" {
		t.Skip("HAZELMINX_AGENT_BIN and HAZELMINX_PRIVILEGED_BIN not set")
	}
	if os.Getenv("HAZELMINX_DISPOSABLE_HOST") != "1" || os.Geteuid() != 0 {
		t.Skip("changes the host: needs root and HAZELMINX_DISPOSABLE_HOST=1")
	}
	if _, err := os.Stat("/usr/bin/apt-get"); err != nil {
		t.Skip("needs apt")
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
	logs := &syncLog{}
	eventually := func(what string, within time.Duration, ok func() bool) {
		t.Helper()
		for end := time.Now().Add(within); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
			if ok() {
				return
			}
		}
		t.Fatalf("%s did not happen\n%s", what, logs.tail())
	}

	// A source of our own. hzx-i-slow takes a while to set up and leaves a
	// line each time it does.
	work := t.TempDir()
	repo := fmt.Sprintf("/var/lib/hzx-packages-interop-%d", os.Getpid())
	const marks = "/var/lib/hzx-i-marks"
	must(os.MkdirAll(repo, 0o755))
	var index strings.Builder
	deb := func(name, version, depends, postinst string) {
		d := filepath.Join(work, name+version)
		must(os.MkdirAll(d+"/DEBIAN", 0o755))
		control := fmt.Sprintf("Package: %s\nVersion: %s\nArchitecture: all\nMaintainer: test <t@example.com>\nDescription: interop %s\n", name, version, name)
		if depends != "" {
			control += "Depends: " + depends + "\n"
		}
		must(os.WriteFile(d+"/DEBIAN/control", []byte(control), 0o644))
		must(os.WriteFile(d+"/DEBIAN/postinst", []byte("#!/bin/sh\nset -e\n"+postinst+"\n"), 0o755))
		file := name + "_" + version + ".deb"
		if out, err := exec.Command("dpkg-deb", "--build", "--root-owner-group", d, repo+"/"+file).CombinedOutput(); err != nil {
			t.Fatalf("dpkg-deb: %v %s", err, out)
		}
		b, err := os.ReadFile(repo + "/" + file)
		must(err)
		fmt.Fprintf(&index, "%sFilename: ./%s\nSize: %d\nSHA256: %x\n\n", control, file, len(b), sha256.Sum256(b))
	}
	slow := func(v string) string {
		return "echo start-" + v + " >>" + marks + "; sleep 6; echo end-" + v + " >>" + marks
	}
	list := "/etc/apt/sources.list.d/hzx-interop.list"
	publish := func() {
		must(os.WriteFile(repo+"/Packages", []byte(index.String()), 0o644))
		must(os.WriteFile(list, []byte("deb [trusted=yes] file:"+repo+" ./\n"), 0o644))
		if out := sh("apt-get update -o Dir::Etc::sourcelist=" + list + " -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=0 && echo fetched"); !strings.HasSuffix(out, "fetched") {
			t.Fatalf("apt-get update: %s", out)
		}
	}
	t.Cleanup(func() {
		sh("DEBIAN_FRONTEND=noninteractive apt-get -y purge hzx-i-slow hzx-i-app hzx-i-lib; rm -rf " + list + " " + repo + " " + marks)
	})
	deb("hzx-i-lib", "1.0", "", "")
	deb("hzx-i-app", "1.0", "hzx-i-lib", "")
	deb("hzx-i-slow", "1.0", "", slow("1"))
	publish()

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
	start := func(bin string, args ...string) *exec.Cmd {
		cmd := exec.Command(bin, args...)
		cmd.Stdout, cmd.Stderr = logs, logs
		must(cmd.Start())
		t.Cleanup(func() { _ = cmd.Process.Signal(syscall.SIGTERM); _ = cmd.Wait() })
		return cmd
	}
	sock, pub := filepath.Join(work, "privileged.sock"), filepath.Join(work, "issuer.pub")
	must(os.WriteFile(pub, issuer.PublicKeyPEM(), 0o644))
	executor := func() *exec.Cmd {
		_ = os.Remove(sock)
		cmd := start(privBin, "--config", "/nonexistent.toml", "--socket", sock, "--issuer-key", pub, "--allowed-uid", "0", "--ledger-dir", repo+"-ledger", "run")
		eventually("executor socket", 15*time.Second, func() bool { _, err := os.Stat(sock); return err == nil })
		return cmd
	}
	t.Cleanup(func() { _ = os.RemoveAll(repo + "-ledger") })
	priv := executor()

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
	eventually("agent session", 15*time.Second, func() bool { s, ok := hub.Session(fp); return ok && s.Supports(protocol.CapHostPackages, 1) })

	st, err := store.Open(ctx, filepath.Join(work, "core.db"))
	must(err)
	t.Cleanup(func() { st.Close() })
	runner := nodes.NewStepRunner(hub)
	svc := &Service{Hub: hub, Grants: issuer, Steps: runner, Poll: 200 * time.Millisecond, Node: func(context.Context, string) (hostunits.Node, error) {
		return hostunits.Node{ID: "nod_1", Name: "host", Fingerprint: fp, State: "active"}, nil
	}, Resolve: func(context.Context, string) ([]netip.Addr, error) { return nil, nil }}
	core := func() *jobs.Engine {
		e := jobs.New(jobs.NewSQLStore(st.DB), jobs.Options{PollInterval: 10 * time.Millisecond})
		must(e.Register(Handler{svc}))
		must(e.Register(SourceHandler{svc}))
		_, err := e.Recover(ctx)
		must(err)
		e.Start(ctx)
		return e
	}
	engine := core()
	t.Cleanup(func() { engine.Stop() })

	view := func(q protocol.PackageQuestion) protocol.PackageAnswer {
		t.Helper()
		r, err := svc.View(ctx, fp, q)
		must(err)
		return r.Answer
	}
	if f := view(protocol.PackageQuestion{Kind: protocol.PackageQuestionSearch, Query: "hzx-i-app"}).Search; len(f.Packages) != 1 || f.Packages[0].Installed != nil || f.Packages[0].Candidate == nil {
		t.Fatalf("search %+v", f)
	}
	if d := view(protocol.PackageQuestion{Kind: protocol.PackageQuestionShow, Name: "hzx-i-app"}).Detail; len(d.Versions) != 1 || len(d.Depends) != 1 {
		t.Fatalf("detail %+v", d)
	}
	if s := view(protocol.PackageQuestion{Kind: protocol.PackageQuestionSources}).Sources; !strings.Contains(fmt.Sprint(s), repo) {
		t.Fatalf("sources %+v", s)
	}

	plan := func(op string, names ...string) *plans.Plan {
		t.Helper()
		b, _ := json.Marshal(Params{NodeID: "nod_1", Change: protocol.PackageChange{Op: op, Names: names}})
		d, err := PlanKind{svc}.Draft(ctx, b)
		must(err)
		return &plans.Plan{Params: b, Targets: d.Targets, Changes: d.Changes, Checks: d.Checks}
	}
	n := 0
	var notBefore *time.Time // puts the next jobs off, as plans.Service does
	submit := func(pl *plans.Plan) string {
		t.Helper()
		n++
		r, err := PlanKind{svc}.Job(pl)
		must(err)
		if notBefore != nil {
			end := notBefore.Add(time.Hour)
			r.NotBefore, r.NotAfter = notBefore, &end
		}
		r.RequestID, r.Requester = fmt.Sprintf("r%d", n), "user-interop"
		j, _, err := engine.Submit(ctx, r)
		must(err)
		return j.ID
	}
	ended := func(id string) (*jobs.Job, string) {
		t.Helper()
		var j *jobs.Job
		eventually("job "+id, 60*time.Second, func() bool {
			j, err = engine.Get(ctx, id)
			must(err)
			return j.State == jobs.StateSucceeded || j.State == jobs.StateFailed || j.State == jobs.StateNeedsAttention
		})
		b, _ := json.Marshal(j)
		t.Logf("%s: %s", j.Steps[0].Name, j.State)
		return j, string(b)
	}
	installed := func(name string) string {
		return sh("dpkg-query -W -f='${Version} ${db:Status-Abbrev}' " + name + " 2>/dev/null")
	}

	// Install, with what it needs.
	pl := plan(OpInstall, "hzx-i-app")
	if len(pl.Changes) != 2 || pl.Changes[1].Path != "hzx-i-lib" {
		t.Fatalf("plan %+v", pl)
	}
	if j, text := ended(submit(pl)); j.State != jobs.StateSucceeded || installed("hzx-i-app") != "1.0 ii" {
		t.Fatalf("install: %s\n%s", text, logs.tail())
	}
	if pl := plan(OpInstall, "hzx-i-app"); len(pl.Checks) != 1 || pl.Checks[0].ID != "something-to-do" {
		t.Fatalf("already there: %+v", pl.Checks)
	}
	// Removing the library also removes what needs it, and the plan says so.
	pl = plan(OpRemove, "hzx-i-lib")
	if len(pl.Changes) != 2 || pl.Checks[1].ID != "removes-more" || pl.Checks[1].Evidence[0] != "hzx-i-app" {
		t.Fatalf("removal plan %+v", pl)
	}
	// By the time it runs somebody has removed the app: not what was approved.
	sh("dpkg -r hzx-i-app")
	if j, text := ended(submit(pl)); j.State != jobs.StateFailed || !strings.Contains(text, "no longer be the approved one") || installed("hzx-i-lib") != "1.0 ii" {
		t.Fatalf("stale plan: %s", text)
	}

	// Put off: nothing before its time, then what was approved. The app is
	// gone and the library is still there.
	putOff := func(names ...string) string {
		at := time.Now().Add(4 * time.Second)
		notBefore = &at
		defer func() { notBefore = nil }()
		id := submit(plan(OpInstall, names...))
		eventually("the job to wait", 3*time.Second, func() bool {
			j, err := engine.Get(ctx, id)
			must(err)
			return j.State == jobs.StateQueued
		})
		return id
	}
	early := putOff("hzx-i-app")
	time.Sleep(time.Second)
	if v := installed("hzx-i-app"); v == "1.0 ii" {
		t.Fatal("installed before its time")
	}
	if j, text := ended(early); j.State != jobs.StateSucceeded || installed("hzx-i-app") != "1.0 ii" || j.StartedAt.Before(*j.NotBefore) {
		t.Fatalf("put off: %s", text)
	}
	// The host changes while the job waits: not what was approved any more.
	sh("dpkg -r hzx-i-app")
	stale := putOff("hzx-i-app")
	sh("dpkg -r hzx-i-lib")
	if j, text := ended(stale); j.State != jobs.StateFailed || !strings.Contains(text, "no longer be the approved one") || installed("hzx-i-app") == "1.0 ii" {
		t.Fatalf("changed while waiting: %s", text)
	}

	marked := func(line string) bool { return strings.Contains(sh("cat "+marks), line) }
	// The executor is killed while the package is set up.
	id := submit(plan(OpInstall, "hzx-i-slow"))
	eventually("the change to begin", 30*time.Second, func() bool { return marked("start-1") })
	must(priv.Process.Kill())
	_ = priv.Wait()
	executor()
	if j, text := ended(id); j.State != jobs.StateSucceeded || installed("hzx-i-slow") != "1.0 ii" || sh("cat "+marks) != "start-1\nend-1" {
		t.Fatalf("executor killed: %s\n%s\n%s", text, sh("cat "+marks), logs.tail())
	}

	// Core is restarted while an update is set up.
	deb("hzx-i-slow", "2.0", "", slow("2"))
	publish()
	var found bool
	for _, u := range view(protocol.PackageQuestion{Kind: protocol.PackageQuestionUpdates}).Updates.Updates {
		found = found || u.Name == "hzx-i-slow" && u.Candidate == "2.0" && !u.Security
	}
	if !found {
		t.Fatal("the update is not listed")
	}
	id = submit(plan(OpUpgrade, "hzx-i-slow"))
	eventually("the update to begin", 30*time.Second, func() bool { return marked("start-2") })
	engine.Stop()
	engine = core()
	if s, ok := hub.Session(fp); ok {
		go (&nodes.Reconciler{Engine: engine, Runner: runner, Logger: quiet, Interval: time.Second}).OnReady(s, nil)
	}
	if j, text := ended(id); j.State != jobs.StateSucceeded || installed("hzx-i-slow") != "2.0 ii" || sh("cat "+marks) != "start-1\nend-1\nstart-2\nend-2" {
		t.Fatalf("Core restarted: %s\n%s\n%s", text, sh("cat "+marks), logs.tail())
	}

	// A source with its own key (ticket 021.6), served from here over https.
	good, other := newKey(t, "Good", nil), newKey(t, "Other", nil)
	const packages = "Package: hzx-i-src\nVersion: 1.0\nArchitecture: all\nMaintainer: t <t@example.com>\nFilename: x.deb\nSize: 1\nSHA256: 0000000000000000000000000000000000000000000000000000000000000000\nDescription: x\n\n"
	release := "Origin: hzx\nSuite: stable\nCodename: stable\nArchitectures: amd64 arm64\nComponents: main\nDate: " + time.Now().UTC().Format(time.RFC1123) + "\nSHA256:\n"
	for _, a := range []string{"amd64", "arm64"} {
		release += fmt.Sprintf(" %x %d main/binary-%s/Packages\n", sha256.Sum256([]byte(packages)), len(packages), a)
	}
	var signed bytes.Buffer
	w, err := clearsign.Encode(&signed, good.PrivateKey, nil)
	must(err)
	_, err = io.WriteString(w, release)
	must(err)
	must(w.Close())
	web := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/InRelease"):
			_, _ = w.Write(signed.Bytes())
		case strings.HasSuffix(r.URL.Path, "/Packages"):
			_, _ = io.WriteString(w, packages)
		default:
			http.NotFound(w, r)
		}
	}))
	web.StartTLS()
	t.Cleanup(web.Close)
	// httptest's certificate is for example.com; apt is told to trust it for
	// that name only, and the name leads here while the test runs.
	hosts, err := os.ReadFile("/etc/hosts")
	must(err)
	const aptConf = "/etc/apt/apt.conf.d/99hzx-interop"
	t.Cleanup(func() { _ = os.WriteFile("/etc/hosts", hosts, 0o644); _ = os.Remove(aptConf) })
	must(os.WriteFile("/etc/hosts", append(slices.Clone(hosts), "\n127.0.0.1 example.com\n"...), 0o644))
	must(os.WriteFile(repo+"/ca.pem", pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: web.Certificate().Raw}), 0o644))
	must(os.WriteFile(aptConf, []byte("Acquire::https::example.com::CaInfo \""+repo+"/ca.pem\";\n"), 0o644))
	_, webPort, _ := net.SplitHostPort(web.Listener.Addr().String())

	files := func() string { return sh("find /etc/apt /usr/share/keyrings -type f | sort | xargs sha256sum") }
	clean := files()
	source := func(raw json.RawMessage) (*jobs.Job, string) {
		t.Helper()
		d, err := SourcePlanKind{svc}.Draft(ctx, raw)
		must(err)
		r, err := SourcePlanKind{svc}.Job(&plans.Plan{Params: raw, Targets: d.Targets, Changes: d.Changes, Checks: d.Checks})
		must(err)
		n++
		r.RequestID, r.Requester = fmt.Sprintf("r%d", n), "user-interop"
		j, _, err := engine.Submit(ctx, r)
		must(err)
		return ended(j.ID)
	}
	add := func(by *openpgp.Entity) json.RawMessage {
		k, err := ParseKey(public(t, by))
		must(err)
		return addDocker(k.Key, map[string]any{"name": "hzx-i", "url": "https://example.com:" + webPort + "/debian", "suite": "stable", "components": []string{"main"}})
	}
	if j, text := source(add(other)); j.State != jobs.StateFailed || !strings.Contains(text, "not signed with this key") || files() != clean {
		t.Fatalf("another key: %s\n%s", text, logs.tail())
	}
	if j, text := source(add(good)); j.State != jobs.StateSucceeded {
		t.Fatalf("add: %s\n%s", text, logs.tail())
	}
	if f := view(protocol.PackageQuestion{Kind: protocol.PackageQuestionSearch, Query: "hzx-i-src"}).Search; len(f.Packages) != 1 {
		t.Fatalf("the source offers nothing: %+v", f)
	}
	if j, text := source(json.RawMessage(`{"nodeId":"nod_1","op":"remove","name":"hzx-i"}`)); j.State != jobs.StateSucceeded || files() != clean {
		t.Fatalf("remove: %s\n%s", text, logs.tail())
	}
}
