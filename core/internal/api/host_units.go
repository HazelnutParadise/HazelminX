package api

import (
	"errors"
	"log/slog"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// systemd services and timers of a host (ticket 022.2, SYS-004).

type hostUnitsResponse struct {
	// Report is null when the host could not be read; error says why.
	Report *protocol.UnitReport `json:"report"`
	Error  *hostunits.Failure   `json:"error"`
}

// RegisterHostUnits mounts the unit routes. MountIAM must run first.
func (s *Server) RegisterHostUnits(reg *nodereg.Registry, svc *hostunits.Service) {
	if s.protected == nil {
		panic("api: RegisterHostUnits called before MountIAM")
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
	read := func(c *gin.Context) {
		unit := c.Param("unit")
		if unit != "" && !hostunits.ValidName(unit) {
			fail(c, CodeValidationFailed, "unit must be a systemd unit name such as nginx.service")
			return
		}
		n, err := reg.GetNode(c.Request.Context(), c.Param("id"))
		if err != nil {
			fail(c, CodeInternal, "internal error")
			return
		}
		r, err := svc.View(c.Request.Context(), n.Fingerprint, unit)
		var f *hostunits.Failure
		switch {
		case err == nil, errors.As(err, &f):
			c.JSON(http.StatusOK, hostUnitsResponse{Report: r, Error: f})
		case c.Request.Context().Err() != nil:
		default:
			slog.Error("units read failed", "node", c.Param("id"), "error", err)
			fail(c, CodeInternal, "internal error")
		}
	}
	s.handle(s.protected, base, Operation{Method: "GET", Path: base + "/nodes/{id}/units", ID: "listNodeUnits",
		Auth: true, Tag: "nodes", Permission: "host:read on the node",
		Summary:   "systemd services and timers on the host, read now by the privileged executor: state, start at boot (unitFileState), which actions the unit supports and, for timers, the next and last run as systemd writes them in UTC; an alias is listed under the unit's own name; skipped counts units left out because the list would be too long; report is null and error says why and when if the host could not be read",
		Responses: []Response{{Status: 200, Body: hostUnitsResponse{}}}}, s.RequireScoped(iam.ActionHostRead, nodeScope), read)
	s.handle(s.protected, base, Operation{Method: "GET", Path: base + "/nodes/{id}/units/{unit}", ID: "getNodeUnit",
		Auth: true, Tag: "nodes", Permission: "host:read on the node",
		Summary:   "one unit with its dependencies: alsoStops is every running unit that stops when this one stops, direct or not; carriesPlatform means HazelminX reaches the host through it, so it cannot be stopped or restarted from here; start, stop, restart, reload, enable and disable go through a change plan of kind host.unit with params nodeId, unit and verb",
		Responses: []Response{{Status: 200, Body: hostUnitsResponse{}}}}, s.RequireScoped(iam.ActionHostRead, nodeScope), read)
	s.registerUnitConfig(reg, svc, base, nodeScope)
}

type unitConfigResponse struct {
	// Config is null when the host could not be read; error says why.
	Config *protocol.UnitConfig `json:"config"`
	Error  *hostunits.Failure   `json:"error"`
}

type unitConfigDraftResponse struct {
	// Draft is the id to name in a host.unit-config change plan.
	Draft string `json:"draft"`
}

// registerUnitConfig mounts reading and drafting a unit's settings
// (ticket 022.3, SYS-005). Unit files can hold passwords, so reading them
// takes host:write and is recorded.
func (s *Server) registerUnitConfig(reg *nodereg.Registry, svc *hostunits.Service, base string, nodeScope func(*gin.Context) (iam.Scope, bool, error)) {
	h := &nodeRoutes{s: s}
	record := func(c *gin.Context, action string, after map[string]any) {
		id := c.Param("id")
		h.audit(c, action, "node", id, iam.Scope{Kind: iam.ScopeNode, ID: id}, after)
	}
	target := func(c *gin.Context) (hostunits.Node, string, bool) {
		unit := c.Param("unit")
		if !hostunits.ValidName(unit) {
			fail(c, CodeValidationFailed, "unit must be a systemd unit name such as nginx.service")
			return hostunits.Node{}, "", false
		}
		n, err := reg.GetNode(c.Request.Context(), c.Param("id"))
		if err != nil {
			fail(c, CodeInternal, "internal error")
			return hostunits.Node{}, "", false
		}
		return hostunits.Node{ID: n.ID, Name: n.Name, Fingerprint: n.Fingerprint, State: n.State}, unit, true
	}
	s.handle(s.protected, base, Operation{Method: "GET", Path: base + "/nodes/{id}/units/{unit}/config", ID: "getNodeUnitConfig",
		Auth: true, Tag: "nodes", Permission: "host:write on the node: unit files can hold passwords",
		Summary:   "the files one unit's settings come from, read now: files is the unit file and the drop-ins of others, which are never written; own is HazelminX's drop-in at ownPath, or null; a content of null is not text or too long; refusal says why the settings cannot be changed from here; config is null and error says why and when if the host could not be read",
		Responses: []Response{{Status: 200, Body: unitConfigResponse{}}}}, s.RequireScoped(iam.ActionHostWrite, nodeScope), func(c *gin.Context) {
		n, unit, ok := target(c)
		if !ok {
			return
		}
		r, err := svc.ViewConfig(c.Request.Context(), n.Fingerprint, unit)
		var f *hostunits.Failure
		switch {
		case err == nil:
			record(c, "units.config.read", map[string]any{"unit": unit})
			c.Header("Cache-Control", "no-store")
			c.JSON(http.StatusOK, unitConfigResponse{Config: r})
		case errors.As(err, &f):
			c.JSON(http.StatusOK, unitConfigResponse{Error: f})
		case c.Request.Context().Err() != nil:
		default:
			slog.Error("unit settings read failed", "node", n.ID, "error", err)
			fail(c, CodeInternal, "internal error")
		}
	})
	s.handle(s.protected, base, Operation{Method: "POST", Path: base + "/nodes/{id}/units/{unit}/config/drafts", ID: "createNodeUnitConfigDraft",
		Auth: true, Tag: "nodes", Permission: "host:write on the node",
		Summary:   "keep new settings for one unit, encrypted, and get the draft id for a change plan of kind host.unit-config with params nodeId, unit and draft; expected is the sha256 of own as it was read, or null when there was none; content is the whole new drop-in, or null to remove it; nothing changes on the host until an owner approved the plan; when the host holds something else than expected the answer is VERSION_MISMATCH and details.current is what it holds now",
		Request:   hostunits.Settings{},
		Responses: []Response{{Status: 201, Body: unitConfigDraftResponse{}}},
		Errors:    []string{CodeVersionMismatch, CodeResourceReadOnly, CodeScopeDegraded}}, s.RequireScoped(iam.ActionHostWrite, nodeScope), func(c *gin.Context) {
		n, unit, ok := target(c)
		if !ok {
			return
		}
		var in hostunits.Settings
		if !bindJSON(c, &in, "body must be JSON with expected and content") {
			return
		}
		id, now, err := svc.SaveDraft(c.Request.Context(), n, unit, in, actor(c))
		var f *hostunits.Failure
		switch {
		case err == nil:
			record(c, "units.config.draft", map[string]any{"unit": unit, "draft": id})
			c.JSON(http.StatusCreated, unitConfigDraftResponse{Draft: id})
		case errors.Is(err, hostunits.ErrBadSettings):
			fail(c, CodeValidationFailed, err.Error())
		case errors.Is(err, hostunits.ErrNotChangeable):
			fail(c, CodeResourceReadOnly, err.Error())
		case errors.Is(err, hostunits.ErrChangedOnHost):
			e := newError(CodeVersionMismatch, "the settings were changed on the host after they were read; nothing was changed")
			e.Details = map[string]any{"current": now}
			record(c, "units.config.read", map[string]any{"unit": unit})
			c.Header("Cache-Control", "no-store")
			respond(c, e)
		case errors.As(err, &f):
			e := newError(CodeScopeDegraded, f.Message)
			e.Details = map[string]any{"mode": f.Code}
			respond(c, e)
		case c.Request.Context().Err() != nil:
		default:
			slog.Error("unit settings draft failed", "node", n.ID, "error", err)
			fail(c, CodeInternal, "internal error")
		}
	})
}
