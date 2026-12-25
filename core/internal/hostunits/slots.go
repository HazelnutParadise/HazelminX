package hostunits

import (
	"context"
	"sync"
	"time"
)

// Slots bounds how many readings run at once for one key, usually a host. The
// executor runs eight actions at once for everybody, so without a limit an
// account that may only read could keep deployments waiting.
type Slots struct {
	// Max readings at once and how long one more waits for its turn.
	Max  int
	Wait time.Duration

	m sync.Map // key → chan struct{}
}

// Take waits for a turn. Without one in time it is a *Failure CodeBusy.
func (s *Slots) Take(ctx context.Context, key string) (release func(), err error) {
	v, _ := s.m.LoadOrStore(key, make(chan struct{}, s.Max))
	slots := v.(chan struct{})
	wait := time.NewTimer(s.Wait)
	defer wait.Stop()
	select {
	case slots <- struct{}{}:
		return func() { <-slots }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-wait.C:
		return nil, NewFailure(CodeBusy, "too many people are reading this host now; try again")
	}
}
