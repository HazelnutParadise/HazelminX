package store

import (
	"context"
	"path/filepath"
	"sort"
	"testing"
	"time"
)

const fixedLayout = "2006-01-02T15:04:05.000000000Z07:00"

// A database written before ticket 120 holds RFC3339Nano values of different
// widths. After the migration every value is 30 characters, names the same
// instant, and text order equals time order.
func TestMigration0021PadsTimestampsWithoutChangingThem(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "core.db")
	db := openAtVersion(t, path, 20)
	base := time.Date(2026, 11, 7, 12, 0, 5, 0, time.UTC)
	// Same second, different fraction widths; text order of the old values
	// is not their time order.
	times := []time.Time{
		base,                                  // …05Z
		base.Add(120 * time.Millisecond),      // …05.12Z
		base.Add(123 * time.Millisecond),      // …05.123Z
		base.Add(123456789 * time.Nanosecond), // …05.123456789Z (already full width)
		base.Add(500 * time.Millisecond),      // …05.5Z
	}
	for i, at := range times {
		old := at.Format(time.RFC3339Nano)
		id := string(rune('a' + i))
		if _, err := db.Exec(`INSERT INTO jobs(id, request_id, request_hash, kind, node, requester, state, state_reason, error_code, progress, last_event_seq, created_at, updated_at, doc)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, "r-"+id, "h", "k", "", "u", "queued", "", "", 0, 0, old, old, "{}"); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`INSERT INTO audit_events(id, at, action, scope_kind, scope_id, result) VALUES(?,?,?,?,?,?)`, id, old, "x", "global", "", "ok"); err != nil {
			t.Fatal(err)
		}
	}
	// Values the migration must not touch.
	if _, err := db.Exec(`UPDATE jobs SET state_reason='2026-11-07T12:00:05Z', started_at=NULL WHERE id='a'`); err != nil {
		t.Fatal(err)
	}
	db.Close()

	st, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	for _, q := range []string{`SELECT id, created_at FROM jobs ORDER BY created_at`, `SELECT id, updated_at FROM jobs ORDER BY updated_at`, `SELECT id, at FROM audit_events ORDER BY at`} {
		rows, err := st.DB.Query(q)
		if err != nil {
			t.Fatal(err)
		}
		var ids string
		var got []time.Time
		for rows.Next() {
			var id, v string
			rows.Scan(&id, &v)
			if len(v) != 30 {
				t.Fatalf("%s: %q is not fixed width", q, v)
			}
			at, err := time.Parse(fixedLayout, v)
			if err != nil {
				t.Fatalf("%s: %q: %v", q, v, err)
			}
			if want := times[id[0]-'a']; !at.Equal(want) {
				t.Fatalf("%s: row %s changed from %s to %s", q, id, want, at)
			}
			ids += id
			got = append(got, at)
		}
		rows.Close()
		if !sort.SliceIsSorted(got, func(i, j int) bool { return got[i].Before(got[j]) }) || ids != "abcde" {
			t.Fatalf("%s: text order %q is not time order", q, ids)
		}
	}
	var reason string
	var started any
	st.DB.QueryRow(`SELECT state_reason, started_at FROM jobs WHERE id='a'`).Scan(&reason, &started)
	if reason != "2026-11-07T12:00:05Z" || started != nil {
		t.Fatalf("non-time column or NULL was rewritten: %q %v", reason, started)
	}
}

// Text that only looks like a timestamp at the start is left as it is.
func TestFixedWidthTimestampsLeavesOtherTextAlone(t *testing.T) {
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	odd := []string{"2026-11-07T12:00:05.12+08:00Z", "2026-11-07T12:00:05x1Z", "", "2026-11-07T12:00:05.123456789Z"}
	for i, v := range odd {
		if _, err := st.DB.Exec(`INSERT INTO audit_events(id, at, action, scope_kind, scope_id, result) VALUES(?,?,?,?,?,?)`, string(rune('a'+i)), v, "x", "global", "", "ok"); err != nil {
			t.Fatal(err)
		}
	}
	tx, err := st.DB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := fixedWidthTimestamps(ctx, tx); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	for i, want := range odd {
		var got string
		st.DB.QueryRow(`SELECT at FROM audit_events WHERE id=?`, string(rune('a'+i))).Scan(&got)
		if got != want {
			t.Fatalf("%q became %q", want, got)
		}
	}
}
