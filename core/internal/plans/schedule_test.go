package plans

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/iam"
	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
)

// laterKind is configKind put off to a window.
type laterKind struct {
	*configKind
	at *Schedule
}

func (k laterKind) Name() string    { return "config.later" }
func (k laterKind) JobKind() string { return "config.apply-later" }
func (k laterKind) Job(p *Plan) (jobs.SubmitRequest, error) {
	r, err := k.configKind.Job(p)
	r.Kind = k.JobKind()
	return r, err
}
func (k laterKind) Draft(ctx context.Context, raw json.RawMessage) (*Draft, error) {
	d, err := k.configKind.Draft(ctx, raw)
	if err == nil {
		s := *k.at
		d.Schedule = &s
	}
	return d, err
}

// The time is part of what is approved, reaches the job, and the people who
// decided are looked at again when it comes.
func TestAScheduledPlan(t *testing.T) {
	e := newEnv(t)
	now := map[string]*iam.Principal{e.projA.User.ID: e.projA, e.admin.User.ID: e.admin, e.owner.User.ID: e.owner}
	e.svc.o.Principal = func(_ context.Context, id string) (*iam.Principal, error) {
		if p := now[id]; p != nil {
			return p, nil
		}
		return nil, errors.New("gone")
	}
	at := &Schedule{NotBefore: e.clock.now().Add(time.Hour), NotAfter: e.clock.now().Add(2 * time.Hour), TimeZone: "Asia/Taipei"}
	if err := e.svc.Register(laterKind{e.kind, at}); err != nil {
		t.Fatal(err)
	}
	make1 := func() *Plan {
		pl, err := e.svc.Create(bg, e.projA, "config.later", e.params(configParams{Configs: []string{"shop-compose"}, Set: map[string]string{"image": "shop-api:b"}}), src)
		if err != nil {
			t.Fatal(err)
		}
		return pl
	}
	// Another window by the time it is executed is another plan.
	moved := make1()
	if _, err := e.svc.Approve(bg, e.admin, moved.ID, moved.Digest, src); err != nil {
		t.Fatal(err)
	}
	was := *at
	at.NotBefore = at.NotBefore.Add(time.Minute)
	if _, err := e.svc.Execute(bg, e.projA, moved.ID, moved.Digest, "r0", src); err == nil || len(e.jobs.submitted()) != 0 {
		t.Fatalf("ran at a time nobody approved: %v", err)
	}
	*at = was

	pl := make1()
	if pl.Schedule == nil || !pl.Schedule.NotBefore.Equal(at.NotBefore) {
		t.Fatalf("schedule %+v", pl.Schedule)
	}
	if _, err := e.svc.Approve(bg, e.admin, pl.ID, pl.Digest, src); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Execute(bg, e.projA, pl.ID, pl.Digest, "r1", src); err != nil {
		t.Fatal(err)
	}
	req := e.jobs.submitted()[0]
	if req.NotBefore == nil || !req.NotBefore.Equal(at.NotBefore) || !req.NotAfter.Equal(at.NotAfter) {
		t.Fatalf("job %v to %v", req.NotBefore, req.NotAfter)
	}
	j := &jobs.Job{ChangePlanID: pl.ID, Requester: req.Requester, Approver: req.Approver}
	if se := e.svc.StillAllowed(bg, j); se != nil {
		t.Fatalf("refused: %+v", se)
	}
	for name, id := range map[string]string{"requester": e.projA.User.ID, "approver": e.admin.User.ID} {
		p := now[id]
		now[id] = &iam.Principal{Kind: p.Kind, User: p.User}
		if se := e.svc.StillAllowed(bg, j); se == nil || !strings.Contains(se.Summary, "may no longer") || !se.NothingChanged {
			t.Errorf("%s lost their role: %+v", name, se)
		}
		now[id] = nil
		if se := e.svc.StillAllowed(bg, j); se == nil {
			t.Errorf("%s was removed, and the job still ran", name)
		}
		now[id] = p
	}
	if se := e.svc.StillAllowed(bg, &jobs.Job{ChangePlanID: "pln_none", Requester: e.owner.User.ID, Approver: e.owner.User.ID}); se == nil {
		t.Error("a job without its plan ran")
	}
}
