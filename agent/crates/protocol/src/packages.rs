//! `host.packages` v1: operating system packages read by the privileged
//! executor (ticket 021). A `null` is "not known", never a zero or an empty
//! value made up for it.

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PackageManager {
    Apt,
    Dnf,
}

/// One package in a search.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageSummary {
    pub name: String,
    pub summary: String,
    pub installed: Option<String>,
    /// The version an install would bring; `None` when no source has it.
    pub candidate: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageSearch {
    pub manager: PackageManager,
    pub packages: Vec<PackageSummary>,
    /// More packages match than are listed.
    pub more: bool,
}

/// A version a source offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageVersion {
    pub version: String,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageDetail {
    pub manager: PackageManager,
    pub package: PackageSummary,
    pub versions: Vec<PackageVersion>,
    /// What the candidate (or else the installed version) needs, as the
    /// package manager writes it.
    pub depends: Vec<String>,
    pub installed_bytes: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageUpdate {
    pub name: String,
    pub current: Option<String>,
    pub candidate: String,
    /// apt: the version comes from a security suite. dnf: a security
    /// advisory covers the update. Never decided from the package's name.
    pub security: bool,
    /// The new version is in full use only after the host restarts. Left out
    /// by an executor older than this field.
    #[serde(default)]
    pub reboot: bool,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageUpdates {
    pub manager: PackageManager,
    pub updates: Vec<PackageUpdate>,
    /// When the host last fetched its package lists. Old lists miss updates.
    /// `None`: never fetched, or the manager does not say (dnf refreshes
    /// them itself).
    #[serde(with = "time::serde::rfc3339::option")]
    pub lists_refreshed_at: Option<OffsetDateTime>,
}

/// Whether what a source delivers is checked against a signature.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceTrust {
    /// Checked on every use.
    Verified,
    /// Not signed, or the signature did not verify.
    Unverified,
    /// The host's settings say not to check.
    CheckOff,
    /// Set up, but the host has no package list of it: never fetched, or the
    /// source holds nothing. Nothing can be installed from it now.
    NotFetched,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageSource {
    pub name: String,
    /// Without user names, passwords and query strings.
    pub url: String,
    pub trust: SourceTrust,
    /// Key files the source is bound to. Empty: any key the host trusts.
    pub keys: Vec<String>,
    /// The file that sets the source up.
    pub file: String,
    /// Set when HazelminX added it and can remove it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub own: Option<OwnSource>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OwnSource {
    pub name: String,
    /// Over its settings and its key; a removal names it.
    pub digest: String,
}

/// What adding or removing a source did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageSourceChanged {
    pub manager: PackageManager,
    pub name: String,
    pub file: String,
    pub key_file: String,
    /// `None` after a removal.
    pub digest: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageSources {
    pub manager: PackageManager,
    pub sources: Vec<PackageSource>,
}

/// One package a change touches. `from` is `None` for a new package, `to`
/// for a removed one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageStep {
    pub name: String,
    pub from: Option<String>,
    pub to: Option<String>,
}

/// What a change would do, worked out by the package manager itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageSimulation {
    pub manager: PackageManager,
    pub install: Vec<PackageStep>,
    /// Packages whose version changes, up or down.
    pub upgrade: Vec<PackageStep>,
    pub remove: Vec<PackageStep>,
    /// Packages among `remove` that the distribution marks essential.
    pub essential: Vec<String>,
    /// As the package manager writes them, which rounds.
    pub download_bytes: Option<u64>,
    /// Disk space used afterwards; negative when space is freed.
    pub disk_bytes: Option<i64>,
    /// Running system services that use a file this change replaces or
    /// removes: the package restarts them itself, or they keep the old
    /// version until somebody does. `None`: could not be worked out.
    pub services: Option<Vec<String>>,
    /// Packages whose new version is in full use only after the host
    /// restarts.
    pub reboot: Vec<String>,
    /// Why the executor would refuse to carry this change out.
    pub refusal: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstalledPackage {
    pub name: String,
    pub version: String,
}

/// What the package database holds now about the packages asked for (ticket
/// 021.3): how a change ended is read here when nobody saw its end.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageState {
    pub manager: PackageManager,
    /// A package can be installed in several versions, as kernels are.
    pub installed: Vec<InstalledPackage>,
    /// Of the packages asked for, those not fully set up.
    pub unfinished: Vec<String>,
    /// A change of HazelminX is still running.
    pub changing: bool,
    /// See [`PackagesApplied::outdated`].
    pub outdated: Option<Vec<String>>,
}

/// Which edition of a settings file a change put next to it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SettingsEdition {
    /// The package's new one. The administrator's own stays in use.
    New,
    /// The administrator's own. The package's is in use now.
    Previous,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageSettings {
    /// The settings file in use.
    pub file: String,
    /// The other edition, next to it.
    pub copy: String,
    pub edition: SettingsEdition,
}

/// What a finished change did, read from the package database afterwards.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackagesApplied {
    pub manager: PackageManager,
    pub install: Vec<PackageStep>,
    pub upgrade: Vec<PackageStep>,
    pub remove: Vec<PackageStep>,
    /// Settings files with two editions now, for the administrator to compare.
    pub settings: Vec<PackageSettings>,
    /// Services that still run code this or an earlier change replaced; a
    /// restart brings them to the new version. `None`: could not be read.
    pub outdated: Option<Vec<String>>,
}

/// What to do with which packages, as the privileged executor reads it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum PackageChangeRequest {
    Install { names: Vec<String> },
    Upgrade { names: Vec<String> },
    UpgradeAll {},
    Remove { names: Vec<String> },
}

/// One question of Core's, written like the executor's action of that kind.
/// The executor checks names and words.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum PackageQuestion {
    ListPackageUpdates {},
    PackageSearch { query: String },
    PackageShow { name: String },
    PackageSources {},
    PackageSimulate { change: PackageChangeRequest },
    PackageState { names: Vec<String> },
}

/// The answer, under the name of its kind.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PackageAnswer {
    Updates(PackageUpdates),
    Search(PackageSearch),
    Detail(PackageDetail),
    Sources(PackageSources),
    Simulation(PackageSimulation),
    State(PackageState),
}
