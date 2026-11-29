package api

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
)

// platformStateResponse is what the screen needs to show the degradation
// bar (addendum 03 機制四, ROB-004) before a write is refused.
type platformStateResponse struct {
	Degraded bool `json:"degraded"`
	// Mode is "" when not degraded, otherwise the degraded mode
	// ("database-read-only", "data-disk-low", …).
	Mode string `json:"mode"`
	// Writable is false while every state-changing request is refused
	// (database-read-only). In other modes changes to existing resources go
	// through and only new work is restricted to AllowedJobKinds.
	Writable bool `json:"writable"`
	// AllowedJobKinds are the job kinds still accepted while degraded.
	AllowedJobKinds []string `json:"allowedJobKinds"`
}

// mountPlatformState adds GET /management/v1/platform-state for every
// signed-in account: whether the platform is degraded is not a secret from
// someone who is about to be refused because of it.
func (s *Server) mountPlatformState() {
	const base = "/management/v1"
	s.handle(s.protected, base, Operation{Method: "GET", Path: base + "/platform-state", ID: "getPlatformState", Tag: "platform", Auth: true,
		Summary:    "whether the platform is degraded, in which mode, and whether changes are accepted at all",
		Permission: "any signed-in account",
		Responses:  []Response{{Status: 200, Body: platformStateResponse{}}}}, func(c *gin.Context) {
		out := platformStateResponse{Writable: true, AllowedJobKinds: []string{}}
		if s.platform != nil {
			if d := s.platform(); d != nil {
				out.Degraded, out.Mode = true, d.Mode
				out.Writable = d.Mode != PlatformDBReadOnly
				if d.AllowKinds != nil {
					out.AllowedJobKinds = d.AllowKinds
				}
			}
		}
		c.JSON(http.StatusOK, out)
	})
}

// SetOwnMachineID tells the server the machine-id of the host it runs on, so
// a node can be recognised as that same host. Empty means it is not known.
func (s *Server) SetOwnMachineID(id string) { s.ownMachineID = strings.TrimSpace(id) }
