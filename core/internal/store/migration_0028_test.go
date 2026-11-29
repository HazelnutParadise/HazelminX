package store

import (
	"context"
	"path/filepath"
	"testing"
)

// 0028 rebuilds compose_deployments without the UNIQUE on revision. Every
// row, its order and its values must survive, and a second row with the
// same revision (a restore) must then be accepted.
func TestMigration0028KeepsDeploymentsAndTheirOrder(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "core.db")
	// The generic seeder knows the schema of version 18: seed there, then
	// bring the database to the version just before 0028.
	db := openAtVersion(t, path, 18)
	if _, err := db.Exec(`PRAGMA foreign_keys=OFF`); err != nil {
		t.Fatal(err)
	}
	seedEveryTable(t, db)
	if _, err := db.Exec(`PRAGMA foreign_keys=ON`); err != nil {
		t.Fatal(err)
	}
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range ms {
		if m.version <= 18 || m.version > 27 {
			continue
		}
		if _, err := db.Exec(m.sql); err != nil {
			t.Fatalf("%s: %v", m.name, err)
		}
		if _, err := db.Exec(`INSERT INTO schema_version(version, name, applied_at) VALUES(?, ?, '2026-11-29T00:00:00Z')`, m.version, m.name); err != nil {
			t.Fatal(err)
		}
	}
	// The seeded row gives a unit and a node that exist; it is replaced by
	// the rows this test is about.
	var unit, node string
	if err := db.QueryRow(`SELECT unit_id, node_id FROM compose_deployments LIMIT 1`).Scan(&unit, &node); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`DELETE FROM compose_deployments`); err != nil {
		t.Fatal(err)
	}
	// Rows inserted out of time order, with a gap in rowid: "the deployment
	// before this one" is by rowid, not by time.
	for _, r := range []struct {
		rowid         int
		id, rev, back string
	}{{3, "dep_a", "rev1", ""}, {7, "dep_b", "rev2", "dep_a"}, {9, "dep_c", "rev3", ""}} {
		if _, err := db.Exec(`INSERT INTO compose_deployments (rowid, id, unit_id, unit_version, compose_project, revision, manifest_digest, node_id,
			engine_env_id, job_id, plan_id, state, result, error_code, error_message, created_by, started_at, finished_at,
			source_repo, source_ref, source_commit, rolled_back_to)
			VALUES (?, ?, ?, 4, 'shop-prod-web', ?, 'digest-'||?, ?, 'env:/run/docker.sock', 'job-'||?, 'pln_1', 'succeeded',
			'{"containers":[]}', 'CODE', 'message', 'usr_1', '2026-11-29T10:00:00Z', '2026-11-29T10:01:00Z', 'o/r', 'main', 'abc', ?)`,
			r.rowid, r.id, unit, r.rev, r.rev, node, r.id, r.back); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec(`INSERT INTO compose_deployments (id, unit_id, unit_version, compose_project, revision, manifest_digest, node_id, engine_env_id, job_id, state, created_by, started_at)
		VALUES ('dep_dup', ?, 4, 'p', 'rev1', 'd', ?, 'e', 'job-dup', 'succeeded', 'usr_1', '2026-11-29T10:00:00Z')`, unit, node); err == nil {
		t.Fatal("before 0028 a second row with the same revision should be refused; the test proves nothing otherwise")
	}
	db.Close()

	s, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	rows, err := s.DB.Query(`SELECT rowid, id, revision, manifest_digest, job_id, plan_id, state, result, error_code, error_message, started_at,
		finished_at, source_repo, source_ref, source_commit, rolled_back_to, restored_from FROM compose_deployments ORDER BY rowid`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var rowid int
		var c [16]string
		if err := rows.Scan(&rowid, &c[0], &c[1], &c[2], &c[3], &c[4], &c[5], &c[6], &c[7], &c[8], &c[9], &c[10], &c[11], &c[12], &c[13], &c[14], &c[15]); err != nil {
			t.Fatal(err)
		}
		if c[5] != "succeeded" || c[6] != `{"containers":[]}` || c[7] != "CODE" || c[8] != "message" || c[10] != "2026-11-29T10:01:00Z" ||
			c[11] != "o/r" || c[12] != "main" || c[13] != "abc" || c[4] != "pln_1" || c[15] != "" {
			t.Fatalf("row %s lost values: %v", c[0], c)
		}
		got = append(got, c[0]+"@"+string(rune('0'+rowid))+":"+c[1]+":"+c[14])
	}
	want := "[dep_a@3:rev1: dep_b@7:rev2:dep_a dep_c@9:rev3:]"
	if s := "[" + join(got) + "]"; s != want {
		t.Fatalf("rows after 0028:\n got %s\nwant %s", s, want)
	}
	// A restore of rev1 is a new row with that revision, after the others.
	if _, err := s.DB.Exec(`INSERT INTO compose_deployments (id, unit_id, unit_version, compose_project, revision, manifest_digest, node_id, engine_env_id,
		job_id, state, created_by, started_at, restored_from)
		VALUES ('dep_r', ?, 4, 'shop-prod-web', 'rev1', 'digest-rev1', ?, 'env:/run/docker.sock', 'job-r', 'running', 'usr_1', '2026-11-29T11:00:00Z', 'dep_a')`, unit, node); err != nil {
		t.Fatalf("a restore row with an existing revision: %v", err)
	}
	var last string
	s.DB.QueryRow(`SELECT id FROM compose_deployments ORDER BY rowid DESC LIMIT 1`).Scan(&last)
	if last != "dep_r" {
		t.Fatalf("the new row is not the latest: %s", last)
	}
	// One job still has one deployment.
	if _, err := s.DB.Exec(`INSERT INTO compose_deployments (id, unit_id, unit_version, compose_project, revision, manifest_digest, node_id, engine_env_id,
		job_id, state, created_by, started_at) VALUES ('dep_x', ?, 4, 'p', 'rev9', 'd', ?, 'e', 'job-r', 'running', 'usr_1', '2026-11-29T11:00:00Z')`, unit, node); err == nil {
		t.Fatal("job_id is no longer unique")
	}
}

func join(parts []string) string {
	out := ""
	for i, p := range parts {
		if i > 0 {
			out += " "
		}
		out += p
	}
	return out
}
