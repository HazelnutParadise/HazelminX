package hostunits

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestSlotsBoundReadingsPerHost(t *testing.T) {
	s := &Slots{Max: 1, Wait: 20 * time.Millisecond}
	release, err := s.Take(context.Background(), "a")
	if err != nil {
		t.Fatal(err)
	}
	var f *Failure
	if _, err := s.Take(context.Background(), "a"); !errors.As(err, &f) || f.Code != CodeBusy {
		t.Fatalf("a second reading at once: %v", err)
	}
	other, err := s.Take(context.Background(), "b")
	if err != nil {
		t.Fatalf("another host waited: %v", err)
	}
	other()
	release()
	if _, err := s.Take(context.Background(), "a"); err != nil {
		t.Fatalf("after the first ended: %v", err)
	}
}
