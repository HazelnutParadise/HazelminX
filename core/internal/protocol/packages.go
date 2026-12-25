package protocol

import "time"

// Operating system packages (ticket 021). A nil pointer or slice where the
// comment says so is "not known", never a value made up for it.

// PackageSummary is one package in a search.
type PackageSummary struct {
	Name      string  `json:"name"`
	Summary   string  `json:"summary"`
	Installed *string `json:"installed"`
	// Candidate is the version an install would bring; nil when no source
	// has it.
	Candidate *string `json:"candidate"`
}

// PackageSearch is what a search found.
type PackageSearch struct {
	Manager  string           `json:"manager"`
	Packages []PackageSummary `json:"packages"`
	// More packages match than are listed.
	More bool `json:"more"`
}

// PackageVersion is a version a source offers.
type PackageVersion struct {
	Version string `json:"version"`
	Source  string `json:"source"`
}

// PackageDetail is one package.
type PackageDetail struct {
	Manager  string           `json:"manager"`
	Package  PackageSummary   `json:"package"`
	Versions []PackageVersion `json:"versions"`
	// Depends is what the candidate (or else the installed version) needs,
	// as the package manager writes it.
	Depends        []string `json:"depends"`
	InstalledBytes *uint64  `json:"installedBytes"`
}

// PackageUpdate is one package with a newer version.
type PackageUpdate struct {
	Name      string  `json:"name"`
	Current   *string `json:"current"`
	Candidate string  `json:"candidate"`
	// Security: the source says so (apt: a security suite, dnf: a security
	// advisory). Never decided from the package's name.
	Security bool `json:"security"`
	// Reboot: the new version is in full use only after the host restarts.
	// Left out by an agent older than this field, which reads as false; the
	// change plan still warns.
	Reboot  bool     `json:"reboot"`
	Sources []string `json:"sources"`
}

// PackageUpdates is every update the host's package lists hold.
type PackageUpdates struct {
	Manager string          `json:"manager"`
	Updates []PackageUpdate `json:"updates"`
	// ListsRefreshedAt is when the host last fetched its package lists; old
	// lists miss updates. Nil: never, or the manager does not say.
	ListsRefreshedAt *time.Time `json:"listsRefreshedAt"`
}

// PackageSource is one place packages come from.
type PackageSource struct {
	Name string `json:"name"`
	// URL is without user names, passwords and query strings.
	URL string `json:"url"`
	// Trust is verified, unverified, check_off or not_fetched.
	Trust string `json:"trust"`
	// Keys are the key files the source is bound to; empty: any key the host
	// trusts.
	Keys []string `json:"keys"`
	File string   `json:"file"`
	// Own is set when HazelminX added the source and can remove it.
	Own *OwnPackageSource `json:"own,omitempty"`
}

// OwnPackageSource names a source HazelminX added; Digest is over its
// settings and its key.
type OwnPackageSource struct {
	Name   string `json:"name"`
	Digest string `json:"digest"`
}

// PackageSources is every source the host is set up with.
type PackageSources struct {
	Manager string          `json:"manager"`
	Sources []PackageSource `json:"sources"`
}

// PackageStep is one package a change touches: From is nil for a new
// package, To for a removed one.
type PackageStep struct {
	Name string  `json:"name"`
	From *string `json:"from"`
	To   *string `json:"to"`
}

// PackageSimulation is what a change would do, worked out by the package
// manager itself.
type PackageSimulation struct {
	Manager string        `json:"manager"`
	Install []PackageStep `json:"install"`
	Upgrade []PackageStep `json:"upgrade"`
	Remove  []PackageStep `json:"remove"`
	// Essential are those among Remove that the distribution marks so.
	Essential     []string `json:"essential"`
	DownloadBytes *uint64  `json:"downloadBytes"`
	// DiskBytes is the disk space used afterwards; negative when freed.
	DiskBytes *int64 `json:"diskBytes"`
	// Services are running services that use a file the change replaces or
	// removes; nil: could not be read.
	Services []string `json:"services"`
	// Reboot are the packages that take effect after a restart of the host.
	Reboot []string `json:"reboot"`
	// Refusal is why the executor would not carry the change out.
	Refusal *string `json:"refusal"`
}

// InstalledPackage is one entry of the package database.
type InstalledPackage struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

// PackageState is what the package database holds about the packages asked
// for.
type PackageState struct {
	Manager string `json:"manager"`
	// Installed can hold a package in several versions, as kernels are.
	Installed []InstalledPackage `json:"installed"`
	// Unfinished are those asked for that are not fully set up.
	Unfinished []string `json:"unfinished"`
	// Changing: a change of HazelminX is still running.
	Changing bool `json:"changing"`
	// Outdated are services that still run replaced code; nil: could not be
	// read.
	Outdated []string `json:"outdated"`
}

// PackageChange is what to do with which packages: install, upgrade or
// remove Names, or upgrade_all without any.
type PackageChange struct {
	Op    string   `json:"op"`
	Names []string `json:"names,omitempty"`
}

// PackageQuestion is one question, written like the executor's action of
// that kind.
type PackageQuestion struct {
	Kind   string         `json:"kind"`
	Query  string         `json:"query,omitempty"`
	Name   string         `json:"name,omitempty"`
	Names  []string       `json:"names,omitempty"`
	Change *PackageChange `json:"change,omitempty"`
}

// Kinds of PackageQuestion.
const (
	PackageQuestionUpdates  = "list_package_updates"
	PackageQuestionSearch   = "package_search"
	PackageQuestionShow     = "package_show"
	PackageQuestionSources  = "package_sources"
	PackageQuestionSimulate = "package_simulate"
	PackageQuestionState    = "package_state"
)

// PackageAnswer holds the answer under the name of its kind; the others are
// nil.
type PackageAnswer struct {
	Updates    *PackageUpdates    `json:"updates,omitempty"`
	Search     *PackageSearch     `json:"search,omitempty"`
	Detail     *PackageDetail     `json:"detail,omitempty"`
	Sources    *PackageSources    `json:"sources,omitempty"`
	Simulation *PackageSimulation `json:"simulation,omitempty"`
	State      *PackageState      `json:"state,omitempty"`
}

// PackagesRequest asks one question; Grant carries host.packages.read.
type PackagesRequest struct {
	Type      string          `json:"type"`
	RequestID string          `json:"requestId"`
	Grant     ExecutorGrant   `json:"grant"`
	Question  PackageQuestion `json:"question"`
}

// PackagesReport is the executor's answer.
type PackagesReport struct {
	Type        string        `json:"type"`
	RequestID   string        `json:"requestId"`
	CollectedAt time.Time     `json:"collectedAt"`
	Answer      PackageAnswer `json:"answer"`
}

// PackagesUnavailable says why there is no answer; Code is one of the
// StorageUsage* ones.
type PackagesUnavailable struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId"`
	Code      string `json:"code"`
	Message   string `json:"message"`
}
