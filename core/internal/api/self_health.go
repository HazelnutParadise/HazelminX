package api

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
)

// Health states of a layer or a component. Absent means there is nothing of
// that kind to be healthy: it is never reported as ok (ARC-008).
const (
	HealthOK       = "ok"
	HealthDegraded = "degraded"
	HealthDown     = "down"
	HealthAbsent   = "absent"
)

// nodeConnections lists every value the node label takes; the job label takes
// its values from jobs.States. Nothing else is ever written as a label.
var nodeConnections = []string{nodereg.ConnOnline, nodereg.ConnOffline, nodereg.ConnNeverConnected}

type componentHealth struct {
	Component string `json:"component"`
	State     string `json:"state"`
}

type layerHealth struct {
	// Layer is control, execution, proxy or storage.
	Layer      string            `json:"layer"`
	State      string            `json:"state"`
	Components []componentHealth `json:"components"`
}

type platformHealthResponse struct {
	Layers []layerHealth `json:"layers"`
}

// selfHealth is one reading of the platform's own state. A count that could
// not be read is nil, and what depends on it says degraded, not ok.
type selfHealth struct {
	degraded   bool
	dbWritable bool
	jobs       map[jobs.State]int
	nodes      map[string]int
}

func (s *Server) readSelfHealth(ctx context.Context) selfHealth {
	h := selfHealth{dbWritable: true}
	if s.platform != nil {
		if d := s.platform(); d != nil {
			h.degraded, h.dbWritable = true, d.Mode != PlatformDBReadOnly
		}
	}
	if s.jobs != nil {
		counts := map[jobs.State]int{}
		for _, st := range jobs.States {
			n, err := s.jobs.Count(ctx, jobs.ListOptions{States: []jobs.State{st}})
			if err != nil {
				counts = nil
				break
			}
			counts[st] = n
		}
		h.jobs = counts
	}
	if s.nodeCounts != nil {
		h.nodes, _ = s.nodeCounts(ctx)
	}
	return h
}

// executionState is the execution layer's state from how many agents are
// connected and how many have dropped. A node that has never connected is
// neither: with only such nodes there is no execution layer yet.
func executionState(online, offline int) string {
	switch {
	case online == 0 && offline == 0:
		return HealthAbsent
	case offline == 0:
		return HealthOK
	case online == 0:
		return HealthDown
	}
	return HealthDegraded
}

func worst(states ...string) string {
	rank := map[string]int{HealthAbsent: 0, HealthOK: 1, HealthDegraded: 2, HealthDown: 3}
	out := HealthAbsent
	for _, st := range states {
		if rank[st] > rank[out] {
			out = st
		}
	}
	return out
}

func (h selfHealth) layers(jobsMounted, nodesMounted bool) []layerHealth {
	db := HealthOK
	if !h.dbWritable {
		db = HealthDown
	}
	queue := HealthAbsent
	if jobsMounted {
		switch {
		case h.jobs == nil:
			queue = HealthDegraded
		case h.jobs[jobs.StateUnknown] > 0 || h.jobs[jobs.StateNeedsAttention] > 0:
			queue = HealthDegraded
		default:
			queue = HealthOK
		}
	}
	// This answer is being produced, so the server itself is up.
	control := []componentHealth{{"core", HealthOK}, {"database", db}, {"job_queue", queue}}
	agents := HealthAbsent
	if nodesMounted {
		if h.nodes == nil {
			agents = HealthDegraded
		} else {
			agents = executionState(h.nodes[nodereg.ConnOnline], h.nodes[nodereg.ConnOffline])
		}
	}
	return []layerHealth{
		{Layer: "control", State: worst(HealthOK, db, queue), Components: control},
		{Layer: "execution", State: agents, Components: []componentHealth{{"agents", agents}}},
		// Nothing of these two layers exists yet; their tickets replace absent
		// with a reading of their own.
		{Layer: "proxy", State: HealthAbsent, Components: []componentHealth{{"waf", HealthAbsent}, {"zentinel", HealthAbsent}}},
		{Layer: "storage", State: HealthAbsent, Components: []componentHealth{{"backup_destinations", HealthAbsent}}},
	}
}

// metricsText renders a reading in the Prometheus text format. Every label
// value comes from a fixed list in this file: no name, address or other text
// from outside is ever written (MON-010).
func (h selfHealth) metricsText() string {
	var b strings.Builder
	gauge := func(name, help string) {
		fmt.Fprintf(&b, "# HELP %s %s\n# TYPE %s gauge\n", name, help, name)
	}
	flag := func(v bool) int {
		if v {
			return 1
		}
		return 0
	}
	gauge("hazelminx_up", "1 while the HazelminX server answers.")
	b.WriteString("hazelminx_up 1\n")
	gauge("hazelminx_platform_degraded", "1 while the platform is in a degraded mode.")
	fmt.Fprintf(&b, "hazelminx_platform_degraded %d\n", flag(h.degraded))
	gauge("hazelminx_database_writable", "1 while the platform database takes writes.")
	fmt.Fprintf(&b, "hazelminx_database_writable %d\n", flag(h.dbWritable))
	if h.jobs != nil {
		gauge("hazelminx_jobs", "Jobs on record, by state.")
		for _, st := range jobs.States {
			fmt.Fprintf(&b, "hazelminx_jobs{state=%q} %d\n", string(st), h.jobs[st])
		}
	}
	if h.nodes != nil {
		gauge("hazelminx_nodes", "Enrolled nodes, by the state of their agent connection.")
		for _, c := range nodeConnections {
			fmt.Fprintf(&b, "hazelminx_nodes{connection=%q} %d\n", c, h.nodes[c])
		}
	}
	return b.String()
}

// mountSelfHealth adds what the platform reports about itself (ticket 082):
// a metrics endpoint for a scraper and the per-layer health the screen shows.
// Both read platform-wide state, so both ask for platform:read on the global
// scope; an API token of a read-only account is what a scraper uses.
func (s *Server) mountSelfHealth() {
	const base = "/management/v1"
	read := s.RequireGlobal(iam.ActionPlatformRead)
	s.handle(s.protected, base, Operation{Method: "GET", Path: base + "/metrics", ID: "getMetrics", Tag: "platform", Auth: true,
		Summary:    "the platform's own metrics in the Prometheus text format; labels take values from fixed lists only",
		Permission: "platform:read on the global scope",
		Responses:  []Response{{Status: 200, Description: "text/plain; version=0.0.4"}}}, read, func(c *gin.Context) {
		c.Header("Cache-Control", "no-store")
		c.Data(http.StatusOK, "text/plain; version=0.0.4; charset=utf-8", []byte(s.readSelfHealth(c.Request.Context()).metricsText()))
	})
	s.handle(s.protected, base, Operation{Method: "GET", Path: base + "/platform-health", ID: "getPlatformHealth", Tag: "platform", Auth: true,
		Summary:    "health of the control, execution, proxy and storage layers, each for itself; a layer with nothing installed is absent, not ok",
		Permission: "platform:read on the global scope",
		Responses:  []Response{{Status: 200, Body: platformHealthResponse{}}}}, read, func(c *gin.Context) {
		h := s.readSelfHealth(c.Request.Context())
		c.JSON(http.StatusOK, platformHealthResponse{Layers: h.layers(s.jobs != nil, s.nodeCounts != nil)})
	})
}
