package iam

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"
)

// wrongCode is a six-digit code that is not one the service accepts now.
func wrongCode(seed []byte, clk *fakeClock, i int) string {
	accepted := map[string]bool{}
	for d := int64(-1); d <= 1; d++ {
		accepted[TOTPCode(seed, TOTPStep(clk.now())+d)] = true
	}
	for {
		c := fmt.Sprintf("%06d", i%1000000)
		if !accepted[c] {
			return c
		}
		i++
	}
}

// secondStep logs in with the password from ip and answers the second step.
func secondStep(t *testing.T, svc *Service, ip string, proof Proof) (*LoginResult, error) {
	t.Helper()
	ctx := context.Background()
	login, err := svc.Login(ctx, "owner", ownerPW, Source{IP: ip})
	if err != nil {
		return nil, fmt.Errorf("first step from %s: %w", ip, err)
	}
	if login.Challenge == nil {
		t.Fatalf("no second step asked from %s", ip)
	}
	return svc.CompleteSecondFactor(ctx, login.Challenge.Token, proof, testRP, Source{IP: ip})
}

func budgetService(t *testing.T) (*Service, *fakeClock, []byte) {
	svc, clk, seed, _ := budgetServiceWithOwner(t)
	return svc, clk, seed
}

// budgetServiceWithOwner also returns the owner's session, which was made
// from 10.0.0.1.
func budgetServiceWithOwner(t *testing.T) (*Service, *fakeClock, []byte, *Principal) {
	t.Helper()
	svc, clk := newMFATestService(t)
	p, _ := ownerSession(t, svc)
	seed := enrollTOTP(t, svc, clk, p)
	clk.advance(time.Minute)
	return svc, clk, seed, p
}

// Ticket 118: someone who has the password sends wrong codes from one
// address until it is cooled down. The owner, signing in from another
// address they never used, still gets in with the right code.
func TestWrongCodesFromOneSourceDoNotLockTheOwnerOutElsewhere(t *testing.T) {
	svc, clk, seed := budgetService(t)
	const attacker, elsewhere = "203.0.113.7", "198.51.100.20"
	throttled := false
	for i := 0; i < 40 && !throttled; i++ {
		_, err := secondStep(t, svc, attacker, Proof{Method: MethodTOTP, Code: wrongCode(seed, clk, i)})
		switch {
		case errors.Is(err, ErrThrottled):
			throttled = true
		case errors.Is(err, ErrSecondFactor):
		default:
			t.Fatalf("attacker's guess %d: %v", i, err)
		}
	}
	if !throttled {
		t.Fatal("one source was never cooled down")
	}
	// The attacker's source stays refused, even with the right code.
	if _, err := secondStep(t, svc, attacker, Proof{Method: MethodTOTP, Code: TOTPCode(seed, TOTPStep(clk.now()))}); !errors.Is(err, ErrThrottled) {
		t.Fatalf("the cooled-down source was let through: %v", err)
	}
	r, err := secondStep(t, svc, elsewhere, Proof{Method: MethodTOTP, Code: TOTPCode(seed, TOTPStep(clk.now()))})
	if err != nil || r.Session == nil {
		t.Fatalf("the owner is locked out from another address: %v", err)
	}
}

// One source gets a handful of guesses, then waits: guessing from one
// address is still bounded.
func TestOneSourceGetsOnlyAFewGuessesBeforeItWaits(t *testing.T) {
	svc, clk, seed := budgetService(t)
	checked := 0
	for i := 0; i < 60; i++ {
		_, err := secondStep(t, svc, "203.0.113.7", Proof{Method: MethodTOTP, Code: wrongCode(seed, clk, i)})
		if errors.Is(err, ErrSecondFactor) {
			checked++
		}
	}
	if checked == 0 || checked > DefaultLimiterPolicy.AccountFreeFailures {
		t.Fatalf("%d guesses were checked from one source without waiting", checked)
	}
}

// An attacker with many addresses does not get a handful of guesses per
// address without end: across all of them the account's code guesses are
// capped. Past the cap an unknown address is refused even with the right
// code, while the ways in that cannot be guessed stay open: an address the
// owner signed in from before, and a recovery code.
func TestCodeGuessesAcrossSourcesAreCappedPerAccount(t *testing.T) {
	svc, clk, seed, p := budgetServiceWithOwner(t)
	ctx := context.Background()
	codes, err := svc.RegenerateRecoveryCodes(ctx, p, Source{IP: "10.0.0.1"})
	if err != nil {
		t.Fatal(err)
	}
	limit := DefaultLimiterPolicy.SecondFactorGuesses
	checked, refused := 0, 0
	for i := 0; i < limit*3; i++ {
		_, err := secondStep(t, svc, fmt.Sprintf("203.0.%d.%d", i/250, i%250+1), Proof{Method: MethodTOTP, Code: wrongCode(seed, clk, i)})
		switch {
		case errors.Is(err, ErrSecondFactor):
			checked++
		case errors.Is(err, ErrThrottled):
			refused++
		default:
			t.Fatalf("guess %d: %v", i, err)
		}
	}
	if checked != limit || refused != limit*2 {
		t.Fatalf("checked %d guesses across sources (cap %d), refused %d", checked, limit, refused)
	}
	good := func() Proof { return Proof{Method: MethodTOTP, Code: TOTPCode(seed, TOTPStep(clk.now()))} }
	// An address never seen: refused with how long to wait, right code or not.
	r, err := secondStep(t, svc, "198.51.100.99", good())
	if !errors.Is(err, ErrThrottled) || r == nil || r.RetryAfter <= 0 || r.RetryAfter > DefaultLimiterPolicy.SecondFactorWindow {
		t.Fatalf("an unknown address past the cap: %+v %v", r, err)
	}
	// The address the owner set the account up from is not affected.
	if r, err := secondStep(t, svc, "10.0.0.1", good()); err != nil || r.Session == nil {
		t.Fatalf("the owner's own address is refused: %v", err)
	}
	// A recovery code cannot be guessed and is not part of the cap.
	if r, err := secondStep(t, svc, "198.51.100.77", Proof{Method: MethodRecovery, Code: codes[0]}); err != nil || r.Session == nil {
		t.Fatalf("a recovery code from a new address is refused: %v", err)
	}
	// The cap is a window, not a lock: after it, a new address works again.
	clk.advance(DefaultLimiterPolicy.SecondFactorWindow + time.Minute)
	if r, err := secondStep(t, svc, "198.51.100.99", good()); err != nil || r.Session == nil {
		t.Fatalf("after the window: %v", err)
	}
}

// Recovery codes have their own cap: without it, changing address would
// buy a few more guesses each time, without end.
func TestRecoveryCodeGuessesAcrossSourcesAreCappedToo(t *testing.T) {
	svc, clk := newMFATestService(t)
	svc.recoveryGuesses = newGuessBudget(40, svc.cfg.Limiter.SecondFactorWindow, clk.now)
	p, _ := ownerSession(t, svc)
	seed := enrollTOTP(t, svc, clk, p)
	clk.advance(time.Minute)
	checked := 0
	for i := 0; i < 120; i++ {
		_, err := secondStep(t, svc, fmt.Sprintf("203.0.%d.%d", i/250, i%250+1), Proof{Method: MethodRecovery, Code: "22222222"})
		if errors.Is(err, ErrSecondFactor) {
			checked++
		} else if !errors.Is(err, ErrThrottled) {
			t.Fatalf("guess %d: %v", i, err)
		}
	}
	if checked != 40 {
		t.Fatalf("%d wrong recovery codes were checked across sources, cap 40", checked)
	}
	// The code budget is separate: the owner still gets in with a code.
	if r, err := secondStep(t, svc, "198.51.100.99", Proof{Method: MethodTOTP, Code: TOTPCode(seed, TOTPStep(clk.now()))}); err != nil || r.Session == nil {
		t.Fatalf("recovery guesses used up the code budget: %v", err)
	}
	if DefaultLimiterPolicy.RecoveryCodeGuesses < 100 || DefaultLimiterPolicy.RecoveryCodeGuesses > 10000 {
		t.Fatalf("default recovery cap %d", DefaultLimiterPolicy.RecoveryCodeGuesses)
	}
}

// Wrong recovery codes do not use up the code guesses, so sending them
// cannot be used to close the account to new addresses.
func TestOnlyCodeGuessesCountTowardsTheCap(t *testing.T) {
	svc, clk, seed := budgetService(t)
	limit := DefaultLimiterPolicy.SecondFactorGuesses
	for i := 0; i < limit*2; i++ {
		_, err := secondStep(t, svc, fmt.Sprintf("203.0.%d.%d", i/250, i%250+1), Proof{Method: MethodRecovery, Code: "22222222"})
		if !errors.Is(err, ErrSecondFactor) && !errors.Is(err, ErrThrottled) {
			t.Fatalf("recovery guess %d: %v", i, err)
		}
	}
	if r, err := secondStep(t, svc, "198.51.100.99", Proof{Method: MethodTOTP, Code: TOTPCode(seed, TOTPStep(clk.now()))}); err != nil || r.Session == nil {
		t.Fatalf("wrong recovery codes closed the account to a new address: %v", err)
	}
}

// Where everyone shares one address (a reverse proxy that is not configured
// as trusted), wrong codes cool that address down for codes. An owner with
// a passkey still gets in: passkey answers are counted apart.
func TestWrongCodesDoNotCoolDownThePasskeyOnASharedAddress(t *testing.T) {
	svc, clk := newMFATestService(t)
	ctx := context.Background()
	p, _ := ownerSession(t, svc)
	auth := newSoftAuthenticator(t)
	registerPasskey(t, svc, p, auth)
	seed := enrollTOTP(t, svc, clk, p)
	clk.advance(time.Minute)
	const shared = "10.0.0.1"
	throttled := false
	for i := 0; i < 40 && !throttled; i++ {
		_, err := secondStep(t, svc, shared, Proof{Method: MethodTOTP, Code: wrongCode(seed, clk, i)})
		throttled = errors.Is(err, ErrThrottled)
	}
	if !throttled {
		t.Fatal("codes from the shared address were never cooled down")
	}
	login, err := svc.Login(ctx, "owner", ownerPW, Source{IP: shared, RPID: testRP.ID})
	if err != nil || login.Challenge == nil {
		t.Fatalf("password step: %v", err)
	}
	opts, err := svc.BeginPasskeyLogin(ctx, login.Challenge.Token, testRP)
	if err != nil {
		t.Fatal(err)
	}
	done, err := svc.CompleteSecondFactor(ctx, login.Challenge.Token, Proof{Method: MethodPasskey, Credential: auth.assert(t, opts, testRP.Origin)}, testRP, Source{IP: shared})
	if err != nil || done.Session == nil {
		t.Fatalf("the owner's passkey is cooled down by someone else's wrong codes: %v", err)
	}
}
