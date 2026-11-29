package api

import (
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
	"github.com/HazelnutParadise/hazelminx/core/internal/projects"
)

// Search (UI-004): one query over the resources the caller may read. Every
// candidate goes through the same permission check as its own list before
// its text is looked at, so a name, a tag, an address or an ID that is out
// of the caller's reach answers exactly like one that does not exist.
const (
	searchMaxQuery     = 100
	searchDefaultLimit = 20
	searchMaxLimit     = 50

	SearchKindNode        = "node"
	SearchKindProject     = "project"
	SearchKindEnvironment = "environment"
)

// SearchStatus is the state shown next to a result. Current is false when
// the state is the last one Core saw rather than what holds now (the host
// is not answering); ObservedAt is when it was seen, null when never.
type SearchStatus struct {
	State      string     `json:"state"`
	Current    bool       `json:"current"`
	ObservedAt *time.Time `json:"observedAt"`
}

// SearchHost is what a host's status pill is made of. The screen derives the
// pill from these with the rule it uses for the host list, so a search result
// and the list never disagree about one host.
type SearchHost struct {
	State             string `json:"state"`
	Maintenance       bool   `json:"maintenance"`
	RevocationPending bool   `json:"revocationPending"`
	Connection        string `json:"connection"`
}

// SearchResult is one resource that matched.
type SearchResult struct {
	Kind  string `json:"kind"`
	ID    string `json:"id"`
	Title string `json:"title"`
	// Detail is a second line: the host name of a node, the display name of
	// a project.
	Detail string `json:"detail,omitempty"`
	// ProjectID is set for an environment.
	ProjectID string        `json:"projectId,omitempty"`
	Status    *SearchStatus `json:"status,omitempty"`
	// Host is set for a node.
	Host *SearchHost `json:"host,omitempty"`
}

type searchResponse struct {
	Query   string         `json:"query"`
	Results []SearchResult `json:"results"`
	// Truncated: more resources matched than limit.
	Truncated bool `json:"truncated"`
}

type searchRoutes struct {
	reg *nodereg.Registry
	prj *projects.Service
}

// MountSearch adds GET /management/v1/search. MountIAM must run first.
func (s *Server) MountSearch(reg *nodereg.Registry, prj *projects.Service) {
	if s.protected == nil {
		panic("api: MountSearch called before MountIAM; search must not be unauthenticated")
	}
	const base = "/management/v1"
	h := &searchRoutes{reg: reg, prj: prj}
	s.handle(s.protected, base, Operation{Method: "GET", Path: base + "/search", ID: "search", Tag: "search", Auth: true,
		Summary: "hosts, projects and environments whose name, host name, tag, address or ID contains q; " +
			"only what the caller may read is looked at, so an out-of-reach name answers like a missing one",
		Permission: "none for the call; each result needs the read permission of its own list (nodes:read on the node, projects:read on the project)",
		Params: []Param{
			{Name: "q", In: "query", Required: true, Description: "text to look for, 1..100 characters after trimming; case-insensitive, no wildcards",
				Schema: jsonSchema{"type": "string", "minLength": 1, "maxLength": searchMaxQuery}},
			{Name: "limit", In: "query", Description: "at most this many results (1..50, default 20)",
				Schema: jsonSchema{"type": "integer", "minimum": 1, "maximum": searchMaxLimit}},
		},
		Responses: []Response{{Status: 200, Body: searchResponse{}}}, Errors: []string{CodeValidationFailed}}, h.search)
}

func searchInvalid(c *gin.Context, field, msg string) {
	e := newError(CodeValidationFailed, "invalid search request")
	e.Fields = []FieldError{{Field: field, Message: msg}}
	respond(c, e)
}

func (h *searchRoutes) search(c *gin.Context) {
	p := Principal(c)
	query := c.Request.URL.Query()
	for name, values := range query {
		if name != "q" && name != "limit" {
			searchInvalid(c, name, "unknown parameter")
			return
		}
		// One value each: with two, which one was searched would be a guess.
		if len(values) > 1 {
			searchInvalid(c, name, "given more than once")
			return
		}
	}
	q := strings.TrimSpace(query.Get("q"))
	if q == "" || utf8.RuneCountInString(q) > searchMaxQuery {
		searchInvalid(c, "q", "1 to 100 characters")
		return
	}
	limit := searchDefaultLimit
	if raw := query.Get("limit"); raw != "" || query.Has("limit") {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > searchMaxLimit {
			searchInvalid(c, "limit", "an integer from 1 to 50")
			return
		}
		limit = n
	}
	needle := strings.ToLower(q)
	has := func(fields ...string) bool {
		for _, f := range fields {
			if strings.Contains(strings.ToLower(f), needle) {
				return true
			}
		}
		return false
	}
	ctx := c.Request.Context()
	var out []SearchResult

	if h.reg != nil {
		nodes, err := h.reg.ListNodes(ctx, nodereg.NodeFilter{})
		if err != nil {
			respond(c, newError(CodeInternal, "search failed"))
			return
		}
		var hits []SearchResult
		for _, n := range nodes {
			// Permission first: a host out of reach is never compared with the query.
			if !iam.Authorize(p, iam.ActionNodesRead, nodeScopeOf(n.ID)) {
				continue
			}
			fields := append([]string{n.Name, n.Hostname, n.ID, n.Group, n.Connection.RemoteAddr}, n.Tags...)
			if !has(fields...) {
				continue
			}
			hits = append(hits, SearchResult{Kind: SearchKindNode, ID: n.ID, Title: n.Name, Detail: n.Hostname,
				Status: &SearchStatus{State: n.Connection.State, Current: n.Connection.State == nodereg.ConnOnline, ObservedAt: n.Connection.LastContactAt},
				Host: &SearchHost{State: n.State, Maintenance: n.Maintenance.Enabled, Connection: n.Connection.State,
					RevocationPending: n.Revocation != nil && n.Revocation.Pending}})
		}
		sort.SliceStable(hits, func(i, j int) bool { return hits[i].Title < hits[j].Title })
		out = append(out, hits...)
	}

	if h.prj != nil {
		all, err := h.prj.ListProjects(ctx)
		if err != nil {
			respond(c, newError(CodeInternal, "search failed"))
			return
		}
		// One read for every environment, not one per project: a search runs on each pause in typing.
		envs, err := h.prj.ListAllEnvironments(ctx)
		if err != nil {
			respond(c, newError(CodeInternal, "search failed"))
			return
		}
		can := visibleProjects(p)
		names := map[string]string{}
		var prjHits, envHits []SearchResult
		for _, pr := range all {
			if !can(pr.ID) {
				continue
			}
			names[pr.ID] = pr.Name
			if has(pr.Name, pr.DisplayName, pr.ID) {
				prjHits = append(prjHits, SearchResult{Kind: SearchKindProject, ID: pr.ID, Title: pr.Name, Detail: pr.DisplayName})
			}
		}
		for _, e := range envs {
			// An environment is read through its project: out of reach when the project is.
			name, ok := names[e.ProjectID]
			if !ok {
				continue
			}
			title := name + " / " + e.Name
			if has(e.Name, e.ID, title) {
				envHits = append(envHits, SearchResult{Kind: SearchKindEnvironment, ID: e.ID, ProjectID: e.ProjectID, Title: title})
			}
		}
		sort.SliceStable(prjHits, func(i, j int) bool { return prjHits[i].Title < prjHits[j].Title })
		sort.SliceStable(envHits, func(i, j int) bool { return envHits[i].Title < envHits[j].Title })
		out = append(append(out, prjHits...), envHits...)
	}

	res := searchResponse{Query: q, Results: out}
	if len(out) > limit {
		res.Results, res.Truncated = out[:limit], true
	}
	if res.Results == nil {
		res.Results = []SearchResult{}
	}
	c.JSON(http.StatusOK, res)
}
