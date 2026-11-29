package api

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
)

func bearer(secret string) map[string]string {
	return map[string]string{"Authorization": "Bearer " + secret}
}

func (hs *harness) tokenBody(name string, life time.Duration, grants ...iam.TokenGrant) map[string]any {
	return map[string]any{"name": name, "expiresAt": hs.clock.Add(life).Format(time.RFC3339), "grants": grants}
}

func mustToken(t *testing.T, c *client, body map[string]any) (id, secret string) {
	t.Helper()
	r := c.do(http.MethodPost, "/management/v1/tokens", body, nil)
	if r.Code != http.StatusCreated {
		t.Fatalf("create token: %d %s", r.Code, r.Raw)
	}
	return r.Body["token"].(map[string]any)["id"].(string), r.Body["secret"].(string)
}

var globalAuditor = iam.TokenGrant{Role: iam.RoleAuditor, Scope: iam.Global}

// IAM-004: a token has a purpose, an expiry and a scope; it is shown once;
// it works until it is revoked or expires, and then refuses new operations.
func TestAPITokenLifecycle(t *testing.T) {
	ch := newContractHarness(t)
	hs, owner := ch.harness, ch.owner
	anon := hs.client("10.0.0.50")

	r := owner.do(http.MethodPost, "/management/v1/tokens", hs.tokenBody("nightly report", 24*time.Hour, globalAuditor), nil)
	if r.Code != http.StatusCreated || r.Hdr.Get("Cache-Control") != "no-store" {
		t.Fatalf("create: %d %s cache=%q", r.Code, r.Raw, r.Hdr.Get("Cache-Control"))
	}
	secret := r.Body["secret"].(string)
	tok := r.Body["token"].(map[string]any)
	id := tok["id"].(string)
	if !strings.HasPrefix(secret, iam.TokenPrefix) || len(secret) < 40 || tok["name"] != "nightly report" || tok["state"] != "active" || tok["hint"] != secret[len(secret)-4:] {
		t.Fatalf("created token: %s", r.Raw)
	}

	// Shown once: neither the list nor the audit ledger holds it, and the
	// database holds only a hash.
	list := owner.do(http.MethodGet, "/management/v1/tokens", nil, nil)
	if list.Code != http.StatusOK || len(list.Body["tokens"].([]any)) != 1 || strings.Contains(list.Raw, secret) || strings.Contains(list.Raw, "secret") {
		t.Fatalf("list: %s", list.Raw)
	}
	if audit := owner.do(http.MethodGet, "/management/v1/audit-events?limit=200", nil, nil); strings.Contains(audit.Raw, secret) || !strings.Contains(audit.Raw, "token.create") {
		t.Fatalf("audit must record the creation without the token: %s", audit.Raw)
	}
	var stored int
	ch.st.DB.QueryRow(`SELECT count(*) FROM api_tokens WHERE token_hash=? OR hint=? OR name=? OR grants LIKE '%'||?||'%'`, secret, secret, secret, secret).Scan(&stored)
	if stored != 0 {
		t.Fatal("the token itself is stored")
	}

	// It acts with its grants only: an auditor token reads, and cannot write
	// although its account is the owner.
	who := anon.do(http.MethodGet, "/management/v1/audit-events", nil, bearer(secret))
	if who.Code != http.StatusOK {
		t.Fatalf("token read: %d %s", who.Code, who.Raw)
	}
	if r := anon.do(http.MethodPost, "/management/v1/users", map[string]string{"username": "viatoken", "password": "viatoken-password-1"}, bearer(secret)); r.Code != http.StatusForbidden {
		t.Fatalf("an auditor token created a user: %d %s", r.Code, r.Raw)
	}
	// A token cannot reach the routes that belong to a person at a browser.
	for _, probe := range [][2]string{{"GET", "/management/v1/tokens"}, {"POST", "/management/v1/tokens"}, {"DELETE", "/management/v1/tokens/" + id},
		{"GET", "/management/v1/auth/session"}, {"POST", "/management/v1/auth/logout"}, {"GET", "/management/v1/me/second-factors"},
		{"POST", "/management/v1/me/password"}, {"GET", "/management/v1/me/sessions"}, {"DELETE", "/management/v1/me/second-factors/totp"}} {
		if r := anon.do(probe[0], probe[1], map[string]any{}, bearer(secret)); r.Code != http.StatusForbidden {
			t.Fatalf("token on %s %s: %d %s", probe[0], probe[1], r.Code, r.Raw)
		}
	}
	// Wrong and malformed tokens are 401 and say nothing more.
	for _, bad := range []string{secret + "x", "hzx_", "", strings.Repeat("a", 500), strings.ToUpper(secret)} {
		if r := anon.do(http.MethodGet, "/management/v1/audit-events", nil, bearer(bad)); r.Code != http.StatusUnauthorized {
			t.Fatalf("bad token %q: %d", bad, r.Code)
		}
	}

	// Revoked: refused at once, and listed as revoked.
	if r := owner.do(http.MethodDelete, "/management/v1/tokens/"+id, nil, nil); r.Code != http.StatusNoContent {
		t.Fatalf("revoke: %d %s", r.Code, r.Raw)
	}
	if r := anon.do(http.MethodGet, "/management/v1/audit-events", nil, bearer(secret)); r.Code != http.StatusUnauthorized {
		t.Fatalf("revoked token still works: %d", r.Code)
	}
	if r := owner.do(http.MethodDelete, "/management/v1/tokens/"+id, nil, nil); r.Code != http.StatusNoContent {
		t.Fatalf("revoking twice: %d", r.Code)
	}
	list = owner.do(http.MethodGet, "/management/v1/tokens", nil, nil)
	if got := list.Body["tokens"].([]any)[0].(map[string]any); got["state"] != "revoked" || got["revokedAt"] == nil {
		t.Fatalf("revoked token in the list: %s", list.Raw)
	}

	// Expired: works one second before, refused at the expiry.
	_, short := mustToken(t, owner, hs.tokenBody("short", 10*time.Minute, globalAuditor))
	hs.clock = hs.clock.Add(10*time.Minute - time.Second)
	if r := anon.do(http.MethodGet, "/management/v1/audit-events", nil, bearer(short)); r.Code != http.StatusOK {
		t.Fatalf("token before its expiry: %d", r.Code)
	}
	hs.clock = hs.clock.Add(time.Second)
	if r := anon.do(http.MethodGet, "/management/v1/audit-events", nil, bearer(short)); r.Code != http.StatusUnauthorized {
		t.Fatalf("token at its expiry: %d", r.Code)
	}
}

func TestAPITokenCreationRules(t *testing.T) {
	hs := newHarness(t)
	owner := hs.bootstrap()
	node := iam.Scope{Kind: iam.ScopeNode, ID: "n1"}
	op := hs.createUser(owner, "opal", iam.RoleHostOperator, node, "10.0.0.20")

	bad := []map[string]any{
		hs.tokenBody("", time.Hour, globalAuditor),
		hs.tokenBody(strings.Repeat("n", 101), time.Hour, globalAuditor),
		hs.tokenBody("no grants", time.Hour),
		hs.tokenBody("expired already", -time.Hour, globalAuditor),
		hs.tokenBody("too short", 10*time.Second, globalAuditor),
		hs.tokenBody("too long", 400*24*time.Hour, globalAuditor),
		hs.tokenBody("unknown role", time.Hour, iam.TokenGrant{Role: "root", Scope: iam.Global}),
		hs.tokenBody("bad scope", time.Hour, iam.TokenGrant{Role: iam.RoleAuditor, Scope: iam.Scope{Kind: "node", ID: "*"}}),
		hs.tokenBody("twice", time.Hour, globalAuditor, globalAuditor),
		{"name": "no expiry", "grants": []iam.TokenGrant{globalAuditor}},
	}
	for _, b := range bad {
		if r := owner.do(http.MethodPost, "/management/v1/tokens", b, nil); r.Code != http.StatusBadRequest {
			t.Fatalf("%v: %d %s", b["name"], r.Code, r.Raw)
		}
	}

	// An account hands out only what it holds: a host operator of n1 cannot
	// make a token for another node, for a wider scope, or for another role.
	for _, g := range []iam.TokenGrant{
		{Role: iam.RoleHostOperator, Scope: iam.Scope{Kind: iam.ScopeNode, ID: "n2"}},
		{Role: iam.RoleHostOperator, Scope: iam.Global},
		{Role: iam.RoleOwner, Scope: iam.Global},
		{Role: iam.RolePlatformAdmin, Scope: node},
		globalAuditor,
	} {
		if r := op.do(http.MethodPost, "/management/v1/tokens", hs.tokenBody("escalate", time.Hour, g), nil); r.Code != http.StatusForbidden {
			t.Fatalf("grant %+v by a host operator of n1: %d %s", g, r.Code, r.Raw)
		}
	}
	_, opSecret := mustToken(t, op, hs.tokenBody("n1 automation", time.Hour, iam.TokenGrant{Role: iam.RoleHostOperator, Scope: node}))

	// Listing: own tokens only; everyone's needs users:read.
	if r := op.do(http.MethodGet, "/management/v1/tokens", nil, nil); len(r.Body["tokens"].([]any)) != 1 {
		t.Fatalf("own list: %s", r.Raw)
	}
	if r := op.do(http.MethodGet, "/management/v1/tokens?all=true", nil, nil); r.Code != http.StatusForbidden {
		t.Fatalf("a host operator listed every token: %d", r.Code)
	}
	if r := owner.do(http.MethodGet, "/management/v1/tokens?all=true", nil, nil); r.Code != http.StatusOK || len(r.Body["tokens"].([]any)) != 1 || strings.Contains(r.Raw, opSecret) {
		t.Fatalf("owner lists all: %s", r.Raw)
	}

	// Creating a token needs a recent sign-in.
	hs.clock = hs.clock.Add(11 * time.Minute)
	if r := owner.do(http.MethodPost, "/management/v1/tokens", hs.tokenBody("late", time.Hour, globalAuditor), nil); r.Code != http.StatusForbidden || r.Body["code"] != CodeReauthRequired {
		t.Fatalf("token without recent authentication: %d %s", r.Code, r.Raw)
	}
}

// Someone else's token: the owner of the token and an account with
// users:write may revoke it; anyone else is told it does not exist.
func TestAPITokenRevokeIsScopedToOwnerOrAdmin(t *testing.T) {
	hs := newHarness(t)
	owner := hs.bootstrap()
	node := iam.Scope{Kind: iam.ScopeNode, ID: "n1"}
	a := hs.createUser(owner, "amber", iam.RoleHostOperator, node, "10.0.0.21")
	b := hs.createUser(owner, "basil", iam.RoleHostOperator, node, "10.0.0.22")
	grant := iam.TokenGrant{Role: iam.RoleHostOperator, Scope: node}
	aID, aSecret := mustToken(t, a, hs.tokenBody("a", time.Hour, grant))

	if r := b.do(http.MethodDelete, "/management/v1/tokens/"+aID, nil, nil); r.Code != http.StatusNotFound {
		t.Fatalf("another account revoked the token: %d", r.Code)
	}
	if r := b.do(http.MethodDelete, "/management/v1/tokens/no-such-token", nil, nil); r.Code != http.StatusNotFound {
		t.Fatalf("missing token: %d", r.Code)
	}
	anon := hs.client("10.0.0.50")
	if r := anon.do(http.MethodGet, "/management/v1/auth/session", nil, bearer(aSecret)); r.Code != http.StatusForbidden {
		t.Fatalf("session route by token: %d", r.Code)
	}
	if r := owner.do(http.MethodDelete, "/management/v1/tokens/"+aID, nil, nil); r.Code != http.StatusNoContent {
		t.Fatalf("admin revoke: %d", r.Code)
	}
	if got, _ := hs.svc.AuthenticateToken(context.Background(), aSecret); got != nil {
		t.Fatal("token revoked by an admin still authenticates")
	}
}

// A token never has more than its account has now: when the account loses
// the role, the token loses it too, without being touched.
func TestAPITokenFollowsItsAccountsCurrentRoles(t *testing.T) {
	hs := newHarness(t)
	owner := hs.bootstrap()
	adm := hs.createUser(owner, "adele", iam.RolePlatformAdmin, iam.Global, "10.0.0.23")
	_, secret := mustToken(t, adm, hs.tokenBody("admin automation", time.Hour, iam.TokenGrant{Role: iam.RolePlatformAdmin, Scope: iam.Global}))
	anon := hs.client("10.0.0.50")
	if r := anon.do(http.MethodGet, "/management/v1/users", nil, bearer(secret)); r.Code != http.StatusOK {
		t.Fatalf("admin token lists users: %d %s", r.Code, r.Raw)
	}
	var admID, assignment string
	for _, u := range owner.do(http.MethodGet, "/management/v1/users", nil, nil).Body["items"].([]any) {
		m := u.(map[string]any)
		if m["username"] == "adele" {
			admID = m["id"].(string)
			assignment = m["assignments"].([]any)[0].(map[string]any)["id"].(string)
		}
	}
	if r := owner.do(http.MethodDelete, "/management/v1/users/"+admID+"/roles/"+assignment, nil, nil); r.Code != http.StatusNoContent {
		t.Fatalf("revoke role: %d %s", r.Code, r.Raw)
	}
	if r := anon.do(http.MethodGet, "/management/v1/users", nil, bearer(secret)); r.Code != http.StatusForbidden {
		t.Fatalf("token kept a role its account lost: %d %s", r.Code, r.Raw)
	}
}

// IAM-009: disabling an account revokes its sessions and tokens in the same
// step and asks its jobs to stop; a step that cannot be interrupted is not
// cut off.
func TestDisablingAnAccountRevokesSessionsTokensAndStopsJobs(t *testing.T) {
	ch := newContractHarness(t)
	owner := ch.owner
	adm := ch.createUser(owner, "adele", iam.RolePlatformAdmin, iam.Global, "10.0.0.23")
	second := ch.client("10.0.0.24")
	if r := second.login("adele", "adele-password-123"); r.Code != http.StatusOK {
		t.Fatalf("second session: %d %s", r.Code, r.Raw)
	}
	_, secret := mustToken(t, adm, ch.tokenBody("automation", time.Hour, iam.TokenGrant{Role: iam.RolePlatformAdmin, Scope: iam.Global}))
	anon := ch.client("10.0.0.50")

	// One job of the account is inside a step that cannot be interrupted;
	// another one waits behind it on the same resource.
	res := []map[string]string{{"kind": "database", "id": "d1"}}
	running := adm.do(http.MethodPost, "/management/v1/jobs", map[string]any{"requestId": "r-running", "kind": "demo.diskwrite", "resources": res}, nil)
	if running.Code != http.StatusAccepted {
		t.Fatalf("submit: %d %s", running.Code, running.Raw)
	}
	runID := running.Body["jobId"].(string)
	ch.waitJob(runID, jobs.StateRunning)
	queued := adm.do(http.MethodPost, "/management/v1/jobs", map[string]any{"requestId": "r-queued", "kind": "demo.install", "resources": res}, nil)
	queuedID := queued.Body["jobId"].(string)
	ch.waitJob(queuedID, jobs.StateQueued)
	// A job of someone else is left alone.
	other := owner.do(http.MethodPost, "/management/v1/jobs", map[string]any{"requestId": "r-other", "kind": "demo.install",
		"resources": []map[string]string{{"kind": "database", "id": "d2"}}}, nil)
	otherID := other.Body["jobId"].(string)

	var admID string
	for _, u := range owner.do(http.MethodGet, "/management/v1/users", nil, nil).Body["items"].([]any) {
		if m := u.(map[string]any); m["username"] == "adele" {
			admID = m["id"].(string)
		}
	}
	// An account cannot disable itself; an account without users:write
	// cannot disable anyone.
	var ownerID string
	for _, u := range owner.do(http.MethodGet, "/management/v1/users", nil, nil).Body["items"].([]any) {
		if m := u.(map[string]any); m["username"] == "owner" {
			ownerID = m["id"].(string)
		}
	}
	if r := owner.do(http.MethodPost, "/management/v1/users/"+ownerID+"/disable", nil, nil); r.Code != http.StatusBadRequest {
		t.Fatalf("self-disable: %d %s", r.Code, r.Raw)
	}
	if r := adm.do(http.MethodPost, "/management/v1/users/"+ownerID+"/disable", nil, nil); r.Code != http.StatusForbidden {
		t.Fatalf("platform admin disabled the owner: %d %s", r.Code, r.Raw)
	}
	if r := owner.do(http.MethodPost, "/management/v1/users/"+admID+"/disable", nil, map[string]string{"If-Match": `"v999"`}); r.Code != http.StatusPreconditionFailed && r.Code != http.StatusConflict {
		t.Fatalf("stale version: %d %s", r.Code, r.Raw)
	}

	r := owner.do(http.MethodPost, "/management/v1/users/"+admID+"/disable", nil, nil)
	if r.Code != http.StatusOK || r.Body["sessionsRevoked"].(float64) != 2 || r.Body["tokensRevoked"].(float64) != 1 || r.Hdr.Get("ETag") == "" {
		t.Fatalf("disable: %d %s", r.Code, r.Raw)
	}
	if got := r.Body["jobsCancelRequested"].([]any); len(got) != 2 {
		t.Fatalf("jobs asked to stop: %v", got)
	}
	if r.Body["user"].(map[string]any)["status"] != iam.StatusDisabled {
		t.Fatalf("status: %s", r.Raw)
	}
	// Both sessions and the token stop working at once.
	for name, c := range map[string]*client{"first session": adm, "second session": second} {
		if r := c.do(http.MethodGet, "/management/v1/auth/session", nil, nil); r.Code != http.StatusUnauthorized {
			t.Fatalf("%s of a disabled account: %d", name, r.Code)
		}
	}
	if r := anon.do(http.MethodGet, "/management/v1/users", nil, bearer(secret)); r.Code != http.StatusUnauthorized {
		t.Fatalf("token of a disabled account: %d", r.Code)
	}
	if r := ch.client("10.0.0.25").login("adele", "adele-password-123"); r.Code == http.StatusOK && r.Body["step"] == "signed-in" {
		t.Fatalf("a disabled account signed in: %s", r.Raw)
	}
	// The queued job never ran; the running one is still in its step and
	// only stops once the step lets go.
	if j := ch.waitJob(queuedID, jobs.StateCancelled); j.State != jobs.StateCancelled {
		t.Fatalf("queued job: %s", j.State)
	}
	if j, _ := ch.engine.Get(context.Background(), runID); j.State != jobs.StateRunning && j.State != jobs.StateCancelRequested {
		t.Fatalf("the uninterruptible step was cut off: job is %s (%s)", j.State, j.StateReason)
	}
	if j, _ := ch.engine.Get(context.Background(), otherID); j.CancelRequested || j.State == jobs.StateCancelled {
		t.Fatalf("another account's job was cancelled: %+v", j)
	}
	close(ch.dw.release)
	if j := ch.waitTerminal(runID); j.State != jobs.StateRolledBack && j.State != jobs.StateCancelled {
		t.Fatalf("job after its step ended: %s (%s)", j.State, j.StateReason)
	}

	// Disabling again changes nothing; enabling does not bring the old
	// sessions or the token back.
	if r := owner.do(http.MethodPost, "/management/v1/users/"+admID+"/disable", nil, nil); r.Code != http.StatusOK || r.Body["sessionsRevoked"].(float64) != 0 {
		t.Fatalf("disable twice: %d %s", r.Code, r.Raw)
	}
	if r := owner.do(http.MethodPost, "/management/v1/users/"+admID+"/enable", nil, nil); r.Code != http.StatusOK {
		t.Fatalf("enable: %d %s", r.Code, r.Raw)
	}
	if r := adm.do(http.MethodGet, "/management/v1/auth/session", nil, nil); r.Code != http.StatusUnauthorized {
		t.Fatalf("old session after enabling: %d", r.Code)
	}
	if r := anon.do(http.MethodGet, "/management/v1/users", nil, bearer(secret)); r.Code != http.StatusUnauthorized {
		t.Fatalf("old token after enabling: %d", r.Code)
	}
	if r := ch.client("10.0.0.26").login("adele", "adele-password-123"); r.Code != http.StatusOK {
		t.Fatalf("sign-in after enabling: %d %s", r.Code, r.Raw)
	}
	audit := owner.do(http.MethodGet, "/management/v1/audit-events?limit=200", nil, nil).Raw
	for _, want := range []string{"user.disable", "user.enable", "job.cancel"} {
		if !strings.Contains(audit, want) {
			t.Fatalf("audit lacks %s", want)
		}
	}
}

func TestLastActiveOwnerCannotBeDisabled(t *testing.T) {
	hs := newHarness(t)
	owner := hs.bootstrap()
	co := hs.createUser(owner, "second-owner", iam.RoleOwner, iam.Global, "10.0.0.30")
	ids := map[string]string{}
	for _, u := range owner.do(http.MethodGet, "/management/v1/users", nil, nil).Body["items"].([]any) {
		m := u.(map[string]any)
		ids[m["username"].(string)] = m["id"].(string)
	}
	if r := co.do(http.MethodPost, "/management/v1/users/"+ids["owner"]+"/disable", nil, nil); r.Code != http.StatusOK {
		t.Fatalf("one of two owners disabled by the other: %d %s", r.Code, r.Raw)
	}
	// The remaining owner is the last one: nobody can disable it, itself included.
	if r := co.do(http.MethodPost, "/management/v1/users/"+ids["second-owner"]+"/disable", nil, nil); r.Code != http.StatusBadRequest {
		t.Fatalf("self-disable of the last owner: %d %s", r.Code, r.Raw)
	}
	if err := hs.disableDirect(ids["owner"], ids["second-owner"]); err == nil {
		t.Fatal("the last active owner was disabled")
	}
}

// disableDirect has a (disabled) owner principal try to disable another
// account through the service, to reach the last-owner rule past the
// "cannot disable yourself" rule.
func (hs *harness) disableDirect(actorID, targetID string) error {
	p, err := hs.svc.PrincipalByID(context.Background(), actorID)
	if err != nil {
		return err
	}
	// As the account was before it was disabled: an active owner.
	p.User.Status = iam.StatusActive
	p.Assignments = []iam.Assignment{{Role: iam.RoleOwner, Scope: iam.Global}}
	_, err = hs.svc.SetUserStatus(context.Background(), p, targetID, iam.StatusDisabled, 0, iam.Source{})
	return err
}

// A signed-in account changes its own password with the current one; every
// other session of the account ends.
func TestChangeOwnPassword(t *testing.T) {
	hs := newHarness(t)
	owner := hs.bootstrap()
	op := hs.createUser(owner, "opal", iam.RoleHostOperator, iam.Scope{Kind: iam.ScopeNode, ID: "n1"}, "10.0.0.20")
	elsewhere := hs.client("10.0.0.40")
	if r := elsewhere.login("opal", "opal-password-123"); r.Code != http.StatusOK {
		t.Fatalf("second session: %d %s", r.Code, r.Raw)
	}
	_, secret := mustToken(t, op, hs.tokenBody("keeps working", time.Hour, iam.TokenGrant{Role: iam.RoleHostOperator, Scope: iam.Scope{Kind: iam.ScopeNode, ID: "n1"}}))
	const next = "a-brand-new-password-9"

	if r := op.do(http.MethodPost, "/management/v1/me/password", map[string]any{"current": "wrong-password-000", "new": next}, nil); r.Code != http.StatusUnauthorized || r.Body["code"] != CodeInvalidCredentials {
		t.Fatalf("wrong current password: %d %s", r.Code, r.Raw)
	}
	if r := op.do(http.MethodPost, "/management/v1/me/password", map[string]any{"current": "opal-password-123", "new": "short"}, nil); r.Code != http.StatusBadRequest {
		t.Fatalf("weak new password: %d %s", r.Code, r.Raw)
	}
	if r := op.do(http.MethodPost, "/management/v1/me/password", map[string]any{"current": "opal-password-123", "new": "opal-password-123"}, nil); r.Code != http.StatusBadRequest {
		t.Fatalf("same password: %d %s", r.Code, r.Raw)
	}
	if r := elsewhere.do(http.MethodGet, "/management/v1/auth/session", nil, nil); r.Code != http.StatusOK {
		t.Fatalf("refused attempts must not sign anyone out: %d", r.Code)
	}
	r := op.do(http.MethodPost, "/management/v1/me/password", map[string]any{"current": "opal-password-123", "new": next, "keepTokens": true}, nil)
	if r.Code != http.StatusOK || r.Body["sessionsRevoked"].(float64) != 1 || r.Body["tokensRevoked"].(float64) != 0 {
		t.Fatalf("change: %d %s", r.Code, r.Raw)
	}
	if r := op.do(http.MethodGet, "/management/v1/auth/session", nil, nil); r.Code != http.StatusOK {
		t.Fatalf("the session that changed the password: %d", r.Code)
	}
	if r := elsewhere.do(http.MethodGet, "/management/v1/auth/session", nil, nil); r.Code != http.StatusUnauthorized {
		t.Fatalf("other session after the change: %d", r.Code)
	}
	if r := hs.client("10.0.0.41").do(http.MethodPost, "/management/v1/auth/login", map[string]string{"username": "opal", "password": "opal-password-123"}, nil); r.Code != http.StatusUnauthorized {
		t.Fatalf("old password still signs in: %d %s", r.Code, r.Raw)
	}
	if r := hs.client("10.0.0.42").login("opal", next); r.Code != http.StatusOK {
		t.Fatalf("new password: %d %s", r.Code, r.Raw)
	}
	anon := hs.client("10.0.0.50")
	if r := anon.do(http.MethodGet, "/management/v1/roles", nil, bearer(secret)); r.Code != http.StatusOK {
		t.Fatalf("token revoked although keepTokens was set: %d", r.Code)
	}
	// By default the tokens go too: one created by whoever knew the old
	// password must not outlive the change.
	if r := op.do(http.MethodPost, "/management/v1/me/password", map[string]any{"current": next, "new": "yet-another-password-7"}, nil); r.Code != http.StatusOK || r.Body["tokensRevoked"].(float64) != 1 {
		t.Fatalf("change: %d %s", r.Code, r.Raw)
	}
	if r := anon.do(http.MethodGet, "/management/v1/roles", nil, bearer(secret)); r.Code != http.StatusUnauthorized {
		t.Fatalf("token survived a password change: %d", r.Code)
	}
	audit := owner.do(http.MethodGet, "/management/v1/audit-events?limit=200", nil, nil).Raw
	if !strings.Contains(audit, "password.change") || strings.Contains(audit, next) || strings.Contains(audit, "yet-another-password-7") {
		t.Fatal("audit must record the change without any password")
	}
}

// Wrong current passwords are limited like any other password guess.
func TestChangeOwnPasswordGuessesAreLimited(t *testing.T) {
	hs := newHarness(t)
	owner := hs.bootstrap()
	limited := false
	for i := 0; i < 30 && !limited; i++ {
		r := owner.do(http.MethodPost, "/management/v1/me/password", map[string]any{"current": "guess-number-00000", "new": "a-brand-new-password-9"}, nil)
		limited = r.Code == http.StatusTooManyRequests
		if !limited && r.Code != http.StatusUnauthorized {
			t.Fatalf("guess %d: %d %s", i, r.Code, r.Raw)
		}
	}
	if !limited {
		t.Fatal("30 wrong current passwords were all checked")
	}
}

func TestAccountTimeZonePreference(t *testing.T) {
	hs := newHarness(t)
	owner := hs.bootstrap()
	if r := owner.do(http.MethodGet, "/management/v1/auth/session", nil, nil); r.Body["user"].(map[string]any)["timeZone"] != "" {
		t.Fatalf("default time zone: %s", r.Raw)
	}
	for _, bad := range []any{"Mars/Olympus", "Local", "../../etc/passwd", strings.Repeat("A", 80), 5} {
		if r := owner.do(http.MethodPatch, "/management/v1/me/preferences", map[string]any{"timeZone": bad}, nil); r.Code != http.StatusBadRequest {
			t.Fatalf("time zone %v: %d %s", bad, r.Code, r.Raw)
		}
	}
	if r := owner.do(http.MethodPatch, "/management/v1/me/preferences", map[string]any{}, nil); r.Code != http.StatusBadRequest {
		t.Fatalf("missing timeZone: %d", r.Code)
	}
	r := owner.do(http.MethodPatch, "/management/v1/me/preferences", map[string]any{"timeZone": "Asia/Taipei"}, nil)
	if r.Code != http.StatusOK || r.Body["user"].(map[string]any)["timeZone"] != "Asia/Taipei" {
		t.Fatalf("set: %d %s", r.Code, r.Raw)
	}
	if r := owner.do(http.MethodGet, "/management/v1/auth/session", nil, nil); r.Body["user"].(map[string]any)["timeZone"] != "Asia/Taipei" {
		t.Fatalf("session shows the preference: %s", r.Raw)
	}
	if r := owner.do(http.MethodPatch, "/management/v1/me/preferences", map[string]any{"timeZone": ""}, nil); r.Code != http.StatusOK || r.Body["user"].(map[string]any)["timeZone"] != "" {
		t.Fatalf("clear: %d %s", r.Code, r.Raw)
	}
}

// An account that still has to add its second factor cannot create a token
// to get around the enrolment gate.
func TestAPITokenCannotBeCreatedBeforeEnrolment(t *testing.T) {
	hs := newHarness(t)
	owner := hs.bootstrap()
	node := iam.Scope{Kind: iam.ScopeNode, ID: "n1"}
	op := hs.createUserWithoutFactor(owner, "opal", iam.RoleHostOperator, node, "10.0.0.20")
	r := op.do(http.MethodPost, "/management/v1/tokens", hs.tokenBody("around the gate", time.Hour, iam.TokenGrant{Role: iam.RoleHostOperator, Scope: node}), nil)
	if r.Code != http.StatusForbidden || r.Body["code"] != CodeEnrollmentRequired {
		t.Fatalf("token before enrolment: %d %s", r.Code, r.Raw)
	}
}
