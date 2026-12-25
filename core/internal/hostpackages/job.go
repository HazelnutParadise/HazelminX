package hostpackages

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/hostunits"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// Handler runs host.packages jobs.
type Handler struct{ S *Service }

func (Handler) Kind() string { return Kind }

func (Handler) load(job *jobs.Job) (Params, *jobs.StepError) {
	p, err := parse(job.Params)
	if err == nil && p.Steps != nil {
		*p.Steps, err = steps(p.Steps.Install, p.Steps.Upgrade, p.Steps.Remove)
	}
	if err != nil || p.Steps == nil || len(p.Steps.all()) == 0 || p.Fingerprint == "" || p.Fingerprint != job.Node || p.Change.Op == OpUpgradeSecurity {
		return p, &jobs.StepError{Code: "INVALID_PARAMS", Summary: "nothing was changed: a host.packages job is created from a change plan", NothingChanged: true}
	}
	return p, nil
}

// Plan: one step that is never sent twice. When its outcome is unknown the
// package database says what happened; running it again could act on a state
// nobody approved.
func (h Handler) Plan(_ context.Context, job *jobs.Job) ([]jobs.StepSpec, error) {
	p, se := h.load(job)
	if se != nil {
		return nil, se
	}
	return []jobs.StepSpec{{Name: describe(p.Change), Irreversible: true}}, nil
}

func (Handler) Recheck(context.Context, *jobs.Job, *jobs.Step) error { return nil }

func (h Handler) Execute(ctx context.Context, job *jobs.Job, step *jobs.Step, rep jobs.Reporter) error {
	p, se := h.load(job)
	if se != nil {
		return se
	}
	subject := job.Requester
	if subject == "" {
		subject = ReadSubject
	}
	g, err := h.S.Grants.IssueBound(subject, []string{PermManage}, grantLifetime, Binding(p.Change, *p.Steps))
	if err != nil {
		return &jobs.StepError{Code: "GRANT_FAILED", Summary: "cannot issue the executor grant: " + err.Error(), NothingChanged: true}
	}
	raw, err := h.S.Steps.Execute(ctx, job, step, rep, nodes.Action{Name: Kind, Version: 1, Params: map[string]any{"grant": g, "change": p.Change, "plan": p.Steps}})
	var stepErr *jobs.StepError
	if errors.As(err, &stepErr) && unseen(stepErr.Code) {
		rep.Log("the executor went away before it said how the change ended; reading the packages to see")
		return nil
	}
	if err != nil {
		return err
	}
	var out struct {
		Settings []struct{ File, Copy, Edition string }
	}
	if json.Unmarshal(raw, &out) == nil {
		for _, s := range out.Settings {
			if s.Edition == "previous" {
				rep.Log(fmt.Sprintf("%s is the package's now; yours is kept as %s", s.File, s.Copy))
			} else {
				rep.Log(fmt.Sprintf("%s is still yours; the package's new one is %s", s.File, s.Copy))
			}
			rep.Evidence("settings:" + s.File)
		}
	}
	return nil
}

func unseen(code string) bool { return code == codeWentAway || code == codeUnreachable }

func (Handler) Rollback(context.Context, *jobs.Job, *jobs.Step, jobs.Reporter) error { return nil }

// Reconcile: a step that began and has no recorded end counts as done, and
// Verify reads from the package database whether it is. A failure the agent
// did record stays one.
func (h Handler) Reconcile(ctx context.Context, job *jobs.Job, step *jobs.Step) (jobs.StepReport, error) {
	r, err := h.S.Steps.Reconcile(ctx, job, step)
	if err != nil || r.Completed || !r.Started {
		return r, err
	}
	for _, e := range r.Evidence {
		if rest, ok := strings.CutPrefix(e, "agent-error:"); ok {
			if code, _, _ := strings.Cut(rest, ":"); !unseen(code) {
				return r, nil
			}
		}
	}
	r.Completed = true
	r.Evidence = append(r.Evidence, "nobody saw the change end; the outcome is read from the host's package database")
	return r, nil
}

// Verify reads the packages of the plan again, once no change is running any
// more: the job succeeds on what the package database holds.
func (h Handler) Verify(ctx context.Context, job *jobs.Job) (jobs.CompletionReport, error) {
	p, se := h.load(job)
	if se != nil {
		return jobs.CompletionReport{}, se
	}
	wait, grace, poll := h.S.Wait, h.S.ReadGrace, h.S.Poll
	if wait <= 0 {
		wait = DefaultWait
	}
	if grace <= 0 {
		grace = DefaultReadGrace
	}
	if poll <= 0 {
		poll = 3 * time.Second
	}
	names := []string{}
	for _, s := range p.Steps.all() {
		names = append(names, s.Name)
	}
	slices.Sort(names)
	q := protocol.PackageQuestion{Kind: protocol.PackageQuestionState, Names: slices.Compact(names)}
	c := jobs.Check{Name: "packages-as-planned", Required: true}
	start := time.Now()
	lastRead := start
	for {
		r, err := h.S.Ask(ctx, p.Fingerprint, q)
		var f *hostunits.Failure
		switch {
		case ctx.Err() != nil, errors.As(err, &f) && f.Code == hostunits.CodeNodeOffline:
			// Not a failed check: it is read again once the node is back.
			return jobs.CompletionReport{}, jobs.ErrDisconnected
		case err != nil:
			c.Detail = "the packages could not be read after the change: " + err.Error()
			if time.Since(lastRead) >= grace {
				return jobs.CompletionReport{Checks: []jobs.Check{c}}, nil
			}
		case r.Answer.State.Changing:
			lastRead = time.Now()
			c.Detail = "the change is still running on the host"
			if time.Since(start) >= wait {
				return jobs.CompletionReport{Checks: []jobs.Check{c}}, nil
			}
		default:
			return jobs.CompletionReport{Checks: outcome(p, r.Answer.State)}, nil
		}
		select {
		case <-ctx.Done():
			return jobs.CompletionReport{}, jobs.ErrDisconnected
		case <-time.After(poll):
		}
	}
}

// outcome compares the package database with the plan.
func outcome(p Params, s *protocol.PackageState) []jobs.Check {
	has := map[protocol.InstalledPackage]bool{}
	for _, i := range s.Installed {
		has[i] = true
	}
	var off []string
	for _, w := range slices.Concat(p.Steps.Install, p.Steps.Upgrade) {
		if !has[protocol.InstalledPackage{Name: w.Name, Version: *w.To}] {
			off = append(off, w.Name+" "+*w.To+" is not installed")
		}
	}
	for _, w := range slices.Concat(p.Steps.Upgrade, p.Steps.Remove) {
		if has[protocol.InstalledPackage{Name: w.Name, Version: *w.From}] {
			off = append(off, w.Name+" "+*w.From+" is still installed")
		}
	}
	for _, n := range s.Unfinished {
		off = append(off, n+" is not fully set up")
	}
	c := jobs.Check{Name: "packages-as-planned", Required: true, Passed: len(off) == 0,
		Detail: fmt.Sprintf("all %d packages are as planned", len(p.Steps.all()))}
	if !c.Passed {
		more := ""
		if len(off) > 20 {
			more = fmt.Sprintf("; and %d more", len(off)-20)
			off = off[:20]
		}
		c.Detail = "the host's packages are not as planned: " + strings.Join(off, "; ") + more
	}
	r := jobs.Check{Name: "services-up-to-date", Passed: s.Outdated != nil && len(s.Outdated) == 0, Detail: "no running service uses replaced files"}
	switch {
	case s.Outdated == nil:
		r.Detail = "the host could not tell which services still run replaced files"
	case len(s.Outdated) > 0:
		r.Detail = "these services run the old version until they are restarted: " + strings.Join(s.Outdated, ", ")
		for _, u := range s.Outdated {
			r.Evidence = append(r.Evidence, "restart-needed:"+u)
		}
	}
	return []jobs.Check{c, r}
}
