// Package hostpackages reads a host's operating system packages and installs,
// updates and removes them (ticket 021.3, SYS-002). Reading is live: nothing
// is stored. A change goes through a change plan made from the package
// manager's own simulation. The job's grant is computed from the packages and
// versions the plan shows, so nothing else than what was approved can run.
package hostpackages

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/netguard"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

const (
	// Kind is the change plan kind, the job kind and the agent action.
	Kind = "host.packages"
	// ResourceKind and ResourceID are what a job reserves: a host has one
	// package database.
	ResourceKind = "host-packages"
	ResourceID   = "all"

	PermRead   = "host.packages.read"
	PermManage = "host.packages.manage"
	// ReadSubject is who the read grants are issued to.
	ReadSubject = "system:packages"

	OpInstall    = "install"
	OpUpgrade    = "upgrade"
	OpUpgradeAll = "upgrade_all"
	OpRemove     = "remove"
	// OpUpgradeSecurity is Core's alone: the plan turns it into an upgrade
	// of the packages the host says have a security update.
	OpUpgradeSecurity = "upgrade_security"

	// WhenWindow puts a change off to the host's maintenance window.
	WhenWindow = "window"

	// checkSecurity is the plan check that lists the packages an
	// OpUpgradeSecurity stands for.
	checkSecurity = "security-updates"

	// The executor's limits: packages named in a change, in its plan.
	maxNames = 1000
	maxPlan  = 3000
	// maxPlanBytes keeps the step below the 1 MiB an agent reads.
	maxPlanBytes = 512 << 10

	// readTimeout bounds one reading. The package manager may fetch its lists
	// first; the executor gives each of its commands three minutes.
	readTimeout = 4 * time.Minute
	// At once on one host: readings for people looking, and simulations for
	// plans. They wait for a turn apart, so neither holds up the other.
	maxViews, maxDrafts = 2, 2
	// Signing keys fetched at once for the whole server.
	maxFetches = 4
	slotWait   = 20 * time.Second
	// grantLifetime covers the way to the executor, which checks the grant
	// before it waits for the package manager's lock.
	grantLifetime = 5 * time.Minute

	// DefaultWait is how long Verify waits for a change still running: the
	// executor's own wait for the lock and the change, and some room.
	DefaultWait = 70 * time.Minute
	// DefaultReadGrace is how long the packages may be unreadable meanwhile,
	// as while the executor restarts.
	DefaultReadGrace = 3 * time.Minute
)

// Codes the agent reports when nobody saw how the change ended.
const (
	codeWentAway    = "EXECUTOR_WENT_AWAY"
	codeUnreachable = "EXECUTOR_UNREACHABLE"
)

// Hub asks an agent (nodes.Hub).
type Hub interface {
	RequestPackages(ctx context.Context, fingerprint string, grant protocol.ExecutorGrant, q protocol.PackageQuestion) (*protocol.PackagesReport, error)
}

// Service holds what the API, the plan kind and the job handler share.
type Service struct {
	Node   func(ctx context.Context, id string) (hostunits.Node, error)
	Hub    Hub
	Grants hostunits.Grants
	Steps  hostunits.Steps
	// Wait, ReadGrace and Poll are Verify's; zero means the defaults and
	// three seconds.
	Wait, ReadGrace, Poll time.Duration
	// Now is the clock maintenance windows go by; nil is time.Now.
	Now func() time.Time

	// KeyTransport and Resolve are for tests; nil reaches public addresses
	// only.
	KeyTransport http.RoundTripper
	Resolve      func(ctx context.Context, host string) ([]netip.Addr, error)

	once                   sync.Once
	views, drafts, fetches *hostunits.Slots
}

var (
	packageName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9+._-]{0,127}(:[a-z0-9]{2,16})?$`)
	version     = regexp.MustCompile(`^[!-~]{1,128}$`)
	searchWord  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9+._-]+$`)
)

// ValidName: shaped like a package name. The executor checks again. To apt a
// final "-" means "remove".
func ValidName(s string) bool {
	name, arch, _ := strings.Cut(s, ":")
	return len(s) <= 128 && packageName.MatchString(s) && !strings.HasSuffix(name, "-") && !slices.Contains([]string{"any", "all", "native"}, arch)
}

// ValidQuery: one to five words the executor searches for.
func ValidQuery(s string) bool {
	words := strings.Fields(s)
	return len(s) <= 64 && len(words) >= 1 && len(words) <= 5 && !slices.ContainsFunc(words, func(w string) bool { return !searchWord.MatchString(w) })
}

func readFailure(ctx context.Context, err error) error {
	var unavailable *nodes.PackagesUnavailableError
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case errors.Is(err, nodes.ErrNodeOffline), errors.Is(err, nodes.ErrSessionClosed):
		return hostunits.NewFailure(hostunits.CodeNodeOffline, "the node's agent is not connected")
	case errors.Is(err, nodes.ErrPackagesUnsupported):
		return hostunits.NewFailure(hostunits.CodeAgentUnsupported, "the node's agent is too old for this; update it")
	case errors.As(err, &unavailable):
		return hostunits.NewFailure(unavailable.Code, unavailable.Message)
	default:
		return hostunits.NewFailure(hostunits.CodeNoAnswer, "the node did not answer in time")
	}
}

// Ask asks the node one question. A node that could not be read is a
// *hostunits.Failure.
func (s *Service) Ask(ctx context.Context, fingerprint string, q protocol.PackageQuestion) (*protocol.PackagesReport, error) {
	g, err := s.Grants.Issue(ReadSubject, []string{PermRead}, readTimeout+time.Minute)
	if err != nil {
		return nil, err
	}
	rctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	r, err := s.Hub.RequestPackages(rctx, fingerprint, g, q)
	if err != nil {
		return nil, readFailure(ctx, err)
	}
	// The report comes from the node: it must answer what was asked.
	a := r.Answer
	if got := map[string]bool{protocol.PackageQuestionUpdates: a.Updates != nil, protocol.PackageQuestionSearch: a.Search != nil,
		protocol.PackageQuestionShow: a.Detail != nil, protocol.PackageQuestionSources: a.Sources != nil,
		protocol.PackageQuestionSimulate: a.Simulation != nil, protocol.PackageQuestionState: a.State != nil}; !got[q.Kind] {
		return nil, hostunits.NewFailure(hostunits.CodeInvalidReport, "the node answered something else than what was asked")
	}
	return r, nil
}

// View is Ask for people looking at a page, at most maxViews at a time per
// host.
func (s *Service) View(ctx context.Context, fingerprint string, q protocol.PackageQuestion) (*protocol.PackagesReport, error) {
	return s.inTurn(ctx, false, fingerprint, q)
}

func (s *Service) start() {
	s.views = &hostunits.Slots{Max: maxViews, Wait: slotWait}
	s.drafts = &hostunits.Slots{Max: maxDrafts, Wait: slotWait}
	s.fetches = &hostunits.Slots{Max: maxFetches, Wait: slotWait}
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Service) resolve(ctx context.Context, host string) ([]netip.Addr, error) {
	if s.Resolve != nil {
		return s.Resolve(ctx, host)
	}
	return netguard.ResolvePublic(ctx, host)
}

func (s *Service) inTurn(ctx context.Context, draft bool, fingerprint string, q protocol.PackageQuestion) (*protocol.PackagesReport, error) {
	s.once.Do(s.start)
	slots := s.views
	if draft {
		slots = s.drafts
	}
	release, err := slots.Take(ctx, fingerprint)
	if err != nil {
		return nil, err
	}
	defer release()
	return s.Ask(ctx, fingerprint, q)
}

// Steps are the packages and versions of a change, as the executor reads
// them.
type Steps struct {
	Install []protocol.PackageStep `json:"install"`
	Upgrade []protocol.PackageStep `json:"upgrade"`
	Remove  []protocol.PackageStep `json:"remove"`
}

func text(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// steps checks and orders them like the executor: by name, none twice.
func steps(install, upgrade, remove []protocol.PackageStep) (Steps, error) {
	out := Steps{}
	if n := len(install) + len(upgrade) + len(remove); n > maxPlan {
		return out, fmt.Errorf("the change touches %d packages, more than the %d one plan holds", n, maxPlan)
	}
	for _, g := range []struct {
		in       []protocol.PackageStep
		out      *[]protocol.PackageStep
		from, to bool
	}{{install, &out.Install, false, true}, {upgrade, &out.Upgrade, true, true}, {remove, &out.Remove, true, false}} {
		l := slices.Clone(g.in)
		for _, s := range l {
			if !ValidName(s.Name) || (s.From != nil) != g.from || (s.To != nil) != g.to ||
				(g.from && !version.MatchString(*s.From)) || (g.to && !version.MatchString(*s.To)) {
				return out, errors.New("a package without a valid name or version")
			}
		}
		key := func(a, b protocol.PackageStep) int {
			return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(text(a.From), text(b.From)), cmp.Compare(text(a.To), text(b.To)))
		}
		slices.SortFunc(l, key)
		l = slices.CompactFunc(l, func(a, b protocol.PackageStep) bool { return key(a, b) == 0 })
		if l == nil {
			l = []protocol.PackageStep{}
		}
		*g.out = l
	}
	return out, nil
}

func (s Steps) all() []protocol.PackageStep { return slices.Concat(s.Install, s.Upgrade, s.Remove) }

// Binding is the value a grant for one change is bound to; the executor
// computes the same from the action it is asked to run.
func Binding(c protocol.PackageChange, s Steps) string {
	var b strings.Builder
	b.WriteString("package_apply:" + c.Op)
	for _, n := range c.Names {
		b.WriteString(" " + n)
	}
	for _, p := range s.Install {
		b.WriteString("\n+ " + p.Name + " " + text(p.To))
	}
	for _, p := range s.Upgrade {
		b.WriteString("\n~ " + p.Name + " " + text(p.From) + " " + text(p.To))
	}
	for _, p := range s.Remove {
		b.WriteString("\n- " + p.Name + " " + text(p.From))
	}
	sum := sha256.Sum256([]byte(b.String()))
	return hex.EncodeToString(sum[:])
}

// Params are a plan's and a job's parameters. A caller gives NodeID, Change
// and When; the others are filled in when the plan becomes a job.
type Params struct {
	NodeID string                 `json:"nodeId"`
	Change protocol.PackageChange `json:"change"`
	// When is empty for "once approved and executed", or WhenWindow.
	When        string `json:"when,omitempty"`
	Steps       *Steps `json:"steps,omitempty"`
	Fingerprint string `json:"fingerprint,omitempty"`
}

func parse(raw json.RawMessage) (Params, error) {
	var p Params
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return p, fmt.Errorf("%w: params are nodeId and change", plans.ErrInvalid)
	}
	c := p.Change
	switch c.Op {
	case OpInstall, OpUpgrade, OpRemove:
		if len(c.Names) == 0 || len(c.Names) > maxNames {
			return p, fmt.Errorf("%w: change.names holds 1 to %d packages", plans.ErrInvalid, maxNames)
		}
	case OpUpgradeAll, OpUpgradeSecurity:
		if len(c.Names) != 0 {
			return p, fmt.Errorf("%w: %s names no packages", plans.ErrInvalid, c.Op)
		}
	default:
		return p, fmt.Errorf("%w: change.op is install, upgrade, upgrade_all, upgrade_security or remove", plans.ErrInvalid)
	}
	if p.When != "" && p.When != WhenWindow {
		return p, fmt.Errorf("%w: when is left out or %q", plans.ErrInvalid, WhenWindow)
	}
	seen := map[string]bool{}
	for _, n := range c.Names {
		if !ValidName(n) || seen[n] {
			return p, fmt.Errorf("%w: change.names holds package names, none twice", plans.ErrInvalid)
		}
		seen[n] = true
	}
	if p.NodeID == "" {
		return p, fmt.Errorf("%w: nodeId is required", plans.ErrInvalid)
	}
	return p, nil
}

func describe(c protocol.PackageChange) string {
	if c.Op == OpUpgradeAll {
		return "install all updates"
	}
	if c.Op == OpUpgradeSecurity {
		return "install security updates"
	}
	verb := map[string]string{OpInstall: "install ", OpUpgrade: "update ", OpRemove: "remove "}[c.Op]
	if len(c.Names) > 3 {
		return fmt.Sprintf("%s%s and %d more", verb, strings.Join(c.Names[:3], ", "), len(c.Names)-3)
	}
	return verb + strings.Join(c.Names, ", ")
}

// PlanKind is the change plan for one package change.
type PlanKind struct{ S *Service }

func (PlanKind) Name() string       { return Kind }
func (PlanKind) Action() iam.Action { return iam.ActionHostWrite }
func (PlanKind) JobKind() string    { return Kind }

func (k PlanKind) target(ctx context.Context, raw json.RawMessage) (Params, hostunits.Node, plans.Target, error) {
	p, err := parse(raw)
	if err == nil && (p.Fingerprint != "" || p.Steps != nil) {
		err = fmt.Errorf("%w: params are nodeId and change", plans.ErrInvalid)
	}
	if err != nil {
		return p, hostunits.Node{}, plans.Target{}, err
	}
	n, t, err := k.S.target(ctx, p.NodeID)
	return p, n, t, err
}

// target is the host's package database.
func (s *Service) target(ctx context.Context, node string) (hostunits.Node, plans.Target, error) {
	n, err := s.Node(ctx, node)
	if errors.Is(err, hostunits.ErrNoNode) {
		return n, plans.Target{}, fmt.Errorf("%w: no such node", plans.ErrNotFound)
	}
	if err != nil {
		return n, plans.Target{}, err
	}
	return n, plans.Target{Key: ResourceKind + ":" + n.ID, Kind: ResourceKind, ID: n.ID, Name: n.Name, Node: n.Fingerprint, NodeName: n.Name,
		Scope: iam.Scope{Kind: iam.ScopeNode, ID: n.ID}, Version: 1}, nil
}

// Locate names the target without asking the host (plans.Locator).
func (k PlanKind) Locate(ctx context.Context, raw json.RawMessage) ([]plans.Target, error) {
	_, _, t, err := k.target(ctx, raw)
	return []plans.Target{t}, err
}

// Draft has the host's package manager work out the change and shows every
// package it touches. What the executor would refuse is a failed check here;
// it decides again when the job runs.
func (k PlanKind) Draft(ctx context.Context, raw json.RawMessage) (*plans.Draft, error) {
	p, n, t, err := k.target(ctx, raw)
	if err != nil {
		return nil, err
	}
	d := &plans.Draft{Summary: describe(p.Change) + " on " + n.Name, Targets: []plans.Target{t}, RequireApproval: true}
	check := func(id string, st plans.CheckStatus, detail string, ev ...string) {
		d.Checks = append(d.Checks, plans.Check{ID: id, Status: st, Title: id, Target: t.Key, Detail: detail, Evidence: ev})
	}
	if n.State != "active" {
		check("node-active", plans.CheckFailed, "the node is "+n.State+": it takes no work")
		return d, nil
	}
	if p.When == WhenWindow {
		if n.Window == nil {
			check("maintenance-window", plans.CheckFailed, "this host has no maintenance window; set one first")
			return d, nil
		}
		span, ok := n.Window.Current(k.S.now())
		if !ok {
			check("maintenance-window", plans.CheckFailed, "the host's maintenance window never opens; set it again")
			return d, nil
		}
		d.Schedule = &plans.Schedule{NotBefore: span.From, NotAfter: span.Until, TimeZone: n.Window.TimeZone}
		check("maintenance-window", plans.CheckPass, "begins in this window or not at all; once begun, it runs to its end")
	}
	// ask reports the failure as a check; a nil answer without an error
	// means the draft ends there.
	ask := func(q protocol.PackageQuestion) (*protocol.PackageAnswer, error) {
		r, err := k.S.inTurn(ctx, true, n.Fingerprint, q)
		var f *hostunits.Failure
		if errors.As(err, &f) {
			check("simulated", plans.CheckFailed, f.Message, f.Code)
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		return &r.Answer, nil
	}
	change, secured := p.Change, map[string]bool{}
	if change.Op == OpUpgradeSecurity {
		a, err := ask(protocol.PackageQuestion{Kind: protocol.PackageQuestionUpdates})
		if a == nil {
			return d, err
		}
		var names []string
		for _, u := range a.Updates.Updates {
			if u.Security && !secured[u.Name] {
				secured[u.Name] = true
				names = append(names, u.Name)
			}
		}
		slices.Sort(names)
		switch {
		case len(names) == 0:
			check("something-to-do", plans.CheckFailed, "the host reports no security update in the package lists it has")
			return d, nil
		case len(names) > maxNames, slices.ContainsFunc(names, func(s string) bool { return !ValidName(s) }):
			check("simulated", plans.CheckFailed, "the host's list of updates cannot be used", hostunits.CodeInvalidReport)
			return d, nil
		}
		change = protocol.PackageChange{Op: OpUpgrade, Names: names}
		check(checkSecurity, plans.CheckPass, "the packages the host's sources mark as security updates", names...)
	}
	answer, err := ask(protocol.PackageQuestion{Kind: protocol.PackageQuestionSimulate, Change: &change})
	if answer == nil {
		return d, err
	}
	sim := answer.Simulation
	st, err := steps(sim.Install, sim.Upgrade, sim.Remove)
	if err != nil {
		check("simulated", plans.CheckFailed, "the host's answer cannot be used: "+err.Error(), hostunits.CodeInvalidReport)
		return d, nil
	}
	d.Changes = changes(t.Key, st)
	if b, _ := json.Marshal(st); len(b) > maxPlanBytes {
		check("size", plans.CheckFailed, "the change is too big for one plan; name fewer packages")
	}
	if len(d.Changes) == 0 {
		check("something-to-do", plans.CheckFailed, "the host is already so: no package would change")
		return d, nil
	}
	if sim.Refusal != nil {
		check("allowed", plans.CheckFailed, *sim.Refusal)
	}
	download, disk := "unknown", "unknown"
	var ev []string
	if sim.DownloadBytes != nil {
		download = fmt.Sprintf("%d bytes", *sim.DownloadBytes)
		ev = append(ev, fmt.Sprintf("downloadBytes:%d", *sim.DownloadBytes))
	}
	if sim.DiskBytes != nil {
		disk = fmt.Sprintf("%+d bytes", *sim.DiskBytes)
		ev = append(ev, fmt.Sprintf("diskBytes:%d", *sim.DiskBytes))
	}
	check("disk-space", plans.CheckPass, "download: "+download+", disk space used afterwards: "+disk, ev...)
	var others []string
	for _, s := range st.Remove {
		if p.Change.Op != OpRemove || !slices.Contains(p.Change.Names, s.Name) {
			others = append(others, s.Name)
		}
	}
	if len(others) > 0 {
		check("removes-more", plans.CheckWarning, "packages nobody named are removed with this change", others...)
	}
	if p.Change.Op == OpUpgradeSecurity {
		var more []string
		for _, s := range slices.Concat(st.Install, st.Upgrade) {
			if !secured[s.Name] {
				more = append(more, s.Name)
			}
		}
		if len(more) > 0 {
			check("more-than-security", plans.CheckWarning, "the security updates need these packages too, which are not security updates themselves", more...)
		}
	}
	if len(sim.Reboot) > 0 {
		check("restart-needed", plans.CheckWarning, "the host has to be restarted before these take effect; this change does not restart it", sim.Reboot...)
	}
	if sim.Services == nil {
		check("services-known", plans.CheckWarning, "the host could not tell which running services use the files this change replaces")
	}
	services := slices.Clone(sim.Services)
	slices.Sort(services)
	for _, name := range slices.Compact(services) {
		d.Affected = append(d.Affected, plans.Affected{Kind: hostunits.ResourceKind, ID: n.ID + "/" + name, Name: name,
			Effect: "uses files this change replaces: the package restarts it, or it runs the old version until it is restarted", Relation: "direct"})
	}
	return d, nil
}

// changes shows every package and its versions; shown reads them back.
func changes(target string, s Steps) []plans.Change {
	var out []plans.Change
	for _, g := range []struct {
		op string
		l  []protocol.PackageStep
	}{{"add", s.Install}, {"change", s.Upgrade}, {"remove", s.Remove}} {
		for _, p := range g.l {
			c := plans.Change{Target: target, Path: p.Name, Op: g.op}
			if p.From != nil {
				c.Before = *p.From
			}
			if p.To != nil {
				c.After = *p.To
			}
			out = append(out, c)
		}
	}
	return out
}

// shown is the inverse of changes: what a job may do is what the plan shows.
func shown(l []plans.Change) (Steps, error) {
	var in, up, rm []protocol.PackageStep
	str := func(v any) *string {
		if s, ok := v.(string); ok {
			return &s
		}
		return nil
	}
	for _, c := range l {
		s := protocol.PackageStep{Name: c.Path, From: str(c.Before), To: str(c.After)}
		switch c.Op {
		case "add":
			in = append(in, s)
		case "change":
			up = append(up, s)
		case "remove":
			rm = append(rm, s)
		default:
			return Steps{}, fmt.Errorf("unknown change %q", c.Op)
		}
	}
	if len(l) == 0 {
		return Steps{}, errors.New("the plan changes nothing")
	}
	return steps(in, up, rm)
}

// Job is the host.packages job for an approved plan.
func (k PlanKind) Job(pl *plans.Plan) (jobs.SubmitRequest, error) {
	p, err := parse(pl.Params)
	if err != nil {
		return jobs.SubmitRequest{}, err
	}
	if len(pl.Targets) != 1 || pl.Targets[0].Node == "" {
		return jobs.SubmitRequest{}, fmt.Errorf("%w: the plan names no node", plans.ErrPrecheck)
	}
	st, err := shown(pl.Changes)
	if err != nil {
		return jobs.SubmitRequest{}, fmt.Errorf("%w: %v", plans.ErrPrecheck, err)
	}
	if p.Change.Op == OpUpgradeSecurity {
		i := slices.IndexFunc(pl.Checks, func(c plans.Check) bool { return c.ID == checkSecurity })
		if i < 0 || len(pl.Checks[i].Evidence) == 0 {
			return jobs.SubmitRequest{}, fmt.Errorf("%w: the plan names no security updates", plans.ErrPrecheck)
		}
		p.Change = protocol.PackageChange{Op: OpUpgrade, Names: pl.Checks[i].Evidence}
	}
	p.Steps, p.Fingerprint = &st, pl.Targets[0].Node
	b, err := json.Marshal(p)
	if err != nil {
		return jobs.SubmitRequest{}, err
	}
	return jobs.SubmitRequest{Kind: Kind, Params: b, Node: p.Fingerprint,
		Resources: []jobs.ResourceRef{{Kind: ResourceKind, ID: ResourceID, Node: p.Fingerprint}}}, nil
}
