package iam

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Invitations (ticket 015.2): an account with users:write prepares the
// roles of a new account and gets a one-time link. The invited person opens
// it and chooses the username and password, so the inviter never handles
// the password.

// InvitationPrefix starts every invitation token.
const InvitationPrefix = "hzi_"

// Invitation lifetime bounds and default.
const (
	MinInvitationLifetime     = time.Hour
	MaxInvitationLifetime     = 30 * 24 * time.Hour
	DefaultInvitationLifetime = 72 * time.Hour
)

// MaxPendingInvitations bounds how many unanswered invitations may exist.
const MaxPendingInvitations = 200

// DeliveryManual is the only delivery there is for now: the link is shown to
// the inviter, who passes it on. The platform has no mail channel yet.
const DeliveryManual = "manual"

// ErrInvitationInvalid is every reason an invitation link is refused:
// unknown, expired, used, revoked, or its inviter no longer allowed to grant
// what it carries. Callers do not learn which.
var ErrInvitationInvalid = errors.New("iam: invitation is not valid")

// Invitation is the record of an invitation. The token is not in it.
type Invitation struct {
	ID     string       `json:"id"`
	Label  string       `json:"label"`
	Grants []TokenGrant `json:"grants"`
	// State is "pending", "accepted", "expired" or "revoked".
	State          string     `json:"state"`
	CreatedBy      string     `json:"createdBy"`
	CreatedByName  string     `json:"createdByName"`
	CreatedAt      time.Time  `json:"createdAt"`
	ExpiresAt      time.Time  `json:"expiresAt"`
	SentCount      int        `json:"sentCount"`
	LastSentAt     time.Time  `json:"lastSentAt"`
	AcceptedAt     *time.Time `json:"acceptedAt,omitempty"`
	AcceptedUserID string     `json:"acceptedUserId,omitempty"`
	RevokedAt      *time.Time `json:"revokedAt,omitempty"`
}

// InvitationInput asks for an invitation. ExpiresAt zero means
// DefaultInvitationLifetime from now.
type InvitationInput struct {
	Label     string       `json:"label"`
	Grants    []TokenGrant `json:"grants"`
	ExpiresAt time.Time    `json:"expiresAt,omitzero"`
}

// IssuedInvitation is the answer to creating or re-sending: the only time
// Secret is shown. Path is the address of the page that accepts it, to be
// appended to the panel's origin; the token is in the fragment, which
// browsers do not send to servers or put in Referer.
type IssuedInvitation struct {
	Invitation Invitation `json:"invitation"`
	Secret     string     `json:"secret"`
	Path       string     `json:"path"`
	// Delivery says how the link reaches the invited person (DeliveryManual).
	Delivery string `json:"delivery"`
}

func (s *Service) mayInvite(p *Principal, grants []TokenGrant) bool {
	if p == nil || p.Kind == "token" || !Authorize(p, ActionUsersWrite, Global) {
		return false
	}
	return len(grants) == 0 || Authorize(p, ActionRolesAssign, Global)
}

func (s *Service) invitationLifetime(at time.Time) (time.Time, error) {
	now := s.now()
	if at.IsZero() {
		return now.Add(DefaultInvitationLifetime), nil
	}
	if life := at.Sub(now); life < MinInvitationLifetime || life > MaxInvitationLifetime {
		return time.Time{}, fmt.Errorf("%w: expiresAt must be between one hour and 30 days from now", ErrValidation)
	}
	return at.UTC(), nil
}

func newInvitationSecret() (string, error) {
	raw, err := randomToken(32)
	if err != nil {
		return "", err
	}
	return InvitationPrefix + raw, nil
}

func invitationPath(secret string) string { return "/invite#" + secret }

// CreateInvitation prepares an account. It needs users:write, and
// roles:assign when the invitation carries roles (the same as creating an
// account and assigning them by hand). Owner can only be granted globally.
func (s *Service) CreateInvitation(ctx context.Context, p *Principal, in InvitationInput, src Source) (*IssuedInvitation, error) {
	if !s.mayInvite(p, in.Grants) {
		a := ActionUsersWrite
		if p != nil && Authorize(p, ActionUsersWrite, Global) {
			a = ActionRolesAssign
		}
		s.RecordDenied(ctx, p, a, Global, src)
		return nil, ErrForbidden
	}
	label := strings.TrimSpace(in.Label)
	if label == "" || len(label) > 100 {
		return nil, fmt.Errorf("%w: label says who the invitation is for, 1-100 characters", ErrValidation)
	}
	if len(in.Grants) > 50 {
		return nil, fmt.Errorf("%w: at most 50 grants", ErrValidation)
	}
	seen := map[TokenGrant]bool{}
	for _, g := range in.Grants {
		if !ValidRole(g.Role) {
			return nil, fmt.Errorf("%w: unknown role %q", ErrValidation, g.Role)
		}
		if err := validScope(g.Scope); err != nil {
			return nil, err
		}
		if g.Role == RoleOwner && g.Scope.Kind != ScopeGlobal {
			return nil, fmt.Errorf("%w: owner can only be assigned globally", ErrValidation)
		}
		if seen[g] {
			return nil, fmt.Errorf("%w: grant %s on %s:%s is listed twice", ErrValidation, g.Role, g.Scope.Kind, g.Scope.ID)
		}
		seen[g] = true
	}
	expires, err := s.invitationLifetime(in.ExpiresAt)
	if err != nil {
		return nil, err
	}
	secret, err := newInvitationSecret()
	if err != nil {
		return nil, err
	}
	if in.Grants == nil {
		in.Grants = []TokenGrant{}
	}
	grants, err := json.Marshal(in.Grants)
	if err != nil {
		return nil, err
	}
	now := s.now()
	inv := Invitation{ID: uuid.NewString(), Label: label, Grants: in.Grants, State: "pending", CreatedBy: p.User.ID, CreatedByName: p.User.Username,
		CreatedAt: now, ExpiresAt: expires, SentCount: 1, LastSentAt: now}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var pending int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM user_invitations WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?`, ts(now)).Scan(&pending); err != nil {
		return nil, err
	}
	if pending >= MaxPendingInvitations {
		return nil, fmt.Errorf("%w: %d invitations are already waiting; withdraw some first", ErrValidation, pending)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO user_invitations(id,token_hash,label,grants,created_by,created_at,expires_at,last_sent_at) VALUES(?,?,?,?,?,?,?,?)`,
		inv.ID, hashToken(secret), label, string(grants), p.User.ID, ts(now), ts(expires), ts(now)); err != nil {
		return nil, err
	}
	if err := s.record(ctx, tx, AuditEvent{ActorID: p.User.ID, ActorName: p.User.Username, Action: "invitation.create", Scope: Global,
		ResourceKind: "invitation", ResourceID: inv.ID, Result: ResultOK,
		After:   map[string]any{"label": label, "grants": in.Grants, "expiresAt": ts(expires)},
		TraceID: src.TraceID, SourceIP: src.IP}); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &IssuedInvitation{Invitation: inv, Secret: secret, Path: invitationPath(secret), Delivery: DeliveryManual}, nil
}

const invitationColumns = `i.id,i.label,i.grants,i.created_by,coalesce(u.username,''),i.created_at,i.expires_at,i.sent_count,i.last_sent_at,i.accepted_at,coalesce(i.accepted_user_id,''),i.revoked_at`

func scanInvitation(row interface{ Scan(...any) error }, now time.Time) (Invitation, error) {
	var inv Invitation
	var grants, created, expires, sent string
	var accepted, revoked sql.NullString
	if err := row.Scan(&inv.ID, &inv.Label, &grants, &inv.CreatedBy, &inv.CreatedByName, &created, &expires, &inv.SentCount, &sent, &accepted, &inv.AcceptedUserID, &revoked); err != nil {
		return inv, err
	}
	if err := json.Unmarshal([]byte(grants), &inv.Grants); err != nil {
		return inv, fmt.Errorf("iam: invitation %s has unreadable grants: %w", inv.ID, err)
	}
	inv.CreatedAt, inv.ExpiresAt, inv.LastSentAt = pt(created), pt(expires), pt(sent)
	inv.AcceptedAt, inv.RevokedAt = ptNull(accepted), ptNull(revoked)
	switch {
	case inv.AcceptedAt != nil:
		inv.State = "accepted"
	case inv.RevokedAt != nil:
		inv.State = "revoked"
	case !now.Before(inv.ExpiresAt):
		inv.State = "expired"
	default:
		inv.State = "pending"
	}
	return inv, nil
}

// ListInvitations returns invitations, newest first; with pendingOnly, only
// those still waiting. It needs users:read globally.
func (s *Service) ListInvitations(ctx context.Context, p *Principal, pendingOnly bool) ([]Invitation, error) {
	if p == nil || p.Kind == "token" || !Authorize(p, ActionUsersRead, Global) {
		return nil, ErrForbidden
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+invitationColumns+` FROM user_invitations i LEFT JOIN users u ON u.id=i.created_by ORDER BY i.created_at DESC, i.id LIMIT 1000`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Invitation{}
	now := s.now()
	for rows.Next() {
		inv, err := scanInvitation(rows, now)
		if err != nil {
			return nil, err
		}
		if !pendingOnly || inv.State == "pending" {
			out = append(out, inv)
		}
	}
	return out, rows.Err()
}

func (s *Service) invitationByID(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, id string) (Invitation, error) {
	inv, err := scanInvitation(q.QueryRowContext(ctx, `SELECT `+invitationColumns+` FROM user_invitations i LEFT JOIN users u ON u.id=i.created_by WHERE i.id=?`, id), s.now())
	if errors.Is(err, sql.ErrNoRows) {
		return inv, ErrNotFound
	}
	return inv, err
}

// ResendInvitation gives an invitation that was not accepted or withdrawn a
// new link and a new expiry; the earlier link stops working. Same permission
// as creating it.
func (s *Service) ResendInvitation(ctx context.Context, p *Principal, id string, expiresAt time.Time, src Source) (*IssuedInvitation, error) {
	if p == nil || p.Kind == "token" || !Authorize(p, ActionUsersRead, Global) {
		return nil, ErrNotFound
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	inv, err := s.invitationByID(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	if !s.mayInvite(p, inv.Grants) {
		// The audit row goes through the writer connection this transaction
		// holds, so the transaction ends first.
		tx.Rollback()
		a := ActionUsersWrite
		if Authorize(p, ActionUsersWrite, Global) {
			a = ActionRolesAssign
		}
		s.RecordDenied(ctx, p, a, Global, src)
		return nil, ErrForbidden
	}
	if inv.State == "accepted" || inv.State == "revoked" {
		return nil, fmt.Errorf("%w: the invitation is %s", ErrConflict, inv.State)
	}
	expires, err := s.invitationLifetime(expiresAt)
	if err != nil {
		return nil, err
	}
	secret, err := newInvitationSecret()
	if err != nil {
		return nil, err
	}
	now := s.now()
	if _, err := tx.ExecContext(ctx, `UPDATE user_invitations SET token_hash=?, expires_at=?, sent_count=sent_count+1, last_sent_at=? WHERE id=? AND accepted_at IS NULL AND revoked_at IS NULL`,
		hashToken(secret), ts(expires), ts(now), id); err != nil {
		return nil, err
	}
	if err := s.record(ctx, tx, AuditEvent{ActorID: p.User.ID, ActorName: p.User.Username, Action: "invitation.resend", Scope: Global,
		ResourceKind: "invitation", ResourceID: id, Result: ResultOK, After: map[string]any{"expiresAt": ts(expires)},
		TraceID: src.TraceID, SourceIP: src.IP}); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	inv.State, inv.ExpiresAt, inv.SentCount, inv.LastSentAt = "pending", expires, inv.SentCount+1, now
	return &IssuedInvitation{Invitation: inv, Secret: secret, Path: invitationPath(secret), Delivery: DeliveryManual}, nil
}

// RevokeInvitation withdraws an invitation; its link stops working. It
// needs users:write. Withdrawing twice is not an error; an accepted
// invitation cannot be withdrawn (disable the account instead).
func (s *Service) RevokeInvitation(ctx context.Context, p *Principal, id string, src Source) error {
	if p == nil || p.Kind == "token" || !Authorize(p, ActionUsersRead, Global) {
		return ErrNotFound
	}
	if !Authorize(p, ActionUsersWrite, Global) {
		s.RecordDenied(ctx, p, ActionUsersWrite, Global, src)
		return ErrForbidden
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	inv, err := s.invitationByID(ctx, tx, id)
	if err != nil {
		return err
	}
	if inv.State == "accepted" {
		return fmt.Errorf("%w: the invitation was already accepted", ErrConflict)
	}
	res, err := tx.ExecContext(ctx, `UPDATE user_invitations SET revoked_at=?, revoked_by=? WHERE id=? AND revoked_at IS NULL AND accepted_at IS NULL`, ts(s.now()), p.User.ID, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 1 {
		if err := s.record(ctx, tx, AuditEvent{ActorID: p.User.ID, ActorName: p.User.Username, Action: "invitation.revoke", Scope: Global,
			ResourceKind: "invitation", ResourceID: id, Result: ResultOK, TraceID: src.TraceID, SourceIP: src.IP}); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// InvitationPreview is what the holder of a link may see before accepting.
type InvitationPreview struct {
	Label         string       `json:"label"`
	Grants        []TokenGrant `json:"grants"`
	CreatedByName string       `json:"createdByName"`
	ExpiresAt     time.Time    `json:"expiresAt"`
}

// usableInvitation finds the pending invitation of a token and checks that
// its inviter may still grant what it carries.
func (s *Service) usableInvitation(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, secret string) (Invitation, error) {
	if !strings.HasPrefix(secret, InvitationPrefix) || len(secret) > 200 {
		return Invitation{}, ErrInvitationInvalid
	}
	inv, err := scanInvitation(q.QueryRowContext(ctx, `SELECT `+invitationColumns+` FROM user_invitations i LEFT JOIN users u ON u.id=i.created_by WHERE i.token_hash=?`, hashToken(secret)), s.now())
	if errors.Is(err, sql.ErrNoRows) {
		return inv, ErrInvitationInvalid
	}
	if err != nil {
		return inv, err
	}
	if inv.State != "pending" {
		return inv, ErrInvitationInvalid
	}
	inviter, err := s.principal(ctx, inv.CreatedBy)
	if errors.Is(err, ErrNotFound) {
		return inv, ErrInvitationInvalid
	}
	if err != nil {
		return inv, err
	}
	inviter.Kind = "session"
	if !s.mayInvite(inviter, inv.Grants) {
		return inv, ErrInvitationInvalid
	}
	return inv, nil
}

// invitationAttempt limits guesses per source. The account counter is not
// used: there is no account yet, and one source must not be able to block
// invitations for everyone.
func (s *Service) invitationAttempt(src Source) (*Attempt, time.Duration) {
	return s.limiter.Begin("invitation", "invitation|"+src.IP, true)
}

// PreviewInvitation shows what a link offers. No sign-in; guesses are
// limited per source.
func (s *Service) PreviewInvitation(ctx context.Context, secret string, src Source) (*InvitationPreview, time.Duration, error) {
	attempt, retry := s.invitationAttempt(src)
	if attempt == nil {
		return nil, retry, ErrThrottled
	}
	defer attempt.Done()
	inv, err := s.usableInvitation(ctx, s.db, secret)
	if err != nil {
		if errors.Is(err, ErrInvitationInvalid) {
			attempt.Failure()
		}
		return nil, 0, err
	}
	return &InvitationPreview{Label: inv.Label, Grants: inv.Grants, CreatedByName: inv.CreatedByName, ExpiresAt: inv.ExpiresAt}, 0, nil
}

// AcceptInvitation creates the account the invitation prepared, with the
// username and password its holder chose, and assigns the invitation's
// roles, all in one transaction that also spends the invitation. No
// sign-in; guesses are limited per source. The new account signs in the
// usual way afterwards (and enrols a second factor if its roles need one).
func (s *Service) AcceptInvitation(ctx context.Context, secret, username, password, displayName string, src Source) (*UserDetail, time.Duration, error) {
	attempt, retry := s.invitationAttempt(src)
	if attempt == nil {
		return nil, retry, ErrThrottled
	}
	defer attempt.Done()
	// The token is checked before the rest, so a wrong one learns nothing
	// about usernames.
	if _, err := s.usableInvitation(ctx, s.db, secret); err != nil {
		if errors.Is(err, ErrInvitationInvalid) {
			attempt.Failure()
		}
		return nil, 0, err
	}
	if err := validateNewUser(username, password); err != nil {
		return nil, 0, err
	}
	if len(displayName) > 100 {
		return nil, 0, fmt.Errorf("%w: displayName is at most 100 characters", ErrValidation)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, 0, err
	}
	defer tx.Rollback()
	// Read again inside the transaction: the single writer connection makes
	// this the only acceptance in progress.
	inv, err := s.usableInvitationTx(ctx, tx, secret)
	if err != nil {
		return nil, 0, err
	}
	u, err := s.insertUser(ctx, tx, username, password, displayName)
	if err != nil {
		return nil, 0, err
	}
	out := &UserDetail{User: *u, Assignments: []Assignment{}}
	for _, g := range inv.Grants {
		as, err := s.insertAssignment(ctx, tx, u.ID, g.Role, g.Scope, inv.CreatedBy)
		if err != nil {
			return nil, 0, err
		}
		out.Assignments = append(out.Assignments, *as)
	}
	res, err := tx.ExecContext(ctx, `UPDATE user_invitations SET accepted_at=?, accepted_user_id=? WHERE id=? AND accepted_at IS NULL AND revoked_at IS NULL`, ts(s.now()), u.ID, inv.ID)
	if err != nil {
		return nil, 0, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return nil, 0, ErrInvitationInvalid
	}
	if err := s.record(ctx, tx, AuditEvent{ActorID: u.ID, ActorName: u.Username, Action: "invitation.accept", Scope: Global,
		ResourceKind: "invitation", ResourceID: inv.ID, Result: ResultOK,
		After:   map[string]any{"username": u.Username, "grants": inv.Grants, "invitedBy": inv.CreatedBy},
		TraceID: src.TraceID, SourceIP: src.IP}); err != nil {
		return nil, 0, err
	}
	if err := tx.Commit(); err != nil {
		return nil, 0, err
	}
	return out, 0, nil
}

// usableInvitationTx is usableInvitation for a read inside a transaction:
// the inviter was checked just before, so only the invitation is re-read.
func (s *Service) usableInvitationTx(ctx context.Context, tx *sql.Tx, secret string) (Invitation, error) {
	inv, err := scanInvitation(tx.QueryRowContext(ctx, `SELECT `+invitationColumns+` FROM user_invitations i LEFT JOIN users u ON u.id=i.created_by WHERE i.token_hash=?`, hashToken(secret)), s.now())
	if errors.Is(err, sql.ErrNoRows) || (err == nil && inv.State != "pending") {
		return inv, ErrInvitationInvalid
	}
	return inv, err
}
