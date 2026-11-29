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

// ModeSuperseded is the platform's degraded mode while at least one node
// has refused this Core's current generation: a newer Core controls it.
const ModeSuperseded = "control-superseded"

const stampLayout = "2006-01-02T15:04:05.000000000Z"

// State is the one row of control_state.
type State struct {
	Generation  int64
	TakenOverAt time.Time
}

// Refusal is a node that refused the current generation.
type Refusal struct {
	Node string
	At   time.Time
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
	if err := q.QueryRowContext(ctx, `SELECT generation, taken_over_at FROM control_state WHERE id = 1`).Scan(&st.Generation, &taken); err != nil {
		return State{}, fmt.Errorf("control: read state: %w", err)
	}
	var err error
	if st.TakenOverAt, err = time.Parse(stampLayout, taken); err != nil {
		return State{}, fmt.Errorf("control: taken_over_at %q: %w", taken, err)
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

// TakeOver replaces the generation with max(current+1, now in Unix seconds).
// The value is the takeover time so that two restores of one backup, each
// taking over, do not end on the same generation. Refusals recorded against
// the earlier generation no longer apply. It returns the state before and
// after.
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
	if _, err = tx.ExecContext(ctx, `UPDATE control_state SET generation = ?, taken_over_at = ? WHERE id = 1`, next, now.Format(stampLayout)); err != nil {
		return State{}, State{}, fmt.Errorf("control: take over: %w", err)
	}
	if after, err = read(ctx, tx); err != nil {
		return State{}, State{}, err
	}
	return before, after, tx.Commit()
}

// MarkRefused records that node refused a step stamped with generation as
// stale. Only a refusal of the current generation is recorded: one of a job
// stamped before a takeover says nothing about who controls the node now.
// It reports whether generation is the current one.
func (s *Store) MarkRefused(ctx context.Context, node string, generation int64) (bool, error) {
	res, err := s.db.ExecContext(ctx, `INSERT INTO node_control (node, refused_generation, refused_at)
		SELECT ?, generation, ? FROM control_state WHERE id = 1 AND generation = ?
		ON CONFLICT (node) DO UPDATE SET refused_generation = excluded.refused_generation, refused_at = excluded.refused_at
		WHERE node_control.refused_generation <> excluded.refused_generation`,
		node, s.now().UTC().Format(stampLayout), generation)
	if err != nil {
		return false, fmt.Errorf("control: mark refused: %w", err)
	}
	if n, err := res.RowsAffected(); err != nil || n == 1 {
		return n == 1, err
	}
	// Nothing written: either an old generation, or already recorded.
	cur, err := s.Generation(ctx)
	return cur == generation, err
}

// Refusals lists the nodes that refused the current generation, oldest
// refusal first.
func (s *Store) Refusals(ctx context.Context) ([]Refusal, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT n.node, n.refused_at FROM node_control n JOIN control_state c ON c.id = 1
		WHERE n.refused_generation = c.generation ORDER BY n.refused_at, n.node`)
	if err != nil {
		return nil, fmt.Errorf("control: list refusals: %w", err)
	}
	defer rows.Close()
	var out []Refusal
	for rows.Next() {
		var r Refusal
		var at string
		if err := rows.Scan(&r.Node, &at); err != nil {
			return nil, err
		}
		if r.At, err = time.Parse(stampLayout, at); err != nil {
			return nil, fmt.Errorf("control: refused_at %q: %w", at, err)
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// Claimed returns the highest generation node is known to have accepted a
// step of, 0 when none is known.
func (s *Store) Claimed(ctx context.Context, node string) (int64, error) {
	var g int64
	err := s.db.QueryRowContext(ctx, `SELECT claimed_generation FROM node_control WHERE node = ?`, node).Scan(&g)
	if err == sql.ErrNoRows {
		return 0, nil
	}
	return g, err
}

// RecordClaim notes that node accepted a step of generation. A lower value
// arriving late does not replace a higher one.
func (s *Store) RecordClaim(ctx context.Context, node string, generation int64) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO node_control (node, claimed_generation, claimed_at) VALUES (?, ?, ?)
		ON CONFLICT (node) DO UPDATE SET claimed_generation = excluded.claimed_generation, claimed_at = excluded.claimed_at
		WHERE excluded.claimed_generation > node_control.claimed_generation`,
		node, generation, s.now().UTC().Format(stampLayout))
	return err
}

// NodeStatus is where one node stands against the current generation.
type NodeStatus struct {
	// Current is the platform's generation.
	Current int64
	// Claimed is the highest generation the node accepted a step of, 0 when
	// none is known.
	Claimed int64
	// RefusedAt is when the node refused the current generation; nil when
	// it has not.
	RefusedAt *time.Time
}

// NodeStatus returns node's standing. A node Core has no row for has
// claimed nothing and refused nothing.
func (s *Store) NodeStatus(ctx context.Context, node string) (NodeStatus, error) {
	st, err := read(ctx, s.db)
	if err != nil {
		return NodeStatus{}, err
	}
	out := NodeStatus{Current: st.Generation}
	var refusedGen int64
	var refusedAt sql.NullString
	err = s.db.QueryRowContext(ctx, `SELECT claimed_generation, refused_generation, refused_at FROM node_control WHERE node = ?`, node).
		Scan(&out.Claimed, &refusedGen, &refusedAt)
	if err == sql.ErrNoRows {
		return out, nil
	}
	if err != nil {
		return NodeStatus{}, fmt.Errorf("control: node status: %w", err)
	}
	if refusedGen == st.Generation && refusedAt.Valid {
		t, err := time.Parse(stampLayout, refusedAt.String)
		if err != nil {
			return NodeStatus{}, fmt.Errorf("control: refused_at %q: %w", refusedAt.String, err)
		}
		out.RefusedAt = &t
	}
	return out, nil
}
