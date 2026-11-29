package jobs

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/paging"
	"github.com/HazelnutParadise/hazelminx/core/internal/store"
)

// Jobs created within one second, whose fractions have different widths,
// list in time order and page without skipping or repeating (ticket 120).
// With RFC3339Nano, "…05.12Z" sorted after "…05.123Z".
func TestJobsInTheSameSecondListInTimeOrder(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	s := NewSQLStore(st.DB)
	base := time.Date(2026, 11, 7, 12, 0, 5, 0, time.UTC)
	offsets := []time.Duration{0, 120 * time.Millisecond, 123 * time.Millisecond, 123456789 * time.Nanosecond, 500 * time.Millisecond}
	// Insert out of order so rowid order cannot stand in for time order.
	for _, i := range []int{3, 0, 4, 2, 1} {
		at := base.Add(offsets[i])
		id := string(rune('a' + i))
		if err := s.CreateJob(ctx, &Job{ID: id, RequestID: "r-" + id, Kind: "k", State: StateQueued, CreatedAt: at, UpdatedAt: at}); err != nil {
			t.Fatal(err)
		}
	}
	for _, field := range []string{"createdAt", "updatedAt"} {
		q := paging.Query{Limit: 2, Sort: []paging.SortKey{{Field: field}, {Field: "id"}}}
		var ids string
		for {
			page, err := s.ListJobs(ctx, ListOptions{Page: q})
			if err != nil {
				t.Fatal(err)
			}
			for _, j := range page {
				ids += j.ID
			}
			if len(page) < 2 {
				break
			}
			last := page[len(page)-1]
			q.After = []string{last.SortValue(field), last.SortValue("id")}
		}
		if ids != "abcde" {
			t.Fatalf("sorted by %s: %q, want time order abcde", field, ids)
		}
	}
	var n int
	st.DB.QueryRow(`SELECT count(*) FROM jobs WHERE length(created_at)<>30 OR length(updated_at)<>30`).Scan(&n)
	if n != 0 {
		t.Fatalf("%d jobs were stored with a timestamp that is not fixed width", n)
	}
	if _, err := s.AppendEvent(ctx, &Event{JobID: "a", At: base, Type: "x"}); err != nil {
		t.Fatal(err)
	}
	var at string
	st.DB.QueryRow(`SELECT at FROM job_events WHERE job_id='a'`).Scan(&at)
	if at != "2026-11-07T12:00:05.000000000Z" {
		t.Fatalf("event time %q is not fixed width", at)
	}
}
