// Package purpose is the purpose level of nodes and project environments
// (addendum 03, mechanism three; ROB-005). A level changes no permission:
// it is shown as a badge, and confirmation screens name it for production.
package purpose

import "fmt"

// Levels, strictest first. Unset means nobody labelled the resource.
const (
	Production   = "production"
	Test         = "test"
	Experimental = "experimental"
	Unset        = ""
)

// rank orders levels by strictness; Unset is below all of them.
var rank = map[string]int{Production: 3, Test: 2, Experimental: 1, Unset: 0}

// Valid reports whether s is a level or Unset.
func Valid(s string) bool {
	_, ok := rank[s]
	return ok
}

// Check returns an error naming the accepted values when s is not one.
func Check(s string) error {
	if !Valid(s) {
		return fmt.Errorf("purpose must be %q, %q, %q or empty", Production, Test, Experimental)
	}
	return nil
}

// Effective is the level of a resource given the levels of everything it
// runs on and belongs to: the strictest of them, production > test >
// experimental. Unset entries are ignored; all unset gives Unset, and then
// no badge is shown and no confirmation changes. Values that are not levels
// are ignored like Unset.
func Effective(levels ...string) string {
	best := Unset
	for _, l := range levels {
		if rank[l] > rank[best] {
			best = l
		}
	}
	return best
}
