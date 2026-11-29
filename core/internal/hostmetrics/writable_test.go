package hostmetrics

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

func fsEntry(mount string, readOnly bool, inodesTotal, inodesFree uint64) protocol.Filesystem {
	return protocol.Filesystem{MountPoint: mount, Device: "/dev/x", FSType: "ext4", Class: "local", ReadOnly: readOnly, State: protocol.FilesystemOK,
		TotalBytes: ptr[uint64](100 << 30), FreeBytes: ptr[uint64](40 << 30), AvailableBytes: ptr[uint64](40 << 30), UsedBytes: ptr[uint64](60 << 30),
		Inodes: protocol.InodesOK, InodesTotal: &inodesTotal, InodesFree: &inodesFree}
}

func finished(j *jobs.Job) bool {
	switch j.State {
	case jobs.StateSucceeded, jobs.StateFailed, jobs.StateRolledBack, jobs.StateCancelled, jobs.StateNeedsAttention:
		return true
	}
	return false
}

// writeHandler is a job that would create a file; it records whether it ran.
type writeHandler struct {
	mu  sync.Mutex
	ran []string
}

func (h *writeHandler) Kind() string { return "test.write" }
func (h *writeHandler) Plan(context.Context, *jobs.Job) ([]jobs.StepSpec, error) {
	return []jobs.StepSpec{{Name: "create-file"}}, nil
}
func (h *writeHandler) Recheck(context.Context, *jobs.Job, *jobs.Step) error { return nil }
func (h *writeHandler) Execute(_ context.Context, j *jobs.Job, _ *jobs.Step, _ jobs.Reporter) error {
	h.mu.Lock()
	h.ran = append(h.ran, j.RequestID)
	h.mu.Unlock()
	return nil
}
func (h *writeHandler) Rollback(context.Context, *jobs.Job, *jobs.Step, jobs.Reporter) error {
	return nil
}
func (h *writeHandler) Reconcile(_ context.Context, _ *jobs.Job, s *jobs.Step) (jobs.StepReport, error) {
	return jobs.StepReport{Index: s.Index}, nil
}
func (h *writeHandler) Verify(context.Context, *jobs.Job) (jobs.CompletionReport, error) {
	return jobs.CompletionReport{Checks: []jobs.Check{{Name: "done", Required: true, Passed: true}}}, nil
}

// T-165: an ext4 file system has 40% of its space free but no inode left. A
// job that has to create a file there is stopped in precheck with the reason;
// so is one that writes to a read-only file system. Nothing runs on the host.
func TestJobsThatWriteAreStoppedInPrecheckOnUnwritableFilesystems(t *testing.T) {
	db := openDB(t) // node "node-1" with fingerprint "fp-1"
	c := &clock{now: t0.Add(time.Minute)}
	st := NewStore(db, c.Now)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	s := sample(1, t0.Add(10*time.Second), nil)
	s.Filesystems = []protocol.Filesystem{
		fsEntry("/", false, 1000, 500),
		fsEntry("/data", false, 1000, 0),       // 40% space free, no inodes
		fsEntry("/mnt/archive", true, 1000, 9), // read-only
		fsEntry("/data/scratch", false, 1000, 10),
	}
	if _, err := st.RecordReport(ctx, "node-1", &protocol.MetricsReport{Samples: []protocol.MetricsSample{s}}); err != nil {
		t.Fatal(err)
	}

	h := &writeHandler{}
	e := jobs.New(jobs.NewSQLStore(db), jobs.Options{PollInterval: 10 * time.Millisecond, Precheck: st.JobPrecheck})
	if err := e.Register(h); err != nil {
		t.Fatal(err)
	}
	if _, err := e.Recover(ctx); err != nil {
		t.Fatal(err)
	}
	e.Start(ctx)
	defer e.Stop()

	run := func(id string, r jobs.ResourceRef) *jobs.Job {
		t.Helper()
		j, _, err := e.Submit(ctx, jobs.SubmitRequest{RequestID: id, Kind: "test.write", Node: "fp-1", Resources: []jobs.ResourceRef{r}})
		if err != nil {
			t.Fatalf("%s: %v", id, err)
		}
		wctx, wcancel := context.WithTimeout(ctx, 5*time.Second)
		defer wcancel()
		done, err := e.Wait(wctx, j.ID, finished)
		if err != nil {
			t.Fatalf("%s: %v", id, err)
		}
		return done
	}

	cases := []struct {
		id      string
		res     jobs.ResourceRef
		refused string // substring of the reason; "" = the job runs
	}{
		{"create-no-inodes", jobs.ResourceRef{Kind: "path", Path: "/data/app/new.conf", Access: jobs.AccessCreate}, "no free inodes"},
		{"create-readonly", jobs.ResourceRef{Kind: "path", Path: "/mnt/archive/x", Access: jobs.AccessCreate}, "read-only"},
		{"write-readonly", jobs.ResourceRef{Kind: "mount", Mount: "/mnt/archive", Access: jobs.AccessWrite}, "read-only"},
		// Changing or removing existing files needs no new inode.
		{"write-no-inodes", jobs.ResourceRef{Kind: "path", Path: "/data/app/old.conf", Access: jobs.AccessWrite}, ""},
		// The nearest mount point decides, not a parent that is full.
		{"create-nested-ok", jobs.ResourceRef{Kind: "path", Path: "/data/scratch/new", Access: jobs.AccessCreate}, ""},
		{"create-root-ok", jobs.ResourceRef{Kind: "path", Path: "/etc/app.conf", Access: jobs.AccessCreate}, ""},
		// "/database" is not under "/data".
		{"create-prefix-lookalike", jobs.ResourceRef{Kind: "path", Path: "/database/new", Access: jobs.AccessCreate}, ""},
		// Paths are judged after ".." is resolved, in both directions.
		{"create-dotdot-into-full", jobs.ResourceRef{Kind: "path", Path: "/etc/../data/app/n.conf", Access: jobs.AccessCreate}, "no free inodes"},
		{"create-dotdot-out-of-readonly", jobs.ResourceRef{Kind: "path", Path: "/mnt/archive/../../etc/n.conf", Access: jobs.AccessCreate}, ""},
		// A job that did not say what it does there is not judged.
		{"undeclared", jobs.ResourceRef{Kind: "path", Path: "/data/app/new2.conf"}, ""},
	}
	for _, tc := range cases {
		j := run(tc.id, tc.res)
		if tc.refused == "" {
			if j.State != jobs.StateSucceeded {
				t.Fatalf("%s: %s (%s)", tc.id, j.State, j.StateReason)
			}
			continue
		}
		if j.State != jobs.StateFailed || j.ErrorCode != "PRECHECK_FAILED" || !strings.Contains(j.StateReason, tc.refused) {
			t.Fatalf("%s: state %s code %q reason %q", tc.id, j.State, j.ErrorCode, j.StateReason)
		}
		if j.Diagnostics == nil || len(j.Diagnostics.SuggestedActions) == 0 || j.StartedAt != nil {
			t.Fatalf("%s: a refused job must say what to do and must not have started: %+v", tc.id, j)
		}
	}
	h.mu.Lock()
	ran := strings.Join(h.ran, ",")
	h.mu.Unlock()
	for _, id := range []string{"create-no-inodes", "create-readonly", "write-readonly", "create-dotdot-into-full"} {
		if strings.Contains(ran, id) {
			t.Fatalf("%s reached the host: ran %s", id, ran)
		}
	}

	// A sample older than WritePrecheckMaxAge says nothing about the host
	// now: the job is not stopped on it.
	c.now = c.now.Add(WritePrecheckMaxAge + time.Minute)
	if j := run("stale-sample", jobs.ResourceRef{Kind: "path", Path: "/data/app/new3.conf", Access: jobs.AccessCreate}); j.State != jobs.StateSucceeded {
		t.Fatalf("stale sample stopped a job: %s (%s)", j.State, j.StateReason)
	}
	// A node that never reported is not judged either.
	addNode(t, db, "node-2", "fp-2")
	j, _, err := e.Submit(ctx, jobs.SubmitRequest{RequestID: "silent-node", Kind: "test.write", Node: "fp-2",
		Resources: []jobs.ResourceRef{{Kind: "path", Path: "/data/x", Access: jobs.AccessCreate}}})
	if err != nil {
		t.Fatal(err)
	}
	wctx, wcancel := context.WithTimeout(ctx, 5*time.Second)
	defer wcancel()
	if done, err := e.Wait(wctx, j.ID, finished); err != nil || done.State != jobs.StateSucceeded {
		t.Fatalf("node without samples: %v %v", done, err)
	}
}
