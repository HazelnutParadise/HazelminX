package composedeploy

// End to end through the job engine (ticket 046): a healthy deployment,
// then a revision whose health check fails. docker compose up --wait fails
// the deploy step, the engine rolls the step back, and the executor's
// compose_restore brings the first revision back from its own directory on
// the host. Same opt-in as TestInteropDeploysThroughTheRealAgentExecutorAndDocker.

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/projects"
	"github.com/HazelnutParadise/hazelminx/core/internal/store"
)

func TestInteropAFailedDeploymentRollsBackToTheLastHealthyRevision(t *testing.T) {
	agentBin, privBin := os.Getenv("HAZELMINX_AGENT_BIN"), os.Getenv("HAZELMINX_PRIVILEGED_BIN")
	if agentBin == "" || privBin == "" {
		t.Skip("HAZELMINX_AGENT_BIN and HAZELMINX_PRIVILEGED_BIN not set")
	}
	if os.Getenv("HAZELMINX_DISPOSABLE_HOST") != "1" || os.Geteuid() != 0 {
		t.Skip("deploys containers on the host: needs root and HAZELMINX_DISPOSABLE_HOST=1")
	}
	if _, err := exec.Command("docker", "info").CombinedOutput(); err != nil {
		t.Skip("no Docker engine on /var/run/docker.sock")
	}
	ctx := context.Background()
	x := setup(t, agentBin, privBin)
	const composeProject = "hzxrb-prod-web"
	root := "/var/lib/hazelminx/compose/" + composeProject
	t.Cleanup(func() {
		out, _ := exec.Command("docker", "compose", "-p", composeProject, "down", "-v").CombinedOutput()
		t.Logf("cleanup: %s", out)
		_ = os.RemoveAll(root)
	})

	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	seed(t, st.DB, "users", map[string]any{"id": "usr_interop"})
	seed(t, st.DB, "nodes", map[string]any{"id": "node_interop", "state": "active"})
	vault := gitVault{&memSecrets{vals: map[string][]byte{}}}
	units := projects.New(projects.Options{DB: st.DB, Vault: vault, Reveal: vault, Audit: nopAudit{}})
	actor := projects.Actor{UserID: "usr_interop", Username: "interop"}
	p, err := units.CreateProject(ctx, actor, projects.ProjectInput{Name: "hzxrb"})
	if err != nil {
		t.Fatal(err)
	}
	env, err := units.CreateEnvironment(ctx, actor, p.ID, projects.EnvironmentInput{Name: "prod"})
	if err != nil {
		t.Fatal(err)
	}
	d := &Deployer{Units: units, Store: NewStore(st.DB, nil), Grants: x.d.Grants, Steps: x.runner,
		Nodes: oneNode{id: "node_interop", fp: x.fp}}
	eng := jobs.New(jobs.NewSQLStore(st.DB), jobs.Options{PollInterval: 50 * time.Millisecond,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err := eng.Register(DeployHandler{D: d}); err != nil {
		t.Fatal(err)
	}
	if err := eng.Register(RestoreHandler{D: d}); err != nil {
		t.Fatal(err)
	}
	ectx, stop := context.WithCancel(ctx)
	t.Cleanup(stop)
	go eng.Start(ectx)

	// A web service whose health check runs `check`; it writes the config
	// it was started with to the data directory.
	input := func(version, check string) projects.UnitInput {
		compose := "services:\n  web:\n    image: busybox:1.37\n" +
			"    command: [\"sh\", \"-c\", \"cat /conf/app.conf > /data/seen && sleep 3600\"]\n" +
			"    healthcheck:\n      test: [\"CMD\", \"" + check + "\"]\n      interval: 1s\n      timeout: 1s\n      retries: 2\n      start_period: 0s\n" +
			"    volumes:\n      - ./conf/app.conf:/conf/app.conf:ro\n      - ./data:/data\n"
		conf := "version=" + version + "\n"
		return projects.UnitInput{Name: "web", Source: projects.SourceUpload, MainFile: "compose.yaml",
			Target: &projects.Target{NodeID: "node_interop", EngineEnvironmentID: "env:/var/run/docker.sock"},
			Files:  []projects.FileInput{{Path: "compose.yaml", Content: &compose}, {Path: "conf/app.conf", Content: &conf}}}
	}
	run := func() *jobs.Job {
		t.Helper()
		u, err := units.GetUnit(ctx, p.ID, env.ID, false)
		if err != nil {
			t.Fatal(err)
		}
		req, err := jobRequest(KindDeploy, Params{ProjectID: p.ID, EnvironmentID: env.ID, UnitID: u.ID, UnitVersion: u.Version}, u.ComposeProject, x.fp)
		if err != nil {
			t.Fatal(err)
		}
		req.Requester, req.RequestID = "usr_interop", fmt.Sprintf("req_rb_%d", u.Version)
		j, _, err := eng.Submit(ctx, req)
		if err != nil {
			t.Fatal(err)
		}
		for deadline := time.Now().Add(6 * time.Minute); ; {
			if j, err = eng.Get(ctx, j.ID); err == nil && j.State.IsTerminal() {
				return j
			}
			if time.Now().After(deadline) {
				t.Fatalf("job %s still %s\n%s", j.ID, j.State, x.logs.String())
			}
			time.Sleep(200 * time.Millisecond)
		}
	}
	health := func() string {
		out, _ := exec.Command("docker", "ps", "-a", "--filter", "label=com.docker.compose.project="+composeProject,
			"--format", "{{.Names}} {{.Status}}").CombinedOutput()
		return strings.TrimSpace(string(out))
	}

	// 1. A healthy revision.
	if _, err := units.CreateUnit(ctx, actor, p.ID, env.ID, input("1", "true")); err != nil {
		t.Fatal(err)
	}
	j1 := run()
	if j1.State != jobs.StateSucceeded {
		b, _ := json.Marshal(j1)
		t.Fatalf("first deployment: %s\n%s", b, x.logs.String())
	}
	dep1, _ := d.Store.ByJob(ctx, j1.ID)
	waitFile(t, root+"/data/data/seen", "version=1\n")
	if _, err := os.Stat(root + "/manifests/" + dep1.Revision + ".json"); err != nil {
		t.Fatalf("the manifest was not saved with the revision: %v", err)
	}

	// 2. A revision whose health check never passes: the step fails, the
	// engine rolls it back, and revision 1 runs again, healthy.
	u, _ := units.GetUnit(ctx, p.ID, env.ID, false)
	if _, err := units.ReplaceUnit(ctx, actor, p.ID, env.ID, u.Version, input("2", "false")); err != nil {
		t.Fatal(err)
	}
	j2 := run()
	b, _ := json.Marshal(j2)
	if j2.State != jobs.StateRolledBack {
		t.Fatalf("a deployment that never became healthy must be rolled back, got %s: %s\n%s", j2.State, b, x.logs.String())
	}
	if len(j2.Steps) != 2 || j2.Steps[1].Status != jobs.StepRolledBack || !strings.Contains(j2.Steps[1].RollbackMethod, dep1.Revision) {
		t.Fatalf("deploy step: %s", b)
	}
	if !strings.Contains(strings.Join(j2.Steps[1].LogTail, "\n"), "restoring revision "+dep1.Revision) {
		t.Fatalf("the rollback's output is not in the step log: %s", b)
	}
	dep2, _ := d.Store.ByJob(ctx, j2.ID)
	if dep2.State != StateFailed || dep2.RolledBackTo != dep1.ID {
		t.Fatalf("deployment 2: %+v", dep2)
	}
	waitFile(t, root+"/data/data/seen", "version=1\n")
	for deadline := time.Now().Add(30 * time.Second); !strings.Contains(health(), "(healthy)"); {
		if time.Now().After(deadline) {
			t.Fatalf("revision 1 is not healthy after the rollback: %s", health())
		}
		time.Sleep(200 * time.Millisecond)
	}
	if strings.Count(health(), "\n") != 0 {
		t.Fatalf("more than one container after the rollback: %s", health())
	}
	// Revision 2's directory stays for diagnosis; the next healthy one is
	// still revision 1.
	if _, err := os.Stat(root + "/revisions/" + dep2.Revision); err != nil {
		t.Fatal(err)
	}
	if prev, err := d.Store.LatestHealthy(ctx, dep2.UnitID, dep2.NodeID, dep2.EngineEnvironmentID, composeProject); err != nil || prev.ID != dep1.ID {
		t.Fatalf("latest healthy after the rollback: %+v %v", prev, err)
	}

	// 3. The ledger recorded the restore as its own change of the project.
	led, _ := os.ReadFile(filepath.Join(x.ledger, "ledger.jsonl"))
	if !strings.Contains(string(led), "compose_restore") {
		t.Fatalf("the ledger has no compose_restore:\n%s", led)
	}

	// 4. A restore grant is bound to one saved manifest: another digest is
	// refused before anything runs.
	fake := *dep1
	fake.ManifestDigest = strings.Repeat("0", 64)
	g, _ := d.Grants.IssueBound("usr_interop", []string{PermDeploy}, GrantLifetime, RestoreBinding(fake.ManifestDigest))
	job := &jobs.Job{ID: "job_rbforged", Node: x.fp, Resources: []jobs.ResourceRef{{Kind: ResourceKind, ID: composeProject, Node: x.fp}}}
	_, err = x.runner.Execute(ctx, job, &jobs.Step{Index: 3, Name: "restore"}, &logRep{}, actionRestore(g, &fake))
	if err == nil || !strings.Contains(err.Error(), "not the one this restore was granted for") {
		t.Fatalf("a restore with another digest: %v", err)
	}

	// 5. Bringing an earlier revision back on purpose (ticket 046.2). A
	// third, healthy revision is deployed; then the plan for restoring the
	// first one is drafted and its job run. Revision 1 runs again with its
	// own files, and the restore is a deployment of its own.
	u, _ = units.GetUnit(ctx, p.ID, env.ID, false)
	if _, err := units.ReplaceUnit(ctx, actor, p.ID, env.ID, u.Version, input("3", "true")); err != nil {
		t.Fatal(err)
	}
	if j3 := run(); j3.State != jobs.StateSucceeded {
		b, _ := json.Marshal(j3)
		t.Fatalf("third deployment: %s\n%s", b, x.logs.String())
	}
	waitFile(t, root+"/data/data/seen", "version=3\n")
	params, _ := json.Marshal(RestoreParams{ProjectID: p.ID, EnvironmentID: env.ID, DeploymentID: dep1.ID})
	draft, err := RestoreKind{D: d}.Draft(ctx, params)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range draft.Checks {
		if c.Status == "failed" {
			t.Fatalf("the restore plan has a failed check: %+v", c)
		}
	}
	u, _ = units.GetUnit(ctx, p.ID, env.ID, false)
	rp, _ := json.Marshal(RestoreParams{ProjectID: p.ID, EnvironmentID: env.ID, DeploymentID: dep1.ID, UnitID: u.ID, UnitVersion: u.Version})
	jr, _, err := eng.Submit(ctx, jobs.SubmitRequest{RequestID: "req_restore_1", Kind: KindRestore, Params: rp, Node: x.fp, Requester: "usr_interop",
		Resources: []jobs.ResourceRef{{Kind: ResourceKind, ID: composeProject, Node: x.fp}}})
	if err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(6 * time.Minute); ; {
		if jr, err = eng.Get(ctx, jr.ID); err == nil && jr.State.IsTerminal() {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("restore job %s still %s\n%s", jr.ID, jr.State, x.logs.String())
		}
		time.Sleep(200 * time.Millisecond)
	}
	if jr.State != jobs.StateSucceeded {
		b, _ := json.Marshal(jr)
		t.Fatalf("restore job: %s\n%s", b, x.logs.String())
	}
	waitFile(t, root+"/data/data/seen", "version=1\n")
	for deadline := time.Now().Add(30 * time.Second); !strings.Contains(health(), "(healthy)"); {
		if time.Now().After(deadline) {
			t.Fatalf("revision 1 is not healthy after the restore: %s", health())
		}
		time.Sleep(200 * time.Millisecond)
	}
	depR, err := d.Store.ByJob(ctx, jr.ID)
	if err != nil || depR.State != StateSucceeded || depR.Revision != dep1.Revision || depR.RestoredFrom != dep1.ID {
		t.Fatalf("the restore's record: %+v %v", depR, err)
	}
	if rev, known, err := d.Store.RunningRevision(ctx, u.ID, "node_interop", "env:/var/run/docker.sock", composeProject); err != nil || !known || rev != dep1.Revision {
		t.Fatalf("running revision after the restore: %q %v %v", rev, known, err)
	}
	// The unit's files in Core are still version 3's.
	u, _ = units.GetUnit(ctx, p.ID, env.ID, true)
	for _, f := range u.Files {
		if f.Path == "conf/app.conf" && (f.Content == nil || *f.Content != "version=3\n") {
			t.Fatalf("the restore changed the unit's stored files: %+v", f)
		}
	}
}
