package composedeploy

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

// Deployment states.
const (
	StateRunning   = "running"
	StateSucceeded = "succeeded"
	StateFailed    = "failed"
)

// Deployment is one deployment job of a unit.
type Deployment struct {
	ID                  string          `json:"id"`
	UnitID              string          `json:"unitId"`
	UnitVersion         int64           `json:"unitVersion"`
	ComposeProject      string          `json:"composeProject"`
	Revision            string          `json:"revision"`
	ManifestDigest      string          `json:"manifestDigest"`
	NodeID              string          `json:"nodeId"`
	EngineEnvironmentID string          `json:"engineEnvironmentId"`
	JobID               string          `json:"jobId"`
	PlanID              string          `json:"planId,omitempty"`
	State               string          `json:"state"`
	Result              json.RawMessage `json:"result"`
	ErrorCode           string          `json:"errorCode,omitempty"`
	ErrorMessage        string          `json:"errorMessage,omitempty"`
	CreatedBy           string          `json:"createdBy"`
	StartedAt           time.Time       `json:"startedAt"`
	FinishedAt          *time.Time      `json:"finishedAt,omitempty"`
	// Source* name the commit a Git unit's deployment ran (ticket 049.1);
	// empty for other units.
	SourceRepo   string `json:"sourceRepo,omitempty"`
	SourceRef    string `json:"sourceRef,omitempty"`
	SourceCommit string `json:"sourceCommit,omitempty"`
	// RolledBackTo is the earlier deployment a failed one was rolled back
	// to (ticket 046); empty otherwise.
	RolledBackTo string `json:"rolledBackTo,omitempty"`
	// RestoredFrom is the earlier deployment this one brought back on
	// purpose (ticket 046.2): its revision and manifest are that one's.
	// Empty for a deployment of the unit's files.
	RestoredFrom string `json:"restoredFrom,omitempty"`
}

// ErrNotFound: no such deployment.
var ErrNotFound = errors.New("composedeploy: not found")

// Store keeps deployments.
type Store struct {
	db  *sql.DB
	now func() time.Time
}

// NewStore builds a Store; now defaults to time.Now.
func NewStore(db *sql.DB, now func() time.Time) *Store {
	if now == nil {
		now = time.Now
	}
	return &Store{db: db, now: now}
}

func ts(t time.Time) string { return t.UTC().Truncate(time.Second).Format(time.RFC3339) }

const cols = `id, unit_id, unit_version, compose_project, revision, manifest_digest, node_id, engine_env_id, job_id, plan_id, state, result,
	error_code, error_message, created_by, started_at, finished_at, source_repo, source_ref, source_commit, rolled_back_to, restored_from`

func scan(r interface{ Scan(...any) error }) (*Deployment, error) {
	var d Deployment
	var result, started string
	var finished sql.NullString
	err := r.Scan(&d.ID, &d.UnitID, &d.UnitVersion, &d.ComposeProject, &d.Revision, &d.ManifestDigest, &d.NodeID, &d.EngineEnvironmentID,
		&d.JobID, &d.PlanID, &d.State, &result, &d.ErrorCode, &d.ErrorMessage, &d.CreatedBy, &started, &finished,
		&d.SourceRepo, &d.SourceRef, &d.SourceCommit, &d.RolledBackTo, &d.RestoredFrom)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	d.Result = json.RawMessage(result)
	d.StartedAt, _ = time.Parse(time.RFC3339, started)
	if finished.Valid {
		t, _ := time.Parse(time.RFC3339, finished.String)
		d.FinishedAt = &t
	}
	return &d, nil
}

// Begin records a deployment as running. A second call for the same job
// (the step retried) returns the existing row.
func (s *Store) Begin(ctx context.Context, d Deployment) (*Deployment, error) {
	_, err := s.db.ExecContext(ctx, `INSERT INTO compose_deployments (id, unit_id, unit_version, compose_project, revision, manifest_digest, node_id,
		engine_env_id, job_id, plan_id, state, created_by, started_at, source_repo, source_ref, source_commit, restored_from)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)
		ON CONFLICT (job_id) DO NOTHING`,
		d.ID, d.UnitID, d.UnitVersion, d.ComposeProject, d.Revision, d.ManifestDigest, d.NodeID, d.EngineEnvironmentID, d.JobID, d.PlanID,
		d.CreatedBy, ts(s.now()), d.SourceRepo, d.SourceRef, d.SourceCommit, d.RestoredFrom)
	if err != nil {
		return nil, err
	}
	return s.ByJob(ctx, d.JobID)
}

// Finish ends the deployment of job if it is still running; an ended
// deployment is never rewritten. result must not contain secrets.
func (s *Store) Finish(ctx context.Context, jobID, state string, result json.RawMessage, code, message string) error {
	if len(result) == 0 {
		result = json.RawMessage("{}")
	}
	_, err := s.db.ExecContext(ctx, `UPDATE compose_deployments SET state = ?, result = ?, error_code = ?, error_message = ?, finished_at = ?
		WHERE job_id = ? AND state = 'running'`, state, string(result), code, message, ts(s.now()), jobID)
	return err
}

// PreviousHealthy is the latest successful deployment of d's unit to the
// same node, engine environment and Compose project, recorded before d,
// with another revision: what a failed d is rolled back to.
func (s *Store) PreviousHealthy(ctx context.Context, d *Deployment) (*Deployment, error) {
	return scan(s.db.QueryRowContext(ctx, `SELECT `+cols+` FROM compose_deployments
		WHERE unit_id = ? AND node_id = ? AND engine_env_id = ? AND compose_project = ? AND state = 'succeeded'
		AND revision <> ? AND rowid < (SELECT rowid FROM compose_deployments WHERE job_id = ?)
		ORDER BY rowid DESC LIMIT 1`,
		d.UnitID, d.NodeID, d.EngineEnvironmentID, d.ComposeProject, d.Revision, d.JobID))
}

// LatestHealthy is the latest successful deployment of unitID's Compose
// project on nodeID and engine environment env.
func (s *Store) LatestHealthy(ctx context.Context, unitID, nodeID, env, project string) (*Deployment, error) {
	return scan(s.db.QueryRowContext(ctx, `SELECT `+cols+` FROM compose_deployments
		WHERE unit_id = ? AND node_id = ? AND engine_env_id = ? AND compose_project = ? AND state = 'succeeded'
		ORDER BY rowid DESC LIMIT 1`, unitID, nodeID, env, project))
}

// MarkRolledBack records that the failed deployment of job was rolled back
// to the deployment to.
func (s *Store) MarkRolledBack(ctx context.Context, jobID, to string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE compose_deployments SET rolled_back_to = ? WHERE job_id = ? AND state = 'failed'`, to, jobID)
	return err
}

// ByID returns one deployment.
func (s *Store) ByID(ctx context.Context, id string) (*Deployment, error) {
	return scan(s.db.QueryRowContext(ctx, `SELECT `+cols+` FROM compose_deployments WHERE id = ?`, id))
}

// RunningRevision is the revision the unit's project runs on the node and
// engine environment, as far as the records say: the latest deployment's
// when it succeeded, or the one a failed deployment was rolled back to.
// known is false when that cannot be told: nothing was deployed, the latest
// deployment is still running, or it failed without a rollback and left
// the containers in between.
func (s *Store) RunningRevision(ctx context.Context, unitID, nodeID, env, project string) (revision string, known bool, err error) {
	d, err := scan(s.db.QueryRowContext(ctx, `SELECT `+cols+` FROM compose_deployments
		WHERE unit_id = ? AND node_id = ? AND engine_env_id = ? AND compose_project = ? ORDER BY rowid DESC LIMIT 1`, unitID, nodeID, env, project))
	if errors.Is(err, ErrNotFound) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	switch {
	case d.State == StateSucceeded:
		return d.Revision, true, nil
	case d.State == StateFailed && d.RolledBackTo != "":
		to, err := s.ByID(ctx, d.RolledBackTo)
		if errors.Is(err, ErrNotFound) {
			return "", false, nil
		}
		if err != nil {
			return "", false, err
		}
		return to.Revision, true, nil
	}
	return "", false, nil
}

// ByJob returns the deployment of a job.
func (s *Store) ByJob(ctx context.Context, jobID string) (*Deployment, error) {
	return scan(s.db.QueryRowContext(ctx, `SELECT `+cols+` FROM compose_deployments WHERE job_id = ?`, jobID))
}

// List returns a unit's deployments, newest first: in the order they were
// recorded, since two can start within the same second and "the latest"
// decides which revision is shown as running.
func (s *Store) List(ctx context.Context, unitID string) ([]Deployment, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+cols+` FROM compose_deployments WHERE unit_id = ? ORDER BY rowid DESC`, unitID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Deployment{}
	for rows.Next() {
		d, err := scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *d)
	}
	return out, rows.Err()
}

// OnNode is a Compose project that has run on a node: its latest
// successful deployment there (NOD-008).
type OnNode struct {
	UnitID         string    `json:"unitId"`
	ComposeProject string    `json:"composeProject"`
	Revision       string    `json:"revision"`
	DeployedAt     time.Time `json:"deployedAt"`
}

// DeployedOn lists the units whose latest successful deployment ran on
// nodeID.
func (s *Store) DeployedOn(ctx context.Context, nodeID string) ([]OnNode, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT d.unit_id, d.compose_project, d.revision, d.started_at FROM compose_deployments d
		WHERE d.node_id = ? AND d.state = 'succeeded' AND d.started_at = (SELECT MAX(x.started_at) FROM compose_deployments x
		WHERE x.unit_id = d.unit_id AND x.state = 'succeeded') ORDER BY d.compose_project`, nodeID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []OnNode{}
	for rows.Next() {
		var o OnNode
		var at string
		if err := rows.Scan(&o.UnitID, &o.ComposeProject, &o.Revision, &at); err != nil {
			return nil, err
		}
		o.DeployedAt, _ = time.Parse(time.RFC3339, at)
		out = append(out, o)
	}
	return out, rows.Err()
}
