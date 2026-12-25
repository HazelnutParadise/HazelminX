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
}
