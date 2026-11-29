package api

import (
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
)

func mustInvite(t *testing.T, c *client, body map[string]any) (id, secret string) {
	t.Helper()
	r := c.do(http.MethodPost, "/management/v1/invitations", body, nil)
	if r.Code != http.StatusCreated {
		t.Fatalf("invite: %d %s", r.Code, r.Raw)
	}
	return r.Body["invitation"].(map[string]any)["id"].(string), r.Body["secret"].(string)
}

var nodeOperator = iam.TokenGrant{Role: iam.RoleHostOperator, Scope: iam.Scope{Kind: iam.ScopeNode, ID: "n1"}}

// The owner invites someone with prepared roles; the link is shown once; the
// invited person chooses the username and password and gets those roles; the
// link works exactly once.
func TestInvitationFromCreationToFirstSignIn(t *testing.T) {
	ch := newContractHarness(t)
	hs, owner := ch.harness, ch.owner
	guest := hs.client("10.0.9.1")

	r := owner.do(http.MethodPost, "/management/v1/invitations", map[string]any{"label": "Opal, night shift", "grants": []iam.TokenGrant{nodeOperator}}, nil)
	if r.Code != http.StatusCreated || r.Hdr.Get("Cache-Control") != "no-store" {
		t.Fatalf("create: %d %s", r.Code, r.Raw)
	}
	secret := r.Body["secret"].(string)
	inv := r.Body["invitation"].(map[string]any)
	id := inv["id"].(string)
	if !strings.HasPrefix(secret, iam.InvitationPrefix) || r.Body["path"] != "/invite#"+secret || r.Body["delivery"] != iam.DeliveryManual || inv["state"] != "pending" {
		t.Fatalf("issued invitation: %s", r.Raw)
	}
	exp, _ := time.Parse(time.RFC3339, inv["expiresAt"].(string))
	if d := exp.Sub(hs.clock); d < 71*time.Hour || d > 73*time.Hour {
		t.Fatalf("default lifetime: %s", d)
	}
	// Shown once: the list, the ledger and the database do not hold the token.
	list := owner.do(http.MethodGet, "/management/v1/invitations?state=pending", nil, nil)
	if list.Code != http.StatusOK || len(list.Body["invitations"].([]any)) != 1 || strings.Contains(list.Raw, secret) {
		t.Fatalf("pending list: %s", list.Raw)
	}
	if audit := owner.do(http.MethodGet, "/management/v1/audit-events?limit=200", nil, nil); strings.Contains(audit.Raw, secret) || !strings.Contains(audit.Raw, "invitation.create") {
		t.Fatal("audit must record the invitation without its token")
	}
	var stored int
	ch.st.DB.QueryRow(`SELECT count(*) FROM user_invitations WHERE token_hash=? OR label LIKE '%'||?||'%' OR grants LIKE '%'||?||'%'`, secret, secret, secret).Scan(&stored)
	if stored != 0 {
		t.Fatal("the token itself is stored")
	}

	// The holder of the link sees who invited them and what they will get.
	pv := guest.do(http.MethodPost, "/management/v1/invitations/preview", map[string]string{"token": secret}, nil)
	if pv.Code != http.StatusOK || pv.Body["label"] != "Opal, night shift" || pv.Body["createdByName"] != "owner" || len(pv.Body["grants"].([]any)) != 1 {
		t.Fatalf("preview: %d %s", pv.Code, pv.Raw)
	}
	// Bad account details do not spend the link.
	for _, bad := range []map[string]string{
		{"token": secret, "username": "x", "password": "opal-password-123"},
		{"token": secret, "username": "opal", "password": "short"},
		{"token": secret, "username": "owner", "password": "opal-password-123"},
	} {
		if r := guest.do(http.MethodPost, "/management/v1/invitations/accept", bad, nil); r.Code != http.StatusBadRequest && r.Code != http.StatusConflict {
			t.Fatalf("accept %v: %d %s", bad["username"], r.Code, r.Raw)
		}
	}
	acc := guest.do(http.MethodPost, "/management/v1/invitations/accept", map[string]string{"token": secret, "username": "opal", "password": "opal-password-123", "displayName": "Opal"}, nil)
	if acc.Code != http.StatusCreated {
		t.Fatalf("accept: %d %s", acc.Code, acc.Raw)
	}
	u := acc.Body["user"].(map[string]any)
	as := u["assignments"].([]any)
	if u["username"] != "opal" || len(as) != 1 || as[0].(map[string]any)["role"] != string(iam.RoleHostOperator) || as[0].(map[string]any)["scope"].(map[string]any)["id"] != "n1" {
		t.Fatalf("accepted account: %s", acc.Raw)
	}
	if strings.Contains(acc.Raw, "opal-password-123") || len(acc.Hdr.Values("Set-Cookie")) != 0 {
		t.Fatalf("accepting must not echo the password or sign anyone in: %s %v", acc.Raw, acc.Hdr.Values("Set-Cookie"))
	}
	// Once only, for accept and for preview.
	if r := hs.client("10.0.9.2").do(http.MethodPost, "/management/v1/invitations/accept", map[string]string{"token": secret, "username": "opal2", "password": "opal-password-123"}, nil); r.Code != http.StatusNotFound || r.Body["code"] != CodeInvitationInvalid {
		t.Fatalf("second use: %d %s", r.Code, r.Raw)
	}
	if r := hs.client("10.0.9.3").do(http.MethodPost, "/management/v1/invitations/preview", map[string]string{"token": secret}, nil); r.Code != http.StatusNotFound {
		t.Fatalf("preview after use: %d", r.Code)
	}
	// The new account signs in the usual way; a host operator is held to
	// second-factor enrolment like any other.
	in := hs.client("10.0.9.4").do(http.MethodPost, "/management/v1/auth/login", map[string]string{"username": "opal", "password": "opal-password-123"}, nil)
	if in.Code != http.StatusOK || in.Body["secondFactorEnrollmentRequired"] != true {
		t.Fatalf("first sign-in: %d %s", in.Code, in.Raw)
	}
	all := owner.do(http.MethodGet, "/management/v1/invitations", nil, nil)
	got := all.Body["invitations"].([]any)[0].(map[string]any)
	if got["state"] != "accepted" || got["acceptedUserId"] != u["id"] {
		t.Fatalf("accepted invitation in the list: %s", all.Raw)
	}
	if r := owner.do(http.MethodGet, "/management/v1/invitations?state=pending", nil, nil); len(r.Body["invitations"].([]any)) != 0 {
		t.Fatalf("pending after acceptance: %s", r.Raw)
	}
	if r := owner.do(http.MethodDelete, "/management/v1/invitations/"+id, nil, nil); r.Code != http.StatusConflict {
		t.Fatalf("withdrawing an accepted invitation: %d", r.Code)
	}
}

// Re-sending gives a new link and the old one stops working; withdrawing
// ends the invitation; an expired link is refused.
func TestInvitationResendRevokeAndExpiry(t *testing.T) {
	hs := newHarness(t)
	owner := hs.bootstrap()
	guest := hs.client("10.0.9.1")
	accept := func(c *client, secret, name string) resp {
		return c.do(http.MethodPost, "/management/v1/invitations/accept", map[string]string{"token": secret, "username": name, "password": name + "-password-123"}, nil)
	}

	id, first := mustInvite(t, owner, map[string]any{"label": "resend me", "grants": []iam.TokenGrant{}})
	re := owner.do(http.MethodPost, "/management/v1/invitations/"+id+"/resend", nil, nil)
	if re.Code != http.StatusOK || re.Body["invitation"].(map[string]any)["sentCount"].(float64) != 2 {
		t.Fatalf("resend: %d %s", re.Code, re.Raw)
	}
	second := re.Body["secret"].(string)
	if second == first {
		t.Fatal("re-sending kept the same link")
	}
	if r := accept(guest, first, "early"); r.Code != http.StatusNotFound {
		t.Fatalf("the earlier link after a resend: %d %s", r.Code, r.Raw)
	}
	if r := accept(guest, second, "resent"); r.Code != http.StatusCreated || len(r.Body["user"].(map[string]any)["assignments"].([]any)) != 0 {
		t.Fatalf("the new link: %d %s", r.Code, r.Raw)
	}
	if r := owner.do(http.MethodPost, "/management/v1/invitations/"+id+"/resend", nil, nil); r.Code != http.StatusConflict {
		t.Fatalf("re-sending an accepted invitation: %d", r.Code)
	}

	id2, s2 := mustInvite(t, owner, map[string]any{"label": "withdraw me", "grants": []iam.TokenGrant{}})
	if r := owner.do(http.MethodDelete, "/management/v1/invitations/"+id2, nil, nil); r.Code != http.StatusNoContent {
		t.Fatalf("withdraw: %d", r.Code)
	}
	if r := owner.do(http.MethodDelete, "/management/v1/invitations/"+id2, nil, nil); r.Code != http.StatusNoContent {
		t.Fatalf("withdraw twice: %d", r.Code)
	}
	if r := accept(guest, s2, "withdrawn"); r.Code != http.StatusNotFound {
		t.Fatalf("withdrawn link: %d", r.Code)
	}
	if r := owner.do(http.MethodPost, "/management/v1/invitations/"+id2+"/resend", nil, nil); r.Code != http.StatusConflict {
		t.Fatalf("re-sending a withdrawn invitation: %d", r.Code)
	}

	_, s3 := mustInvite(t, owner, map[string]any{"label": "two hours", "grants": []iam.TokenGrant{}, "expiresAt": hs.clock.Add(2 * time.Hour).Format(time.RFC3339)})
	hs.clock = hs.clock.Add(2*time.Hour - time.Second)
	if r := guest.do(http.MethodPost, "/management/v1/invitations/preview", map[string]string{"token": s3}, nil); r.Code != http.StatusOK {
		t.Fatalf("a second before expiry: %d", r.Code)
	}
	hs.clock = hs.clock.Add(time.Second)
	if r := accept(guest, s3, "toolate"); r.Code != http.StatusNotFound {
		t.Fatalf("at expiry: %d %s", r.Code, r.Raw)
	}
	// An expired invitation can be sent again.
	id4 := ""
	for _, it := range owner.do(http.MethodGet, "/management/v1/invitations", nil, nil).Body["invitations"].([]any) {
		if m := it.(map[string]any); m["label"] == "two hours" {
			id4 = m["id"].(string)
			if m["state"] != "expired" {
				t.Fatalf("state of an expired invitation: %v", m["state"])
			}
		}
	}
	re = owner.do(http.MethodPost, "/management/v1/invitations/"+id4+"/resend", nil, nil)
	if re.Code != http.StatusOK {
		t.Fatalf("re-sending an expired invitation: %d %s", re.Code, re.Raw)
	}
	if r := accept(guest, re.Body["secret"].(string), "again"); r.Code != http.StatusCreated {
		t.Fatalf("link of a re-sent expired invitation: %d %s", r.Code, r.Raw)
	}
}

func TestInvitationRulesAndPermissions(t *testing.T) {
	hs := newHarness(t)
	owner := hs.bootstrap()
	adm := hs.createUser(owner, "adele", iam.RolePlatformAdmin, iam.Global, "10.0.0.23")
	id, secret := mustInvite(t, owner, map[string]any{"label": "x", "grants": []iam.TokenGrant{nodeOperator}})

	for name, b := range map[string]map[string]any{
		"no label":         {"label": " ", "grants": []iam.TokenGrant{}},
		"long label":       {"label": strings.Repeat("l", 101), "grants": []iam.TokenGrant{}},
		"unknown role":     {"label": "x", "grants": []iam.TokenGrant{{Role: "root", Scope: iam.Global}}},
		"bad scope":        {"label": "x", "grants": []iam.TokenGrant{{Role: iam.RoleAuditor, Scope: iam.Scope{Kind: "node", ID: ""}}}},
		"scoped owner":     {"label": "x", "grants": []iam.TokenGrant{{Role: iam.RoleOwner, Scope: iam.Scope{Kind: iam.ScopeNode, ID: "n1"}}}},
		"twice":            {"label": "x", "grants": []iam.TokenGrant{nodeOperator, nodeOperator}},
		"expires too soon": {"label": "x", "grants": []iam.TokenGrant{}, "expiresAt": hs.clock.Add(time.Minute).Format(time.RFC3339)},
		"expires too late": {"label": "x", "grants": []iam.TokenGrant{}, "expiresAt": hs.clock.Add(60 * 24 * time.Hour).Format(time.RFC3339)},
	} {
		if r := owner.do(http.MethodPost, "/management/v1/invitations", b, nil); r.Code != http.StatusBadRequest {
			t.Fatalf("%s: %d %s", name, r.Code, r.Raw)
		}
	}
	// A platform admin reads accounts but cannot create them: it may see the
	// list, and nothing else.
	if r := adm.do(http.MethodGet, "/management/v1/invitations", nil, nil); r.Code != http.StatusOK || strings.Contains(r.Raw, secret) {
		t.Fatalf("list by users:read: %d", r.Code)
	}
	for _, probe := range [][2]string{{"POST", "/management/v1/invitations"}, {"POST", "/management/v1/invitations/" + id + "/resend"}, {"DELETE", "/management/v1/invitations/" + id}} {
		var body any
		if probe[1] == "/management/v1/invitations" {
			body = map[string]any{"label": "x", "grants": []iam.TokenGrant{}}
		}
		if r := adm.do(probe[0], probe[1], body, nil); r.Code != http.StatusForbidden {
			t.Fatalf("%s %s by a platform admin: %d %s", probe[0], probe[1], r.Code, r.Raw)
		}
	}
	// An account without users:read learns nothing about invitations.
	op := hs.createUser(owner, "opal", iam.RoleHostOperator, iam.Scope{Kind: iam.ScopeNode, ID: "n1"}, "10.0.0.20")
	if r := op.do(http.MethodGet, "/management/v1/invitations", nil, nil); r.Code != http.StatusForbidden {
		t.Fatalf("list without users:read: %d", r.Code)
	}
	if r := op.do(http.MethodDelete, "/management/v1/invitations/"+id, nil, nil); r.Code != http.StatusNotFound {
		t.Fatalf("withdraw without users:read: %d", r.Code)
	}
	if r := op.do(http.MethodPost, "/management/v1/invitations/"+id+"/resend", nil, nil); r.Code != http.StatusNotFound {
		t.Fatalf("resend without users:read: %d", r.Code)
	}
	// An API token cannot manage invitations, whatever it was granted.
	_, tok := mustToken(t, owner, hs.tokenBody("automation", time.Hour, iam.TokenGrant{Role: iam.RoleOwner, Scope: iam.Global}))
	anon := hs.client("10.0.0.50")
	if r := anon.do(http.MethodPost, "/management/v1/invitations", map[string]any{"label": "by token", "grants": []iam.TokenGrant{}}, bearer(tok)); r.Code != http.StatusForbidden {
		t.Fatalf("invitation by API token: %d %s", r.Code, r.Raw)
	}
	if r := anon.do(http.MethodGet, "/management/v1/invitations", nil, bearer(tok)); r.Code != http.StatusForbidden {
		t.Fatalf("list by API token: %d", r.Code)
	}
}

// An invitation is worth what its inviter may grant when it is accepted: if
// the inviter was disabled in the meantime, the link is dead.
func TestInvitationDiesWithItsInvitersRights(t *testing.T) {
	hs := newHarness(t)
	owner := hs.bootstrap()
	co := hs.createUser(owner, "second-owner", iam.RoleOwner, iam.Global, "10.0.0.30")
	_, secret := mustInvite(t, co, map[string]any{"label": "future owner", "grants": []iam.TokenGrant{{Role: iam.RoleOwner, Scope: iam.Global}}})
	var coID string
	for _, u := range owner.do(http.MethodGet, "/management/v1/users", nil, nil).Body["items"].([]any) {
		if m := u.(map[string]any); m["username"] == "second-owner" {
			coID = m["id"].(string)
		}
	}
	if r := owner.do(http.MethodPost, "/management/v1/users/"+coID+"/disable", nil, nil); r.Code != http.StatusOK {
		t.Fatalf("disable the inviter: %d %s", r.Code, r.Raw)
	}
	guest := hs.client("10.0.9.1")
	if r := guest.do(http.MethodPost, "/management/v1/invitations/preview", map[string]string{"token": secret}, nil); r.Code != http.StatusNotFound {
		t.Fatalf("preview of a disabled inviter's invitation: %d %s", r.Code, r.Raw)
	}
	r := guest.do(http.MethodPost, "/management/v1/invitations/accept", map[string]string{"token": secret, "username": "sleeper", "password": "sleeper-password-123"}, nil)
	if r.Code != http.StatusNotFound {
		t.Fatalf("an invitation from a disabled owner made an owner: %d %s", r.Code, r.Raw)
	}
	if list := owner.do(http.MethodGet, "/management/v1/users", nil, nil); strings.Contains(list.Raw, "sleeper") {
		t.Fatal("the account was created")
	}
}

// Guessing links is limited per source, answers the same for every kind of
// bad link, and does not block other sources.
func TestInvitationGuessesAreLimitedPerSource(t *testing.T) {
	hs := newHarness(t)
	owner := hs.bootstrap()
	_, secret := mustInvite(t, owner, map[string]any{"label": "real", "grants": []iam.TokenGrant{}})
	attacker := hs.client("10.6.6.6")
	var bodies []string
	limited := false
	for i := 0; i < 40 && !limited; i++ {
		tok := iam.InvitationPrefix + strings.Repeat("A", 42) + string(rune('a'+i%26))
		if i%3 == 0 {
			tok = "not-even-the-right-shape"
		}
		r := attacker.do(http.MethodPost, "/management/v1/invitations/preview", map[string]string{"token": tok}, nil)
		switch r.Code {
		case http.StatusTooManyRequests:
			limited = true
		case http.StatusNotFound:
			bodies = append(bodies, r.Body["code"].(string)+"|"+r.Body["message"].(string))
		default:
			t.Fatalf("guess %d: %d %s", i, r.Code, r.Raw)
		}
	}
	if !limited {
		t.Fatal("40 wrong links from one source were all checked")
	}
	for _, b := range bodies {
		if b != bodies[0] {
			t.Fatalf("bad links are told apart: %q vs %q", b, bodies[0])
		}
	}
	// The blocked source cannot use even the real link; another source can.
	if r := attacker.do(http.MethodPost, "/management/v1/invitations/preview", map[string]string{"token": secret}, nil); r.Code != http.StatusTooManyRequests {
		t.Fatalf("blocked source with the real link: %d", r.Code)
	}
	if r := hs.client("10.0.9.1").do(http.MethodPost, "/management/v1/invitations/preview", map[string]string{"token": secret}, nil); r.Code != http.StatusOK {
		t.Fatalf("another source while one is blocked: %d %s", r.Code, r.Raw)
	}
}

// Two people open the same link at the same moment: one account is created.
func TestInvitationAcceptedOnceUnderConcurrency(t *testing.T) {
	hs := newHarness(t)
	owner := hs.bootstrap()
	_, secret := mustInvite(t, owner, map[string]any{"label": "race", "grants": []iam.TokenGrant{nodeOperator}})
	const n = 12
	codes := make([]int, n)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			c := hs.client("10.0.8." + string(rune('0'+i%10)) + string(rune('0'+i/10)))
			<-start
			name := "racer" + string(rune('a'+i))
			codes[i] = c.do(http.MethodPost, "/management/v1/invitations/accept", map[string]string{"token": secret, "username": name, "password": name + "-password-123"}, nil).Code
		}(i)
	}
	close(start)
	wg.Wait()
	created := 0
	for _, c := range codes {
		switch c {
		case http.StatusCreated:
			created++
		case http.StatusNotFound:
		default:
			t.Fatalf("unexpected answers: %v", codes)
		}
	}
	if created != 1 {
		t.Fatalf("%d accounts were created from one link: %v", created, codes)
	}
	racers := strings.Count(owner.do(http.MethodGet, "/management/v1/users", nil, nil).Raw, `"username":"racer`)
	if racers != 1 {
		t.Fatalf("%d racer accounts exist", racers)
	}
}
