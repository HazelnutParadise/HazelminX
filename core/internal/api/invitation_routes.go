package api

import (
	"errors"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
)

// Ticket 015.2: inviting people to create their own account.

type invitationsResponse struct {
	Invitations []iam.Invitation `json:"invitations"`
}

type resendInvitationRequest struct {
	// ExpiresAt of the new link; omitted means 72 hours from now.
	ExpiresAt time.Time `json:"expiresAt,omitzero"`
}

type invitationTokenRequest struct {
	Token string `json:"token"`
}

type acceptInvitationRequest struct {
	Token       string `json:"token"`
	Username    string `json:"username"`
	Password    string `json:"password"`
	DisplayName string `json:"displayName"`
}

// mountInvitationAccept registers the two calls the holder of a link makes
// before having an account.
func (s *Server) mountInvitationAccept(pub *gin.RouterGroup, base string) {
	s.handle(pub, base, Operation{Method: "POST", Path: base + "/invitations/preview", ID: "previewInvitation", Tag: "auth",
		Summary: "what an invitation link offers (who sent it, the roles, when it expires); no sign-in",
		Request: invitationTokenRequest{}, Responses: []Response{{Status: 200, Body: iam.InvitationPreview{}}},
		Errors: []string{CodeInvitationInvalid, CodeTooManyAttempts}}, s.previewInvitation)
	s.handle(pub, base, Operation{Method: "POST", Path: base + "/invitations/accept", ID: "acceptInvitation", Tag: "auth",
		Summary: "create the invited account with a username and password of the holder's choice; the link works once; no sign-in",
		Request: acceptInvitationRequest{}, Responses: []Response{{Status: 201, Body: userDetailResponse{}}},
		Errors: []string{CodeInvitationInvalid, CodeTooManyAttempts, CodeAlreadyExists, CodeValidationFailed}}, s.acceptInvitation)
}

func (s *Server) mountInvitations(p *gin.RouterGroup, base string) {
	op := func(o Operation) Operation { o.Auth = true; o.Tag = "users"; return o }
	s.handle(p, base, op(Operation{Method: "GET", Path: base + "/invitations", ID: "listInvitations",
		Summary: "invitations, newest first; ?state=pending lists only those still waiting", Permission: "users:read on the global scope",
		Params: []Param{{Name: "state", In: "query", Description: "pending: only invitations still waiting",
			Schema: jsonSchema{"type": "string", "enum": []string{"pending"}}}},
		Responses: []Response{{Status: 200, Body: invitationsResponse{}}}}), s.listInvitations)
	s.handle(p, base, op(Operation{Method: "POST", Path: base + "/invitations", ID: "createInvitation",
		Summary:    "invite someone to create their own account with prepared roles; the link is shown in this response only",
		Permission: "users:write on the global scope, and roles:assign when the invitation carries roles",
		Request:    iam.InvitationInput{}, Responses: []Response{{Status: 201, Body: iam.IssuedInvitation{}}},
		Errors: []string{CodeValidationFailed}}), s.createInvitation)
	s.handle(p, base, op(Operation{Method: "POST", Path: base + "/invitations/{id}/resend", ID: "resendInvitation",
		Summary:    "issue a new link and expiry for an invitation; the earlier link stops working",
		Permission: "users:write on the global scope, and roles:assign when the invitation carries roles",
		Request:    resendInvitationRequest{}, Responses: []Response{{Status: 200, Body: iam.IssuedInvitation{}}},
		Errors: []string{CodeAlreadyExists, CodeValidationFailed}}), s.resendInvitation)
	s.handle(p, base, op(Operation{Method: "DELETE", Path: base + "/invitations/{id}", ID: "revokeInvitation",
		Summary: "withdraw an invitation; its link stops working", Permission: "users:write on the global scope",
		Responses: []Response{{Status: 204, Description: "withdrawn"}}, Errors: []string{CodeAlreadyExists}}), s.revokeInvitation)
}

func (s *Server) listInvitations(c *gin.Context) {
	out, err := s.iam.ListInvitations(c.Request.Context(), Principal(c), c.Query("state") == "pending")
	if err != nil {
		if errors.Is(err, iam.ErrForbidden) {
			s.iam.RecordDenied(c.Request.Context(), Principal(c), iam.ActionUsersRead, iam.Global, source(c))
		}
		failErr(c, err)
		return
	}
	c.JSON(http.StatusOK, invitationsResponse{Invitations: out})
}

func (s *Server) createInvitation(c *gin.Context) {
	var in iam.InvitationInput
	if !bindJSON(c, &in, "body must be JSON with label, grants[{role,scope{kind,id}}] and optionally expiresAt (RFC 3339)") {
		return
	}
	out, err := s.iam.CreateInvitation(c.Request.Context(), Principal(c), in, source(c))
	if err != nil {
		failErr(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusCreated, out)
}

func (s *Server) resendInvitation(c *gin.Context) {
	var in resendInvitationRequest
	if c.Request.ContentLength != 0 && !bindJSON(c, &in, "body must be JSON, optionally with expiresAt (RFC 3339)") {
		return
	}
	out, err := s.iam.ResendInvitation(c.Request.Context(), Principal(c), c.Param("id"), in.ExpiresAt, source(c))
	if err != nil {
		failErr(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, out)
}

func (s *Server) revokeInvitation(c *gin.Context) {
	if err := s.iam.RevokeInvitation(c.Request.Context(), Principal(c), c.Param("id"), source(c)); err != nil {
		failErr(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (s *Server) invitationFailed(c *gin.Context, retry time.Duration, err error) {
	switch {
	case errors.Is(err, iam.ErrThrottled):
		throttled(c, retry)
	case errors.Is(err, iam.ErrInvitationInvalid):
		fail(c, CodeInvitationInvalid, "this invitation link cannot be used; ask for a new one")
	default:
		failErr(c, err)
	}
}

func (s *Server) previewInvitation(c *gin.Context) {
	var in invitationTokenRequest
	if !bindJSON(c, &in, "body must be JSON with token") {
		return
	}
	out, retry, err := s.iam.PreviewInvitation(c.Request.Context(), in.Token, source(c))
	if err != nil {
		s.invitationFailed(c, retry, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, out)
}

func (s *Server) acceptInvitation(c *gin.Context) {
	var in acceptInvitationRequest
	if !bindJSON(c, &in, "body must be JSON with token, username and password") {
		return
	}
	u, retry, err := s.iam.AcceptInvitation(c.Request.Context(), in.Token, in.Username, in.Password, in.DisplayName, source(c))
	if err != nil {
		s.invitationFailed(c, retry, err)
		return
	}
	c.JSON(http.StatusCreated, userDetailResponse{User: u})
}
