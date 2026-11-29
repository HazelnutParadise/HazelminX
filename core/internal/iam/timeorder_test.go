package iam

import (
	"context"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/paging"
)

// Audit events written within one second, whose fractions have different
// widths, sort by "at" in time order and page without skipping (ticket 120).
func TestAuditEventsInTheSameSecondSortInTimeOrder(t *testing.T) {
	svc, clk := newTestService(t)
	ctx := context.Background()
	owner := setupOwner(t, svc)
	ownerP, err := svc.PrincipalByID(ctx, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	base := clk.t.Add(time.Hour)
	offsets := []time.Duration{0, 120 * time.Millisecond, 123 * time.Millisecond, 123456789 * time.Nanosecond, 500 * time.Millisecond}
	for _, i := range []int{3, 0, 4, 2, 1} {
		if err := svc.Record(ctx, AuditEvent{At: base.Add(offsets[i]), Action: "test.order", Scope: Global, JobID: "order-job", ResourceID: string(rune('a' + i)), Result: "ok"}); err != nil {
			t.Fatal(err)
		}
	}
	q := paging.Query{Limit: 2, Sort: []paging.SortKey{{Field: "at"}, {Field: "seq"}}}
	var ids string
	for {
		page, err := svc.ListAudit(ctx, ownerP, AuditFilter{JobID: "order-job", Page: q})
		if err != nil {
			t.Fatal(err)
		}
		for _, ev := range page {
			ids += ev.ResourceID
		}
		if len(page) < 2 {
			break
		}
		last := page[len(page)-1]
		q.After = []string{last.SortValue("at"), last.SortValue("seq")}
	}
	if ids != "abcde" {
		t.Fatalf("sorted by at: %q, want time order abcde", ids)
	}
	var n int
	svc.db.QueryRow(`SELECT (SELECT count(*) FROM audit_events WHERE length(at)<>30) + (SELECT count(*) FROM users WHERE length(created_at)<>30 OR length(updated_at)<>30) + (SELECT count(*) FROM sessions WHERE length(created_at)<>30 OR length(expires_at)<>30)`).Scan(&n)
	if n != 0 {
		t.Fatalf("%d IAM rows hold a timestamp that is not fixed width", n)
	}
}
