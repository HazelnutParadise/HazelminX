package protocol

import "time"

// host.accounts v1: the host's own users and groups, read by the privileged
// executor (ticket 023.3). Password hashes never leave it. nil means "not
// known", never a value made up for it.

// Why an account is not to be changed.
const (
	// AccountRoot: only its password can be changed.
	AccountRoot = "root"
	// AccountSystem belongs to the system or to a service.
	AccountSystem = "system"
	// AccountPlatform: HazelminX runs as it.
	AccountPlatform = "platform"
)

// States of an account's password.
const (
	PasswordSet    = "set"
	PasswordLocked = "locked"
	// PasswordNone: none was ever set, so nobody can log in with one.
	PasswordNone = "none"
	// PasswordEmpty: anybody can log in without one.
	PasswordEmpty = "empty"
)

// SudoRule is one rule that lets an account use sudo, as sudo reports it.
type SudoRule struct {
	// File it comes from; nil when this host's sudo does not say.
	File *string `json:"file"`
	// All: any command as root.
	All bool `json:"all"`
	// NoPassword: without being asked for the password.
	NoPassword bool `json:"noPassword"`
}

// Account is one user of the host.
type Account struct {
	Name     string `json:"name"`
	UID      uint32 `json:"uid"`
	GID      uint32 `json:"gid"`
	FullName string `json:"fullName"`
	// Groups are the primary and the other ones, sorted.
	Groups []string `json:"groups"`
	Home   string   `json:"home"`
	Shell  string   `json:"shell"`
	// LoginShell: a person can use the shell.
	LoginShell bool   `json:"loginShell"`
	Password   string `json:"password"`
	// Expired: disabled, which shuts out SSH keys as well.
	Expired bool `json:"expired"`
	// SSHKeys that may log in; nil when that is not known.
	SSHKeys *uint32 `json:"sshKeys"`
	// Sudo is nil when sudo could not be asked, empty when it allows nothing.
	Sudo []SudoRule `json:"sudo"`
	// ReachesRoot: somebody can log in with it and become root.
	ReachesRoot bool       `json:"reachesRoot"`
	LastLogin   *time.Time `json:"lastLogin"`
	Protection  *string    `json:"protection"`
}

// AccountGroup is one group of the host.
type AccountGroup struct {
	Name string `json:"name"`
	GID  uint32 `json:"gid"`
	// Members it is not the primary group of.
	Members []string `json:"members"`
	// GivesRoot: being in it is as good as being root on a usual host.
	GivesRoot bool `json:"givesRoot"`
}

// AccountReport is every account and group.
type AccountReport struct {
	CollectedAt time.Time      `json:"collectedAt"`
	Accounts    []Account      `json:"accounts"`
	Groups      []AccountGroup `json:"groups"`
	// Shells a new account can have.
	Shells []string `json:"shells"`
	// SudoUnavailable says why no account has a sudo value.
	SudoUnavailable *string `json:"sudoUnavailable"`
	// LastLoginUnavailable says why no account has a last login.
	LastLoginUnavailable *string `json:"lastLoginUnavailable"`
}

// OwnedFiles counts the files an account owns below one directory.
type OwnedFiles struct {
	Directory string `json:"directory"`
	Files     uint64 `json:"files"`
}

// AccountUse is what still uses an account.
type AccountUse struct {
	CollectedAt time.Time `json:"collectedAt"`
	Account     Account   `json:"account"`
	Processes   []Process `json:"processes"`
	// SkippedProcesses are left out because there are too many.
	SkippedProcesses uint64 `json:"skippedProcesses"`
	// Services are systemd services set to run as it.
	Services []string `json:"services"`
	// Schedules are files with scheduled commands that run as it.
	Schedules []string     `json:"schedules"`
	Files     []OwnedFiles `json:"files"`
	// FilesComplete: every directory was looked through; otherwise there can
	// be more.
	FilesComplete bool `json:"filesComplete"`
	// SharesHomeWith are accounts whose home is the same or inside it.
	SharesHomeWith []string `json:"sharesHomeWith"`
	// OthersReachRoot: another account can log in and become root.
	OthersReachRoot bool `json:"othersReachRoot"`
}

// AccountsRequest asks for every account (Name nil, left out of the message)
// or for what uses the one called Name; Grant carries host.accounts.read.
type AccountsRequest struct {
	Type      string        `json:"type"`
	RequestID string        `json:"requestId"`
	Grant     ExecutorGrant `json:"grant"`
	Name      *string       `json:"name,omitempty"`
}

// AccountsReport answers a request without a name.
type AccountsReport struct {
	Type      string        `json:"type"`
	RequestID string        `json:"requestId"`
	Report    AccountReport `json:"report"`
}

// AccountUseReport answers a request with a name.
type AccountUseReport struct {
	Type      string     `json:"type"`
	RequestID string     `json:"requestId"`
	Report    AccountUse `json:"report"`
}

// AccountsUnavailable: the agent could not get a reading. Codes are the
// StorageUsage* ones.
type AccountsUnavailable struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId"`
	Code      string `json:"code"`
	Message   string `json:"message"`
}
