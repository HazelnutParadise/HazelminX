package hostaccounts

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// maxShown keeps a plan readable; the rest is counted.
const maxShown = 20

// PlanKind is the change plan for one change to one account.
type PlanKind struct{ S *Service }

func (PlanKind) Name() string       { return Kind }
func (PlanKind) Action() iam.Action { return iam.ActionHostWrite }
func (PlanKind) JobKind() string    { return Kind }

func (k PlanKind) target(ctx context.Context, raw json.RawMessage) (Params, hostunits.Node, plans.Target, error) {
	p, err := parse(raw)
	if err == nil && p.Fingerprint != "" {
		err = fmt.Errorf("%w: fingerprint is not a parameter", plans.ErrInvalid)
	}
	if err != nil {
		return p, hostunits.Node{}, plans.Target{}, err
	}
	n, err := k.S.Node(ctx, p.NodeID)
	if errors.Is(err, hostunits.ErrNoNode) {
		return p, n, plans.Target{}, fmt.Errorf("%w: no such node", plans.ErrNotFound)
	}
	if err != nil {
		return p, n, plans.Target{}, err
	}
	id := n.ID + "/" + p.Name
	return p, n, plans.Target{Key: ResourceKind + ":" + id, Kind: ResourceKind, ID: id, Name: p.Name, Node: n.Fingerprint, NodeName: n.Name,
		Scope: iam.Scope{Kind: iam.ScopeNode, ID: n.ID}, Version: 1}, nil
}

// Locate names the target without asking the host or opening the draft
// (plans.Locator).
func (k PlanKind) Locate(ctx context.Context, raw json.RawMessage) ([]plans.Target, error) {
	_, _, t, err := k.target(ctx, raw)
	return []plans.Target{t}, err
}

type drafting struct {
	p     Params
	n     hostunits.Node
	t     plans.Target
	d     *plans.Draft
	r     *protocol.AccountReport
	a     protocol.Account
	other bool // another account can log in and become root
}

func (c *drafting) check(id string, st plans.CheckStatus, detail string, ev ...string) {
	c.d.Checks = append(c.d.Checks, plans.Check{ID: id, Status: st, Title: id, Target: c.t.Key, Detail: detail, Evidence: ev})
}

func (c *drafting) change(path, op string, before, after any) {
	c.d.Changes = append(c.d.Changes, plans.Change{Target: c.t.Key, Path: path, Op: op, Before: before, After: after})
}

func (c *drafting) givesRoot(names []string) []string {
	var out []string
	for _, g := range c.r.Groups {
		if g.GivesRoot && slices.Contains(names, g.Name) {
			out = append(out, g.Name)
		}
	}
	return out
}

// Draft reads the accounts from the host. What cannot be done is a failed
// check here; the executor decides again when the job runs. Whatever lets
// somebody become root is high risk: an owner approves it.
func (k PlanKind) Draft(ctx context.Context, raw json.RawMessage) (*plans.Draft, error) {
	p, n, t, err := k.target(ctx, raw)
	if err != nil {
		return nil, err
	}
	if p.Verb == VerbPassword {
		_, err := k.S.password(ctx, p)
		if noDraft(err) {
			return nil, fmt.Errorf("%w: no such saved password for this account, or it expired or was used; save it again", plans.ErrInvalid)
		}
		if err != nil {
			return nil, err
		}
	}
	c := &drafting{p: p, n: n, t: t, d: &plans.Draft{Summary: fmt.Sprintf("%s account %s on %s", p.Verb, p.Name, n.Name), Targets: []plans.Target{t}, RequireApproval: true}}
	defer func() {
		if len(c.d.Changes) == 0 {
			c.change("account", "change", nil, p.Verb)
		}
	}()
	if n.State != "active" {
		c.check("node-active", plans.CheckFailed, "the node is "+n.State+": it takes no work")
		return c.d, nil
	}
	unreadable := func(err error) (*plans.Draft, error) {
		var f *hostunits.Failure
		if errors.As(err, &f) {
			c.check("accounts-readable", plans.CheckFailed, f.Message, f.Code)
			return c.d, nil
		}
		return nil, err
	}
	if c.r, err = k.S.Read(ctx, n.Fingerprint); err != nil {
		return unreadable(err)
	}
	c.groupsExist()
	if p.Verb == VerbCreate {
		c.create()
		return c.d, nil
	}
	a := find(c.r.Accounts, p.Name, *p.UID)
	if a == nil {
		c.check("account-there", plans.CheckFailed, "the host has no such account now, or another one has the name")
		return c.d, nil
	}
	c.a = *a
	if a.Protection != nil && !(*a.Protection == protocol.AccountRoot && p.Verb == VerbPassword) {
		c.check("account-protected", plans.CheckFailed, "the host or HazelminX depends on this account; of root only the password can be changed", *a.Protection)
		return c.d, nil
	}
	for _, o := range c.r.Accounts {
		if o.Name != a.Name && o.UID == a.UID && a.UID != 0 {
			c.check("account-shared", plans.CheckFailed, "another name stands for the same account, which would change too", o.Name)
			return c.d, nil
		}
		c.other = c.other || o.Name != a.Name && o.ReachesRoot
	}
	switch p.Verb {
	case VerbDisable, VerbDelete:
		use, err := k.S.use(ctx, n.Fingerprint, *a)
		if err != nil {
			return unreadable(err)
		}
		c.used(use)
		if p.Verb == VerbDisable {
			c.change("state", "change", state(*a), "disabled")
			if a.Expired && a.Password != protocol.PasswordSet && a.Password != protocol.PasswordEmpty {
				c.already()
			}
		} else {
			c.delete(use)
		}
		c.wayIn()
	case VerbEnable:
		c.change("state", "change", state(*a), "enabled")
		if !a.Expired && a.Password != protocol.PasswordLocked {
			c.already()
		}
		c.lets("somebody who knows its password or holds one of its keys can log in and become root")
	case VerbGroups:
		c.groups()
	case VerbPassword:
		c.change("password", "change", a.Password, "a new one")
		if a.Expired {
			c.check("still-disabled", plans.CheckWarning, "the account is disabled: nobody can log in with the new password until it is enabled")
		}
		c.lets("whoever knows the new password can become root")
	case VerbSudo:
		c.sudo()
	}
	return c.d, nil
}

func state(a protocol.Account) string {
	if a.Expired {
		return "disabled"
	}
	return "password " + a.Password
}

func (c *drafting) already() {
	c.check("changes-something", plans.CheckFailed, "the account is like that already")
}

func (c *drafting) groupsExist() {
	var missing []string
	for _, g := range slices.Concat(c.p.Groups, c.p.Add, c.p.Remove) {
		if !slices.ContainsFunc(c.r.Groups, func(x protocol.AccountGroup) bool { return x.Name == g }) {
			missing = append(missing, g)
		}
	}
	if len(missing) > 0 {
		c.check("groups-there", plans.CheckFailed, "the host has no such group", missing...)
	}
}

// root is why somebody who logs in with the account can become root; empty
// when nothing says so.
func (c *drafting) root() []string {
	var why []string
	if c.a.UID == 0 {
		why = append(why, "root")
	}
	why = append(why, c.givesRoot(c.a.Groups)...)
	switch {
	case c.a.Sudo == nil:
		why = append(why, "sudo: not known")
	case len(c.a.Sudo) > 0:
		why = append(why, "sudo")
	}
	return why
}

// lets marks a change that opens an account which leads to root.
func (c *drafting) lets(detail string) {
	if why := c.root(); len(why) > 0 {
		c.check("gives-root", plans.CheckHighRisk, detail, why...)
	}
}

// wayIn says whether somebody can still become root afterwards.
func (c *drafting) wayIn() {
	switch {
	case c.other:
		c.check("way-in", plans.CheckPass, "another account can still log in and become root")
	case c.a.ReachesRoot:
		c.check("way-in", plans.CheckFailed, "this is the only account that can log in and become root; nobody could get back in")
	default:
		c.check("way-in", plans.CheckWarning, "no account of this host can log in and become root, before or after this")
	}
}

func shown(names []string) []string {
	if len(names) <= maxShown {
		return names
	}
	return append(slices.Clone(names[:maxShown]), fmt.Sprintf("+%d", len(names)-maxShown))
}

// used lists what still uses the account.
func (c *drafting) used(u *protocol.AccountUse) {
	deleting := c.p.Verb == VerbDelete
	var running []string
	for _, p := range u.Processes {
		// A process in a container only shares the number: the host's
		// account is not what it runs as.
		if p.ContainerID == nil {
			running = append(running, fmt.Sprintf("%s (%d)", p.Name, p.Process.PID))
		}
	}
	if n := len(running); n > 0 || u.SkippedProcesses > 0 {
		names := shown(running)
		if u.SkippedProcesses > 0 {
			names = append(slices.Clone(names), fmt.Sprintf("+%d", u.SkippedProcesses))
		}
		if deleting {
			c.check("still-running", plans.CheckFailed, "these programs run as the account; end them first, or whoever gets its number next owns them", names...)
		} else {
			c.check("still-running", plans.CheckWarning, "these programs run as the account and go on running", names...)
		}
	}
	effect := "still runs as the account"
	if deleting {
		effect = "can no longer start"
	}
	for _, s := range u.Services {
		c.d.Affected = append(c.d.Affected, plans.Affected{Kind: hostunits.ResourceKind, ID: c.n.ID + "/" + s, Name: s, Effect: effect, Relation: "direct"})
	}
	if len(u.Services) > 0 {
		detail := "these services run as the account; they are not stopped"
		if deleting {
			detail = "these services are set to run as the account and will not start without it"
		}
		c.check("services-use-it", plans.CheckWarning, detail, shown(u.Services)...)
	}
	if len(u.Schedules) > 0 {
		c.check("schedules-use-it", plans.CheckWarning, "scheduled commands in these files run as the account and stop working", shown(u.Schedules)...)
	}
}

func (c *drafting) delete(u *protocol.AccountUse) {
	c.change("account", "remove", c.a.Name+" (uid "+strconv.FormatUint(uint64(c.a.UID), 10)+")", nil)
	if c.p.Home != "" {
		c.change("home", "remove", c.a.Home, nil)
		if c.p.Home != c.a.Home {
			c.check("home-is-its-own", plans.CheckFailed, "the home of the account is another one now", c.a.Home)
		} else if len(u.SharesHomeWith) > 0 {
			c.check("home-is-its-own", plans.CheckFailed, "the directory is also the home of other accounts", shown(u.SharesHomeWith)...)
		} else {
			c.check("home-is-lost", plans.CheckWarning, "the home directory and everything in it is deleted; HazelminX keeps no copy", c.a.Home)
		}
	}
	var left []string
	for _, f := range u.Files {
		if c.p.Home == "" || f.Directory != c.a.Home {
			left = append(left, fmt.Sprintf("%s (%d)", f.Directory, f.Files))
		}
	}
	if len(left) > 0 {
		c.check("files-stay", plans.CheckWarning, "its files here stay and belong to whoever gets its number next", shown(left)...)
	}
	if !u.FilesComplete {
		c.check("files-complete", plans.CheckWarning, "not every directory was looked through: there can be more files of the account")
	}
}

func (c *drafting) create() {
	if slices.ContainsFunc(c.r.Accounts, func(a protocol.Account) bool { return a.Name == c.p.Name }) {
		c.check("name-free", plans.CheckFailed, "the host already has an account with this name")
	}
	if !slices.Contains(c.r.Shells, c.p.Shell) {
		c.check("shell-there", plans.CheckFailed, "this is not one of the host's shells", c.p.Shell)
	}
	c.change("account", "add", nil, c.p.Name)
	c.change("shell", "add", nil, c.p.Shell)
	if c.p.FullName != "" {
		c.change("fullName", "add", nil, c.p.FullName)
	}
	for _, g := range c.p.Groups {
		c.change("groups", "add", nil, g)
	}
	if why := c.givesRoot(c.p.Groups); len(why) > 0 {
		c.check("gives-root", plans.CheckHighRisk, "being in these groups is as good as being root", why...)
	}
	c.check("no-login-yet", plans.CheckPass, "nobody can log in with it until it has a password or a key")
}

func (c *drafting) groups() {
	var added, taken []string
	for _, g := range c.p.Add {
		if !slices.Contains(c.a.Groups, g) {
			added = append(added, g)
			c.change("groups", "add", nil, g)
		}
	}
	for _, g := range c.p.Remove {
		if slices.Contains(c.a.Groups, g) {
			taken = append(taken, g)
			c.change("groups", "remove", g, nil)
		}
	}
	if len(added)+len(taken) == 0 {
		c.already()
		return
	}
	for _, g := range c.r.Groups {
		if g.GID == c.a.GID && slices.Contains(taken, g.Name) {
			c.check("main-group", plans.CheckFailed, "the main group of an account cannot be taken from it", g.Name)
		}
	}
	if why := c.givesRoot(added); len(why) > 0 {
		c.check("gives-root", plans.CheckHighRisk, "being in these groups is as good as being root", why...)
	}
	if len(c.givesRoot(taken)) > 0 {
		c.wayIn()
	}
	c.check("next-login", plans.CheckPass, "whoever is logged in now has the old groups until they log in again")
}

// ownRule is the file the executor writes for an account; sudo skips names
// with a dot.
func ownRule(name string) string {
	return "/etc/sudoers.d/90-hazelminx-" + strings.ReplaceAll(name, ".", "%2e")
}

func (c *drafting) sudo() {
	if c.a.Sudo == nil {
		why := "sudo could not be asked about this account"
		if c.r.SudoUnavailable != nil {
			why = *c.r.SudoUnavailable
		}
		c.check("sudo-readable", plans.CheckFailed, why)
		return
	}
	ours, unnamed := false, false
	for _, r := range c.a.Sudo {
		ours = ours || r.File != nil && *r.File == ownRule(c.a.Name)
		unnamed = unnamed || r.File == nil
	}
	if *c.p.Allow {
		c.change("sudo", "add", nil, "any command as root, with its password")
		if ours {
			c.already()
		}
		c.check("gives-root", plans.CheckHighRisk, "sudo is root: whoever can log in with this account can do anything on the host", ownRule(c.a.Name))
		if c.a.Password != protocol.PasswordSet {
			c.check("sudo-needs-password", plans.CheckWarning, "sudo asks for the account's password, and it has none that works")
		}
		return
	}
	c.change("sudo", "remove", "any command as root, with its password", nil)
	switch {
	case !ours && !unnamed:
		c.check("sudo-is-ours", plans.CheckFailed, "HazelminX gave this account no sudo; what it has comes from elsewhere")
	case len(c.a.Sudo) > 1 || len(c.givesRoot(c.a.Groups)) > 0:
		c.check("sudo-from-elsewhere", plans.CheckWarning, "the account keeps the sudo it has from elsewhere", shown(c.root())...)
	}
	c.wayIn()
}

// Job is the host.account job for an approved plan.
func (k PlanKind) Job(pl *plans.Plan) (jobs.SubmitRequest, error) {
	p, err := parse(pl.Params)
	if err != nil {
		return jobs.SubmitRequest{}, err
	}
	if len(pl.Targets) != 1 || pl.Targets[0].Node == "" {
		return jobs.SubmitRequest{}, fmt.Errorf("%w: the plan names no node", plans.ErrPrecheck)
	}
	p.Fingerprint = pl.Targets[0].Node
	b, err := json.Marshal(p)
	if err != nil {
		return jobs.SubmitRequest{}, err
	}
	return jobs.SubmitRequest{Kind: Kind, Params: b, Node: p.Fingerprint,
		Resources: []jobs.ResourceRef{{Kind: ResourceKind, ID: p.Name, Node: p.Fingerprint}}}, nil
}

// Handler runs host.account jobs.
type Handler struct{ S *Service }

func (Handler) Kind() string { return Kind }

func (Handler) load(job *jobs.Job) (Params, *jobs.StepError) {
	p, err := parse(job.Params)
	if err != nil || p.Fingerprint == "" || p.Fingerprint != job.Node {
		return p, &jobs.StepError{Code: "INVALID_PARAMS", Summary: "nothing was changed: a host.account job is created from a change plan", NothingChanged: true}
	}
	return p, nil
}

// Plan: one step. Once done, making, deleting or sudo is refused the second
// time, and that would read as a failure; the other verbs name a state.
func (h Handler) Plan(_ context.Context, job *jobs.Job) ([]jobs.StepSpec, error) {
	p, se := h.load(job)
	if se != nil {
		return nil, se
	}
	once := p.Verb == VerbCreate || p.Verb == VerbDelete || p.Verb == VerbSudo
	return []jobs.StepSpec{{Name: p.Verb + " account " + p.Name, Irreversible: once}}, nil
}

func (Handler) Recheck(context.Context, *jobs.Job, *jobs.Step) error { return nil }

func (h Handler) Execute(ctx context.Context, job *jobs.Job, step *jobs.Step, rep jobs.Reporter) error {
	p, se := h.load(job)
	if se != nil {
		return se
	}
	var password string
	if p.Verb == VerbPassword {
		var err error
		if password, err = h.S.password(ctx, p); err != nil {
			return &jobs.StepError{Code: "DRAFT_UNREADABLE", Summary: "nothing was changed: the saved password cannot be read: " + err.Error(), NothingChanged: true}
		}
	}
	subject := job.Requester
	if subject == "" {
		subject = ReadSubject
	}
	g, err := h.S.Grants.IssueBound(subject, []string{PermManage}, grantLifetime, p.Binding(password))
	if err != nil {
		return &jobs.StepError{Code: "GRANT_FAILED", Summary: "cannot issue the executor grant: " + err.Error(), NothingChanged: true}
	}
	act, _ := p.act(password)
	raw, err := h.S.Steps.Execute(ctx, job, step, rep, nodes.Action{Name: Kind, Version: 1, Params: map[string]any{"grant": g, "name": p.Name, "uid": p.UID, "act": act}})
	if failed := (*jobs.StepError)(nil); errors.As(err, &failed) && !failed.Retryable {
		h.S.erase(ctx, p)
	}
	if err != nil {
		return err
	}
	var out struct {
		Account  *protocol.Account
		HomeKept bool
	}
	if json.Unmarshal(raw, &out) == nil {
		if out.HomeKept {
			rep.Log("the account is gone, but its home " + p.Home + " could not be removed")
		}
		if p.Verb == VerbCreate && out.Account != nil {
			rep.Log(fmt.Sprintf("the new account has the uid %d and the home %s", out.Account.UID, out.Account.Home))
		}
	}
	return nil
}

func (Handler) Rollback(context.Context, *jobs.Job, *jobs.Step, jobs.Reporter) error { return nil }

func (h Handler) Reconcile(ctx context.Context, job *jobs.Job, step *jobs.Step) (jobs.StepReport, error) {
	return h.S.Steps.Reconcile(ctx, job, step)
}

// Verify reads the accounts again: the job succeeds on what the host says,
// not on the step having ended.
func (h Handler) Verify(ctx context.Context, job *jobs.Job) (jobs.CompletionReport, error) {
	p, se := h.load(job)
	if se != nil {
		return jobs.CompletionReport{}, se
	}
	// The step is done, so the password is not needed again.
	h.S.erase(ctx, p)
	c := jobs.Check{Name: "account-state", Required: true}
	r, err := h.S.Read(ctx, p.Fingerprint)
	var f *hostunits.Failure
	switch {
	case ctx.Err() != nil, errors.As(err, &f) && f.Code == hostunits.CodeNodeOffline:
		// Not a failed check: it is read again once the node is back.
		return jobs.CompletionReport{}, jobs.ErrDisconnected
	case err != nil:
		c.Detail = "the accounts could not be read after the change: " + err.Error()
	default:
		c.Passed, c.Detail = p.holds(r)
	}
	return jobs.CompletionReport{Checks: []jobs.Check{c}}, nil
}

// holds says whether the host is what the change was for.
func (p Params) holds(r *protocol.AccountReport) (bool, string) {
	i := slices.IndexFunc(r.Accounts, func(a protocol.Account) bool {
		return a.Name == p.Name && (p.UID == nil || a.UID == *p.UID)
	})
	if p.Verb == VerbDelete {
		if i >= 0 {
			return false, "the account is still there"
		}
		return true, "the account is gone"
	}
	if i < 0 {
		return false, "the host has no such account"
	}
	a := r.Accounts[i]
	in := func(g string) bool { return slices.Contains(a.Groups, g) }
	out := func(g string) bool { return !in(g) }
	switch p.Verb {
	case VerbCreate:
		return a.Shell == p.Shell && !slices.ContainsFunc(p.Groups, out), "the account is there, in the groups " + strings.Join(a.Groups, ", ")
	case VerbDisable:
		return a.Expired && a.Password != protocol.PasswordSet, "the host reports it as " + state(a)
	case VerbEnable:
		return !a.Expired && a.Password != protocol.PasswordLocked, "the host reports it as " + state(a)
	case VerbGroups:
		return !slices.ContainsFunc(p.Add, out) && !slices.ContainsFunc(p.Remove, in), "the account is in the groups " + strings.Join(a.Groups, ", ")
	case VerbPassword:
		return a.Password == protocol.PasswordSet, "the host reports its password as " + a.Password
	}
	// Sudo.
	if a.Sudo == nil {
		return false, "sudo could not be asked"
	}
	if *p.Allow {
		return slices.ContainsFunc(a.Sudo, func(r protocol.SudoRule) bool { return r.All }), fmt.Sprintf("sudo reports %d rules for it", len(a.Sudo))
	}
	return !slices.ContainsFunc(a.Sudo, func(r protocol.SudoRule) bool { return r.File != nil && *r.File == ownRule(a.Name) }),
		fmt.Sprintf("sudo reports %d rules for it, none from HazelminX", len(a.Sudo))
}
