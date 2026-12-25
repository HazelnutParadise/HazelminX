package api

import (
	"errors"
	"log/slog"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostprocesses"
	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

type hostProcessesResponse struct {
	// Report is null when the host could not be read; error says why.
	Report *protocol.ProcessReport `json:"report"`
	Error  *hostunits.Failure      `json:"error"`
}

// RegisterHostProcesses mounts the process list (ticket 023.1, SYS-006).
// MountIAM must run first.
func (s *Server) RegisterHostProcesses(reg *nodereg.Registry, svc *hostprocesses.Service) {
	if s.protected == nil {
		panic("api: RegisterHostProcesses called before MountIAM")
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
	s.handle(s.protected, base, Operation{Method: "GET", Path: base + "/nodes/{id}/processes", ID: "listNodeProcesses",
		Auth: true, Tag: "nodes", Permission: "host:read on the node",
		Summary:   "processes on the host, busiest first, read now by the privileged executor; name is the program and for an interpreter its script, never other arguments; a value the host did not give is null; skipped counts processes left out because the list would be too long, kernelThreads those that are only counted; protection says why a process is not touched from here; ending one or changing its priority goes through a change plan of kind host.process with params nodeId, pid, startTicks, bootId, verb (terminate, kill or priority) and, for priority, nice; report is null and error says why and when if the host could not be read",
		Responses: []Response{{Status: 200, Body: hostProcessesResponse{}}}}, s.RequireScoped(iam.ActionHostRead, nodeScope), func(c *gin.Context) {
		n, err := reg.GetNode(c.Request.Context(), c.Param("id"))
		if err != nil {
			fail(c, CodeInternal, "internal error")
			return
		}
		r, err := svc.View(c.Request.Context(), n.Fingerprint)
		var f *hostunits.Failure
		switch {
		case err == nil, errors.As(err, &f):
			c.JSON(http.StatusOK, hostProcessesResponse{Report: r, Error: f})
		case c.Request.Context().Err() != nil:
		default:
			slog.Error("processes read failed", "node", c.Param("id"), "error", err)
			fail(c, CodeInternal, "internal error")
		}
	})
}
