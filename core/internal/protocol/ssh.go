package protocol

import "time"

// host.ssh v1: how a host's sshd is set, its host keys and the public keys
// that open each account, read by the privileged executor (ticket 026.2). No
// private key is ever read. nil means "not known".

// AuthorizedKey is one line of an authorized_keys file that holds a key.
type AuthorizedKey struct {
	Type string `json:"type"`
	// Fingerprint is SHA256:…, as OpenSSH shows it.
	Fingerprint string `json:"fingerprint"`
	// Label is the name given to it in HazelminX.
	Label   *string `json:"label"`
	Comment string  `json:"comment"`
	// Options are the names of what limits it, such as command or from.
	Options []string `json:"options"`
	// Disabled by HazelminX: sshd skips it, and it can be put back.
	Disabled bool `json:"disabled"`
}

// KeyFile is one file sshd looks for an account's keys in.
type KeyFile struct {
	Path string `json:"path"`
	// SHA256 of its content; nil when there is no such file, or it was not
	// read.
	SHA256 *string         `json:"sha256"`
	Keys   []AuthorizedKey `json:"keys"`
	// UnknownLines are neither empty, a comment nor a key.
	UnknownLines uint32 `json:"unknownLines"`
	// Problem says why HazelminX does not change it.
	Problem *string `json:"problem"`
}

// AccountKeys is who can log in to one account with a key.
type AccountKeys struct {
	Name       string  `json:"name"`
	UID        uint32  `json:"uid"`
	Protection *string `json:"protection"`
	// KeyLogin: sshd lets it in with a key; nil when its settings are not
	// known.
	KeyLogin *bool `json:"keyLogin"`
	// PasswordLogin: sshd lets it in with a password.
	PasswordLogin *bool     `json:"passwordLogin"`
	Files         []KeyFile `json:"files"`
}

// HostKey is a key the host proves itself with.
type HostKey struct {
	// Path of the public half.
	Path        string  `json:"path"`
	Type        *string `json:"type"`
	Fingerprint *string `json:"fingerprint"`
	// Problem says why there is no fingerprint.
	Problem *string `json:"problem"`
}

// SshdSettings is what sshd says its settings come to, before any Match block.
type SshdSettings struct {
	Ports  []uint16 `json:"ports"`
	Listen []string `json:"listen"`
	// SocketListen is where systemd listens in sshd's place; then Ports do
	// not decide.
	SocketListen []string `json:"socketListen"`
	// PasswordLogin: any of the ways to type a password.
	PasswordLogin bool `json:"passwordLogin"`
	KeyLogin      bool `json:"keyLogin"`
	// RootLogin is yes, no, prohibit-password or forced-commands-only.
	RootLogin string `json:"rootLogin"`
	// KeysCommand: keys also come from a program.
	KeysCommand bool      `json:"keysCommand"`
	HostKeys    []HostKey `json:"hostKeys"`
}

// SSHReport is one reading of a host.
type SSHReport struct {
	CollectedAt time.Time `json:"collectedAt"`
	Installed   bool      `json:"installed"`
	// Settings is nil when sshd is not installed or does not accept them.
	Settings *SshdSettings `json:"settings"`
	// Problem is what sshd says is wrong with its settings.
	Problem  *string       `json:"problem"`
	Accounts []AccountKeys `json:"accounts"`
}

// SSHRequest asks for a reading, of every account or only of the one called
// Name; Grant carries host.ssh.read.
type SSHRequest struct {
	Type      string        `json:"type"`
	RequestID string        `json:"requestId"`
	Grant     ExecutorGrant `json:"grant"`
	Name      *string       `json:"name,omitempty"`
}

// SSHReportMessage answers an SSHRequest.
type SSHReportMessage struct {
	Type      string    `json:"type"`
	RequestID string    `json:"requestId"`
	Report    SSHReport `json:"report"`
}

// SSHUnavailable: the agent could not get a reading. Codes are the
// StorageUsage* ones.
type SSHUnavailable struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId"`
	Code      string `json:"code"`
	Message   string `json:"message"`
}
