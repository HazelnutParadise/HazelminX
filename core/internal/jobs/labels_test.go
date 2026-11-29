package jobs

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// The work centre filters jobs by project and finds them by commit or
// branch (ticket 017.1). Those are labels a submitter attaches; the list
// reads them from their own table.
func TestJobsAreListedByProjectAndFoundByCommitOrBranch(t *testing.T) {
	h := &fakeHandler{kind: "compose.deploy", steps: []StepSpec{{Name: "up"}}, execute: func(context.Context, *Job, *Step, Reporter) error { return nil }}
	env := newEnv(t, Options{}, h)
	submit := func(id string, labels map[string]string) *Job {
		j := env.submit(SubmitRequest{RequestID: id, Kind: "compose.deploy", Labels: labels})
		return env.waitFinished(j.ID)
	}
	shop := submit("a", map[string]string{LabelProject: "prj_shop", LabelEnvironment: "env_p", LabelCommit: "3f9a2c1d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b", LabelRef: "refs/heads/main"})
	shopFeat := submit("b", map[string]string{LabelProject: "prj_shop", LabelEnvironment: "env_s", LabelCommit: "aa11bb22cc33dd44ee55ff66aa77bb88cc99dd00", LabelRef: "refs/heads/feature/Checkout_v2"})
	blog := submit("c", map[string]string{LabelProject: "prj_blog", LabelCommit: "3f9a000000000000000000000000000000000000", LabelRef: "refs/tags/v1.0%"})
	plain := submit("d", nil)

	ids := func(o ListOptions) string {
		t.Helper()
		got, err := env.engine.List(env.ctx, o)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, j := range got {
			out = append(out, j.RequestID)
		}
		return strings.Join(out, ",")
	}
	n := func(o ListOptions) int {
		t.Helper()
		c, err := env.engine.Count(env.ctx, o)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	asc := func(o ListOptions) ListOptions { o.Ascending = true; return o }

	cases := []struct {
		name string
		o    ListOptions
		want string
	}{
		{"one project", ListOptions{Project: "prj_shop"}, "a,b"},
		{"another project", ListOptions{Project: "prj_blog"}, "c"},
		{"a project nothing ran for", ListOptions{Project: "prj_none"}, ""},
		{"commit prefix", ListOptions{Search: "3f9a"}, "a,c"},
		{"longer commit prefix", ListOptions{Search: "3F9A2C"}, "a"},
		{"a commit is matched from its start, not its middle", ListOptions{Search: "9a2c"}, ""},
		{"branch by any part, any case", ListOptions{Search: "checkout"}, "b"},
		{"branch main", ListOptions{Search: "main"}, "a"},
		{"project and search together", ListOptions{Project: "prj_shop", Search: "feature/"}, "b"},
		{"wildcards are text", ListOptions{Search: "%"}, "c"},
		{"underscore is text", ListOptions{Search: "_v2"}, "b"},
		{"other labels are not searched", ListOptions{Search: "env_p"}, ""},
		{"no filter: every job, labelled or not", ListOptions{}, "a,b,c,d"},
	}
	for _, c := range cases {
		if got := ids(asc(c.o)); got != c.want {
			t.Errorf("%s: got %q want %q", c.name, got, c.want)
		}
		want := 0
		if c.want != "" {
			want = len(strings.Split(c.want, ","))
		}
		if got := n(c.o); got != want {
			t.Errorf("%s: count %d want %d", c.name, got, want)
		}
	}
	// The record carries its labels; a job without any carries none.
	if shop.Labels[LabelProject] != "prj_shop" || shopFeat.Labels[LabelRef] != "refs/heads/feature/Checkout_v2" || blog.Labels[LabelCommit] == "" {
		t.Fatalf("labels on the record: %v %v %v", shop.Labels, shopFeat.Labels, blog.Labels)
	}
	if len(plain.Labels) != 0 {
		t.Fatalf("unlabelled job: %v", plain.Labels)
	}
}

// Labels are for the features that submit jobs. A request cannot bring its
// own: POST /jobs decodes a SubmitRequest, and a label there would put a job
// under a project the caller has nothing to do with.
func TestLabelsCannotComeFromARequestBody(t *testing.T) {
	var req SubmitRequest
	if err := json.Unmarshal([]byte(`{"requestId":"x","kind":"k","labels":{"project":"prj_victim"},"Labels":{"project":"prj_victim"}}`), &req); err != nil {
		t.Fatal(err)
	}
	if len(req.Labels) != 0 {
		t.Fatalf("labels decoded from a request body: %v", req.Labels)
	}
}
