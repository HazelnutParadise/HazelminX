// Package control keeps the control generation: the version of this Core's
// right to command nodes (spec chapter 33, decision 0040).
//
// Every job is stamped with the generation when it is submitted. An agent
// refuses a step whose generation is below the highest it has journaled, so
// once a node has accepted work from a Core that took over, an older Core
// that comes back cannot write to it (ENG-010, T-032).
package control

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// ModeSuperseded is the platform's degraded mode once a node has refused
// this Core's current generation: a newer Core is in control.
const ModeSuperseded = "control-superseded"

// CodeSuperseded is the error a node job gets while the platform is
// superseded, and the job a stale refusal ended.
const CodeSuperseded = "CONTROL_SUPERSEDED"

const stampLayout = "2006-01-02T15:04:05.000000000Z"

// State is the one row of control_state.
type State struct {
	Generation  int64
	TakenOverAt time.Time
	// SupersededAt is when a node refused the current generation; nil
	// while this Core is in control as far as it knows.
	SupersededAt     *time.Time
	SupersededByNode string
}

// Store reads and changes the control state in the platform database.
type Store struct {
	db  *sql.DB
	now func() time.Time
}

// New returns a store on db. now may be nil for time.Now.
func New(db *sql.DB, now func() time.Time) *Store {
	if now == nil {
		now = time.Now
	}
	return &Store{db: db, now: now}
}

type querier interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func read(ctx context.Context, q querier) (State, error) {
	var st State
	var taken string
	var superseded sql.NullString
	err := q.QueryRowContext(ctx, `SELECT generation, taken_over_at, superseded_at, superseded_by_node FROM control_state WHERE id = 1`).
		Scan(&st.Generation, &taken, &superseded, &st.SupersededByNode)
	if err != nil {
		return State{}, fmt.Errorf("control: read state: %w", err)
	}
	if st.TakenOverAt, err = time.Parse(stampLayout, taken); err != nil {
		return State{}, fmt.Errorf("control: taken_over_at %q: %w", taken, err)
	}
	if superseded.Valid {
		t, err := time.Parse(stampLayout, superseded.String)
		if err != nil {
			return State{}, fmt.Errorf("control: superseded_at %q: %w", superseded.String, err)
		}
		st.SupersededAt = &t
	}
	return st, nil
}

// Current returns the control state.
func (s *Store) Current(ctx context.Context) (State, error) { return read(ctx, s.db) }

// Generation returns the generation new jobs are stamped with.
func (s *Store) Generation(ctx context.Context) (int64, error) {
	st, err := read(ctx, s.db)
	return st.Generation, err
}

// TakeOver replaces the generation with max(current+1, now in Unix seconds)
// and clears the superseded mark. The value is the takeover time so that two
// restores of one backup, each taking over, do not end on the same
// generation. It returns the state before and after.
func (s *Store) TakeOver(ctx context.Context) (before, after State, err error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return State{}, State{}, err
	}
	defer tx.Rollback()
	if before, err = read(ctx, tx); err != nil {
		return State{}, State{}, err
	}
	now := s.now().UTC()
	next := max(before.Generation+1, now.Unix())
	if _, err = tx.ExecContext(ctx, `UPDATE control_state SET generation = ?, taken_over_at = ?, superseded_at = NULL, superseded_by_node = '' WHERE id = 1`,
		next, now.Format(stampLayout)); err != nil {
		return State{}, State{}, fmt.Errorf("control: take over: %w", err)
	}
	if after, err = read(ctx, tx); err != nil {
		return State{}, State{}, err
	}
	return before, after, tx.Commit()
}

// MarkSuperseded records that node refused a step stamped with generation
// as stale. It marks the platform only when that is the current generation
// and no mark is set yet: a refusal of a job stamped before a takeover says
// nothing about who is in control now. It reports whether it set the mark.
func (s *Store) MarkSuperseded(ctx context.Context, node string, generation int64) (bool, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE control_state SET superseded_at = ?, superseded_by_node = ? WHERE id = 1 AND generation = ? AND superseded_at IS NULL`,
		s.now().UTC().Format(stampLayout), node, generation)
	if err != nil {
		return false, fmt.Errorf("control: mark superseded: %w", err)
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

// Claimed returns the highest generation node is known to have accepted a
// step of, 0 when none is known.
func (s *Store) Claimed(ctx context.Context, node string) (int64, error) {
	var g int64
	err := s.db.QueryRowContext(ctx, `SELECT generation FROM node_control_claims WHERE node = ?`, node).Scan(&g)
	if err == sql.ErrNoRows {
		return 0, nil
	}
	return g, err
}

// RecordClaim notes that node accepted a step of generation. A lower value
// arriving late does not replace a higher one.
func (s *Store) RecordClaim(ctx context.Context, node string, generation int64) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO node_control_claims (node, generation, claimed_at) VALUES (?, ?, ?)
		ON CONFLICT (node) DO UPDATE SET generation = excluded.generation, claimed_at = excluded.claimed_at
		WHERE excluded.generation > node_control_claims.generation`,
		node, generation, s.now().UTC().Format(stampLayout))
	return err
}
