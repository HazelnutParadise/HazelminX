package api

import (
	"errors"
	"log/slog"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostaccounts"
	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

type hostAccountsResponse struct {
	// Report is null when the host could not be read; error says why.
	Report *protocol.AccountReport `json:"report"`
	Error  *hostunits.Failure      `json:"error"`
}

type accountPasswordDraftResponse struct {
	// Draft is the id to name in a host.account change plan.
	Draft string `json:"draft"`
}

// RegisterHostAccounts mounts the host's users and groups (ticket 023.3,
// SYS-007). MountIAM must run first.
func (s *Server) RegisterHostAccounts(reg *nodereg.Registry, svc *hostaccounts.Service) {
	if s.protected == nil {
		panic("api: RegisterHostAccounts called before MountIAM")
	}
	const base = "/management/v1"
	nodeScope := func(c *gin.Context) (iam.Scope, bool, error) {
		if _, err := reg.GetNode(c.Request.Context(), c.Param("id")); err != nil {
			if errors.Is(err, nodereg.ErrNotFound) {
				return iam.Scope{}, false, nil
			}
			return iam.Scope{}, false, err
		}
		return iam.Scope{Kind: iam.ScopeNode, ID: c.Param("id")}, true, nil
	}
	s.handle(s.protected, base, Operation{Method: "GET", Path: base + "/nodes/{id}/accounts", ID: "listNodeAccounts",
		Auth: true, Tag: "nodes", Permission: "host:read on the node",
		Summary:   "users and groups of the host, read now by the privileged executor; a value the host did not give is null; password says set, locked, none or empty, never the password or its hash; reachesRoot says somebody can log in with the account and become root; protection says why an account is not changed from here; every change goes through a change plan of kind host.account with params nodeId, name, uid (left out only for a new account), verb and what goes with it: create (fullName, shell, groups), disable, enable, delete (home, to remove it as well), groups (add, remove), password (draft) or sudo (allow); report is null and error says why and when if the host could not be read",
		Responses: []Response{{Status: 200, Body: hostAccountsResponse{}}}}, s.RequireScoped(iam.ActionHostRead, nodeScope), func(c *gin.Context) {
		n, err := reg.GetNode(c.Request.Context(), c.Param("id"))
		if err != nil {
			fail(c, CodeInternal, "internal error")
			return
		}
		r, err := svc.View(c.Request.Context(), n.Fingerprint)
		var f *hostunits.Failure
		switch {
		case err == nil, errors.As(err, &f):
			c.JSON(http.StatusOK, hostAccountsResponse{Report: r, Error: f})
		case c.Request.Context().Err() != nil:
		default:
			slog.Error("accounts read failed", "node", c.Param("id"), "error", err)
			fail(c, CodeInternal, "internal error")
		}
	})
	s.handle(s.protected, base, Operation{Method: "POST", Path: base + "/nodes/{id}/accounts/{name}/password-drafts", ID: "createNodeAccountPasswordDraft",
		Auth: true, Tag: "nodes", Permission: "host:write on the node",
		Summary:   "keep a new password for one account, encrypted, and get the draft id for a change plan of kind host.account with the verb password; uid is the account's as the list gave it; nothing changes on the host until the plan was approved; the password is erased once it was used, or after three days",
		Request:   hostaccounts.NewPassword{},
		Responses: []Response{{Status: 201, Body: accountPasswordDraftResponse{}}},
		Errors:    []string{CodeNotFound, CodeScopeDegraded}}, s.RequireScoped(iam.ActionHostWrite, nodeScope), func(c *gin.Context) {
		name := c.Param("name")
		if !hostaccounts.ValidName(name) {
			fail(c, CodeValidationFailed, "name must be an account name")
			return
		}
		n, err := reg.GetNode(c.Request.Context(), c.Param("id"))
		if err != nil {
			fail(c, CodeInternal, "internal error")
			return
		}
		var in hostaccounts.NewPassword
		if !bindJSON(c, &in, "body must be JSON with uid and password") {
			return
		}
		id, err := svc.SavePassword(c.Request.Context(), hostunits.Node{ID: n.ID, Name: n.Name, Fingerprint: n.Fingerprint, State: n.State}, name, in, actor(c))
		var f *hostunits.Failure
		switch {
		case err == nil:
			(&nodeRoutes{s: s}).audit(c, "accounts.password.draft", "node", n.ID, iam.Scope{Kind: iam.ScopeNode, ID: n.ID}, map[string]any{"account": name, "uid": in.UID, "draft": id})
			c.Header("Cache-Control", "no-store")
			c.JSON(http.StatusCreated, accountPasswordDraftResponse{Draft: id})
		case errors.Is(err, hostaccounts.ErrBadPassword):
			fail(c, CodeValidationFailed, err.Error())
		case errors.Is(err, hostaccounts.ErrNoAccount):
			fail(c, CodeNotFound, "the host has no such account now, or another one has the name")
		case errors.As(err, &f):
			e := newError(CodeScopeDegraded, f.Message)
			e.Details = map[string]any{"mode": f.Code}
			respond(c, e)
		case c.Request.Context().Err() != nil:
		default:
			slog.Error("account password draft failed", "node", n.ID, "error", err)
			fail(c, CodeInternal, "internal error")
		}
	})
}
