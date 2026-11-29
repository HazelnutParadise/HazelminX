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

// API tokens (IAM-004). A token is created by a signed-in account for one
// purpose, with an expiry and its own list of role grants. It acts as that
// account with those grants only, and never with more than the account
// holds at the moment of use: a grant the account has lost since stops
// working without the token being touched.

// TokenPrefix starts every token, so scanners and people recognise one.
const TokenPrefix = "hzx_"

// Token lifetime bounds.
const (
	MinTokenLifetime = time.Minute
	MaxTokenLifetime = 366 * 24 * time.Hour
)

// MaxTokensPerUser bounds how many unrevoked, unexpired tokens one account
// may hold.
const MaxTokensPerUser = 50

// TokenGrant is one role on one scope.
type TokenGrant struct {
	Role  Role  `json:"role"`
	Scope Scope `json:"scope"`
}

// Token is the record of an API token. The token itself is not in it.
type Token struct {
	ID       string       `json:"id"`
	UserID   string       `json:"userId"`
	Username string       `json:"username"`
	Name     string       `json:"name"`
	Hint     string       `json:"hint"`
	Grants   []TokenGrant `json:"grants"`
	// State is "active", "expired" or "revoked".
	State        string     `json:"state"`
	CreatedAt    time.Time  `json:"createdAt"`
	ExpiresAt    time.Time  `json:"expiresAt"`
	LastUsedAt   *time.Time `json:"lastUsedAt,omitempty"`
	RevokedAt    *time.Time `json:"revokedAt,omitempty"`
	RevokedBy    string     `json:"revokedBy,omitempty"`
	RevokeReason string     `json:"revokeReason,omitempty"`
}

// CreateTokenInput asks for a token.
type CreateTokenInput struct {
	Name      string       `json:"name"`
	ExpiresAt time.Time    `json:"expiresAt"`
	Grants    []TokenGrant `json:"grants"`
}

// CreatedToken is the answer to CreateToken: the only time Secret is shown.
type CreatedToken struct {
	Token  Token  `json:"token"`
	Secret string `json:"secret"`
}

// holds reports whether p may hand out role on scope: every action the role
// grants must already be p's there. Owner can only be passed on by an owner.
func holds(p *Principal, g TokenGrant) bool {
	if g.Role == RoleOwner {
		for _, as := range p.Assignments {
			if as.Role == RoleOwner && as.Scope.Covers(g.Scope) {
				return p.User.Status == StatusActive
			}
		}
		return false
	}
	acts := Grants(g.Role)
	if len(acts) == 0 {
		return false
	}
	for _, a := range acts {
		if !Authorize(p, a, g.Scope) {
			return false
		}
	}
	return true
}

// CreateToken issues a token for the signed-in account. It needs a browser
// session that authenticated recently (ErrReauthRequired otherwise); a token
// cannot create tokens. Every grant must be one the account holds.
func (s *Service) CreateToken(ctx context.Context, p *Principal, in CreateTokenInput, src Source) (*CreatedToken, error) {
	if p == nil || p.Kind != "session" {
		return nil, ErrForbidden
	}
	if err := s.requireRecentAuth(ctx, p); err != nil {
		return nil, err
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || len(name) > 100 {
		return nil, fmt.Errorf("%w: name says what the token is for, 1-100 characters", ErrValidation)
	}
	now := s.now()
	if life := in.ExpiresAt.Sub(now); life < MinTokenLifetime || life > MaxTokenLifetime {
		return nil, fmt.Errorf("%w: expiresAt must be between one minute and 366 days from now", ErrValidation)
	}
	if len(in.Grants) == 0 || len(in.Grants) > 50 {
		return nil, fmt.Errorf("%w: a token needs 1-50 grants (a role on a scope)", ErrValidation)
	}
	seen := map[TokenGrant]bool{}
	for _, g := range in.Grants {
		if !ValidRole(g.Role) {
			return nil, fmt.Errorf("%w: unknown role %q", ErrValidation, g.Role)
		}
		if err := validScope(g.Scope); err != nil {
			return nil, err
		}
		if seen[g] {
			return nil, fmt.Errorf("%w: grant %s on %s:%s is listed twice", ErrValidation, g.Role, g.Scope.Kind, g.Scope.ID)
		}
		seen[g] = true
		if !holds(p, g) {
			s.record(ctx, s.db, AuditEvent{ActorID: p.User.ID, ActorName: p.User.Username, Action: "token.create", Scope: Global,
				ResourceKind: "token", Result: ResultDenied, Message: fmt.Sprintf("grant %s on %s:%s is not held by the account", g.Role, g.Scope.Kind, g.Scope.ID),
				TraceID: src.TraceID, SourceIP: src.IP})
			return nil, ErrForbidden
		}
	}
	raw, err := randomToken(32)
	if err != nil {
		return nil, err
	}
	secret := TokenPrefix + raw
	grants, err := json.Marshal(in.Grants)
	if err != nil {
		return nil, err
	}
	t := Token{ID: uuid.NewString(), UserID: p.User.ID, Username: p.User.Username, Name: name, Hint: secret[len(secret)-4:],
		Grants: in.Grants, State: "active", CreatedAt: now, ExpiresAt: in.ExpiresAt.UTC()}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var live int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM api_tokens WHERE user_id=? AND revoked_at IS NULL AND expires_at > ?`, p.User.ID, ts(now)).Scan(&live); err != nil {
		return nil, err
	}
	if live >= MaxTokensPerUser {
		return nil, fmt.Errorf("%w: this account already has %d usable tokens; revoke one first", ErrValidation, live)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO api_tokens(id,user_id,name,token_hash,hint,grants,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)`,
		t.ID, t.UserID, t.Name, hashToken(secret), t.Hint, string(grants), ts(now), ts(t.ExpiresAt)); err != nil {
		return nil, err
	}
	if err := s.record(ctx, tx, AuditEvent{ActorID: p.User.ID, ActorName: p.User.Username, Action: "token.create", Scope: Global,
		ResourceKind: "token", ResourceID: t.ID, Result: ResultOK,
		After:   map[string]any{"name": t.Name, "expiresAt": ts(t.ExpiresAt), "grants": in.Grants},
		TraceID: src.TraceID, SourceIP: src.IP}); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &CreatedToken{Token: t, Secret: secret}, nil
}

const tokenColumns = `t.id,t.user_id,u.username,t.name,t.hint,t.grants,t.created_at,t.expires_at,t.last_used_at,t.revoked_at,t.revoked_by,t.revoke_reason`

func scanToken(row interface{ Scan(...any) error }, now time.Time) (Token, error) {
	var t Token
	var grants, created, expires string
	var used, revoked sql.NullString
	if err := row.Scan(&t.ID, &t.UserID, &t.Username, &t.Name, &t.Hint, &grants, &created, &expires, &used, &revoked, &t.RevokedBy, &t.RevokeReason); err != nil {
		return t, err
	}
	if err := json.Unmarshal([]byte(grants), &t.Grants); err != nil {
		return t, fmt.Errorf("iam: token %s has unreadable grants: %w", t.ID, err)
	}
	t.CreatedAt, t.ExpiresAt = pt(created), pt(expires)
	t.LastUsedAt, t.RevokedAt = ptNull(used), ptNull(revoked)
	switch {
	case t.RevokedAt != nil:
		t.State = "revoked"
	case !now.Before(t.ExpiresAt):
		t.State = "expired"
	default:
		t.State = "active"
	}
	return t, nil
}

// ListTokens returns the caller's tokens, newest first. With all, it
// returns every account's and needs users:read globally. A token principal
// may not list tokens.
func (s *Service) ListTokens(ctx context.Context, p *Principal, all bool) ([]Token, error) {
	if p == nil || p.Kind != "session" {
		return nil, ErrForbidden
	}
	q, args := `SELECT `+tokenColumns+` FROM api_tokens t JOIN users u ON u.id=t.user_id`, []any{}
	if all {
		if !Authorize(p, ActionUsersRead, Global) {
			return nil, ErrForbidden
		}
	} else {
		q += ` WHERE t.user_id=?`
		args = append(args, p.User.ID)
	}
	rows, err := s.db.QueryContext(ctx, q+` ORDER BY t.created_at DESC, t.id LIMIT 1000`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Token{}
	now := s.now()
	for rows.Next() {
		t, err := scanToken(rows, now)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// RevokeToken ends a token at once. The owner of the token may always do
// it; anyone else needs users:write globally, and otherwise learns nothing
// about whether the token exists (ErrNotFound). Revoking twice is not an
// error.
func (s *Service) RevokeToken(ctx context.Context, p *Principal, id string, src Source) error {
	if p == nil || p.Kind != "session" {
		return ErrForbidden
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var owner string
	err = tx.QueryRowContext(ctx, `SELECT user_id FROM api_tokens WHERE id=?`, id).Scan(&owner)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && owner != p.User.ID && !Authorize(p, ActionUsersWrite, Global)) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, `UPDATE api_tokens SET revoked_at=?, revoked_by=?, revoke_reason='revoked' WHERE id=? AND revoked_at IS NULL`,
		ts(s.now()), p.User.ID, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 1 {
		if err := s.record(ctx, tx, AuditEvent{ActorID: p.User.ID, ActorName: p.User.Username, Action: "token.revoke", Scope: Global,
			ResourceKind: "token", ResourceID: id, Result: ResultOK, After: map[string]any{"owner": owner},
			TraceID: src.TraceID, SourceIP: src.IP}); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// ErrTokenInvalid is every reason a presented token is refused: unknown,
// revoked, expired, or its account disabled. Callers do not learn which.
var ErrTokenInvalid = errors.New("iam: token rejected")

// tokenUseResolution is how often last_used_at is rewritten.
const tokenUseResolution = time.Minute

// Authenticate implements TokenAuthenticator: it turns a presented token
// into a principal acting as the token's account with the token's grants
// that the account still holds.
func (s *Service) AuthenticateToken(ctx context.Context, secret string) (*Principal, error) {
	if !strings.HasPrefix(secret, TokenPrefix) || len(secret) > 200 {
		return nil, ErrTokenInvalid
	}
	now := s.now()
	t, err := scanToken(s.db.QueryRowContext(ctx, `SELECT `+tokenColumns+` FROM api_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=?`, hashToken(secret)), now)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrTokenInvalid
	}
	if err != nil {
		return nil, err
	}
	if t.State != "active" {
		return nil, ErrTokenInvalid
	}
	owner, err := s.principal(ctx, t.UserID)
	if errors.Is(err, ErrNotFound) {
		return nil, ErrTokenInvalid
	}
	if err != nil {
		return nil, err
	}
	if owner.User.Status != StatusActive {
		return nil, ErrTokenInvalid
	}
	p := &Principal{Kind: "token", User: owner.User, TokenID: t.ID}
	for _, g := range t.Grants {
		if holds(owner, g) {
			p.Assignments = append(p.Assignments, Assignment{ID: "token:" + t.ID, UserID: t.UserID, Role: g.Role, Scope: g.Scope, CreatedAt: t.CreatedAt, CreatedBy: t.UserID})
		}
	}
	if t.LastUsedAt == nil || now.Sub(*t.LastUsedAt) >= tokenUseResolution {
		if _, err := s.db.ExecContext(ctx, `UPDATE api_tokens SET last_used_at=? WHERE id=?`, ts(now), t.ID); err != nil {
			return nil, err
		}
	}
	return p, nil
}

// Tokens adapts the service to TokenAuthenticator.
func (s *Service) Tokens() TokenAuthenticator { return tokenAuth{s} }

type tokenAuth struct{ s *Service }

func (a tokenAuth) Authenticate(ctx context.Context, token string) (*Principal, error) {
	return a.s.AuthenticateToken(ctx, token)
}
