package iam

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// ErrLastOwner refuses a change that would leave no active owner.
var ErrLastOwner = errors.New("iam: the last active owner cannot be disabled")

// StatusChange reports what disabling or enabling an account did.
type StatusChange struct {
	User            *UserDetail `json:"user"`
	SessionsRevoked int         `json:"sessionsRevoked"`
	TokensRevoked   int         `json:"tokensRevoked"`
}

// SetUserStatus disables or enables an account (IAM-009); it needs
// users:write globally, and an account that holds owner can only be
// disabled by an owner. Disabling revokes, in the same transaction, every
// browser session and every API token of the account, so nothing it holds
// keeps working. Enabling does not bring them back. An account cannot
// disable itself, and the last active owner cannot be disabled.
//
// The account's running jobs are not touched here: the caller asks the job
// engine to cancel them under its own policy.
func (s *Service) SetUserStatus(ctx context.Context, actor *Principal, id, status string, ifVersion int64, src Source) (*StatusChange, error) {
	if !Authorize(actor, ActionUsersWrite, Global) {
		s.RecordDenied(ctx, actor, ActionUsersWrite, Global, src)
		return nil, ErrForbidden
	}
	if status != StatusActive && status != StatusDisabled {
		return nil, fmt.Errorf("%w: status must be %q or %q", ErrValidation, StatusActive, StatusDisabled)
	}
	target, err := s.principal(ctx, id)
	if err != nil {
		return nil, err
	}
	isOwner := func(p *Principal) bool {
		for _, as := range p.Assignments {
			if as.Role == RoleOwner {
				return true
			}
		}
		return false
	}
	if isOwner(target) && !isOwner(actor) {
		s.RecordDenied(ctx, actor, ActionRolesAssign, Global, src)
		return nil, ErrForbidden
	}
	if status == StatusDisabled && actor.User.ID == id {
		return nil, fmt.Errorf("%w: an account cannot disable itself", ErrValidation)
	}
	if ifVersion != 0 && target.User.Version != ifVersion {
		return nil, &VersionMismatchError{Current: target.User.Version}
	}
	out := &StatusChange{}
	if target.User.Status == status {
		out.User = &UserDetail{User: target.User, Assignments: target.Assignments}
		return out, nil
	}
	now := ts(s.now())
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if status == StatusDisabled && isOwner(target) {
		var others int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM users u WHERE u.status=? AND u.id<>? AND EXISTS
			(SELECT 1 FROM role_assignments r WHERE r.user_id=u.id AND r.role=?)`, StatusActive, id, string(RoleOwner)).Scan(&others); err != nil {
			return nil, err
		}
		if others == 0 {
			return nil, ErrLastOwner
		}
	}
	res, err := tx.ExecContext(ctx, `UPDATE users SET status=?, version=version+1, updated_at=? WHERE id=? AND version=?`, status, now, id, target.User.Version)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		var cur int64
		if err := tx.QueryRowContext(ctx, `SELECT version FROM users WHERE id=?`, id).Scan(&cur); err != nil {
			return nil, err
		}
		return nil, &VersionMismatchError{Current: cur}
	}
	if status == StatusDisabled {
		res, err := tx.ExecContext(ctx, `UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL`, now, id)
		if err != nil {
			return nil, err
		}
		n, _ := res.RowsAffected()
		out.SessionsRevoked = int(n)
		res, err = tx.ExecContext(ctx, `UPDATE api_tokens SET revoked_at=?, revoked_by=?, revoke_reason='account disabled' WHERE user_id=? AND revoked_at IS NULL`, now, actor.User.ID, id)
		if err != nil {
			return nil, err
		}
		n, _ = res.RowsAffected()
		out.TokensRevoked = int(n)
	}
	action := "user.enable"
	if status == StatusDisabled {
		action = "user.disable"
	}
	if err := s.record(ctx, tx, AuditEvent{ActorID: actor.User.ID, ActorName: actor.User.Username, Action: action, Scope: Global,
		ResourceKind: "user", ResourceID: id, Result: ResultOK,
		Before: map[string]any{"status": target.User.Status}, After: map[string]any{"status": status, "sessionsRevoked": out.SessionsRevoked, "tokensRevoked": out.TokensRevoked},
		TraceID: src.TraceID, SourceIP: src.IP}); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	if status == StatusDisabled {
		// Sign-in steps the account had in flight end with it.
		s.challenges.dropUser(id)
	}
	after, err := s.principal(ctx, id)
	if err != nil {
		return nil, err
	}
	out.User = &UserDetail{User: after.User, Assignments: after.Assignments}
	return out, nil
}

// PasswordChange reports what ChangePassword revoked.
type PasswordChange struct {
	SessionsRevoked int `json:"sessionsRevoked"`
	TokensRevoked   int `json:"tokensRevoked"`
}

// ChangePassword lets a signed-in account replace its own password. It
// needs the current password; wrong guesses count against the same limit
// as reauthentication. Every other session of the account is revoked, so a
// stolen password stops working everywhere but here. With revokeTokens the
// account's API tokens are revoked too: someone who had the password could
// have created one, and it would outlive the change.
func (s *Service) ChangePassword(ctx context.Context, p *Principal, current, next string, revokeTokens bool, src Source) (*PasswordChange, error) {
	if p == nil || p.Kind != "session" {
		return nil, ErrForbidden
	}
	if err := ValidatePassword(next); err != nil {
		return nil, err
	}
	unlock := s.lockUser(p.User.ID)
	defer unlock()
	attempt, _, err := s.beginSecondFactor(ctx, p.User.ID, src, MethodTOTP)
	if err != nil {
		return nil, err
	}
	if attempt == nil {
		return nil, ErrThrottled
	}
	defer attempt.Done()
	_, hash, err := s.userByUsername(ctx, p.User.Username)
	if err != nil {
		return nil, err
	}
	match, err := VerifyPassword(current, hash)
	if err != nil {
		return nil, err
	}
	if !match {
		attempt.Failure()
		s.record(ctx, s.db, AuditEvent{ActorID: p.User.ID, ActorName: p.User.Username, Action: "password.change", Scope: Global,
			ResourceKind: "user", ResourceID: p.User.ID, Result: ResultFailed, Message: "invalid credentials", TraceID: src.TraceID, SourceIP: src.IP})
		return nil, ErrInvalidCredentials
	}
	if current == next {
		return nil, fmt.Errorf("%w: the new password must differ from the current one", ErrValidation)
	}
	newHash, err := HashPassword(next, s.cfg.PasswordParams)
	if err != nil {
		return nil, err
	}
	now := ts(s.now())
	out := &PasswordChange{}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `UPDATE users SET password_hash=?, version=version+1, updated_at=? WHERE id=?`, newHash, now, p.User.ID); err != nil {
		return nil, err
	}
	res, err := tx.ExecContext(ctx, `UPDATE sessions SET revoked_at=? WHERE user_id=? AND id<>? AND revoked_at IS NULL`, now, p.User.ID, p.SessionID)
	if err != nil {
		return nil, err
	}
	n, _ := res.RowsAffected()
	out.SessionsRevoked = int(n)
	if revokeTokens {
		res, err := tx.ExecContext(ctx, `UPDATE api_tokens SET revoked_at=?, revoked_by=?, revoke_reason='password changed' WHERE user_id=? AND revoked_at IS NULL`, now, p.User.ID, p.User.ID)
		if err != nil {
			return nil, err
		}
		n, _ := res.RowsAffected()
		out.TokensRevoked = int(n)
	}
	if err := s.record(ctx, tx, AuditEvent{ActorID: p.User.ID, ActorName: p.User.Username, Action: "password.change", Scope: Global,
		ResourceKind: "user", ResourceID: p.User.ID, Result: ResultOK,
		After:   map[string]any{"sessionsRevoked": out.SessionsRevoked, "tokensRevoked": out.TokensRevoked},
		TraceID: src.TraceID, SourceIP: src.IP}); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	attempt.Success()
	s.challenges.dropUser(p.User.ID)
	return out, nil
}

// SetTimeZone stores the IANA zone the signed-in account wants times shown
// in; "" goes back to the browser's zone.
func (s *Service) SetTimeZone(ctx context.Context, p *Principal, zone string, src Source) (*User, error) {
	if p == nil || p.Kind != "session" {
		return nil, ErrForbidden
	}
	if zone != "" {
		if len(zone) > 64 || zone == "Local" {
			return nil, fmt.Errorf("%w: timeZone must be an IANA zone such as Asia/Taipei", ErrValidation)
		}
		if _, err := time.LoadLocation(zone); err != nil {
			return nil, fmt.Errorf("%w: timeZone must be an IANA zone such as Asia/Taipei", ErrValidation)
		}
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var before string
	if err := tx.QueryRowContext(ctx, `SELECT time_zone FROM users WHERE id=?`, p.User.ID).Scan(&before); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if before != zone {
		if _, err := tx.ExecContext(ctx, `UPDATE users SET time_zone=?, version=version+1, updated_at=? WHERE id=?`, zone, ts(s.now()), p.User.ID); err != nil {
			return nil, err
		}
		if err := s.record(ctx, tx, AuditEvent{ActorID: p.User.ID, ActorName: p.User.Username, Action: "user.preferences", Scope: Global,
			ResourceKind: "user", ResourceID: p.User.ID, Result: ResultOK, Before: map[string]any{"timeZone": before}, After: map[string]any{"timeZone": zone},
			TraceID: src.TraceID, SourceIP: src.IP}); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	after, err := s.principal(ctx, p.User.ID)
	if err != nil {
		return nil, err
	}
	return &after.User, nil
}
