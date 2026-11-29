package jobs

import (
	"fmt"
	"unicode/utf8"
)

// What a step reports comes from an executor, and for node steps from an
// Agent on another host. The record keeps a bounded number of lines; these
// bound each line too, so one report cannot store megabytes in a job.
const (
	// MaxLogLineBytes is the most bytes of one log line, evidence entry or
	// error text the record keeps; the rest is cut and its size is stated.
	MaxLogLineBytes = 8 << 10
	// MaxStepEvidence is the most evidence entries one step keeps.
	MaxStepEvidence = 100
)

// ClipLine returns s cut to MaxLogLineBytes on a character boundary, with
// the number of bytes left out stated at its end.
func ClipLine(s string) string {
	if len(s) <= MaxLogLineBytes {
		return s
	}
	cut := MaxLogLineBytes
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return fmt.Sprintf("%s …[%d more bytes not kept]", s[:cut], len(s)-cut)
}

// clipEvidence bounds a list of evidence entries: each entry by ClipLine,
// and the list by MaxStepEvidence, with the number left out as a last entry.
func clipEvidence(in []string) []string {
	if len(in) == 0 {
		return in
	}
	n := len(in)
	if n > MaxStepEvidence {
		n = MaxStepEvidence
	}
	out := make([]string, 0, n+1)
	for _, s := range in[:n] {
		out = append(out, ClipLine(s))
	}
	if len(in) > n {
		out = append(out, fmt.Sprintf("[%d more evidence entries not kept]", len(in)-n))
	}
	return out
}
