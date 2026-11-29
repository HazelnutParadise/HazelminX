package main

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/HazelnutParadise/hazelminx/core/internal/config"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/secrets"
)

func pkiSecretRows(t *testing.T, sec *secrets.Service) []string {
	t.Helper()
	list, err := sec.List(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, s := range list {
		if strings.HasPrefix(s.Name, "node-pki/") {
			names = append(names, s.Name)
		}
	}
	return names
}

// Ticket 123: the first start writes two secrets. When the second write
// fails, neither stays, and the next start creates the PKI.
func TestNodePKIFirstCreateLeavesNothingWhenTheSecondWriteFails(t *testing.T) {
	ctx := context.Background()
	cfg := config.Defaults
	cfg.DataDir = t.TempDir()
	st, kr, sec, err := openPlatformData(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	defer kr.Close()

	// The write of the second secret fails, as a full disk would make it.
	if _, err := st.DB.Exec(`CREATE TRIGGER fail_second_pki_secret BEFORE INSERT ON secrets WHEN NEW.name = 'node-pki/core'
		BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := loadNodePKI(ctx, st.DB, sec, false); err == nil || !strings.Contains(err.Error(), "disk is full") {
		t.Fatalf("first start with a failing second write: %v", err)
	}
	if left := pkiSecretRows(t, sec); len(left) != 0 {
		t.Fatalf("a failed first start left %v behind", left)
	}
	var versions, changes int
	st.DB.QueryRow(`SELECT count(*) FROM secret_versions`).Scan(&versions)
	st.DB.QueryRow(`SELECT count(*) FROM secret_changes`).Scan(&changes)
	if versions != 0 || changes != 0 {
		t.Fatalf("left %d secret versions and %d change records", versions, changes)
	}

	// The disk has room again: the next start creates the PKI, and the one
	// after loads the same CA.
	if _, err := st.DB.Exec(`DROP TRIGGER fail_second_pki_secret`); err != nil {
		t.Fatal(err)
	}
	first, err := loadNodePKI(ctx, st.DB, sec, false)
	if err != nil {
		t.Fatalf("next start: %v", err)
	}
	again, err := loadNodePKI(ctx, st.DB, sec, false)
	if err != nil || !bytes.Equal(first.CACertificatePEM(), again.CACertificatePEM()) {
		t.Fatalf("restart must load the same CA: %v", err)
	}
}

// A data directory left with one half by an older Core: the error names the
// situation and the way out; the way out works only while no node exists.
func TestIncompleteNodePKIIsExplainedAndRecoverable(t *testing.T) {
	ctx := context.Background()
	cfg := config.Defaults
	cfg.DataDir = t.TempDir()
	st, kr, sec, err := openPlatformData(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	defer kr.Close()
	half, err := sec.Create(ctx, secrets.CreateInput{Kind: secrets.KindPrivateKey, Name: nodes.SecretCA, Value: []byte("zq-half-bundle-zq"), Scope: []string{nodes.SecretConsumer}, Actor: "system:nodes"})
	if err != nil {
		t.Fatal(err)
	}

	_, err = loadNodePKI(ctx, st.DB, sec, false)
	if !errors.Is(err, nodes.ErrIncompletePKI) {
		t.Fatalf("half PKI: %v", err)
	}
	for _, want := range []string{"node-pki/ca exists", "node-pki/core does not", "--discard-incomplete-node-pki", "backup"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("the error must say %q: %v", want, err)
		}
	}
	if strings.Contains(err.Error(), "zq-half-bundle-zq") {
		t.Fatal("the error shows secret material")
	}

	// A registered node trusts the CA it enrolled under: recovery is refused.
	if _, err := st.DB.Exec(`INSERT INTO nodes(id, name, fingerprint, public_key, state, cert_serial, cert_not_after, created_at, updated_at)
		VALUES('n1', 'n1', 'fp', x'00', 'active', '01', '2027-01-01T00:00:00Z', '2026-11-07T00:00:00Z', '2026-11-07T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	if _, err := loadNodePKI(ctx, st.DB, sec, true); err == nil || !strings.Contains(err.Error(), "1 node(s) are registered") {
		t.Fatalf("recovery with a registered node: %v", err)
	}
	if left := pkiSecretRows(t, sec); len(left) != 1 {
		t.Fatalf("a refused recovery changed the secrets: %v", left)
	}
	if _, err := st.DB.Exec(`DELETE FROM nodes`); err != nil {
		t.Fatal(err)
	}

	pki, err := loadNodePKI(ctx, st.DB, sec, true)
	if err != nil {
		t.Fatalf("recovery: %v", err)
	}
	if left := pkiSecretRows(t, sec); len(left) != 2 {
		t.Fatalf("after recovery: %v", left)
	}
	// The leftover half is set aside, not destroyed: its change record stays.
	if changes, err := sec.Changes(ctx, half.ID); err != nil || len(changes) < 2 {
		t.Fatalf("the leftover secret's record must stay: %v %v", changes, err)
	}
	// With a complete PKI the flag does nothing.
	again, err := loadNodePKI(ctx, st.DB, sec, true)
	if err != nil || !bytes.Equal(pki.CACertificatePEM(), again.CACertificatePEM()) {
		t.Fatalf("the flag must not replace a complete PKI: %v", err)
	}
}
