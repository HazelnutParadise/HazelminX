package protocol

import "time"

// host.units v1: systemd services and timers read by the privileged
// executor (ticket 022). nil means "not provided".

// HostUnit is one unit as systemd reports it.
type HostUnit struct {
	// Name is systemd's own name for the unit, never an alias.
	Name        string `json:"name"`
	Description string `json:"description"`
	LoadState   string `json:"loadState"`
	ActiveState string `json:"activeState"`
	SubState    string `json:"subState"`
	// UnitFileState is "enabled", "disabled", "static", "masked", …; empty
	// when the unit has no unit file.
	UnitFileState string `json:"unitFileState"`
	CanStart      bool   `json:"canStart"`
	CanStop       bool   `json:"canStop"`
	CanReload     bool   `json:"canReload"`
	// NextRun and LastRun of a timer, as systemd writes them, in UTC.
	NextRun *string `json:"nextRun"`
	LastRun *string `json:"lastRun"`
	// Triggers is what this unit starts; TriggeredBy what can start it again
	// after it was stopped.
	Triggers    []string `json:"triggers"`
	TriggeredBy []string `json:"triggeredBy"`
}

// UnitDependencies is what one unit depends on and what depends on it.
type UnitDependencies struct {
	FragmentPath *string  `json:"fragmentPath"`
	DropInPaths  []string `json:"dropInPaths"`
	Requires     []string `json:"requires"`
	Wants        []string `json:"wants"`
	RequiredBy   []string `json:"requiredBy"`
	WantedBy     []string `json:"wantedBy"`
	// AlsoStops is every running unit that stops when this one stops, direct
	// or not.
	AlsoStops []string `json:"alsoStops"`
	// CarriesPlatform: stopping this unit would stop HazelminX's own services
	// on the host; the executor refuses it.
	CarriesPlatform bool `json:"carriesPlatform"`
}

// UnitReport is every service and timer, or the one that was asked for with
// its dependencies.
type UnitReport struct {
	CollectedAt time.Time  `json:"collectedAt"`
	Units       []HostUnit `json:"units"`
	// Skipped counts units left out because the list would be too long.
	Skipped      uint64            `json:"skipped"`
	Dependencies *UnitDependencies `json:"dependencies"`
}

// UnitsRequest asks for every service and timer (Unit nil, left out of the
// message) or for one unit;
// the agent passes Grant (host.services.read) to the privileged executor.
type UnitsRequest struct {
	Type      string        `json:"type"`
	RequestID string        `json:"requestId"`
	Grant     ExecutorGrant `json:"grant"`
	Unit      *string       `json:"unit,omitempty"`
}

// UnitsReport is the executor's reading.
type UnitsReport struct {
	Type      string     `json:"type"`
	RequestID string     `json:"requestId"`
	Report    UnitReport `json:"report"`
}

// UnitsUnavailable: the agent could not get a reading. Codes are the
// StorageUsage* ones.
type UnitsUnavailable struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId"`
	Code      string `json:"code"`
	Message   string `json:"message"`
}

// UnitFile is one file a unit's settings come from. Content is nil when the
// file is not text or too long to send.
type UnitFile struct {
	Path    string  `json:"path"`
	SHA256  string  `json:"sha256"`
	Content *string `json:"content"`
}

// UnitConfig is where a unit's settings come from and the one file HazelminX
// writes (ticket 022.3). It can hold secrets.
type UnitConfig struct {
	CollectedAt time.Time `json:"collectedAt"`
	// Unit is systemd's own name for the unit.
	Unit string `json:"unit"`
	// Files is the unit file and the drop-ins of others; never written.
	Files []UnitFile `json:"files"`
	// OwnPath is where HazelminX's drop-in is or would be; Own is the file
	// as it is on disk now, nil when there is none.
	OwnPath string    `json:"ownPath"`
	Own     *UnitFile `json:"own"`
	// NeedsReload: files changed on disk that systemd has not read yet.
	NeedsReload bool `json:"needsReload"`
	// Refusal is why the settings cannot be changed from here.
	Refusal *string `json:"refusal"`
}

// UnitConfigRequest asks for one unit's settings files; Grant carries
// host.services.configure. Refusals come as UnitsUnavailable.
type UnitConfigRequest struct {
	Type      string        `json:"type"`
	RequestID string        `json:"requestId"`
	Grant     ExecutorGrant `json:"grant"`
	Unit      string        `json:"unit"`
}

// UnitConfigReport is the executor's reading.
type UnitConfigReport struct {
	Type      string     `json:"type"`
	RequestID string     `json:"requestId"`
	Report    UnitConfig `json:"report"`
}
