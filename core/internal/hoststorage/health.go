package hoststorage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// maxHealthDisks bounds one reading; the executor reads at most 64.
const maxHealthDisks = 256

var healthStates = map[string]bool{protocol.DiskHealthOK: true, protocol.DiskHealthWarning: true, protocol.DiskHealthFailing: true,
	protocol.DiskHealthUnsupported: true, protocol.DiskHealthUnreadable: true}

// diskName reports whether name is a kernel block device name as the
// executor sends them: lowercase letters and digits.
func diskName(name string) bool {
	if name == "" || len(name) > 32 {
		return false
	}
	for _, c := range []byte(name) {
		if (c < 'a' || c > 'z') && (c < '0' || c > '9') {
			return false
		}
	}
	return true
}

// reasonCode reports whether code looks like one of the executor's reason
// names: lowercase letters and underscores. Codes Core does not know yet
// are kept; a screen falls back to the reason's own words.
func reasonCode(code string) bool {
	if code == "" || len(code) > 40 {
		return false
	}
	for _, c := range []byte(code) {
		if (c < 'a' || c > 'z') && c != '_' {
			return false
		}
	}
	return true
}

// RecordHealth replaces a node's disk health reading. Readings answer
// Core's own request one at a time, so the latest answer wins.
//
// A reading is refused (ErrValidation) when its clock is ahead of Core's,
// it lists too many disks or one twice, a state is not one Core knows, or
// a disk that is not "ok" comes without a reason: nothing is stored that a
// screen could show as healthy by accident. Text from the device is clipped
// like other host output.
func (s *Store) RecordHealth(ctx context.Context, nodeID string, m *protocol.DiskHealth) error {
	h := m.Health
	if h.CollectedAt.After(s.now().Add(maxClockAhead)) {
		return fmt.Errorf("%w: health collected at %s, ahead of Core's clock", ErrValidation, ts(h.CollectedAt))
	}
	if len(h.Disks) > maxHealthDisks {
		return fmt.Errorf("%w: health reading too large", ErrValidation)
	}
	if h.Unavailable != nil && len(h.Disks) > 0 {
		return fmt.Errorf("%w: an unavailable reading lists disks", ErrValidation)
	}
	seen := map[string]bool{}
	for i := range h.Disks {
		d := &h.Disks[i]
		if !diskName(d.Name) || seen[d.Name] {
			return fmt.Errorf("%w: disk name %q is invalid or listed twice", ErrValidation, d.Name)
		}
		seen[d.Name] = true
		if !healthStates[d.State] {
			return fmt.Errorf("%w: disk %s has unknown state %q", ErrValidation, d.Name, d.State)
		}
		if d.State != protocol.DiskHealthOK && (d.Reason == nil || *d.Reason == "") {
			return fmt.Errorf("%w: disk %s is %s without a reason", ErrValidation, d.Name, d.State)
		}
		if d.ReasonCode != nil && !reasonCode(*d.ReasonCode) {
			return fmt.Errorf("%w: disk %s has a reason code that is not a lowercase name", ErrValidation, d.Name)
		}
		for _, p := range []**string{&d.Reason, &d.Model, &d.Protocol} {
			if *p != nil {
				v := jobs.ClipLine(**p)
				*p = &v
			}
		}
	}
	if h.Unavailable != nil {
		v := jobs.ClipLine(*h.Unavailable)
		h.Unavailable = &v
	}
	if h.Disks == nil {
		h.Disks = []protocol.DiskHealthEntry{}
	}
	b, err := json.Marshal(h)
	if err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `INSERT INTO host_disk_health (node_id, health, collected_at, received_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (node_id) DO UPDATE SET health = excluded.health, collected_at = excluded.collected_at, received_at = excluded.received_at,
			error_code = NULL, error_message = NULL, error_at = NULL`,
		nodeID, string(b), ts(h.CollectedAt), ts(s.now()))
	return err
}

// RecordHealthError stores why a reading could not be had; the last
// reading stays.
func (s *Store) RecordHealthError(ctx context.Context, nodeID, code, message string) error {
	if r := []rune(message); len(r) > maxErrorMessage {
		message = string(r[:maxErrorMessage])
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO host_disk_health (node_id, error_code, error_message, error_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (node_id) DO UPDATE SET error_code = excluded.error_code, error_message = excluded.error_message, error_at = excluded.error_at`,
		nodeID, code, message, ts(s.now()))
	return err
}

// DiskHealth is a node's stored health reading and its latest failure.
type DiskHealth struct {
	// Read is false until a reading arrived; Health is then empty.
	Read       bool
	ReceivedAt time.Time
	Health     protocol.DiskHealthData
	Error      *UsageError
}

// DiskHealth returns nil when nothing was recorded for the node.
func (s *Store) DiskHealth(ctx context.Context, nodeID string) (*DiskHealth, error) {
	var raw, rec, code, msg, at sql.NullString
	err := s.db.QueryRowContext(ctx, `SELECT health, received_at, error_code, error_message, error_at FROM host_disk_health WHERE node_id = ?`, nodeID).
		Scan(&raw, &rec, &code, &msg, &at)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	out := &DiskHealth{}
	if code.Valid {
		out.Error = &UsageError{Code: code.String, Message: msg.String, At: parseTS(at.String)}
	}
	if raw.Valid {
		out.Read, out.ReceivedAt = true, parseTS(rec.String)
		if err := json.Unmarshal([]byte(raw.String), &out.Health); err != nil {
			return nil, err
		}
	}
	return out, nil
}
