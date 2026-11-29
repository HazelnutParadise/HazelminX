package api

import (
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
)

// Ticket 015.1: API tokens, disabling accounts, changing one's own password
// and the account time zone.

type tokensResponse struct {
	Tokens []iam.Token `json:"tokens"`
}

type passwordRequest struct {
	Current string `json:"current"`
	New     string `json:"new"`
	// KeepTokens leaves the account's API tokens working. By default they
	// are revoked with the other sessions: whoever knew the old password
	// could have created one.
	KeepTokens bool `json:"keepTokens"`
}

type preferencesRequest struct {
	// TimeZone is an IANA zone such as Asia/Taipei; "" means the browser's.
	TimeZone *string `json:"timeZone"`
}

type statusChangeResponse struct {
	iam.StatusChange
	// JobsCancelRequested lists the account's jobs that were asked to stop.
	// A job in a step that cannot be interrupted finishes that step first.
	JobsCancelRequested []string `json:"jobsCancelRequested"`
}

// sessionOnlyPrefixes are the route families a token principal may not use:
// they manage sign-in methods, sessions and tokens themselves, which belong
// to a person at a browser.
var sessionOnlyPrefixes = []string{"/management/v1/auth/", "/management/v1/me/", "/management/v1/tokens"}

// tokenGate refuses token principals on sessionOnlyPrefixes.
func (s *Server) tokenGate() gin.HandlerFunc {
	return func(c *gin.Context) {
		if p := Principal(c); p != nil && p.Kind == "token" {
			path := c.FullPath()
			for _, pre := range sessionOnlyPrefixes {
				if strings.HasPrefix(path, pre) || path == strings.TrimSuffix(pre, "/") {
					s.iam.Record(c.Request.Context(), iam.AuditEvent{ActorID: p.User.ID, ActorName: p.User.Username, Action: "authz.deny",
						Result: iam.ResultDenied, Message: "API token used on " + c.Request.Method + " " + path, ResourceKind: "token", ResourceID: p.TokenID,
						TraceID: c.GetString(TraceIDHdr), SourceIP: c.ClientIP()})
					fail(c, CodeForbidden, "API tokens cannot manage sign-in methods, sessions or tokens; use a browser session")
					return
				}
			}
		}
		c.Next()
	}
}

func (s *Server) mountAccounts(p *gin.RouterGroup, base string) {
	op := func(o Operation) Operation { o.Auth = true; return o }
	s.handle(p, base, op(Operation{Method: "GET", Path: base + "/tokens", ID: "listTokens", Tag: "tokens",
		Summary: "own API tokens (never the token itself); ?all=true lists every account's",
		Params: []Param{{Name: "all", In: "query", Description: "true lists every account's tokens; needs users:read on the global scope",
			Schema: jsonSchema{"type": "boolean"}}},
		Responses: []Response{{Status: 200, Body: tokensResponse{}}}}), s.listTokens)
	s.handle(p, base, op(Operation{Method: "POST", Path: base + "/tokens", ID: "createToken", Tag: "tokens",
		Summary: "create an API token with a purpose, an expiry and grants the account holds; the token is shown in this response only (needs recent authentication)",
		Request: iam.CreateTokenInput{}, Responses: []Response{{Status: 201, Body: iam.CreatedToken{}}},
		Errors: []string{CodeReauthRequired, CodeValidationFailed}}), s.createToken)
	s.handle(p, base, op(Operation{Method: "DELETE", Path: base + "/tokens/{id}", ID: "revokeToken", Tag: "tokens",
		Summary:    "revoke an API token at once; your own, or anyone's with users:write on the global scope",
		Permission: "owner of the token, or users:write on the global scope",
		Responses:  []Response{{Status: 204, Description: "revoked"}}}), s.revokeToken)

	s.handle(p, base, op(Operation{Method: "POST", Path: base + "/users/{id}/disable", ID: "disableUser", Tag: "users",
		Summary:    "disable an account: its sessions and API tokens are revoked at once and its jobs are asked to stop; If-Match optional",
		Permission: "users:write on the global scope; an owner account can only be disabled by an owner",
		Params:     []Param{optionalIfMatch},
		Responses:  []Response{{Status: 200, Body: statusChangeResponse{}, Headers: []string{"ETag"}}},
		Errors:     []string{CodeVersionMismatch, CodeLastOwner, CodeValidationFailed}}), s.setUserStatus(iam.StatusDisabled))
	s.handle(p, base, op(Operation{Method: "POST", Path: base + "/users/{id}/enable", ID: "enableUser", Tag: "users",
		Summary:    "enable a disabled account; revoked sessions and tokens stay revoked; If-Match optional",
		Permission: "users:write on the global scope; an owner account can only be enabled by an owner",
		Params:     []Param{optionalIfMatch},
		Responses:  []Response{{Status: 200, Body: statusChangeResponse{}, Headers: []string{"ETag"}}},
		Errors:     []string{CodeVersionMismatch}}), s.setUserStatus(iam.StatusActive))

	s.handle(p, base, op(Operation{Method: "POST", Path: base + "/me/password", ID: "changeOwnPassword", Tag: "auth",
		Summary: "change your own password with the current one; every other session of the account is signed out and its API tokens are revoked unless keepTokens is set",
		Request: passwordRequest{}, Responses: []Response{{Status: 200, Body: iam.PasswordChange{}}},
		Errors: []string{CodeInvalidCredentials, CodeTooManyAttempts, CodeValidationFailed}}), s.changeOwnPassword)
	s.handle(p, base, op(Operation{Method: "PATCH", Path: base + "/me/preferences", ID: "updateOwnPreferences", Tag: "auth",
		Summary: "set the time zone times are shown in for this account (empty: the browser's)",
		Request: preferencesRequest{}, Responses: []Response{{Status: 200, Body: userResponse{}}},
		Errors: []string{CodeValidationFailed}}), s.updateOwnPreferences)
}

func (s *Server) listTokens(c *gin.Context) {
	all := c.Query("all") == "true"
	ts, err := s.iam.ListTokens(c.Request.Context(), Principal(c), all)
	if err != nil {
		if errors.Is(err, iam.ErrForbidden) && all {
			s.iam.RecordDenied(c.Request.Context(), Principal(c), iam.ActionUsersRead, iam.Global, source(c))
		}
		failErr(c, err)
		return
	}
	c.JSON(http.StatusOK, tokensResponse{Tokens: ts})
}

func (s *Server) createToken(c *gin.Context) {
	var in iam.CreateTokenInput
	if !bindJSON(c, &in, "body must be JSON with name, expiresAt (RFC 3339) and grants[{role,scope{kind,id}}]") {
		return
	}
	out, err := s.iam.CreateToken(c.Request.Context(), Principal(c), in, source(c))
	if err != nil {
		failErr(c, err)
		return
	}
	// The token must not sit in any cache between here and the client.
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusCreated, out)
}

func (s *Server) revokeToken(c *gin.Context) {
	if err := s.iam.RevokeToken(c.Request.Context(), Principal(c), c.Param("id"), source(c)); err != nil {
		failErr(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) setUserStatus(status string) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx, p, id := c.Request.Context(), Principal(c), c.Param("id")
		// Existence and permission come before the version check (51.6).
		if _, err := s.iam.GetUser(ctx, p, id); err != nil {
			failErr(c, err)
			return
		}
		ver, ok := optionalVersion(c)
		if !ok {
			return
		}
		ch, err := s.iam.SetUserStatus(ctx, p, id, status, ver, source(c))
		if err != nil {
			failErr(c, err)
			return
		}
		out := statusChangeResponse{StatusChange: *ch, JobsCancelRequested: []string{}}
		if status == iam.StatusDisabled && s.jobs != nil {
			out.JobsCancelRequested = s.cancelJobsOf(c, id)
		}
		setETag(c, ch.User.Version)
		c.JSON(http.StatusOK, out)
	}
}

// cancelJobsOf asks the engine to cancel every unfinished job the account
// submitted (IAM-009). The engine's cancel policy applies: a job that has
// not changed anything stops at once, a cancellable step is interrupted,
// and a step that cannot be interrupted (a disk write, say) runs to its end
// before the job stops or rolls back.
func (s *Server) cancelJobsOf(c *gin.Context, userID string) []string {
	ctx := c.Request.Context()
	active := []jobs.State{jobs.StateCreated, jobs.StatePrechecking, jobs.StateAwaitingApproval, jobs.StateQueued, jobs.StateRunning, jobs.StateVerifying}
	list, err := s.jobs.List(ctx, jobs.ListOptions{States: active, Requester: userID, Limit: 500})
	out := []string{}
	if err != nil {
		return out
	}
	for _, j := range list {
		if _, err := s.jobs.Cancel(ctx, j.ID); err == nil {
			out = append(out, j.ID)
			s.iam.Record(ctx, iam.AuditEvent{ActorID: Principal(c).User.ID, ActorName: Principal(c).User.Username, Action: "job.cancel",
				ResourceKind: "job", ResourceID: j.ID, JobID: j.ID, NodeID: j.Node, Result: iam.ResultOK,
				Message: "requester account was disabled", TraceID: c.GetString(TraceIDHdr), SourceIP: c.ClientIP()})
		}
	}
	return out
}

func (s *Server) changeOwnPassword(c *gin.Context) {
	var in passwordRequest
	if !bindJSON(c, &in, "body must be JSON with current and new") {
		return
	}
	out, err := s.iam.ChangePassword(c.Request.Context(), Principal(c), in.Current, in.New, !in.KeepTokens, source(c))
	if err != nil {
		if errors.Is(err, iam.ErrInvalidCredentials) {
			fail(c, CodeInvalidCredentials, "the current password is incorrect")
			return
		}
		failErr(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (s *Server) updateOwnPreferences(c *gin.Context) {
	var in preferencesRequest
	if !bindJSON(c, &in, "body must be JSON with timeZone") {
		return
	}
	if in.TimeZone == nil {
		fail(c, CodeValidationFailed, "timeZone is required (an IANA zone, or \"\" for the browser's)")
		return
	}
	u, err := s.iam.SetTimeZone(c.Request.Context(), Principal(c), *in.TimeZone, source(c))
	if err != nil {
		failErr(c, err)
		return
	}
	c.JSON(http.StatusOK, userResponse{User: u})
}
