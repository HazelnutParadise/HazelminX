package hostpackages

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/netguard"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// Adding and removing package sources (ticket 021.6, SYS-012). Whoever adds
// one decides whose software the host runs as root from then on, so the plan
// carries the key itself and shows its fingerprint; the host gets that key
// and never fetches one.

const (
	// SourceKind is the change plan kind, the job kind and the agent action.
	SourceKind  = "host.package-source"
	PermSources = "host.packages.sources"

	OpAdd = "add"

	checkFound = "source-found"
)

var (
	sourceName = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$`)
	sourceHost = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]{1,5})?$`)
	sourcePath = regexp.MustCompile(`^(/([A-Za-z0-9._+~-]|\$releasever|\$basearch)*)*$`)
	sourceWord = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+-]*(/[A-Za-z0-9._+-]+)*$`)
)

// NewSource is a source as the executor reads it.
type NewSource struct {
	Name string `json:"name"`
	URL  string `json:"url"`
	// Suite and Components are apt's; a dnf source has neither.
	Suite      string   `json:"suite,omitempty"`
	Components []string `json:"components,omitempty"`
	Key        string   `json:"key"`
}

// OldSource names a source that is removed.
type OldSource struct {
	Manager string `json:"manager"`
	Name    string `json:"name"`
	Digest  string `json:"digest"`
}

// SourceParams are a plan's and a job's parameters. A caller gives NodeID,
// Op and Name, and to add also the rest up to Key.
type SourceParams struct {
	NodeID string `json:"nodeId"`
	Op     string `json:"op"`
	NewSource
	Manager     string `json:"manager,omitempty"`
	Digest      string `json:"digest,omitempty"`
	Fingerprint string `json:"fingerprint,omitempty"`
}

func digestOf(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

// SourceAddBinding and SourceRemoveBinding are the values a grant is bound
// to; the executor computes the same.
func SourceAddBinding(s NewSource) string {
	return digestOf("package_source_add:" + strings.Join([]string{s.Name, s.URL, s.Suite, strings.Join(s.Components, " "), digestOf(s.Key)}, "\n"))
}

func SourceRemoveBinding(s OldSource) string {
	return digestOf("package_source_remove:" + s.Manager + ":" + s.Name + "\n" + s.Digest)
}

func parseSource(raw json.RawMessage) (SourceParams, *SigningKey, error) {
	var p SourceParams
	bad := func(m string) (SourceParams, *SigningKey, error) {
		return p, nil, fmt.Errorf("%w: %s", plans.ErrInvalid, m)
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return bad("params are nodeId, op, name, url, suite, components and key")
	}
	if p.NodeID == "" {
		return bad("nodeId is required")
	}
	if !sourceName.MatchString(p.Name) {
		return bad("name is 1 to 32 of a-z, 0-9 and -, with a letter or digit at both ends")
	}
	switch p.Op {
	case OpRemove:
		if p.URL != "" || p.Suite != "" || len(p.Components) > 0 || p.Key != "" {
			return bad("removing a source takes its name only")
		}
		return p, nil, nil
	case OpAdd:
	default:
		return bad("op is add or remove")
	}
	host, path, _ := strings.Cut(strings.TrimPrefix(p.URL, "https://"), "/")
	if !strings.HasPrefix(p.URL, "https://") || len(p.URL) > 512 || !sourceHost.MatchString(host) || !sourcePath.MatchString("/"+path) ||
		strings.Contains(path, "//") || slices.ContainsFunc(strings.Split(path, "/"), func(s string) bool { return s == "." || s == ".." }) {
		return bad("url starts with https:// and holds a host and a path of A-Z a-z 0-9 / . _ + ~ -, $releasever and $basearch; no user name")
	}
	if (p.Suite == "") != (len(p.Components) == 0) {
		return bad("an apt source has a suite and components, a dnf source neither")
	}
	for _, w := range append(slices.Clone(p.Components), p.Suite) {
		if w != "" && (len(w) > 64 || !sourceWord.MatchString(w) || strings.Contains(w, "..")) || w == "" && p.Suite != "" {
			return bad("suite and components are words such as stable or main")
		}
	}
	if len(p.Components) > 16 {
		return bad("components holds 16 words at most")
	}
	if p.Key == "" {
		return bad("key is required: a source without a signing key cannot be added")
	}
	k, err := ParseKey([]byte(p.Key))
	if err != nil {
		return bad(err.Error())
	}
	p.Key = k.Key
	return p, k, nil
}

// SourcePlanKind is the change plan for one source.
type SourcePlanKind struct{ S *Service }

func (SourcePlanKind) Name() string       { return SourceKind }
func (SourcePlanKind) Action() iam.Action { return iam.ActionHostWrite }
func (SourcePlanKind) JobKind() string    { return SourceKind }

func (k SourcePlanKind) target(ctx context.Context, raw json.RawMessage) (SourceParams, *SigningKey, hostunits.Node, plans.Target, error) {
	p, key, err := parseSource(raw)
	if err == nil && (p.Fingerprint != "" || p.Manager != "" || p.Digest != "") {
		err = fmt.Errorf("%w: params are nodeId, op, name, url, suite, components and key", plans.ErrInvalid)
	}
	if err != nil {
		return p, nil, hostunits.Node{}, plans.Target{}, err
	}
	n, t, err := k.S.target(ctx, p.NodeID)
	return p, key, n, t, err
}

// Locate names the target without asking the host (plans.Locator).
func (k SourcePlanKind) Locate(ctx context.Context, raw json.RawMessage) ([]plans.Target, error) {
	_, _, _, t, err := k.target(ctx, raw)
	return []plans.Target{t}, err
}

func (k SourcePlanKind) Draft(ctx context.Context, raw json.RawMessage) (*plans.Draft, error) {
	p, key, n, t, err := k.target(ctx, raw)
	if err != nil {
		return nil, err
	}
	d := &plans.Draft{Summary: "add package source " + p.Name + " to " + n.Name, Targets: []plans.Target{t}, RequireApproval: true}
	if p.Op == OpRemove {
		d.Summary = "remove package source " + p.Name + " from " + n.Name
	}
	check := func(id string, st plans.CheckStatus, detail string, ev ...string) {
		d.Checks = append(d.Checks, plans.Check{ID: id, Status: st, Title: id, Target: t.Key, Detail: detail, Evidence: ev})
	}
	change := func(path string, v string) {
		c := plans.Change{Target: t.Key, Path: path, Op: "add", After: v}
		if p.Op == OpRemove {
			c = plans.Change{Target: t.Key, Path: path, Op: "remove", Before: v}
		}
		d.Changes = append(d.Changes, c)
	}
	if p.Op == OpAdd {
		u, err := url.Parse(strings.NewReplacer("$releasever", "x", "$basearch", "x").Replace(p.URL))
		if err != nil {
			return nil, fmt.Errorf("%w: url cannot be read", plans.ErrInvalid)
		}
		change("domain", u.Hostname())
		change("address", p.URL)
		if p.Suite != "" {
			change("suite", p.Suite+" "+strings.Join(p.Components, " "))
		}
		now, unusable := k.S.now(), []string{}
		for _, i := range key.Keys {
			change("signing-key", i.Fingerprint)
			if !i.usable(now) {
				unusable = append(unusable, i.Fingerprint)
			}
		}
		if len(unusable) > 0 {
			check("signing-key", plans.CheckFailed, "a signing key is revoked or past its date", unusable...)
		}
		rctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		_, err = k.S.resolve(rctx, u.Hostname())
		cancel()
		switch {
		case ctx.Err() != nil:
			return nil, ctx.Err()
		case errors.Is(err, netguard.ErrAddress):
			check("address-public", plans.CheckFailed, "the address is inside a private network; the host is not sent there")
		case err != nil:
			check("address-public", plans.CheckFailed, "the host name of the address cannot be resolved")
		}
	}
	if n.State != "active" {
		check("node-active", plans.CheckFailed, "the node is "+n.State+": it takes no work")
		return d, nil
	}
	r, err := k.S.inTurn(ctx, true, n.Fingerprint, protocol.PackageQuestion{Kind: protocol.PackageQuestionSources})
	var f *hostunits.Failure
	if errors.As(err, &f) {
		check("sources-readable", plans.CheckFailed, f.Message, f.Code)
		return d, nil
	}
	if err != nil {
		return nil, err
	}
	there := r.Answer.Sources
	i := slices.IndexFunc(there.Sources, func(s protocol.PackageSource) bool { return s.Own != nil && s.Own.Name == p.Name })
	if p.Op == OpRemove {
		if i < 0 {
			check(checkFound, plans.CheckFailed, "HazelminX added no source of this name to the host; others are not removed from here")
			return d, nil
		}
		s := there.Sources[i]
		if !validOld(OldSource{there.Manager, p.Name, s.Own.Digest}) {
			check(checkFound, plans.CheckFailed, "the host's answer cannot be used", hostunits.CodeInvalidReport)
			return d, nil
		}
		change("address", s.URL)
		change("file", s.File)
		check(checkFound, plans.CheckPass, "the source is still the one that was read", there.Manager, s.Own.Digest)
		check("packages-stay", plans.CheckWarning, "packages installed from this source stay installed and get no more updates")
		return d, nil
	}
	if apt := there.Manager == "apt"; apt != (p.Suite != "") {
		why := "this host uses dnf: a source has no suite or components"
		if apt {
			why = "this host uses apt: name a suite and components"
		}
		check("fits-host", plans.CheckFailed, why)
	}
	same := func(a, b string) bool {
		return strings.EqualFold(strings.TrimRight(a, "/"), strings.TrimRight(b, "/"))
	}
	if j := slices.IndexFunc(there.Sources, func(s protocol.PackageSource) bool { return same(s.URL, p.URL) }); i >= 0 || j >= 0 {
		if i < 0 {
			i = j
		}
		check("not-there-yet", plans.CheckFailed, "the host already has a source of this name or at this address", there.Sources[i].File)
	}
	check("trusted-as-root", plans.CheckWarning,
		"from then on installs and updates may take packages from this source, and their scripts run as root; compare the fingerprint with the one its maker publishes")
	return d, nil
}

func validOld(o OldSource) bool {
	b, err := hex.DecodeString(o.Digest)
	return err == nil && len(b) == sha256.Size && o.Digest == strings.ToLower(o.Digest) && (o.Manager == "apt" || o.Manager == "dnf") && sourceName.MatchString(o.Name)
}

// Job is the host.package-source job for an approved plan.
func (k SourcePlanKind) Job(pl *plans.Plan) (jobs.SubmitRequest, error) {
	p, _, err := parseSource(pl.Params)
	if err != nil {
		return jobs.SubmitRequest{}, err
	}
	if len(pl.Targets) != 1 || pl.Targets[0].Node == "" {
		return jobs.SubmitRequest{}, fmt.Errorf("%w: the plan names no node", plans.ErrPrecheck)
	}
	if p.Op == OpRemove {
		i := slices.IndexFunc(pl.Checks, func(c plans.Check) bool { return c.ID == checkFound })
		if i < 0 || len(pl.Checks[i].Evidence) != 2 {
			return jobs.SubmitRequest{}, fmt.Errorf("%w: the plan does not say which source", plans.ErrPrecheck)
		}
		p.Manager, p.Digest = pl.Checks[i].Evidence[0], pl.Checks[i].Evidence[1]
	}
	p.Fingerprint = pl.Targets[0].Node
	b, err := json.Marshal(p)
	if err != nil {
		return jobs.SubmitRequest{}, err
	}
	// The same reservation as a package change: one package manager.
	return jobs.SubmitRequest{Kind: SourceKind, Params: b, Node: p.Fingerprint,
		Resources: []jobs.ResourceRef{{Kind: ResourceKind, ID: ResourceID, Node: p.Fingerprint}}}, nil
}

// SourceHandler runs host.package-source jobs.
type SourceHandler struct{ S *Service }

func (SourceHandler) Kind() string { return SourceKind }

func (SourceHandler) load(job *jobs.Job) (SourceParams, *jobs.StepError) {
	p, _, err := parseSource(job.Params)
	if err != nil || p.Fingerprint == "" || p.Fingerprint != job.Node || p.Op == OpRemove && !validOld(OldSource{p.Manager, p.Name, p.Digest}) {
		return p, &jobs.StepError{Code: "INVALID_PARAMS", Summary: "nothing was changed: a host.package-source job is created from a change plan", NothingChanged: true}
	}
	return p, nil
}

// Plan: one step that is never sent twice; Verify reads what became of it.
func (h SourceHandler) Plan(_ context.Context, job *jobs.Job) ([]jobs.StepSpec, error) {
	p, se := h.load(job)
	if se != nil {
		return nil, se
	}
	return []jobs.StepSpec{{Name: p.Op + " package source " + p.Name, Irreversible: true}}, nil
}

func (SourceHandler) Recheck(context.Context, *jobs.Job, *jobs.Step) error { return nil }

func (h SourceHandler) Execute(ctx context.Context, job *jobs.Job, step *jobs.Step, rep jobs.Reporter) error {
	p, se := h.load(job)
	if se != nil {
		return se
	}
	binding, params := SourceAddBinding(p.NewSource), map[string]any{"source": p.NewSource}
	if p.Op == OpRemove {
		o := OldSource{p.Manager, p.Name, p.Digest}
		binding, params = SourceRemoveBinding(o), map[string]any{"remove": o}
	}
	subject := job.Requester
	if subject == "" {
		subject = ReadSubject
	}
	g, err := h.S.Grants.IssueBound(subject, []string{PermSources}, grantLifetime, binding)
	if err != nil {
		return &jobs.StepError{Code: "GRANT_FAILED", Summary: "cannot issue the executor grant: " + err.Error(), NothingChanged: true}
	}
	params["grant"] = g
	_, err = h.S.Steps.Execute(ctx, job, step, rep, nodes.Action{Name: SourceKind, Version: 1, Params: params})
	var stepErr *jobs.StepError
	if errors.As(err, &stepErr) && unseen(stepErr.Code) {
		rep.Log("the executor went away before it said how the change ended; reading the sources to see")
		return nil
	}
	return err
}

func (SourceHandler) Rollback(context.Context, *jobs.Job, *jobs.Step, jobs.Reporter) error {
	return nil
}

func (h SourceHandler) Reconcile(ctx context.Context, job *jobs.Job, step *jobs.Step) (jobs.StepReport, error) {
	return Handler{h.S}.Reconcile(ctx, job, step)
}

// settled is Ask, asked again for a while when the executor is not there, as
// while it restarts.
func (s *Service) settled(ctx context.Context, fingerprint string, q protocol.PackageQuestion) (*protocol.PackagesReport, error) {
	grace, poll := s.ReadGrace, s.Poll
	if grace <= 0 {
		grace = DefaultReadGrace
	}
	if poll <= 0 {
		poll = 3 * time.Second
	}
	for start := time.Now(); ; {
		r, err := s.Ask(ctx, fingerprint, q)
		var f *hostunits.Failure
		if err == nil || !errors.As(err, &f) || f.Code == hostunits.CodeNodeOffline || time.Since(start) >= grace {
			return r, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(poll):
		}
	}
}

// Verify reads the host's sources again: the job succeeds on what is there.
func (h SourceHandler) Verify(ctx context.Context, job *jobs.Job) (jobs.CompletionReport, error) {
	p, se := h.load(job)
	if se != nil {
		return jobs.CompletionReport{}, se
	}
	c := jobs.Check{Name: "source-as-planned", Required: true}
	r, err := h.S.settled(ctx, p.Fingerprint, protocol.PackageQuestion{Kind: protocol.PackageQuestionSources})
	var f *hostunits.Failure
	switch {
	case ctx.Err() != nil, errors.As(err, &f) && f.Code == hostunits.CodeNodeOffline:
		return jobs.CompletionReport{}, jobs.ErrDisconnected
	case err != nil:
		c.Detail = "the host's sources could not be read after the change: " + err.Error()
	default:
		l := r.Answer.Sources.Sources
		i := slices.IndexFunc(l, func(s protocol.PackageSource) bool { return s.Own != nil && s.Own.Name == p.Name })
		switch {
		case p.Op == OpRemove:
			if c.Passed = i < 0; !c.Passed {
				c.Detail = "the source is still set up in " + l[i].File
			} else {
				c.Detail = "the host no longer has this source or its key"
			}
		case i < 0:
			c.Detail = "the host does not have this source"
		case l[i].Trust != "verified":
			c.Detail = "the source is there, but its index was not checked with its key; remove it and add it again"
		default:
			c.Passed, c.Detail = true, "the source is in "+l[i].File+" and its index was checked with its key"
		}
	}
	return jobs.CompletionReport{Checks: []jobs.Check{c}}, nil
}
