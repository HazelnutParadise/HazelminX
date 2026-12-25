//! `host.units` v1: systemd services and timers read by the privileged
//! executor (ticket 022). A `null` is "not provided", never an empty value
//! made up for it.

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;

/// One unit as systemd reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Unit {
    /// systemd's own name for the unit, never an alias.
    pub name: String,
    pub description: String,
    pub load_state: String,
    pub active_state: String,
    pub sub_state: String,
    /// `enabled`, `disabled`, `static`, `masked`, ...; empty when the unit
    /// has no unit file.
    pub unit_file_state: String,
    pub can_start: bool,
    pub can_stop: bool,
    pub can_reload: bool,
    /// Timers: when it runs next and ran last, as systemd writes it, in UTC.
    pub next_run: Option<String>,
    pub last_run: Option<String>,
    /// What this unit starts (a timer's service).
    pub triggers: Vec<String>,
    /// What can start this unit again after it was stopped.
    pub triggered_by: Vec<String>,
}

/// What one unit depends on and what depends on it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UnitDependencies {
    pub fragment_path: Option<String>,
    pub drop_in_paths: Vec<String>,
    pub requires: Vec<String>,
    pub wants: Vec<String>,
    pub required_by: Vec<String>,
    pub wanted_by: Vec<String>,
    /// Every running unit that stops when this one stops, direct or not.
    pub also_stops: Vec<String>,
    /// Stopping this unit would stop HazelminX's own services.
    pub carries_platform: bool,
}

/// The answer to `units_request`: every service and timer, or the one that
/// was asked for with its dependencies.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UnitReport {
    #[serde(with = "time::serde::rfc3339")]
    pub collected_at: OffsetDateTime,
    pub units: Vec<Unit>,
    /// Units left out because the list would be too long.
    pub skipped: u64,
    /// Set when one unit was asked for.
    pub dependencies: Option<UnitDependencies>,
}

/// One file a unit's settings come from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UnitFile {
    pub path: String,
    pub sha256: String,
    /// `None` when the file is not text or too long to send.
    pub content: Option<String>,
}

/// A unit's settings files and the one file HazelminX writes
/// (ticket 022.3). It can hold secrets (`Environment=`), so reading it takes
/// the same permission as changing it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UnitConfig {
    #[serde(with = "time::serde::rfc3339")]
    pub collected_at: OffsetDateTime,
    /// systemd's own name for the unit.
    pub unit: String,
    /// The unit file and the drop-ins of others. They are never written.
    pub files: Vec<UnitFile>,
    /// Where HazelminX's drop-in is or would be.
    pub own_path: String,
    /// The drop-in as it is on disk now; `None` when there is none.
    pub own: Option<UnitFile>,
    /// Files changed on disk that systemd has not read yet.
    pub needs_reload: bool,
    /// Why the settings cannot be changed from here; `None` when they can.
    pub refusal: Option<String>,
}
