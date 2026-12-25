// Package window works out a host's maintenance windows (SYS-003): the
// weekly times in which a change that was put off may begin.
package window

import (
	"errors"
	"slices"
	"time"
	_ "time/tzdata" // a host may have no zone database of its own
)

// Window is a weekly maintenance window, in the wall clock of its zone.
type Window struct {
	// Days the window begins on: 0 is Sunday, 6 is Saturday.
	Days []int `json:"days"`
	// Start and End are "HH:MM". An End at or before Start is on the next day.
	Start    string `json:"start"`
	End      string `json:"end"`
	TimeZone string `json:"timeZone"`
}

// Span is one occurrence: work may begin from From until just before Until.
type Span struct {
	From  time.Time `json:"from"`
	Until time.Time `json:"until"`
}

// Contains reports whether work may begin at t.
func (s Span) Contains(t time.Time) bool { return !t.Before(s.From) && t.Before(s.Until) }

const clock = "15:04"

func (w Window) parts() (start, end time.Time, loc *time.Location, err error) {
	if len(w.Days) == 0 || len(w.Days) > 7 {
		return start, end, nil, errors.New("days lists 1 to 7 days, 0 for Sunday to 6 for Saturday")
	}
	for i, d := range w.Days {
		if d < 0 || d > 6 || slices.Contains(w.Days[:i], d) {
			return start, end, nil, errors.New("days holds each day once, 0 for Sunday to 6 for Saturday")
		}
	}
	start, serr := time.Parse(clock, w.Start)
	end, eerr := time.Parse(clock, w.End)
	if serr != nil || eerr != nil || len(w.Start) != len(clock) || len(w.End) != len(clock) {
		return start, end, nil, errors.New("start and end are times such as 22:00")
	}
	if w.TimeZone == "" || w.TimeZone == "Local" || len(w.TimeZone) > 64 {
		return start, end, nil, errors.New("timeZone must be an IANA zone such as Asia/Taipei")
	}
	if loc, err = time.LoadLocation(w.TimeZone); err != nil {
		return start, end, nil, errors.New("timeZone must be an IANA zone such as Asia/Taipei")
	}
	return start, end, loc, nil
}

// Check says what is wrong with w, for the person who set it.
func (w Window) Check() error {
	_, _, _, err := w.parts()
	return err
}

// Current is the occurrence t falls in, or else the next one. ok is false
// for a window that Check refuses.
func (w Window) Current(t time.Time) (s Span, ok bool) {
	start, end, loc, err := w.parts()
	if err != nil {
		return s, false
	}
	over := 0
	if !end.After(start) {
		over = 1
	}
	day := t.In(loc)
	// From yesterday, whose window may still be open. Two weeks on, since a
	// weekly window can fall into the hour a clock change skips.
	for i := -1; i <= 14; i++ {
		date := time.Date(day.Year(), day.Month(), day.Day()+i, 0, 0, 0, 0, time.UTC)
		if !slices.Contains(w.Days, int(date.Weekday())) {
			continue
		}
		s = Span{at(date, start, loc), at(date.AddDate(0, 0, over), end, loc)}
		if s.Until.After(s.From) && s.Until.After(t) {
			return s, true
		}
	}
	return Span{}, false
}

// at is when the clocks of loc show hm on date. A time they show twice, as
// clocks go back, is the first of the two; one they skip is the moment they
// jump.
func at(date, hm time.Time, loc *time.Location) time.Time {
	wall := time.Date(date.Year(), date.Month(), date.Day(), hm.Hour(), hm.Minute(), 0, 0, time.UTC)
	offset := func(around time.Time) time.Duration {
		_, sec := around.In(loc).Zone()
		return time.Duration(sec) * time.Second
	}
	first := wall.Add(-offset(wall.Add(-24 * time.Hour)))
	second := wall.Add(-offset(wall.Add(24 * time.Hour)))
	if second.Before(first) {
		first, second = second, first
	}
	shows := func(t time.Time) bool { return t.Add(offset(t)).Equal(wall) }
	switch {
	case shows(first):
		return first.UTC()
	case shows(second):
		return second.UTC()
	}
	from, _ := second.In(loc).ZoneBounds()
	return from.UTC()
}
