package hoststorage

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/nodes"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

func sp(s string) *string { return &s }
func ip(n int64) *int64   { return &n }

func reading(at time.Time, disks ...protocol.DiskHealthEntry) *protocol.DiskHealth {
	return &protocol.DiskHealth{Health: protocol.DiskHealthData{CollectedAt: at, Disks: disks}}
}

// inventoryWith records an inventory whose disks have the given names,
// plus one partition, so the view has devices to attach health to.
func inventoryWith(t *testing.T, s *Store, node string, at time.Time, disks ...string) {
	t.Helper()
	var devs []protocol.BlockDevice
	for _, d := range disks {
		devs = append(devs, protocol.BlockDevice{Name: d, Kind: "disk", Dev: "8:0", Class: "disk"})
	}
	parent := disks[0]
	devs = append(devs, protocol.BlockDevice{Name: parent + "1", Kind: "part", Parent: &parent, Dev: "8:1", Class: "disk"})
	if err := s.RecordInventory(context.Background(), node, &protocol.HostStorage{CollectedAt: at, Storage: protocol.StorageInventory{Devices: devs}}); err != nil {
		t.Fatal(err)
	}
}

func healthByName(t *testing.T, s *Store, node string) map[string]*Health {
	t.Helper()
	v, err := s.NodeView(context.Background(), nilMetrics{}, node)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]*Health{}
	for _, d := range v.Devices {
		out[d.Name] = d.Health
	}
	return out
}

// MON-003: each disk shows what smartctl said, a disk Core has no word on
// says so, and nothing is healthy without a reading that says "ok".
func TestDiskHealthInTheViewComesOnlyFromAReading(t *testing.T) {
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	s, node := openStore(t, now)
	ctx := context.Background()
	inventoryWith(t, s, node, now, "sda", "sdb", "nvme0n1", "sdz")

	// Before any reading.
	for name, h := range healthByName(t, s, node) {
		if name == "sda1" {
			if h != nil {
				t.Fatalf("a partition has its own health: %+v", h)
			}
			continue
		}
		if h == nil || h.State != HealthNotCollected || h.Reason == "" || h.CollectedAt != nil || *h.ReasonCode != HealthReasonNeverRead {
			t.Fatalf("%s before any reading: %+v", name, h)
		}
	}

	if err := s.RecordHealth(ctx, node, reading(now,
		protocol.DiskHealthEntry{Name: "nvme0n1", State: protocol.DiskHealthOK, Protocol: sp("NVMe"), TemperatureCelsius: ip(41)},
		protocol.DiskHealthEntry{Name: "sda", State: protocol.DiskHealthWarning, Reason: sp("8 reallocated sectors")},
		protocol.DiskHealthEntry{Name: "sdb", State: protocol.DiskHealthUnsupported, Reason: sp("USB bridge does not pass SMART through"),
			ReasonCode: sp(protocol.DiskHealthReasonUSBBridge)},
	)); err != nil {
		t.Fatal(err)
	}
	h := healthByName(t, s, node)
	if h["nvme0n1"].State != protocol.DiskHealthOK || *h["nvme0n1"].TemperatureCelsius != 41 || !h["nvme0n1"].CollectedAt.Equal(now) {
		t.Fatalf("nvme0n1: %+v", h["nvme0n1"])
	}
	if h["sda"].State != protocol.DiskHealthWarning || h["sda"].Reason != "8 reallocated sectors" {
		t.Fatalf("sda: %+v", h["sda"])
	}
	// T: a USB bridge without SMART says so.
	if h["sdb"].State != protocol.DiskHealthUnsupported || !strings.Contains(h["sdb"].Reason, "USB bridge") ||
		h["sdb"].ReasonCode == nil || *h["sdb"].ReasonCode != protocol.DiskHealthReasonUSBBridge || h["sda"].ReasonCode != nil {
		t.Fatalf("sdb: %+v", h["sdb"])
	}
	// A disk the reading did not mention is not healthy by omission.
	if h["sdz"].State != HealthNotCollected || *h["sdz"].ReasonCode != HealthReasonNotInReading {
		t.Fatalf("sdz: %+v", h["sdz"])
	}
	v, _ := s.NodeView(ctx, nilMetrics{}, node)
	if v.HealthCollectedAt == nil || !v.HealthCollectedAt.Equal(now) || v.HealthError != nil {
		t.Fatalf("view: %+v %+v", v.HealthCollectedAt, v.HealthError)
	}

	// A later failure keeps the reading and says why the newer one is missing.
	if err := s.RecordHealthError(ctx, node, protocol.StorageUsageExecutorUnreachable, "no socket"); err != nil {
		t.Fatal(err)
	}
	v, _ = s.NodeView(ctx, nilMetrics{}, node)
	if v.HealthError == nil || v.HealthError.Code != protocol.StorageUsageExecutorUnreachable || healthByName(t, s, node)["sda"].State != protocol.DiskHealthWarning {
		t.Fatalf("after a failure: %+v", v.HealthError)
	}
}

func TestDiskHealthWithoutSmartctlOrWithTooManyDisksSaysWhy(t *testing.T) {
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	s, node := openStore(t, now)
	ctx := context.Background()
	inventoryWith(t, s, node, now, "sda")
	m := reading(now)
	m.Health.Unavailable = sp("smartctl is not installed at /usr/sbin/smartctl (package smartmontools)")
	if err := s.RecordHealth(ctx, node, m); err != nil {
		t.Fatal(err)
	}
	if h := healthByName(t, s, node)["sda"]; h.State != HealthNotCollected || !strings.Contains(h.Reason, "smartmontools") || *h.ReasonCode != HealthReasonNoTool {
		t.Fatalf("no smartctl: %+v", h)
	}
	m = reading(now, protocol.DiskHealthEntry{Name: "sdb", State: protocol.DiskHealthOK})
	m.Health.Skipped = 3
	if err := s.RecordHealth(ctx, node, m); err != nil {
		t.Fatal(err)
	}
	if h := healthByName(t, s, node)["sda"]; h.State != HealthNotCollected || !strings.Contains(h.Reason, "3 left out") || *h.ReasonCode != HealthReasonTooManyDisks {
		t.Fatalf("skipped: %+v", h)
	}
	// Only a failure on record, never a reading.
	s2, node2 := openStore(t, now)
	inventoryWith(t, s2, node2, now, "sda")
	_ = s2.RecordHealthError(ctx, node2, CodeAgentUnsupported, "agent does not support host.storage v2")
	if h := healthByName(t, s2, node2)["sda"]; h.State != HealthNotCollected || !strings.Contains(h.Reason, CodeAgentUnsupported) || *h.ReasonCode != HealthReasonReadFailed {
		t.Fatalf("failure only: %+v", h)
	}
}

func TestRecordHealthRefusesWhatCouldReadAsHealthyByAccident(t *testing.T) {
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	s, node := openStore(t, now)
	ctx := context.Background()
	ok := protocol.DiskHealthEntry{Name: "sda", State: protocol.DiskHealthOK}
	many := make([]protocol.DiskHealthEntry, maxHealthDisks+1)
	for i := range many {
		many[i] = protocol.DiskHealthEntry{Name: "sd" + strings.Repeat("a", i%20) + string(rune('a'+i%26)) + string(rune('0'+i%10)), State: protocol.DiskHealthOK}
	}
	unavailableWithDisks := reading(now, ok)
	unavailableWithDisks.Health.Unavailable = sp("x")
	for name, m := range map[string]*protocol.DiskHealth{
		"clock ahead":             reading(now.Add(time.Hour), ok),
		"unknown state":           reading(now, protocol.DiskHealthEntry{Name: "sda", State: "healthy"}),
		"empty state":             reading(now, protocol.DiskHealthEntry{Name: "sda"}),
		"warning without reason":  reading(now, protocol.DiskHealthEntry{Name: "sda", State: protocol.DiskHealthWarning}),
		"failing, empty reason":   reading(now, protocol.DiskHealthEntry{Name: "sda", State: protocol.DiskHealthFailing, Reason: sp("")}),
		"same disk twice":         reading(now, ok, ok),
		"name with a path":        reading(now, protocol.DiskHealthEntry{Name: "../sda", State: protocol.DiskHealthOK}),
		"reason code with markup": reading(now, protocol.DiskHealthEntry{Name: "sda", State: protocol.DiskHealthUnreadable, Reason: sp("x"), ReasonCode: sp("<img src=x>")}),
		"name with markup":        reading(now, protocol.DiskHealthEntry{Name: "<b>", State: protocol.DiskHealthOK}),
		"too many disks":          reading(now, many...),
		"unavailable with disks":  unavailableWithDisks,
	} {
		if err := s.RecordHealth(ctx, node, m); !errors.Is(err, ErrValidation) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if h, _ := s.DiskHealth(ctx, node); h != nil {
		t.Fatalf("a refused reading was stored: %+v", h)
	}
	// Device text is clipped like other host output.
	long := strings.Repeat("x", 20000)
	if err := s.RecordHealth(ctx, node, reading(now, protocol.DiskHealthEntry{Name: "sda", State: protocol.DiskHealthFailing, Reason: &long, Model: &long})); err != nil {
		t.Fatal(err)
	}
	h, _ := s.DiskHealth(ctx, node)
	if n := len(*h.Health.Disks[0].Reason); n > 9000 {
		t.Fatalf("reason kept at %d bytes", n)
	}
}

type fakeHealthHub struct {
	h    *protocol.DiskHealth
	err  error
	seen []protocol.ExecutorGrant
}

func (f *fakeHealthHub) RequestDiskHealth(_ context.Context, _ string, g protocol.ExecutorGrant) (*protocol.DiskHealth, error) {
	f.seen = append(f.seen, g)
	return f.h, f.err
}

func TestHealthProberRecordsAReadingOrWhyNot(t *testing.T) {
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	s, node := openStore(t, now)
	ctx := context.Background()
	iss := &fakeIssuer{}
	hub := &fakeHealthHub{err: &nodes.DiskHealthUnavailableError{Code: protocol.StorageUsageExecutorUnreachable, Message: "no socket"}}
	clock := now
	p := &HealthProber{Store: s, Grants: iss, Hub: hub, Now: func() time.Time { return clock },
		NodeID: func(context.Context, string) (string, error) { return node, nil }}

	if due, _ := p.Due(ctx, node); !due {
		t.Fatal("a node never read is due")
	}
	if err := p.Probe(ctx, "fp"); err == nil {
		t.Fatal("unavailable must be an error")
	}
	if len(iss.perms) != 1 || iss.perms[0] != GrantPermission || hub.seen[0].Subject != HealthGrantSubject {
		t.Fatalf("grant: %v %+v", iss.perms, hub.seen)
	}
	h, _ := s.DiskHealth(ctx, node)
	if h == nil || h.Read || h.Error == nil || h.Error.Code != protocol.StorageUsageExecutorUnreachable {
		t.Fatalf("failure recorded, nothing read: %+v", h)
	}
	if due, _ := p.Due(ctx, node); due {
		t.Fatal("a fresh failure is not retried before the interval")
	}

	for code, err := range map[string]error{
		CodeAgentUnsupported: nodes.ErrDiskHealthUnsupported,
		CodeNoAnswer:         context.DeadlineExceeded,
	} {
		hub.err = err
		if perr := p.Probe(ctx, "fp"); perr == nil {
			t.Fatalf("%s must be an error", code)
		}
		if h, _ := s.DiskHealth(ctx, node); h.Error == nil || h.Error.Code != code {
			t.Fatalf("want %s recorded: %+v", code, h.Error)
		}
	}
	// A node that went away records nothing new.
	hub.err = nodes.ErrNodeOffline
	before, _ := s.DiskHealth(ctx, node)
	if err := p.Probe(ctx, "fp"); !errors.Is(err, nodes.ErrNodeOffline) {
		t.Fatalf("offline: %v", err)
	}
	if after, _ := s.DiskHealth(ctx, node); after.Error.Code != before.Error.Code {
		t.Fatalf("offline changed the record: %+v", after.Error)
	}

	// A reading Core refuses is a failure with its own code.
	hub.err, hub.h = nil, reading(now, protocol.DiskHealthEntry{Name: "sda", State: "healthy"})
	if err := p.Probe(ctx, "fp"); err == nil {
		t.Fatal("an invalid reading must be an error")
	}
	if h, _ := s.DiskHealth(ctx, node); h.Read || h.Error.Code != CodeInvalidHealth {
		t.Fatalf("invalid reading: %+v", h)
	}

	// A good reading is stored and clears the failure; it is due again
	// only after the interval.
	hub.h = reading(now, protocol.DiskHealthEntry{Name: "sda", State: protocol.DiskHealthOK})
	if err := p.Probe(ctx, "fp"); err != nil {
		t.Fatal(err)
	}
	h, _ = s.DiskHealth(ctx, node)
	if !h.Read || h.Error != nil || h.Health.Disks[0].Name != "sda" {
		t.Fatalf("reading: %+v", h)
	}
	if due, _ := p.Due(ctx, node); due {
		t.Fatal("a fresh reading is not due")
	}
	clock = now.Add(HealthInterval)
	if due, _ := p.Due(ctx, node); !due {
		t.Fatal("a reading older than the interval is due")
	}
}
