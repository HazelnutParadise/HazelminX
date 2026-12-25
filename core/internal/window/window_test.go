package window

import (
	"testing"
	"time"
)

func TestCurrent(t *testing.T) {
	all := []int{0, 1, 2, 3, 4, 5, 6}
	for name, tc := range map[string]struct {
		w               Window
		now, from, till string
	}{
		"later today":             {Window{all, "22:00", "23:30", "Asia/Taipei"}, "2026-12-25T10:00:00Z", "2026-12-25T14:00:00Z", "2026-12-25T15:30:00Z"},
		"open now":                {Window{all, "22:00", "23:30", "Asia/Taipei"}, "2026-12-25T14:10:00Z", "2026-12-25T14:00:00Z", "2026-12-25T15:30:00Z"},
		"its end is outside":      {Window{all, "22:00", "23:30", "Asia/Taipei"}, "2026-12-25T15:30:00Z", "2026-12-26T14:00:00Z", "2026-12-26T15:30:00Z"},
		"past midnight, open":     {Window{[]int{5}, "22:00", "04:00", "Asia/Taipei"}, "2026-12-25T19:00:00Z", "2026-12-25T14:00:00Z", "2026-12-25T20:00:00Z"},
		"past midnight, next":     {Window{[]int{5}, "22:00", "04:00", "Asia/Taipei"}, "2026-12-25T20:00:00Z", "2027-01-01T14:00:00Z", "2027-01-01T20:00:00Z"},
		"the zone's day, not UTC": {Window{[]int{6}, "01:00", "02:00", "Asia/Taipei"}, "2026-12-25T10:00:00Z", "2026-12-25T17:00:00Z", "2026-12-25T18:00:00Z"},
		"a whole day":             {Window{[]int{0}, "00:00", "00:00", "UTC"}, "2026-12-27T12:00:00Z", "2026-12-27T00:00:00Z", "2026-12-28T00:00:00Z"},
		// New York: 2027-03-14 02:00 jumps to 03:00; 2027-11-07 02:00 goes back to 01:00.
		"across the jump":         {Window{[]int{0}, "01:00", "04:00", "America/New_York"}, "2027-03-14T00:00:00Z", "2027-03-14T06:00:00Z", "2027-03-14T08:00:00Z"},
		"begins in the gap":       {Window{[]int{0}, "02:30", "04:00", "America/New_York"}, "2027-03-14T00:00:00Z", "2027-03-14T07:00:00Z", "2027-03-14T08:00:00Z"},
		"ends in the gap":         {Window{[]int{0}, "01:00", "02:30", "America/New_York"}, "2027-03-14T00:00:00Z", "2027-03-14T06:00:00Z", "2027-03-14T07:00:00Z"},
		"all of it in the gap":    {Window{[]int{0}, "02:10", "02:50", "America/New_York"}, "2027-03-14T00:00:00Z", "2027-03-21T06:10:00Z", "2027-03-21T06:50:00Z"},
		"the hour shown twice":    {Window{[]int{0}, "01:10", "01:40", "America/New_York"}, "2027-11-07T00:00:00Z", "2027-11-07T05:10:00Z", "2027-11-07T05:40:00Z"},
		"across the hour twice":   {Window{[]int{0}, "00:30", "03:00", "America/New_York"}, "2027-11-07T00:00:00Z", "2027-11-07T04:30:00Z", "2027-11-07T08:00:00Z"},
		"midnight does not exist": {Window{[]int{0}, "00:00", "02:00", "America/Santiago"}, "2026-09-06T00:00:00Z", "2026-09-06T04:00:00Z", "2026-09-06T05:00:00Z"},
	} {
		now, _ := time.Parse(time.RFC3339, tc.now)
		s, ok := tc.w.Current(now)
		if got := [2]string{s.From.Format(time.RFC3339), s.Until.Format(time.RFC3339)}; !ok || got != [2]string{tc.from, tc.till} {
			t.Errorf("%s: %v, want %s to %s", name, got, tc.from, tc.till)
		}
	}
}

// Every zone the database knows, every hour of a year: the window found is
// open now or ahead, and never longer than its wall clock plus the hour that
// clocks going back add.
func TestCurrentHoldsAllYear(t *testing.T) {
	for _, zone := range []string{"UTC", "Asia/Taipei", "America/New_York", "Europe/London", "Australia/Lord_Howe", "America/Santiago", "Africa/Casablanca", "Pacific/Chatham"} {
		w := Window{[]int{0, 3, 6}, "23:15", "02:45", zone}
		for now := time.Date(2026, 1, 1, 0, 7, 0, 0, time.UTC); now.Year() == 2026; now = now.Add(time.Hour) {
			s, ok := w.Current(now)
			if d := s.Until.Sub(s.From); !ok || !s.Until.After(now) || d < 2*time.Hour+30*time.Minute || d > 4*time.Hour+30*time.Minute || s.From.Sub(now) > 5*24*time.Hour {
				t.Fatalf("%s at %s: %v %v", zone, now, s, ok)
			}
		}
	}
}

func TestCheck(t *testing.T) {
	ok := Window{[]int{1}, "22:00", "04:00", "Asia/Taipei"}
	if err := ok.Check(); err != nil {
		t.Fatal(err)
	}
	for _, w := range []Window{
		{nil, "22:00", "04:00", "UTC"}, {[]int{7}, "22:00", "04:00", "UTC"}, {[]int{-1}, "22:00", "04:00", "UTC"}, {[]int{1, 1}, "22:00", "04:00", "UTC"},
		{[]int{1}, "24:00", "04:00", "UTC"}, {[]int{1}, "9:00", "10:00", "UTC"}, {[]int{1}, "", "04:00", "UTC"}, {[]int{1}, "22:00", "x", "UTC"},
		{[]int{1}, "22:00", "04:00", ""}, {[]int{1}, "22:00", "04:00", "Local"}, {[]int{1}, "22:00", "04:00", "../etc/passwd"}, {[]int{1}, "22:00", "04:00", "Mars/Base"},
	} {
		if w.Check() == nil {
			t.Errorf("%+v was accepted", w)
		}
		if _, found := w.Current(time.Now()); found {
			t.Errorf("%+v has an occurrence", w)
		}
	}
}
