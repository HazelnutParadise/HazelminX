package api

import (
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostpackages"
	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodereg"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// Operating system packages of a host (ticket 021.3, SYS-002).

// hostPackagesReport is T with when the host was asked. Report is null when
// the host could not be read; Error says why.
type hostPackagesReport[T any] struct {
	Report      *T                 `json:"report"`
	CollectedAt *time.Time         `json:"collectedAt"`
	Error       *hostunits.Failure `json:"error"`
}

type (
	hostPackageUpdatesResponse hostPackagesReport[protocol.PackageUpdates]
	hostPackageSearchResponse  hostPackagesReport[protocol.PackageSearch]
	hostPackageDetailResponse  hostPackagesReport[protocol.PackageDetail]
	hostPackageSourcesResponse hostPackagesReport[protocol.PackageSources]
)

// hostPackageKeyRequest holds one of the two.
type hostPackageKeyRequest struct {
	URL string `json:"url,omitempty"`
	Key string `json:"key,omitempty"`
}

// RegisterHostPackages mounts the package routes. MountIAM must run first.
func (s *Server) RegisterHostPackages(reg *nodereg.Registry, svc *hostpackages.Service) {
	if s.protected == nil {
		panic("api: RegisterHostPackages called before MountIAM")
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
	// view answers with body(answer, when, why not).
	view := func(q protocol.PackageQuestion, body func(protocol.PackageAnswer, *time.Time, *hostunits.Failure) any) gin.HandlerFunc {
		return func(c *gin.Context) {
			q := q
			value := c.Query("q")
			switch q.Kind {
			case protocol.PackageQuestionSearch:
				if !hostpackages.ValidQuery(value) {
					fail(c, CodeValidationFailed, "q is 1 to 5 words of at least 2 characters from A-Z a-z 0-9 + . _ -, 64 characters at most")
					return
				}
				q.Query = strings.Join(strings.Fields(value), " ")
			case protocol.PackageQuestionShow:
				if q.Name = c.Param("name"); !hostpackages.ValidName(q.Name) {
					fail(c, CodeValidationFailed, "name must be a package name such as openssl")
					return
				}
			}
			n, err := reg.GetNode(c.Request.Context(), c.Param("id"))
			if err != nil {
				fail(c, CodeInternal, "internal error")
				return
			}
			r, err := svc.View(c.Request.Context(), n.Fingerprint, q)
			var f *hostunits.Failure
			switch {
			case err == nil:
				at := r.CollectedAt.UTC()
				c.JSON(http.StatusOK, body(r.Answer, &at, nil))
			case errors.As(err, &f):
				c.JSON(http.StatusOK, body(protocol.PackageAnswer{}, nil, f))
			case c.Request.Context().Err() != nil:
			default:
				slog.Error("packages read failed", "node", c.Param("id"), "question", q.Kind, "error", err)
				fail(c, CodeInternal, "internal error")
			}
		}
	}
	mount := func(path, id, summary string, params []Param, res any, h gin.HandlerFunc) {
		s.handle(s.protected, base, Operation{Method: "GET", Path: base + "/nodes/{id}/packages" + path, ID: id, Auth: true, Tag: "nodes",
			Permission: "host:read on the node", Summary: summary + "; report is null and error says why and when if the host could not be read",
			Params: params, Responses: []Response{{Status: 200, Body: res}}}, s.RequireScoped(iam.ActionHostRead, nodeScope), h)
	}
	mount("/updates", "listNodePackageUpdates",
		"packages with a newer version, from the package lists the host fetched last (listsRefreshedAt; null: never, or the manager does not say); security is what the source says, never guessed from a name; installing, updating and removing go through a change plan of kind host.packages with params nodeId and change (op install, upgrade or remove with names, or upgrade_all or upgrade_security), and optionally when: window to begin in the host's maintenance window",
		nil, hostPackageUpdatesResponse{}, view(protocol.PackageQuestion{Kind: protocol.PackageQuestionUpdates},
			func(a protocol.PackageAnswer, at *time.Time, f *hostunits.Failure) any {
				return hostPackageUpdatesResponse{a.Updates, at, f}
			}))
	mount("/search", "searchNodePackages", "packages whose name or summary matches every word, installed or not; more means the list was cut",
		[]Param{{Name: "q", In: "query", Required: true, Description: "1 to 5 words", Schema: jsonSchema{"type": "string", "minLength": 2, "maxLength": 64}}},
		hostPackageSearchResponse{}, view(protocol.PackageQuestion{Kind: protocol.PackageQuestionSearch},
			func(a protocol.PackageAnswer, at *time.Time, f *hostunits.Failure) any {
				return hostPackageSearchResponse{a.Search, at, f}
			}))
	mount("/sources", "listNodePackageSources", "where the host's packages come from and whether each source's signature is checked; user names and passwords are left out of addresses",
		nil, hostPackageSourcesResponse{}, view(protocol.PackageQuestion{Kind: protocol.PackageQuestionSources},
			func(a protocol.PackageAnswer, at *time.Time, f *hostunits.Failure) any {
				return hostPackageSourcesResponse{a.Sources, at, f}
			}))
	s.handle(s.protected, base, Operation{Method: "POST", Path: base + "/nodes/{id}/packages/source-key", ID: "readNodePackageSourceKey", Auth: true, Tag: "nodes",
		Permission: "host:write on the node",
		Summary: "read a package source's signing key, from url (https, public addresses only) or as key (PGP public key, armored), to show its fingerprints before trusting it; " +
			"nothing is kept and the host is not asked; adding and removing a source go through a change plan of kind host.package-source with params nodeId, op (add or remove) and name, and to add also url, key as answered here and for apt suite and components",
		Request: hostPackageKeyRequest{}, Responses: []Response{{Status: 200, Body: hostpackages.SigningKey{}}},
		Errors: []string{CodeTooManyAttempts}}, s.RequireScoped(iam.ActionHostWrite, nodeScope), func(c *gin.Context) {
		var in hostPackageKeyRequest
		if !bindJSON(c, &in, "body must be JSON with url or key") {
			return
		}
		if (in.URL == "") == (in.Key == "") {
			fail(c, CodeValidationFailed, "give either url or key")
			return
		}
		var k *hostpackages.SigningKey
		var err error
		if in.URL != "" {
			k, err = svc.FetchKey(c.Request.Context(), in.URL)
		} else {
			k, err = hostpackages.ParseKey([]byte(in.Key))
		}
		var f *hostunits.Failure
		switch {
		case err == nil:
			c.JSON(http.StatusOK, k)
		case errors.Is(err, hostpackages.ErrKey):
			fail(c, CodeValidationFailed, err.Error())
		case errors.As(err, &f):
			e := newError(CodeTooManyAttempts, "other keys are being fetched; try again in a moment")
			e.RetryAfter = 5
			c.Header("Retry-After", "5")
			respond(c, e)
		case c.Request.Context().Err() != nil:
		default:
			slog.Error("signing key read failed", "error", err)
			fail(c, CodeInternal, "internal error")
		}
	})
	mount("/by-name/{name}", "getNodePackage", "one package: installed version, the versions the sources offer and what it depends on",
		nil, hostPackageDetailResponse{}, view(protocol.PackageQuestion{Kind: protocol.PackageQuestionShow},
			func(a protocol.PackageAnswer, at *time.Time, f *hostunits.Failure) any {
				return hostPackageDetailResponse{a.Detail, at, f}
			}))
}
