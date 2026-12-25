package hostprocesses

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// Every check that blocks a plan or warns about it is shown in the user's language, so one added here without
// words in the web's locale files would reach the screen as English prose (ticket 023.4).
func TestChecksHaveWordsInTheWeb(t *testing.T) {
	const locales = "../../../web/src/i18n/locales"
	if _, err := os.Stat(locales); err != nil {
		t.Skip("the web sources are not here")
	}
	src, err := os.ReadFile("hostprocesses.go")
	if err != nil {
		t.Fatal(err)
	}
	var want []string
	for _, m := range regexp.MustCompile(`check\("([a-z-]+)", plans\.Check(Failed|Warning|HighRisk)`).FindAllSubmatch(src, -1) {
		if id := string(m[1]); !slices.Contains(want, id) {
			want = append(want, id)
		}
	}
	if len(want) < 5 {
		t.Fatalf("found only %q: the pattern no longer matches the source", want)
	}
	for _, lang := range []string{"zh-TW", "en"} {
		b, err := os.ReadFile(filepath.Join(locales, lang+".json"))
		if err != nil {
			t.Fatal(err)
		}
		var f struct {
			Nodes map[string]json.RawMessage `json:"nodes"`
		}
		if err := json.Unmarshal(b, &f); err != nil {
			t.Fatal(err)
		}
		var words struct {
			Check map[string]string `json:"check"`
		}
		if err := json.Unmarshal(f.Nodes["processes"], &words); err != nil {
			t.Fatal(err)
		}
		for _, id := range want {
			if words.Check[id] == "" {
				t.Errorf("%s: no words for the check %q", lang, id)
			}
		}
		for key := range words.Check {
			// "way-in-failed" is the check way-in with the result failed.
			if !slices.ContainsFunc(want, func(id string) bool { return key == id || strings.HasPrefix(key, id+"-") }) {
				t.Errorf("%s: words for %q, which is no check", lang, key)
			}
		}
	}
}
