package hostunits

// Changing a unit's settings (ticket 022.3, SYS-005). Only HazelminX's own
// drop-in is ever written. New settings can hold passwords and whoever can
// set ExecStart= runs programs as root, so:
//   - the text a person wrote is kept encrypted as a draft; the plan, the job
//     and the audit log name the draft and never hold the text;
//   - the plan shows the difference line by line, with the values of
//     environment variables and credentials left out but their names shown;
//   - every change is high risk: an owner approves it.

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
	"github.com/HazelnutParadise/hazelminx/core/internal/secrets"
)

const (
	// ConfigKind is the change plan kind, the job kind and the agent action.
	ConfigKind    = "host.unit-config"
	PermConfigure = "host.services.configure"

	// draftConsumer is the use scope of a draft: a plan cannot be made to
	// read any other secret by naming its id.
	draftConsumer = "host:unit-config"
	// draftLifetime outlasts the longest plan and the wait for a node.
	draftLifetime = 3 * plans.MaxTTL
	// maxSettings is the executor's limit; maxLines keeps a plan readable
	// and the comparison cheap.
	maxSettings = 64 << 10
	maxLines    = 2000
)

// Errors of SaveDraft.
var (
	ErrBadSettings = errors.New("hostunits: invalid settings")
	// ErrChangedOnHost: the drop-in is not the one the change was made from.
	ErrChangedOnHost = errors.New("hostunits: the settings were changed on the host after they were read")
	// ErrNotChangeable: this unit's settings are not changed from here.
	ErrNotChangeable = errors.New("hostunits: the unit's settings cannot be changed from here")
)

// Vault keeps drafts encrypted (secrets.Service).
type Vault interface {
	Create(ctx context.Context, in secrets.CreateInput) (secrets.Secret, error)
	Reveal(ctx context.Context, req secrets.RevealRequest) ([]byte, int, error)
}

// Settings is a proposed drop-in.
type Settings struct {
	// Expected is the digest of the drop-in the change was made from; nil
	// when there was none.
	Expected *string `json:"expected"`
	// Content is the whole new drop-in; nil removes it.
	Content *string `json:"content"`
}

type draft struct {
	NodeID string `json:"nodeId"`
	Unit   string `json:"unit"`
	Settings
}

func shaOf(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

func orNone(s *string) string {
	if s == nil {
		return "none"
	}
	return *s
}

// ConfigBinding is the value a write grant is bound to: the unit, the digest
// of what is replaced and the digest of what replaces it. The executor
// computes the same.
func ConfigBinding(unit string, s Settings) string {
	becomes := "none"
	if s.Content != nil {
		becomes = shaOf(*s.Content)
	}
	return shaOf("unit_config_write:" + unit + ":" + orNone(s.Expected) + ":" + becomes)
}

func (s Settings) check() error {
	if s.Expected != nil {
		if b, err := hex.DecodeString(*s.Expected); err != nil || len(b) != sha256.Size || *s.Expected != strings.ToLower(*s.Expected) {
			return fmt.Errorf("%w: expected is the sha256 of the current file, or null when there is none", ErrBadSettings)
		}
	}
	switch c := s.Content; {
	case c == nil && s.Expected == nil:
		return fmt.Errorf("%w: there is nothing to remove", ErrBadSettings)
	case c == nil:
	case strings.TrimSpace(*c) == "":
		return fmt.Errorf("%w: the settings are empty; send null to remove them", ErrBadSettings)
	case len(*c) > maxSettings || strings.Count(*c, "\n") > maxLines:
		return fmt.Errorf("%w: the settings are longer than 64 KiB or %d lines", ErrBadSettings, maxLines)
	case !utf8.ValidString(*c) || strings.ContainsFunc(*c, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }):
		return fmt.Errorf("%w: the settings contain control characters", ErrBadSettings)
	}
	return nil
}

// ReadConfig asks the node for the files unit's settings come from. They can
// hold secrets: callers check that the person may change the node's host.
// Reasons it cannot be read are a *Failure.
func (s *Service) ReadConfig(ctx context.Context, fingerprint, unit string) (*protocol.UnitConfig, error) {
	g, err := s.Grants.Issue(ReadSubject, []string{PermConfigure}, time.Minute)
	if err != nil {
		return nil, err
	}
	rctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	r, err := s.Hub.RequestUnitConfig(rctx, fingerprint, g, unit)
	if err != nil {
		return nil, readFailure(ctx, err)
	}
	// The report comes from the node: digests must fit the contents, since
	// what is compared later is the digest. An alias is reported under the
	// unit's own name, with the reason it is refused.
	ok := ValidName(r.Unit) && (r.Unit == unit || r.Refusal != nil)
	files := r.Files
	if r.Own != nil {
		files = append([]protocol.UnitFile{*r.Own}, files...)
	}
	for _, f := range files {
		ok = ok && len(f.SHA256) == 2*sha256.Size && (f.Content == nil || shaOf(*f.Content) == f.SHA256)
	}
	if !ok {
		return nil, NewFailure(CodeInvalidReport, "the node answered something else than what was asked")
	}
	return r, nil
}

// ViewConfig is ReadConfig for people looking at a page; see View.
func (s *Service) ViewConfig(ctx context.Context, fingerprint, unit string) (*protocol.UnitConfig, error) {
	release, err := s.slot(ctx, fingerprint)
	if err != nil {
		return nil, err
	}
	defer release()
	return s.ReadConfig(ctx, fingerprint, unit)
}

func ownDigest(c *protocol.UnitConfig) *string {
	if c.Own == nil {
		return nil
	}
	return &c.Own.SHA256
}

// SaveDraft keeps the settings a person wrote, encrypted, and returns the
// draft's id for a host.unit-config plan. When the host holds something else
// than Settings.Expected it is ErrChangedOnHost, with what the host holds.
func (s *Service) SaveDraft(ctx context.Context, n Node, unit string, in Settings, actor string) (string, *protocol.UnitConfig, error) {
	if err := in.check(); err != nil {
		return "", nil, err
	}
	now, err := s.ViewConfig(ctx, n.Fingerprint, unit)
	if err != nil {
		return "", nil, err
	}
	if now.Refusal != nil {
		return "", now, fmt.Errorf("%w: %s", ErrNotChangeable, *now.Refusal)
	}
	if orNone(ownDigest(now)) != orNone(in.Expected) {
		return "", now, ErrChangedOnHost
	}
	v, err := json.Marshal(draft{NodeID: n.ID, Unit: unit, Settings: in})
	if err != nil {
		return "", nil, err
	}
	exp := time.Now().Add(draftLifetime)
	sec, err := s.Vault.Create(ctx, secrets.CreateInput{Kind: secrets.KindGeneric, Name: "unit-config-draft/" + rand.Text(), Value: v,
		Scope: []string{draftConsumer}, ExpiresAt: &exp, Actor: actor})
	return sec.ID, now, err
}

// ConfigParams of a host.unit-config plan and job. Fingerprint is set by the
// plan when it becomes a job.
type ConfigParams struct {
	NodeID      string `json:"nodeId"`
	Unit        string `json:"unit"`
	Draft       string `json:"draft"`
	Fingerprint string `json:"fingerprint,omitempty"`
}

func parseConfig(raw json.RawMessage) (ConfigParams, error) {
	var p ConfigParams
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return p, fmt.Errorf("%w: params are nodeId, unit and draft: %v", plans.ErrInvalid, err)
	}
	if p.NodeID == "" || p.Draft == "" || !ValidName(p.Unit) {
		return p, fmt.Errorf("%w: nodeId, unit and draft are required, and unit is a systemd unit name", plans.ErrInvalid)
	}
	return p, nil
}

// settings opens p's draft. One for another node or unit is as good as none.
func (s *Service) settings(ctx context.Context, p ConfigParams) (Settings, error) {
	b, _, err := s.Vault.Reveal(ctx, secrets.RevealRequest{ID: p.Draft, Consumer: draftConsumer})
	if err != nil {
		return Settings{}, err
	}
	var d draft
	if err := json.Unmarshal(b, &d); err != nil {
		return Settings{}, err
	}
	if d.NodeID != p.NodeID || d.Unit != p.Unit {
		return Settings{}, secrets.ErrNotFound
	}
	return d.Settings, d.check()
}

func noDraft(err error) bool {
	return errors.Is(err, secrets.ErrNotFound) || errors.Is(err, secrets.ErrOutOfScope) || errors.Is(err, secrets.ErrExpired)
}

// ConfigPlanKind is the change plan for one unit's settings.
type ConfigPlanKind struct{ S *Service }

func (ConfigPlanKind) Name() string       { return ConfigKind }
func (ConfigPlanKind) Action() iam.Action { return iam.ActionHostWrite }
func (ConfigPlanKind) JobKind() string    { return ConfigKind }

func (k ConfigPlanKind) target(ctx context.Context, raw json.RawMessage) (ConfigParams, Node, plans.Target, error) {
	p, err := parseConfig(raw)
	if err == nil && p.Fingerprint != "" {
		err = fmt.Errorf("%w: params are nodeId, unit and draft", plans.ErrInvalid)
	}
	if err != nil {
		return p, Node{}, plans.Target{}, err
	}
	n, t, err := k.S.target(ctx, p.NodeID, p.Unit)
	return p, n, t, err
}

// Locate names the target without asking the host or opening the draft.
func (k ConfigPlanKind) Locate(ctx context.Context, raw json.RawMessage) ([]plans.Target, error) {
	_, _, t, err := k.target(ctx, raw)
	return []plans.Target{t}, err
}

// Draft compares the draft with what the host holds now, so a file somebody
// changed since then changes the plan and ends its approval.
func (k ConfigPlanKind) Draft(ctx context.Context, raw json.RawMessage) (*plans.Draft, error) {
	p, n, t, err := k.target(ctx, raw)
	if err != nil {
		return nil, err
	}
	want, err := k.S.settings(ctx, p)
	if noDraft(err) {
		return nil, fmt.Errorf("%w: no such draft for this unit, or it expired; save the settings again", plans.ErrInvalid)
	}
	if err != nil {
		return nil, err
	}
	d := &plans.Draft{Summary: fmt.Sprintf("change settings of %s on %s", p.Unit, n.Name), Targets: []plans.Target{t}, RequireApproval: true, TTL: plans.DefaultTTL}
	if want.Content == nil {
		d.Summary = fmt.Sprintf("remove the settings HazelminX added to %s on %s", p.Unit, n.Name)
	}
	check := func(id string, st plans.CheckStatus, detail string, ev ...string) {
		d.Checks = append(d.Checks, plans.Check{ID: id, Status: st, Title: id, Target: t.Key, Detail: detail, Evidence: ev})
	}
	// Whatever the difference shows, the plan is for exactly this content.
	file := plans.Change{Target: t.Key, Path: "file", Op: "change", Secret: true, After: want.Content}
	if n.State != "active" {
		check("node-active", plans.CheckFailed, "the node is "+n.State+": it takes no work")
		d.Changes = []plans.Change{file}
		return d, nil
	}
	now, err := k.S.ReadConfig(ctx, n.Fingerprint, p.Unit)
	var f *Failure
	if errors.As(err, &f) {
		check("unit-readable", plans.CheckFailed, f.Message, f.Code)
		d.Changes = []plans.Change{file}
		return d, nil
	}
	if err != nil {
		return nil, err
	}
	file.Path, file.Before = now.OwnPath, orNone(ownDigest(now))
	switch {
	case now.Own == nil:
		file.Op = "add"
	case want.Content == nil:
		file.Op = "remove"
	}
	d.Changes = []plans.Change{file}
	if now.Refusal != nil {
		check("changeable", plans.CheckFailed, *now.Refusal)
		return d, nil
	}
	if orNone(ownDigest(now)) != orNone(want.Expected) {
		check("unchanged-on-host", plans.CheckFailed, "the settings were changed on the host after they were read; read them again and redo the change")
	}
	var before, after string
	if now.Own != nil && now.Own.Content != nil {
		before = *now.Own.Content
	} else if now.Own != nil {
		check("comparable", plans.CheckWarning, "the current file is not text, so the difference shows only what is new")
	}
	if want.Content != nil {
		after = *want.Content
	}
	lines, root := diff(before, after)
	for _, c := range lines {
		c.Target = t.Key
		d.Changes = append(d.Changes, c)
	}
	if now.Own != nil && want.Content != nil && shaOf(after) == now.Own.SHA256 {
		check("changes-something", plans.CheckFailed, "the host already has these settings")
	}
	detail := "unit settings decide which program runs as which user; whoever approves this lets it run on the host"
	if len(root) > 0 {
		detail = "these lines decide which program runs, as which user or with which files: read each of them before approving"
	}
	check("runs-programs", plans.CheckHighRisk, detail, root...)
	check("takes-effect-later", plans.CheckPass, "the unit keeps running with its old settings until it is restarted")
	return d, nil
}

// Job is the host.unit-config job for an approved plan. It reserves the unit
// like host.unit does, so the two never run on one unit at once.
func (k ConfigPlanKind) Job(pl *plans.Plan) (jobs.SubmitRequest, error) {
	p, err := parseConfig(pl.Params)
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
	return jobs.SubmitRequest{Kind: ConfigKind, Params: b, Node: p.Fingerprint,
		Resources: []jobs.ResourceRef{{Kind: ResourceKind, ID: p.Unit, Node: p.Fingerprint}}}, nil
}

// ConfigHandler runs host.unit-config jobs.
type ConfigHandler struct{ S *Service }

func (ConfigHandler) Kind() string { return ConfigKind }

func (ConfigHandler) load(job *jobs.Job) (ConfigParams, *jobs.StepError) {
	p, err := parseConfig(job.Params)
	if err != nil || p.Fingerprint == "" || p.Fingerprint != job.Node {
		return p, &jobs.StepError{Code: "INVALID_PARAMS", Summary: "nothing was changed: a host.unit-config job is created from a change plan", NothingChanged: true}
	}
	return p, nil
}

// Plan: one step. It is not sent twice: after a write that did succeed the
// file is no longer the expected one, and a second try would report a
// conflict that never was.
func (h ConfigHandler) Plan(_ context.Context, job *jobs.Job) ([]jobs.StepSpec, error) {
	p, se := h.load(job)
	if se != nil {
		return nil, se
	}
	return []jobs.StepSpec{{Name: "check and write the settings of " + p.Unit, Irreversible: true}}, nil
}

func (ConfigHandler) Recheck(context.Context, *jobs.Job, *jobs.Step) error { return nil }

func (h ConfigHandler) Execute(ctx context.Context, job *jobs.Job, step *jobs.Step, rep jobs.Reporter) error {
	p, se := h.load(job)
	if se != nil {
		return se
	}
	want, err := h.S.settings(ctx, p)
	if err != nil {
		return &jobs.StepError{Code: "DRAFT_UNREADABLE", Summary: "nothing was changed: the saved settings cannot be read: " + err.Error(), NothingChanged: true}
	}
	subject := job.Requester
	if subject == "" {
		subject = ReadSubject
	}
	g, err := h.S.Grants.IssueBound(subject, []string{PermConfigure}, grantLifetime, ConfigBinding(p.Unit, want))
	if err != nil {
		return &jobs.StepError{Code: "GRANT_FAILED", Summary: "cannot issue the executor grant: " + err.Error(), NothingChanged: true}
	}
	raw, err := h.S.Steps.Execute(ctx, job, step, rep, nodes.Action{Name: ConfigKind, Version: 1,
		Params: map[string]any{"grant": g, "unit": p.Unit, "expected": want.Expected, "content": want.Content}})
	var failed *jobs.StepError
	if errors.As(err, &failed) && !failed.NothingChanged && h.notWritten(ctx, p, want) {
		e := *failed
		e.NothingChanged = true
		return &e
	}
	if err != nil {
		return err
	}
	var out struct {
		Path        string
		BackupPath  *string
		ActiveState string
	}
	if json.Unmarshal(raw, &out) == nil && out.Path != "" {
		what := "systemd accepted the settings; wrote " + out.Path
		if want.Content == nil {
			what = "removed " + out.Path
		}
		backup := "there was no earlier version"
		if out.BackupPath != nil {
			backup = "the earlier version is kept on the host at " + *out.BackupPath
			rep.Evidence("backup:" + *out.BackupPath)
		}
		rep.Log(what + "; " + backup)
		rep.Log(fmt.Sprintf("%s was not restarted (%s): it uses the settings from its next start", p.Unit, out.ActiveState))
	}
	return nil
}

// notWritten reads the host again after a refusal, so the job says nothing
// was changed only when the approved settings are really not there: refused
// before the write, or written and put back with systemd told.
func (h ConfigHandler) notWritten(ctx context.Context, p ConfigParams, want Settings) bool {
	now, err := h.S.ReadConfig(ctx, p.Fingerprint, p.Unit)
	if err != nil {
		return false
	}
	becomes := "none"
	if want.Content != nil {
		becomes = shaOf(*want.Content)
	}
	is := orNone(ownDigest(now))
	return is != becomes && (is != orNone(want.Expected) || !now.NeedsReload)
}

func (ConfigHandler) Rollback(context.Context, *jobs.Job, *jobs.Step, jobs.Reporter) error {
	return nil
}

func (h ConfigHandler) Reconcile(ctx context.Context, job *jobs.Job, step *jobs.Step) (jobs.StepReport, error) {
	return h.S.Steps.Reconcile(ctx, job, step)
}

// Verify reads the file again: the job succeeds on what the host holds.
func (h ConfigHandler) Verify(ctx context.Context, job *jobs.Job) (jobs.CompletionReport, error) {
	p, se := h.load(job)
	if se != nil {
		return jobs.CompletionReport{}, se
	}
	c := jobs.Check{Name: "settings-on-host", Required: true}
	now, err := h.S.ReadConfig(ctx, p.Fingerprint, p.Unit)
	var f *Failure
	if ctx.Err() != nil || errors.As(err, &f) && f.Code == CodeNodeOffline {
		return jobs.CompletionReport{}, jobs.ErrDisconnected
	}
	want, werr := h.S.settings(ctx, p)
	switch {
	case err != nil:
		c.Detail = "the settings could not be read after the change: " + err.Error()
	case werr != nil:
		c.Detail = "the saved settings can no longer be compared: " + werr.Error()
	default:
		becomes := "none"
		if want.Content != nil {
			becomes = shaOf(*want.Content)
		}
		c.Passed = orNone(ownDigest(now)) == becomes && !now.NeedsReload
		switch {
		case c.Passed:
			c.Detail = now.OwnPath + " is as approved and systemd has read it"
		case now.NeedsReload:
			c.Detail = "systemd has not read the files again"
		default:
			c.Detail = now.OwnPath + " is not what was approved"
		}
	}
	return jobs.CompletionReport{Checks: []jobs.Check{c}}, nil
}
