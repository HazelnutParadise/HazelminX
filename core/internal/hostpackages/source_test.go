package hostpackages

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ProtonMail/go-crypto/openpgp"
	"github.com/ProtonMail/go-crypto/openpgp/armor"
	"github.com/ProtonMail/go-crypto/openpgp/packet"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/netguard"
	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/plans"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

func newKey(t *testing.T, name string, c *packet.Config) *openpgp.Entity {
	t.Helper()
	if c == nil {
		c = &packet.Config{}
	}
	c.Algorithm = packet.PubKeyAlgoEdDSA
	e, err := openpgp.NewEntity(name, "", "repo@example.com", c)
	if err != nil {
		t.Fatal(err)
	}
	return e
}

func armored(t *testing.T, kind string, raw []byte) string {
	t.Helper()
	var b bytes.Buffer
	w, err := armor.Encode(&b, kind, nil)
	if err == nil {
		_, err = w.Write(raw)
	}
	if err == nil {
		err = w.Close()
	}
	if err != nil {
		t.Fatal(err)
	}
	return b.String()
}

func public(t *testing.T, es ...*openpgp.Entity) []byte {
	t.Helper()
	var b bytes.Buffer
	for _, e := range es {
		if err := e.Serialize(&b); err != nil {
			t.Fatal(err)
		}
	}
	return b.Bytes()
}

func fingerprint(e *openpgp.Entity) string {
	return strings.ToUpper(digestHex(e.PrimaryKey.Fingerprint))
}

func digestHex(b []byte) string {
	const d = "0123456789abcdef"
	var s strings.Builder
	for _, c := range b {
		s.WriteByte(d[c>>4])
		s.WriteByte(d[c&15])
	}
	return s.String()
}

// The values the executor's own test a_grant_fits_one_key_and_one_address holds.
func TestTheSourceBindingsAreTheExecutors(t *testing.T) {
	s := NewSource{Name: "docker", URL: "https://download.example/linux/debian", Suite: "trixie", Components: []string{"stable"},
		Key: "-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nmDMEAAAA\n=abcd\n-----END PGP PUBLIC KEY BLOCK-----\n"}
	if got := SourceAddBinding(s); got != "6b77b48ca720d6339d92aa82bde6766dabf048841e4993c0580911527a9a573f" {
		t.Errorf("add %s", got)
	}
	if got := SourceRemoveBinding(OldSource{"apt", "docker", strings.Repeat("a", 64)}); got != "4ea9d24f25a9ba1ff20af230cd155d7ced809dd95291c2f2b64523935ee031b5" {
		t.Errorf("remove %s", got)
	}
}

// Every key in the file is shown, and a file that holds more than can be
// shown is refused.
func TestAKeyFileIsShownWholeOrRefused(t *testing.T) {
	a, b := newKey(t, "Repo\u0007 A", nil), newKey(t, "B", &packet.Config{KeyLifetimeSecs: 3600, Time: func() time.Time { return time.Now().Add(-2 * time.Hour) }})
	raw := public(t, a, b)
	for _, file := range [][]byte{raw, []byte(armored(t, openpgp.PublicKeyType, raw))} {
		k, err := ParseKey(file)
		if err != nil {
			t.Fatal(err)
		}
		if len(k.Keys) != 2 || k.Keys[0].Fingerprint != fingerprint(a) || k.Keys[1].Fingerprint != fingerprint(b) || !strings.HasPrefix(k.Keys[0].Users[0], "Repo A") {
			t.Fatalf("%+v", k.Keys)
		}
		if !k.Keys[0].usable(time.Now()) || k.Keys[1].usable(time.Now()) {
			t.Fatalf("expiry %+v", k.Keys)
		}
		// What is shown is what is sent, and reading it again changes nothing.
		if again, err := ParseKey([]byte(k.Key)); err != nil || again.Key != k.Key {
			t.Fatalf("%v", err)
		}
	}
	var private bytes.Buffer
	if err := a.SerializePrivate(&private, nil); err != nil {
		t.Fatal(err)
	}
	pub := armored(t, openpgp.PublicKeyType, raw)
	for name, file := range map[string]string{
		"empty": "", "a page": "<html>SECRET</html>", "private": private.String(), "private, armored": armored(t, openpgp.PrivateKeyType, private.Bytes()),
		"private under a public name": armored(t, openpgp.PublicKeyType, private.Bytes()), "two blocks": pub + pub, "cut": string(raw[:len(raw)-10]),
		"more behind it": string(raw) + "SECRET", "too long": armored(t, openpgp.PublicKeyType, slices.Repeat(raw, 200)),
	} {
		if _, err := ParseKey([]byte(file)); !errors.Is(err, ErrKey) || strings.Contains(err.Error(), "SECRET") {
			t.Errorf("%s: %v", name, err)
		}
	}
	revoked := newKey(t, "R", nil)
	if err := revoked.RevokeKey(packet.KeyCompromised, "", nil); err != nil {
		t.Fatal(err)
	}
	if k, err := ParseKey(public(t, revoked)); err != nil || k.Keys[0].usable(time.Now()) {
		t.Errorf("revoked: %v %+v", err, k)
	}
}

type answers map[string]func() (*http.Response, error)

func (a answers) RoundTrip(r *http.Request) (*http.Response, error) {
	if f := a[r.URL.String()]; f != nil {
		res, err := f()
		if res != nil {
			res.Request = r
		}
		return res, err
	}
	return nil, errors.New("SECRET unexpected " + r.URL.String())
}

// The server cannot be used to read what is inside the network, nor to tell
// what is there.
func TestAKeyAddressReadsNothingElse(t *testing.T) {
	raw := string(public(t, newKey(t, "A", nil)))
	say := func(code int, body, to string) func() (*http.Response, error) {
		return func() (*http.Response, error) {
			return &http.Response{StatusCode: code, Header: http.Header{"Location": {to}}, Body: io.NopCloser(strings.NewReader(body))}, nil
		}
	}
	s := &Service{KeyTransport: answers{
		"https://r.example/k": say(200, raw, ""), "https://r.example/moved": say(302, "", "https://r.example/k"),
		"https://r.example/plain": say(302, "", "http://r.example/k"), "https://r.example/user": say(302, "", "https://a:b@r.example/k"),
		"https://r.example/loop": say(302, "", "https://r.example/loop"), "https://r.example/page": say(200, "SECRET", ""),
		"https://r.example/none": say(404, "SECRET", ""),
	}}
	for _, u := range []string{"https://r.example/k", "https://r.example/moved"} {
		if k, err := s.FetchKey(context.Background(), u); err != nil || len(k.Keys) != 1 {
			t.Errorf("%s: %v", u, err)
		}
	}
	for _, u := range []string{"", "http://r.example/k", "file:///etc/passwd", "https://a:b@r.example/k", "https:r.example/k", "https://r.example/plain",
		"https://r.example/user", "https://r.example/loop", "https://r.example/page", "https://r.example/none", "https://r.example/unknown"} {
		if _, err := s.FetchKey(context.Background(), u); !errors.Is(err, ErrKey) || strings.Contains(err.Error(), "SECRET") || strings.Contains(err.Error(), "404") {
			t.Errorf("%s: %v", u, err)
		}
	}
	// With the real transport.
	for _, u := range []string{"https://localhost:1/k", "https://127.0.0.1:1/k", "https://[::ffff:10.0.0.5]/k", "https://169.254.169.254/latest", "https://0x7f000001/k"} {
		if _, err := (&Service{}).FetchKey(context.Background(), u); !errors.Is(err, ErrKey) {
			t.Errorf("%s: %v", u, err)
		}
	}
}

type srcHub struct {
	*fake
	sources []protocol.PackageSource
	manager string
	readErr []error
}

func (h *srcHub) RequestPackages(_ context.Context, _ string, _ protocol.ExecutorGrant, q protocol.PackageQuestion) (*protocol.PackagesReport, error) {
	h.asked = append(h.asked, q)
	if len(h.readErr) > 0 {
		err := h.readErr[0]
		h.readErr = h.readErr[1:]
		return nil, err
	}
	return &protocol.PackagesReport{Answer: protocol.PackageAnswer{Sources: &protocol.PackageSources{Manager: h.manager, Sources: h.sources}}}, nil
}

func newHost() (*srcHub, *Service) {
	h := &srcHub{fake: &fake{now: time.Now()}, manager: "apt"}
	s := h.service()
	s.Hub = h
	s.Resolve = func(_ context.Context, host string) ([]netip.Addr, error) {
		switch host {
		case "inside.example":
			return nil, netguard.ErrAddress
		case "none.example":
			return nil, netguard.ErrResolve
		}
		return nil, nil
	}
	return h, s
}

func addDocker(key string, set map[string]any) json.RawMessage {
	m := map[string]any{"nodeId": "nod_1", "op": "add", "name": "docker", "url": "https://download.example/linux/debian", "suite": "trixie", "components": []string{"stable"}, "key": key}
	for k, v := range set {
		if v == nil {
			delete(m, k)
		} else {
			m[k] = v
		}
	}
	b, _ := json.Marshal(m)
	return b
}

func own(digest string) protocol.PackageSource {
	return protocol.PackageSource{Name: "docker", URL: "https://download.example/linux/debian", Trust: "verified", File: "/etc/apt/sources.list.d/hazelminx-docker.sources",
		Own: &protocol.OwnPackageSource{Name: "docker", Digest: digest}}
}

// SYS-012: the domain, the fingerprint and what it means are in the plan.
func TestThePlanShowsWhomTheHostWouldTrust(t *testing.T) {
	h, s := newHost()
	e := newKey(t, "Docker", nil)
	key := armored(t, openpgp.PublicKeyType, public(t, e))
	d, err := SourcePlanKind{s}.Draft(context.Background(), addDocker(key, nil))
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]any{}
	for _, c := range d.Changes {
		got[c.Path] = c.After
	}
	if got["domain"] != "download.example" || got["signing-key"] != fingerprint(e) || got["suite"] != "trixie stable" || !d.RequireApproval || checks(d) != "trusted-as-root=warning" {
		t.Fatalf("%v %s", got, checks(d))
	}

	past := newKey(t, "Old", &packet.Config{KeyLifetimeSecs: 60, Time: func() time.Time { return time.Now().Add(-time.Hour) }})
	for want, tc := range map[string]struct {
		set map[string]any
		on  func()
	}{
		"address-public=failed": {map[string]any{"url": "https://inside.example/x"}, nil},
		"signing-key=failed":    {map[string]any{"key": armored(t, openpgp.PublicKeyType, public(t, past))}, nil},
		"fits-host=failed":      {map[string]any{"suite": nil, "components": nil}, nil},
		"not-there-yet=failed": {nil, func() {
			h.sources = []protocol.PackageSource{{URL: "https://download.example/linux/debian/", File: "/etc/apt/a.list"}}
		}},
		"sources-readable=failed": {nil, func() { h.readErr = []error{nodes.ErrNodeOffline} }},
	} {
		h.sources = nil
		if tc.on != nil {
			tc.on()
		}
		if d, err := (SourcePlanKind{s}).Draft(context.Background(), addDocker(key, tc.set)); err != nil || !strings.Contains(checks(d), want) {
			t.Errorf("%s: %v %+v", want, err, d)
		}
	}
	h.sources, h.readErr = nil, nil
	if d, err := (SourcePlanKind{s}).Draft(context.Background(), addDocker(key, map[string]any{"url": "https://none.example/x"})); err != nil || !strings.Contains(checks(d), "address-public=failed") {
		t.Errorf("no such name: %v", err)
	}

	h.asked = nil
	for _, set := range []map[string]any{{"key": nil}, {"key": ""}, {"key": "x"}, {"name": "../a"}, {"name": "-a"}, {"url": "http://a.example/x"}, {"url": "https://u:p@a.example/x"},
		{"url": "https://a.example/x\nTrusted: yes"}, {"url": "https://a.example/a/../b"}, {"url": "https://a.example/x?token=1"}, {"suite": "a\nTrusted: yes"}, {"suite": "../a"},
		{"components": []string{}}, {"components": []string{""}}, {"op": "replace"}, {"op": "remove"}, {"trusted": true}, {"fingerprint": "fp"}, {"digest": "x"}, {"manager": "apt"}} {
		if _, err := (SourcePlanKind{s}).Draft(context.Background(), addDocker(key, set)); !errors.Is(err, plans.ErrInvalid) {
			t.Errorf("%v: %v", set, err)
		}
	}
	if len(h.asked) != 0 {
		t.Errorf("the host was asked %d times", len(h.asked))
	}
}

func sourceJob(t *testing.T, s *Service, raw json.RawMessage) (*jobs.Job, error) {
	t.Helper()
	d, err := SourcePlanKind{s}.Draft(context.Background(), raw)
	if err != nil {
		t.Fatal(err)
	}
	r, err := SourcePlanKind{s}.Job(&plans.Plan{Params: raw, Targets: d.Targets, Changes: d.Changes, Checks: d.Checks})
	return &jobs.Job{Kind: r.Kind, Params: r.Params, Node: r.Node, Requester: "usr_1"}, err
}

// The key that was approved is the one that is sent and bound; the job ends
// on what the host holds.
func TestTheSourceJobSendsTheApprovedKey(t *testing.T) {
	h, s := newHost()
	k, err := ParseKey(public(t, newKey(t, "A", nil)))
	if err != nil {
		t.Fatal(err)
	}
	j, err := sourceJob(t, s, addDocker(k.Key, nil))
	if err != nil {
		t.Fatal(err)
	}
	run := SourceHandler{s}
	if err := run.Execute(context.Background(), j, &jobs.Step{}, &reporter{}); err != nil {
		t.Fatal(err)
	}
	src, ok := h.action.Params["source"].(NewSource)
	if !ok || h.action.Name != SourceKind || src.Key != k.Key || h.binding != SourceAddBinding(src) || !slices.Equal(h.perms, []string{PermSources}) {
		t.Fatalf("%+v %v", h.action, h.perms)
	}
	verify := func(j *jobs.Job) bool {
		r, err := run.Verify(context.Background(), j)
		if err != nil {
			t.Fatal(err)
		}
		return r.RequiredPassed()
	}
	if verify(j) {
		t.Error("done, but the host has no such source")
	}
	digest := strings.Repeat("a", 64)
	// Unreadable while the executor restarts is no outcome.
	h.sources, h.readErr = []protocol.PackageSource{own(digest)}, []error{&nodes.PackagesUnavailableError{Code: codeUnreachable, Message: "restarting"}}
	if !verify(j) {
		t.Error("the source is there")
	}
	h.sources[0].Trust = "check_off"
	if verify(j) {
		t.Error("done, but nothing checks the source")
	}
	h.stepErr = &jobs.StepError{Code: codeWentAway}
	if err := run.Execute(context.Background(), j, &jobs.Step{}, &reporter{}); err != nil {
		t.Errorf("an unseen end: %v", err)
	}
	h.stepErr = nil

	raw := json.RawMessage(`{"nodeId":"nod_1","op":"remove","name":"docker"}`)
	if j, err = sourceJob(t, s, raw); err != nil {
		t.Fatal(err)
	}
	if err := run.Execute(context.Background(), j, &jobs.Step{}, &reporter{}); err != nil {
		t.Fatal(err)
	}
	if o, ok := h.action.Params["remove"].(OldSource); !ok || o != (OldSource{"apt", "docker", digest}) || h.binding != SourceRemoveBinding(o) {
		t.Fatalf("%+v", h.action)
	}
	if verify(j) {
		t.Error("removed, but it is still there")
	}
	h.sources = nil
	if !verify(j) {
		t.Error("the source is gone")
	}
	// Sources nobody added from here, and a digest that is none.
	for _, l := range [][]protocol.PackageSource{nil, {{Name: "docker", URL: "https://a.example", File: "/etc/apt/a.list"}}, {own("x\ny")}} {
		h.sources = l
		if _, err := sourceJob(t, s, raw); !errors.Is(err, plans.ErrPrecheck) {
			t.Errorf("%+v: %v", l, err)
		}
	}
	// Jobs nobody planned.
	h.action = nodes.Action{}
	for _, raw := range []json.RawMessage{raw, addDocker(k.Key, nil)} {
		if err := run.Execute(context.Background(), &jobs.Job{Params: raw, Node: "fp"}, &jobs.Step{}, &reporter{}); err == nil || h.action.Name != "" {
			t.Errorf("ran %s", raw)
		}
	}
}
