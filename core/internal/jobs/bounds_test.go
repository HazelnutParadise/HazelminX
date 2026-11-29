package jobs

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"unicode/utf8"
)

// An executor on another host decides what it reports. One megabyte in a log
// line, an evidence entry or an error text must not end up in the job record.
func TestOversizedStepReportsAreCutAndSayHowMuch(t *testing.T) {
	big := strings.Repeat("é", 512<<10) // 1 MiB, two bytes per character
	h := &fakeHandler{kind: "noisy", steps: []StepSpec{{Name: "run"}}, execute: func(ctx context.Context, j *Job, s *Step, rep Reporter) error {
		for i := 0; i < 200; i++ {
			rep.Log(big)
		}
		rep.Log("an ordinary line")
		for i := 0; i < 300; i++ {
			rep.Evidence(big)
		}
		ev := make([]string, 300)
		for i := range ev {
			ev[i] = big
		}
		return &StepError{Code: "AGENT_STEP_FAILED", Summary: big, Cause: big, Evidence: ev}
	}}
	env := newEnv(t, Options{}, h)
	j := env.submit(SubmitRequest{RequestID: "n", Kind: "noisy"})
	done := env.waitFinished(j.ID)

	st := done.Steps[0]
	if got := st.LogTail[len(st.LogTail)-1]; got != "an ordinary line" {
		t.Fatalf("an ordinary line must be kept as it is, got %q", got)
	}
	check := func(what, s string) {
		t.Helper()
		if len(s) > MaxLogLineBytes+64 {
			t.Fatalf("%s keeps %d bytes, limit is %d", what, len(s), MaxLogLineBytes)
		}
		if !utf8.ValidString(s) {
			t.Fatalf("%s was cut inside a character", what)
		}
	}
	long := st.LogTail[0]
	check("a log line", long)
	if !strings.Contains(long, "more bytes not kept]") {
		t.Fatalf("a cut line must say how much was left out: …%q", long[len(long)-60:])
	}
	if len(st.Evidence) > MaxStepEvidence+1 || len(done.Evidence) > 2*(MaxStepEvidence+1) {
		t.Fatalf("evidence entries must be bounded: step=%d job=%d", len(st.Evidence), len(done.Evidence))
	}
	for _, e := range st.Evidence {
		check("an evidence entry", e)
	}
	if st.Error == nil || done.Diagnostics == nil {
		t.Fatalf("the failure must be recorded: step error %v diagnostics %v", st.Error, done.Diagnostics)
	}
	check("the error summary", st.Error.Summary)
	check("the error cause", st.Error.Cause)
	if len(st.Error.Evidence) > MaxStepEvidence+1 {
		t.Fatalf("error evidence must be bounded, got %d", len(st.Error.Evidence))
	}
	check("the diagnostic summary", done.Diagnostics.ErrorSummary)

	raw, err := json.Marshal(done)
	if err != nil {
		t.Fatal(err)
	}
	// 200 lines + evidence at 8 KiB each is a few MiB at most; before the limit this record was over 800 MiB.
	if len(raw) > 8<<20 {
		t.Fatalf("the job record is %d bytes", len(raw))
	}
	evs, _ := env.engine.Events(env.ctx, j.ID, 0, 1000)
	for _, e := range evs {
		check("an event message", e.Message)
	}
}

func TestClipLine(t *testing.T) {
	if got := ClipLine("short"); got != "short" {
		t.Fatalf("got %q", got)
	}
	exact := strings.Repeat("a", MaxLogLineBytes)
	if got := ClipLine(exact); got != exact {
		t.Fatal("a line at the limit must be kept whole")
	}
	// The limit falls in the middle of a two-byte character.
	s := "a" + strings.Repeat("é", MaxLogLineBytes)
	got := ClipLine(s)
	if !utf8.ValidString(got) || !strings.HasSuffix(got, " …[8194 more bytes not kept]") {
		t.Fatalf("got …%q", got[len(got)-48:])
	}
}
