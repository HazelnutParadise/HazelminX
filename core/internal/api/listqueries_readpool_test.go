package api

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
)

// Ticket 121: while a background list query is in the middle of a long read,
// other read and write calls answer as usual, and the query still finishes
// with every row.
func TestBackgroundListQueryMidReadDoesNotDelayOtherCalls(t *testing.T) {
	ch := newContractHarness(t)
	for i := 0; i < 5; i++ {
		ch.owner.do("POST", "/management/v1/jobs", map[string]any{"requestId": fmt.Sprint("b", i), "kind": "demo.install",
			"resources": []map[string]string{{"kind": "database", "id": fmt.Sprint("db", i)}}}, nil)
	}
	// The jobs list stops in the middle of its read, holding an unfinished
	// query on the read pool, until the test lets it go on.
	reading, proceed := make(chan struct{}), make(chan struct{})
	bl := ch.lq.lists[jobsList.Name]
	inner := bl.collect
	bl.collect = func(ctx context.Context, p *iam.Principal, q ListQuery, limit int, emit func(any) error) (int, error) {
		rows, err := ch.st.Read.QueryContext(ctx, `SELECT id FROM jobs ORDER BY id`)
		if err != nil {
			return 0, err
		}
		defer rows.Close()
		rows.Next()
		close(reading)
		select {
		case <-proceed:
		case <-ctx.Done():
			return 0, ctx.Err()
		}
		return inner(ctx, p, q, limit, emit)
	}
	ch.lq.lists[jobsList.Name] = bl

	r := ch.owner.do("POST", "/management/v1/list-queries", map[string]any{"requestId": "slow", "list": "jobs", "sort": "-createdAt",
		"filters": map[string][]string{"kind": {"demo.install"}}}, nil)
	if r.Code != http.StatusAccepted {
		t.Fatalf("submit: %+v", r)
	}
	id := r.Body["jobId"].(string)
	select {
	case <-reading:
	case <-time.After(5 * time.Second):
		t.Fatal("the background query never started reading")
	}

	done := make(chan string, 1)
	go func() {
		start := time.Now()
		if r := ch.owner.do("GET", "/management/v1/users", nil, nil); r.Code != http.StatusOK {
			done <- fmt.Sprintf("list users: %d", r.Code)
			return
		}
		if r := ch.owner.do("GET", "/management/v1/jobs?limit=10", nil, nil); r.Code != http.StatusOK {
			done <- fmt.Sprintf("list jobs: %d", r.Code)
			return
		}
		if r := ch.owner.do("POST", "/management/v1/jobs", map[string]any{"requestId": "during", "kind": "demo.install",
			"resources": []map[string]string{{"kind": "database", "id": "during"}}}, nil); r.Code != http.StatusAccepted {
			done <- fmt.Sprintf("submit a job (write): %d %v", r.Code, r.Body)
			return
		}
		if r := ch.owner.do("GET", "/management/v1/list-queries/"+id, nil, nil); r.Code != http.StatusOK {
			done <- fmt.Sprintf("query status: %d", r.Code)
			return
		}
		done <- fmt.Sprintf("ok in %s", time.Since(start).Round(time.Millisecond))
	}()
	select {
	case msg := <-done:
		if msg[:2] != "ok" {
			t.Fatal(msg)
		}
		t.Log("four calls during the background read: " + msg)
	case <-time.After(3 * time.Second):
		t.Fatal("other API calls waited for the background query's read")
	}
	if j, _ := ch.engine.Get(context.Background(), id); j.State != jobs.StateRunning {
		t.Fatalf("the background query should still be running, is %s", j.State)
	}

	close(proceed)
	ch.waitJob(id, jobs.StateSucceeded)
	st := ch.owner.do("GET", "/management/v1/list-queries/"+id, nil, nil)
	if st.Code != http.StatusOK || st.Body["stored"].(float64) < 5 {
		t.Fatalf("status after the read went on: %+v", st)
	}
}

// The three background lists read from the handle given as the read pool,
// not from the writer connection: with another database behind that handle,
// the stored rows are that database's rows.
func TestBackgroundListQueriesReadFromTheReadPool(t *testing.T) {
	ch := newContractHarness(t)
	other := newContractHarness(t)
	for i := 0; i < 3; i++ {
		other.owner.do("POST", "/management/v1/jobs", map[string]any{"requestId": fmt.Sprint("elsewhere", i), "kind": "demo.install",
			"resources": []map[string]string{{"kind": "database", "id": fmt.Sprint("e", i)}}}, nil)
	}
	other.svc.Record(context.Background(), iam.AuditEvent{Action: "elsewhere.marker", ResourceID: "zq-other-db"})

	swapped := NewListQueries(ch.st.DB, other.st.Read, ch.svc)
	for name, bl := range swapped.lists {
		ch.lq.lists[name] = bl
	}
	run := func(list string) []any {
		t.Helper()
		r := ch.owner.do("POST", "/management/v1/list-queries", map[string]any{"requestId": "pool-" + list, "list": list}, nil)
		if r.Code != http.StatusAccepted {
			t.Fatalf("%s: %+v", list, r)
		}
		id := r.Body["jobId"].(string)
		ch.waitJob(id, jobs.StateSucceeded)
		items := ch.owner.do("GET", "/management/v1/list-queries/"+id+"/items?limit=200", nil, nil)
		if items.Code != http.StatusOK {
			t.Fatalf("%s items: %+v", list, items)
		}
		return items.Body["items"].([]any)
	}
	jobsRows := run("jobs")
	n := 0
	for _, it := range jobsRows {
		if it.(map[string]any)["kind"] == "demo.install" {
			n++
		}
	}
	if n != 3 {
		t.Fatalf("jobs list stored %d demo.install rows, want the other database's 3: %v", n, jobsRows)
	}
	found := false
	for _, it := range run("audit-events") {
		found = found || it.(map[string]any)["resourceId"] == "zq-other-db"
	}
	if !found {
		t.Fatal("audit list did not read from the read pool")
	}
	if rows := run("users"); len(rows) != 1 {
		t.Fatalf("users list: %v", rows)
	}
}
