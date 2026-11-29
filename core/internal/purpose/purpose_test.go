package purpose

import "testing"

func TestEffectiveIsTheStrictest(t *testing.T) {
	cases := []struct {
		name string
		in   []string
		want string
	}{
		{"node production, environment test (T-161)", []string{Production, Test}, Production},
		{"environment production, node experimental", []string{Experimental, Production}, Production},
		{"only the node is labelled", []string{Test, Unset}, Test},
		{"only the environment is labelled", []string{Unset, Experimental}, Experimental},
		{"neither is labelled: no badge", []string{Unset, Unset}, Unset},
		{"no inputs", nil, Unset},
		{"several hosts: the strictest of all", []string{Experimental, Test, Unset, Production, Test}, Production},
		{"test over experimental", []string{Experimental, Test}, Test},
		{"an unknown value is ignored, not treated as strict", []string{"prod", Test}, Test},
	}
	for _, c := range cases {
		if got := Effective(c.in...); got != c.want {
			t.Errorf("%s: Effective(%q) = %q, want %q", c.name, c.in, got, c.want)
		}
	}
}

func TestCheck(t *testing.T) {
	for _, ok := range []string{Production, Test, Experimental, Unset} {
		if err := Check(ok); err != nil {
			t.Errorf("%q must be accepted: %v", ok, err)
		}
	}
	for _, bad := range []string{"prod", "Production", " production", "staging", "正式"} {
		if err := Check(bad); err == nil {
			t.Errorf("%q must be refused", bad)
		}
	}
}
