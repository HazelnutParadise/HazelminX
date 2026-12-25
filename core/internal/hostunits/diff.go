package hostunits

import (
	"regexp"
	"slices"
	"strings"

	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
)

// line is one setting as systemd reads it: lines that end in a backslash
// joined with the ones after them.
type line struct {
	section, raw string
	// path names the setting; shown is what a person may read, unless
	// secret.
	path, shown string
	secret      bool
	// root: the setting decides what runs, as whom, or with which files.
	root bool
}

// settingLines splits a unit file the way systemd does. Getting a joined
// line wrong would hide a setting behind a masked one, so this follows
// systemd's config_parse: leading blanks are dropped, a comment inside a
// joined line is skipped, and only an unescaped backslash at the very end
// joins.
func settingLines(text string) []line {
	var out []line
	section, joined, joining := "", "", false
	flush := func() {
		if l := strings.TrimSpace(joined); l != "" {
			if strings.HasPrefix(l, "[") {
				section = strings.Trim(l, "[]")
			}
			out = append(out, describe(section, l))
		}
		joined, joining = "", false
	}
	for l := range strings.SplitSeq(text, "\n") {
		l = strings.TrimLeft(l, " \t\r")
		if strings.HasPrefix(l, "#") || strings.HasPrefix(l, ";") {
			out = append(out, comment(section, l))
			continue
		}
		joined += l
		escaped := false
		for _, r := range l {
			escaped = !escaped && r == '\\'
		}
		if joining = escaped; escaped {
			joined = joined[:len(joined)-1] + " "
			continue
		}
		flush()
	}
	if joining {
		flush()
	}
	return out
}

var valueWords = []string{"environment", "credential", "password", "passwd", "secret", "token", "key"}

// comment: a setting somebody commented out can still hold a password.
func comment(section, l string) line {
	c := line{section: section, raw: l, path: "comment", shown: l}
	if low := strings.ToLower(l); slices.ContainsFunc(valueWords, func(w string) bool { return strings.Contains(low, w) }) {
		c.secret = true
	}
	return c
}

func describe(section, l string) line {
	key, value, ok := strings.Cut(l, "=")
	key, value = strings.TrimSpace(key), strings.TrimSpace(value)
	d := line{section: section, raw: l, path: section, shown: l}
	if strings.HasPrefix(l, "[") {
		return d
	}
	if !ok {
		// Not a setting; systemd ignores it. It may be the rest of one.
		d.path, d.secret = section+".?", true
		return d
	}
	d.path = section + "." + key
	switch low := strings.ToLower(key); {
	case low == "environment":
		d.secret, d.root = value != "", true
		if d.secret {
			d.path += "[" + strings.Join(names(value), ", ") + "]"
		}
	case strings.HasPrefix(low, "setcredential"):
		id, _, _ := strings.Cut(value, ":")
		d.secret, d.root = value != "", true
		if d.secret {
			d.path += "[" + plain(id) + "]"
		}
	case strings.HasPrefix(low, "exec"), strings.HasPrefix(low, "root"), strings.HasPrefix(low, "loadcredential"),
		strings.HasPrefix(low, "importcredential"), strings.HasPrefix(low, "bind"), strings.HasSuffix(low, "capabilities"), strings.HasSuffix(low, "boundingset"),
		slices.Contains([]string{"user", "group", "supplementarygroups", "dynamicuser", "permissionsstartonly", "environmentfile", "passenvironment", "pamname", "workingdirectory", "nonewprivileges"}, low):
		d.root = true
	}
	return d
}

var variable = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

func plain(name string) string {
	if variable.MatchString(name) {
		return name
	}
	return "?"
}

// names lists the variables an Environment= value sets, "?" for one that
// cannot be told, never a value. A variable can be code (LD_PRELOAD), so
// they are shown.
func names(value string) []string {
	var out []string
	var word strings.Builder
	var quote rune
	started, escaped := false, false
	end := func() {
		if started {
			name, _, ok := strings.Cut(word.String(), "=")
			if !ok {
				name = "?"
			}
			out = append(out, plain(name))
		}
		word.Reset()
		started = false
	}
	for _, r := range value {
		switch {
		case escaped:
			word.WriteRune(r)
			escaped = false
		case r == '\\':
			escaped, started = true, true
		case quote != 0 && r == quote:
			quote = 0
		case quote == 0 && (r == '"' || r == '\''):
			quote, started = r, true
		case quote == 0 && (r == ' ' || r == '\t'):
			end()
		default:
			word.WriteRune(r)
			started = true
		}
	}
	if quote != 0 || escaped {
		return append(out, "?")
	}
	end()
	return out
}

// diff is the setting-by-setting difference for the plan, and the added or
// removed lines that decide what runs on the host, as people may read them.
func diff(before, after string) ([]plans.Change, []string) {
	a, b := settingLines(before), settingLines(after)
	var out []plans.Change
	var root []string
	add := func(l line, op string) {
		c := plans.Change{Path: l.path, Op: op, Secret: l.secret}
		shown := l.shown
		if l.secret {
			shown = l.path + " (value not shown)"
		}
		// The digest covers the raw line of a secret; the plan drops it.
		if op == "remove" {
			c.Before = l.raw
		} else {
			c.After = l.raw
		}
		out = append(out, c)
		if l.root {
			root = append(root, map[string]string{"add": "+ ", "remove": "- "}[op]+shown)
		}
	}
	same := func(x, y line) bool { return x.section == y.section && x.raw == y.raw }
	for len(a) > 0 && len(b) > 0 && same(a[0], b[0]) {
		a, b = a[1:], b[1:]
	}
	for len(a) > 0 && len(b) > 0 && same(a[len(a)-1], b[len(b)-1]) {
		a, b = a[:len(a)-1], b[:len(b)-1]
	}
	if len(a)*len(b) > (maxLines+1)*(maxLines+1) {
		// Only a file somebody else made is this long.
		for _, l := range a {
			add(l, "remove")
		}
		for _, l := range b {
			add(l, "add")
		}
		return out, root
	}
	// longest[i][j]: how many lines a[i:] and b[j:] have in common, in order.
	longest := make([][]int32, len(a)+1)
	for i := range longest {
		longest[i] = make([]int32, len(b)+1)
	}
	for i := len(a) - 1; i >= 0; i-- {
		for j := len(b) - 1; j >= 0; j-- {
			if same(a[i], b[j]) {
				longest[i][j] = longest[i+1][j+1] + 1
			} else {
				longest[i][j] = max(longest[i+1][j], longest[i][j+1])
			}
		}
	}
	i, j := 0, 0
	for i < len(a) || j < len(b) {
		switch {
		case i < len(a) && j < len(b) && same(a[i], b[j]):
			i, j = i+1, j+1
		case j == len(b) || i < len(a) && longest[i+1][j] >= longest[i][j+1]:
			add(a[i], "remove")
			i++
		default:
			add(b[j], "add")
			j++
		}
	}
	return out, root
}
