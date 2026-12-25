package protocol

import "time"

// host.processes v1: the host's processes read by the privileged executor
// (ticket 023.1). nil means "not provided", never a zero made up for it.

// Why a process is not to be touched.
const (
	// ProtectionInit: PID 1, the host goes down with it.
	ProtectionInit = "init"
	// ProtectionPlatform: HazelminX itself, or a process it runs under.
	ProtectionPlatform = "platform"
)

// ProcessRef names one process for good: a PID alone is given to another
// process once its first owner is gone.
type ProcessRef struct {
	PID uint32 `json:"pid"`
	// StartTicks is clock ticks after the boot.
	StartTicks uint64 `json:"startTicks"`
	BootID     string `json:"bootId"`
}

// Process is one process as the kernel reports it.
type Process struct {
	Process   ProcessRef `json:"process"`
	ParentPID uint32     `json:"parentPid"`
	// Name is the program, and for an interpreter the script it runs. Never
	// its other arguments: they can hold passwords.
	Name string  `json:"name"`
	UID  *uint32 `json:"uid"`
	// User is nil when the host has no name for the uid.
	User      *string    `json:"user"`
	StartedAt *time.Time `json:"startedAt"`
	// CPUPercent is the share of one CPU, measured over the read; nil for a
	// process that started meanwhile.
	CPUPercent  *float64 `json:"cpuPercent"`
	MemoryBytes uint64   `json:"memoryBytes"`
	// State is the kernel's state letter: R, S, D, Z, T, ...
	State   string `json:"state"`
	Nice    int32  `json:"nice"`
	Threads uint32 `json:"threads"`
	// Unit is the systemd service it belongs to, which may start it again.
	Unit        *string `json:"unit"`
	ContainerID *string `json:"containerId"`
	Protection  *string `json:"protection"`
}

// ProcessReport is every process, busiest first, or the one asked for.
type ProcessReport struct {
	CollectedAt time.Time `json:"collectedAt"`
	Processes   []Process `json:"processes"`
	// Skipped counts processes left out because the list would be too long.
	Skipped uint64 `json:"skipped"`
	// KernelThreads are counted and not listed.
	KernelThreads uint64 `json:"kernelThreads"`
}

// ProcessesRequest asks for every process (PID nil, left out of the message)
// or for the one that has PID now; Grant carries host.processes.read.
type ProcessesRequest struct {
	Type      string        `json:"type"`
	RequestID string        `json:"requestId"`
	Grant     ExecutorGrant `json:"grant"`
	PID       *uint32       `json:"pid,omitempty"`
}

// ProcessesReport is the executor's reading.
type ProcessesReport struct {
	Type      string        `json:"type"`
	RequestID string        `json:"requestId"`
	Report    ProcessReport `json:"report"`
}

// ProcessesUnavailable: the agent could not get a reading. Codes are the
// StorageUsage* ones.
type ProcessesUnavailable struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId"`
	Code      string `json:"code"`
	Message   string `json:"message"`
}
