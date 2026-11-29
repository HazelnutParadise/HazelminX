package store

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

func openForReadPool(t *testing.T) *Store {
	t.Helper()
	st, err := Open(context.Background(), filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if _, err := st.DB.Exec(`CREATE TABLE pool_probe (n INTEGER PRIMARY KEY, v TEXT NOT NULL) STRICT`); err != nil {
		t.Fatal(err)
	}
	tx, _ := st.DB.Begin()
	for i := 0; i < 2000; i++ {
		if _, err := tx.Exec(`INSERT INTO pool_probe(n, v) VALUES(?, 'x')`, i); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	return st
}

// Ticket 121: a read that is still going on the read pool leaves the writer
// connection free, so writes and other reads answer at once.
func TestLongReadOnReadPoolDoesNotHoldTheWriter(t *testing.T) {
	st := openForReadPool(t)
	rows, err := st.Read.Query(`SELECT n FROM pool_probe ORDER BY n`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	if !rows.Next() { // the query has started and is not finished
		t.Fatal("no rows")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if _, err := st.DB.ExecContext(ctx, `INSERT INTO pool_probe(n, v) VALUES(100000, 'written during the read')`); err != nil {
		t.Fatalf("a write during a background read: %v", err)
	}
	var n int
	if err := st.DB.QueryRowContext(ctx, `SELECT count(*) FROM pool_probe`).Scan(&n); err != nil || n != 2001 {
		t.Fatalf("a read on the writer connection during a background read: %d %v", n, err)
	}
	// The read in progress keeps the snapshot it started with.
	seen := 1
	for rows.Next() {
		seen++
	}
	if err := rows.Err(); err != nil || seen != 2000 {
		t.Fatalf("background read saw %d rows: %v", seen, err)
	}
}

// What the read pool is for: the same unfinished read on the writer
// connection makes everything else wait, because there is only one.
func TestUnfinishedReadOnWriterConnectionBlocksIt(t *testing.T) {
	st := openForReadPool(t)
	rows, err := st.DB.Query(`SELECT n FROM pool_probe ORDER BY n`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	rows.Next()
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	var n int
	if err := st.DB.QueryRowContext(ctx, `SELECT count(*) FROM pool_probe`).Scan(&n); err == nil {
		t.Fatal("the writer pool handed out a second connection")
	}
}

// The writer stays a single connection; the read pool is read-only, bounded,
// and sees what has been committed.
func TestReadPoolIsReadOnlyAndWriterStaysSingle(t *testing.T) {
	st := openForReadPool(t)
	if got := st.DB.Stats().MaxOpenConnections; got != 1 {
		t.Fatalf("writer pool allows %d connections, want 1", got)
	}
	if got := st.Read.Stats().MaxOpenConnections; got != ReadPoolSize {
		t.Fatalf("read pool allows %d connections, want %d", got, ReadPoolSize)
	}
	for _, q := range []string{`INSERT INTO pool_probe(n, v) VALUES(-1, 'x')`, `UPDATE pool_probe SET v='y'`, `DELETE FROM pool_probe`, `CREATE TABLE t2 (a INTEGER) STRICT`, `PRAGMA query_only=OFF; DELETE FROM pool_probe`} {
		if _, err := st.Read.Exec(q); err == nil {
			t.Fatalf("the read pool accepted %q", q)
		}
	}
	var kept int
	if err := st.DB.QueryRow(`SELECT count(*) FROM pool_probe WHERE v='x'`).Scan(&kept); err != nil || kept != 2000 {
		t.Fatalf("a statement on the read pool changed data: %d rows left, %v", kept, err)
	}
	// An uncommitted write is not visible; the committed one is.
	tx, err := st.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`INSERT INTO pool_probe(n, v) VALUES(200000, 'x')`); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := st.Read.QueryRow(`SELECT count(*) FROM pool_probe`).Scan(&n); err != nil || n != 2000 {
		t.Fatalf("before commit the read pool sees %d rows: %v", n, err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if err := st.Read.QueryRow(`SELECT count(*) FROM pool_probe`).Scan(&n); err != nil || n != 2001 {
		t.Fatalf("after commit the read pool sees %d rows: %v", n, err)
	}
}

// CheckWritable fails the way a write would when the database takes none,
// and passes again when it does. query_only stands in for a read-only file.
func TestCheckWritableFollowsTheDatabase(t *testing.T) {
	st := openForReadPool(t)
	ctx := context.Background()
	if err := st.CheckWritable(ctx); err != nil {
		t.Fatalf("writable database: %v", err)
	}
	if _, err := st.DB.Exec(`PRAGMA query_only = ON`); err != nil {
		t.Fatal(err)
	}
	if err := st.CheckWritable(ctx); err == nil {
		t.Fatal("a database that takes no writes passed the probe")
	}
	if _, err := st.DB.Exec(`PRAGMA query_only = OFF`); err != nil {
		t.Fatal(err)
	}
	if err := st.CheckWritable(ctx); err != nil {
		t.Fatalf("after recovery: %v", err)
	}
	// The probe changes nothing a reader could see.
	var v, n int
	st.DB.QueryRow(`PRAGMA user_version`).Scan(&v)
	st.DB.QueryRow(`SELECT count(*) FROM pool_probe`).Scan(&n)
	if v != 0 || n != 2000 {
		t.Fatalf("probe left user_version %d, rows %d", v, n)
	}
}
