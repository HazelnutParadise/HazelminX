package protocol

import "time"

// host.storage v1 (ticket 030.1): block devices, mounts, mount
// configuration and per-category filesystem usage, mirror of
// agent/crates/protocol/src/storage.rs. A nil pointer is "not provided".

// Usage categories. Every disk uses the same set; a path counts in one
// category only, and other is the rest of the used space.
const (
	CategoryAppData         = "appData"
	CategoryDatabase        = "database"
	CategoryBackupStaging   = "backupStaging"
	CategoryContainerImages = "containerImages"
	CategoryOSAndLogs       = "osAndLogs"
	CategoryOther           = "other"
)

type BlockDevice struct {
	Name       string   `json:"name"`
	Kind       string   `json:"kind"`
	Parent     *string  `json:"parent"`
	Dev        string   `json:"dev"`
	Class      string   `json:"class"`
	SizeBytes  *uint64  `json:"sizeBytes"`
	Model      *string  `json:"model"`
	Serial     *string  `json:"serial"`
	Transport  *string  `json:"transport"`
	Rotational *bool    `json:"rotational"`
	Removable  *bool    `json:"removable"`
	ReadOnly   *bool    `json:"readOnly"`
	FSType     *string  `json:"fsType"`
	FSUUID     *string  `json:"fsUuid"`
	FSLabel    *string  `json:"fsLabel"`
	PartUUID   *string  `json:"partUuid"`
	PartLabel  *string  `json:"partLabel"`
	Holders    []string `json:"holders"`
}

type MountConfig struct {
	Origin     string  `json:"origin"`
	File       string  `json:"file"`
	Line       *uint32 `json:"line"`
	Spec       string  `json:"spec"`
	Reference  string  `json:"reference"`
	MountPoint string  `json:"mountPoint"`
	FSType     string  `json:"fsType"`
	Options    string  `json:"options"`
	Boot       string  `json:"boot"`
	ResolvesTo *string `json:"resolvesTo"`
}

type Mount struct {
	MountPoint string   `json:"mountPoint"`
	Source     string   `json:"source"`
	Device     *string  `json:"device"`
	Dev        string   `json:"dev"`
	FSType     string   `json:"fsType"`
	Class      string   `json:"class"`
	Options    string   `json:"options"`
	ReadOnly   bool     `json:"readOnly"`
	Reference  string   `json:"reference"`
	Configs    []uint32 `json:"configs"`
}

type SwapArea struct {
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	SizeBytes uint64   `json:"sizeBytes"`
	Priority  int32    `json:"priority"`
	Configs   []uint32 `json:"configs"`
}

type MountProblem struct {
	Kind       string   `json:"kind"`
	MountPoint string   `json:"mountPoint"`
	Configs    []uint32 `json:"configs"`
}

type StorageInventory struct {
	Devices    []BlockDevice  `json:"devices"`
	Mounts     []Mount        `json:"mounts"`
	Configs    []MountConfig  `json:"configs"`
	Swaps      []SwapArea     `json:"swaps"`
	Problems   []MountProblem `json:"problems"`
	Unreadable []string       `json:"unreadable"`
}

// HostStorage is sent after ready and when the inventory changes.
type HostStorage struct {
	Type        string           `json:"type"`
	CollectedAt time.Time        `json:"collectedAt"`
	Storage     StorageInventory `json:"storage"`
}

type CategoryUsage struct {
	Category string   `json:"category"`
	Bytes    uint64   `json:"bytes"`
	Paths    []string `json:"paths"`
}

type FilesystemUsage struct {
	MountPoint     string          `json:"mountPoint"`
	Dev            string          `json:"dev"`
	State          string          `json:"state"`
	UsedBytes      *uint64         `json:"usedBytes"`
	Categories     []CategoryUsage `json:"categories"`
	OtherBytes     *uint64         `json:"otherBytes"`
	UnreadableDirs uint64          `json:"unreadableDirs"`
}

type StorageUsageData struct {
	StartedAt   time.Time         `json:"startedAt"`
	DurationMs  uint64            `json:"durationMs"`
	Entries     uint64            `json:"entries"`
	Filesystems []FilesystemUsage `json:"filesystems"`
}

// StorageUsageRequest asks the agent for a usage measurement; the agent
// passes Grant (host.storage.read) to the privileged executor's
// storage_usage, which walks as root.
type StorageUsageRequest struct {
	Type      string        `json:"type"`
	RequestID string        `json:"requestId"`
	Grant     ExecutorGrant `json:"grant"`
}

// StorageUsage is the executor's measurement, relayed unchanged.
type StorageUsage struct {
	Type      string           `json:"type"`
	RequestID string           `json:"requestId"`
	Usage     StorageUsageData `json:"usage"`
}

// StorageUsageUnavailable: the agent could not get a measurement.
type StorageUsageUnavailable struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId"`
	Code      string `json:"code"`
	Message   string `json:"message"`
}

// storage_usage_unavailable codes.
const (
	StorageUsageExecutorUnreachable = "EXECUTOR_UNREACHABLE"
	StorageUsageExecutorRefused     = "EXECUTOR_REFUSED"
	StorageUsageMeasureFailed       = "MEASURE_FAILED"
)

// Disk health states (disk_health, ticket 020.3).
const (
	// DiskHealthOK: smartctl read the disk and found nothing wrong.
	DiskHealthOK = "ok"
	// DiskHealthWarning: readable, with signs of wear or damage that are
	// not a failure yet.
	DiskHealthWarning = "warning"
	// DiskHealthFailing: the disk reports itself as failing.
	DiskHealthFailing = "failing"
	// DiskHealthUnsupported: the disk, or what it is attached through,
	// gives no SMART data.
	DiskHealthUnsupported = "unsupported"
	// DiskHealthUnreadable: SMART may exist but could not be read this
	// time; Reason says why.
	DiskHealthUnreadable = "unreadable"
)

// Reason codes of a disk that is unsupported or unreadable.
const (
	DiskHealthReasonUSBBridge    = "usb_bridge"
	DiskHealthReasonVirtualDisk  = "virtual_disk"
	DiskHealthReasonNoSMART      = "no_smart"
	DiskHealthReasonSMARTOff     = "smart_off"
	DiskHealthReasonAsleep       = "asleep"
	DiskHealthReasonOpenFailed   = "open_failed"
	DiskHealthReasonTimeout      = "timeout"
	DiskHealthReasonRoundTimeout = "round_timeout"
	DiskHealthReasonNoVerdict    = "no_verdict"
	DiskHealthReasonToolFailed   = "tool_failed"
)

// DiskHealthEntry is one disk in a disk_health round.
type DiskHealthEntry struct {
	// Name is the kernel name, e.g. "sda" or "nvme0n1".
	Name  string `json:"name"`
	State string `json:"state"`
	// Reason is why the state is not "ok", in words for an operator.
	Reason *string `json:"reason"`
	// ReasonCode names the reason of an unsupported or unreadable disk
	// (DiskHealthReason*), so a screen can say it in the reader's language;
	// nil for ok, warning and failing.
	ReasonCode            *string `json:"reasonCode"`
	Model                 *string `json:"model"`
	Protocol              *string `json:"protocol"`
	TemperatureCelsius    *int64  `json:"temperatureCelsius"`
	PowerOnHours          *uint64 `json:"powerOnHours"`
	ReallocatedSectors    *uint64 `json:"reallocatedSectors"`
	PendingSectors        *uint64 `json:"pendingSectors"`
	PercentageUsed        *uint64 `json:"percentageUsed"`
	AvailableSparePercent *uint64 `json:"availableSparePercent"`
	MediaErrors           *uint64 `json:"mediaErrors"`
}

// DiskHealthData is one round of reading every disk's health.
type DiskHealthData struct {
	CollectedAt time.Time `json:"collectedAt"`
	// Unavailable is set when no disk could be asked at all (smartctl is
	// not installed).
	Unavailable *string           `json:"unavailable"`
	Disks       []DiskHealthEntry `json:"disks"`
	// Skipped counts disks beyond the executor's limit that were not read.
	Skipped uint64 `json:"skipped"`
}

// DiskHealthRequest asks the agent for the disks' SMART and NVMe health;
// the agent passes Grant (host.storage.read) to the privileged executor's
// disk_health. Agents declare host.storage version 2 when they answer it.
type DiskHealthRequest struct {
	Type      string        `json:"type"`
	RequestID string        `json:"requestId"`
	Grant     ExecutorGrant `json:"grant"`
}

// DiskHealth is the executor's reading, relayed unchanged.
type DiskHealth struct {
	Type      string         `json:"type"`
	RequestID string         `json:"requestId"`
	Health    DiskHealthData `json:"health"`
}

// DiskHealthUnavailable: the agent could not get a reading. Codes are the
// StorageUsage* ones.
type DiskHealthUnavailable struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId"`
	Code      string `json:"code"`
	Message   string `json:"message"`
}
