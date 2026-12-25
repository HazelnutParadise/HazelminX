package hostpackages

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"testing"
)

// Every check that blocks a plan or warns about it is shown in the user's language, so a check added here
// without words in the web's locale files would reach the screen as English prose (ticket 021.4).
func TestChecksHaveWordsInTheWeb(t *testing.T) {
	const locales = "../../../web/src/i18n/locales"
	if _, err := os.Stat(locales); err != nil {
		t.Skip("the web sources are not here")
	}
	var src []byte
	for _, f := range []string{"hostpackages.go", "source.go"} {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		src = append(src, b...)
	}
	names := map[string]string{"checkSecurity": checkSecurity, "checkFound": checkFound}
	// Said in the four answers of the dialog (packages.rebootAfter, packages.servicesUnknown).
	said := []string{"restart-needed", "services-known"}
	var want []string
	for _, m := range regexp.MustCompile(`check\((?:"([a-z-]+)"|(check[A-Z]\w+)),\s*plans\.Check(Failed|Warning|HighRisk)`).FindAllSubmatch(src, -1) {
		id := string(m[1])
		if id == "" {
			if id = names[string(m[2])]; id == "" {
				t.Fatalf("unknown check constant %s", m[2])
			}
		}
		if !slices.Contains(said, id) && !slices.Contains(want, id) {
			want = append(want, id)
		}
	}
	slices.Sort(want)
	if len(want) < 12 {
		t.Fatalf("found only %q: the pattern no longer matches the source", want)
	}
	for _, lang := range []string{"zh-TW", "en"} {
		b, err := os.ReadFile(filepath.Join(locales, lang+".json"))
		if err != nil {
			t.Fatal(err)
		}
		var f struct {
			Packages struct {
				Check map[string]string `json:"check"`
			} `json:"packages"`
		}
		if err := json.Unmarshal(b, &f); err != nil {
			t.Fatal(err)
		}
		var got []string
		for id := range f.Packages.Check {
			got = append(got, id)
		}
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Errorf("%s: words for %q, checks are %q", lang, got, want)
		}
	}
}
