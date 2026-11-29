package iam

import (
	"context"
	"database/sql"

	"github.com/HazelnutParadise/hazelminx/core/internal/paging"
)

// Reader answers the service's list queries from another database handle,
// with the same permission checks. Background list queries use it with the
// store's read pool so that a long one does not hold the writer connection
// (ticket 121).
type Reader struct{ db *sql.DB }

// NewReader reads from db.
func NewReader(db *sql.DB) *Reader { return &Reader{db: db} }

// CountUsers is Service.CountUsers.
func (r *Reader) CountUsers(ctx context.Context, actor *Principal) (int, error) {
	return countUsers(ctx, r.db, actor)
}

// ListUsersPage is Service.ListUsersPage.
func (r *Reader) ListUsersPage(ctx context.Context, actor *Principal, q paging.Query) ([]UserDetail, error) {
	return listUsersPage(ctx, r.db, actor, q)
}

// CountAudit is Service.CountAudit.
func (r *Reader) CountAudit(ctx context.Context, actor *Principal, f AuditFilter) (int, error) {
	return countAudit(ctx, r.db, actor, f)
}

// ListAudit is Service.ListAudit.
func (r *Reader) ListAudit(ctx context.Context, actor *Principal, f AuditFilter) ([]AuditEvent, error) {
	return listAudit(ctx, r.db, actor, f)
}
