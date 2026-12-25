//! systemd services and timers (ticket 022.1): `unit_list` and
//! `unit_inspect` read, `unit_control` does one fixed thing to one unit.
//!
//! systemd decides what a name means: a unit can have aliases, and an alias
//! of a harmless name may lead to one that powers the host off. So
//! `unit_control` first asks systemd for the unit's own name and checks that
//! one, and every command after it uses it.
//!
//! Stopping a unit also stops every unit that requires it. That set is
//! followed to its end before a stop or a restart: if HazelminX's own
//! services are in it, nothing is sent.
//!
//! What systemd cannot do for a unit is refused before anything is sent:
//! `systemctl reload` of a unit without a reload, and `systemctl enable` of
//! a static unit (which exits 0 and changes nothing).

use crate::command::{CommandRunner, CommandSpec, OutputSink};
use crate::executor::{ActionError, ActionResult};
use crate::params::{RestartableUnit, UnitName};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

pub const SYSTEMCTL: &str = "/usr/bin/systemctl";
/// More units than this are not listed; the answer says how many were left.
pub const MAX_UNITS: usize = 2000;
/// Longest description kept, in characters.
pub const MAX_DESCRIPTION: usize = 200;
/// Unit types `unit_control` acts on. A socket is here because stopping a
/// service its socket can start again takes stopping both.
const CONTROLLED: &[&str] = &[".service", ".timer", ".socket"];
/// More dependent units than this are not followed; a stop is refused then.
const MAX_DEPENDENTS: usize = 1000;
/// How long `systemctl` may wait for a unit. The unit's own job goes on in
/// systemd after that; the answer says so instead of holding the executor.
pub const CONTROL_WAIT: Duration = Duration::from_secs(120);

/// HazelminX's own services on a managed host. Stopping one of them ends
/// the platform's way to start it again.
pub const PLATFORM_UNITS: &[&str] = &["hazelminx-agent.service", "hazelminx-privileged.service"];

/// What `unit_control` does. The wire spelling is the `systemctl` verb.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UnitVerb {
    Start,
    Stop,
    Restart,
    Reload,
    Enable,
    Disable,
}

impl UnitVerb {
    pub const ALL: [UnitVerb; 6] = [
        UnitVerb::Start,
        UnitVerb::Stop,
        UnitVerb::Restart,
        UnitVerb::Reload,
        UnitVerb::Enable,
        UnitVerb::Disable,
    ];

    pub fn verb(self) -> &'static str {
        match self {
            UnitVerb::Start => "start",
            UnitVerb::Stop => "stop",
            UnitVerb::Restart => "restart",
            UnitVerb::Reload => "reload",
            UnitVerb::Enable => "enable",
            UnitVerb::Disable => "disable",
        }
    }
}

/// One service or timer as systemd reports it.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
pub struct Unit {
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
    /// Timers: the text systemd gives, in UTC; absent when there is none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_run: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_run: Option<String>,
    /// What this unit starts (a timer's service).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub triggers: Vec<String>,
    /// What can start this unit again after it was stopped.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub triggered_by: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UnitList {
    pub units: Vec<Unit>,
    /// Units past [`MAX_UNITS`].
    pub skipped: usize,
}

/// One unit with its dependencies.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UnitDetail {
    #[serde(flatten)]
    pub unit: Unit,
    /// The unit file, when there is one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fragment_path: Option<String>,
    pub drop_in_paths: Vec<String>,
    pub requires: Vec<String>,
    pub wants: Vec<String>,
    pub required_by: Vec<String>,
    pub wanted_by: Vec<String>,
    /// Every running unit that stops when this one stops, direct or not.
    pub also_stops: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ControlResult {
    pub unit: String,
    pub verb: UnitVerb,
    pub active_state: String,
    pub sub_state: String,
    pub unit_file_state: String,
    /// What can start the unit again, after a stop.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub triggered_by: Vec<String>,
}

const LIST_PROPERTIES: &str = "Id,Description,LoadState,ActiveState,SubState,UnitFileState,CanStart,CanStop,CanReload,NextElapseUSecRealtime,LastTriggerUSec,Triggers,TriggeredBy";
/// Reverse dependencies through which a stop spreads.
const STOPS_TOO: &[&str] = &[
    "RequiredBy",
    "RequisiteOf",
    "BoundBy",
    "ConsistsOf",
    "PropagatesStopTo",
];
const DEPENDENT_PROPERTIES: &str =
    "Id,ActiveState,RequiredBy,RequisiteOf,BoundBy,ConsistsOf,PropagatesStopTo";
const CONTROL_PROPERTIES: &str = "Id,Description,LoadState,ActiveState,SubState,UnitFileState,CanStart,CanStop,CanReload,Triggers,TriggeredBy,RequiredBy,RequisiteOf,BoundBy,ConsistsOf,PropagatesStopTo,Conflicts,ConflictedBy";
const DETAIL_PROPERTIES: &str = "Id,Description,LoadState,ActiveState,SubState,UnitFileState,CanStart,CanStop,CanReload,NextElapseUSecRealtime,LastTriggerUSec,Triggers,TriggeredBy,FragmentPath,DropInPaths,Requires,Requisite,BindsTo,Wants,RequiredBy,RequisiteOf,BoundBy,ConsistsOf,PropagatesStopTo,WantedBy";

type Properties = HashMap<String, String>;

/// `systemctl show` prints one block of `Key=value` lines per unit, with an
/// empty line between blocks.
fn parse_blocks(text: &str) -> Vec<Properties> {
    let mut out = Vec::new();
    let mut cur = Properties::new();
    for line in text.lines().chain([""]) {
        if line.is_empty() {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
        } else if let Some((k, v)) = line.split_once('=') {
            cur.insert(k.to_string(), v.to_string());
        }
    }
    out
}

fn text(p: &Properties, key: &str) -> String {
    p.get(key).cloned().unwrap_or_default()
}

fn words(p: &Properties, keys: &[&str]) -> Vec<String> {
    let set: BTreeSet<String> = keys
        .iter()
        .filter_map(|k| p.get(*k))
        .flat_map(|v| v.split_whitespace())
        .map(str::to_string)
        .collect();
    set.into_iter().collect()
}

fn when(p: &Properties, key: &str) -> Option<String> {
    p.get(key)
        .filter(|v| !v.is_empty() && *v != "n/a" && *v != "0")
        .cloned()
}

fn unit_of(p: &Properties) -> Unit {
    Unit {
        name: text(p, "Id"),
        description: text(p, "Description")
            .chars()
            .take(MAX_DESCRIPTION)
            .collect(),
        load_state: text(p, "LoadState"),
        active_state: text(p, "ActiveState"),
        sub_state: text(p, "SubState"),
        unit_file_state: text(p, "UnitFileState"),
        can_start: text(p, "CanStart") == "yes",
        can_stop: text(p, "CanStop") == "yes",
        can_reload: text(p, "CanReload") == "yes",
        next_run: when(p, "NextElapseUSecRealtime"),
        last_run: when(p, "LastTriggerUSec"),
        triggers: words(p, &["Triggers"]),
        triggered_by: words(p, &["TriggeredBy"]),
    }
}

/// Runs `systemctl` for its output. `TZ` makes the timestamps UTC.
async fn read(runner: &Arc<dyn CommandRunner>, args: &[&str]) -> Result<String, ActionError> {
    let mut spec = CommandSpec::new(SYSTEMCTL).env("TZ", "UTC");
    for a in args {
        spec = spec.arg(a);
    }
    let out = runner
        .run(spec, OutputSink::discard())
        .await
        .map_err(|e| ActionError::new(format!("spawn systemctl: {e}")))?;
    if !out.success() {
        return Err(ActionError::new(format!(
            "systemctl {} exited with {:?}: {}",
            args[0],
            out.exit_code,
            out.stderr_lossy().trim()
        )));
    }
    if out.truncated {
        return Err(ActionError::new(format!(
            "systemctl {} printed more than can be read at once",
            args[0]
        )));
    }
    Ok(out.stdout_lossy())
}

async fn show(
    runner: &Arc<dyn CommandRunner>,
    properties: &str,
    units: &[&str],
) -> Result<Vec<Properties>, ActionError> {
    let property = format!("--property={properties}");
    let mut args = vec!["show", property.as_str(), "--"];
    args.extend(units);
    Ok(parse_blocks(&read(runner, &args).await?))
}

/// The first column of a `--plain --no-legend` listing: valid unit names
/// that are not templates (`x@.service` cannot be shown or started).
fn names(listing: &str) -> impl Iterator<Item = String> + '_ {
    listing
        .lines()
        .filter_map(|l| l.split_whitespace().next())
        .filter(|n| !n.contains("@."))
        .filter_map(|n| UnitName::try_from(n.to_string()).ok())
        .map(String::from)
}

/// Services and timers systemd has loaded, and those only on disk.
pub async fn list(runner: Arc<dyn CommandRunner>) -> ActionResult {
    const FLAGS: [&str; 5] = [
        "--type=service,timer",
        "--plain",
        "--no-legend",
        "--no-pager",
        "--full",
    ];
    let mut loaded = vec!["list-units", "--all"];
    loaded.extend(FLAGS);
    let mut files = vec!["list-unit-files"];
    files.extend(FLAGS);
    let loaded = read(&runner, &loaded).await?;
    let files = read(&runner, &files).await?;
    let all: BTreeSet<String> = names(&loaded).chain(names(&files)).collect();
    let skipped = all.len().saturating_sub(MAX_UNITS);
    let asked: Vec<&str> = all.iter().take(MAX_UNITS).map(String::as_str).collect();
    // An alias shows as the unit it stands for: one entry per unit.
    let mut units = BTreeMap::new();
    if !asked.is_empty() {
        for p in show(&runner, LIST_PROPERTIES, &asked).await? {
            let u = unit_of(&p);
            // Named by another unit, but not installed here.
            if u.name.is_empty() || u.load_state == "not-found" {
                continue;
            }
            units.insert(u.name.clone(), u);
        }
    }
    let list = UnitList {
        units: units.into_values().collect(),
        skipped,
    };
    Ok(serde_json::to_value(list).expect("UnitList serializes"))
}

async fn one(
    runner: &Arc<dyn CommandRunner>,
    properties: &str,
    unit: &str,
) -> Result<Properties, ActionError> {
    let p = show(runner, properties, &[unit]).await?.pop();
    match p {
        Some(p) if text(&p, "LoadState") != "not-found" && !text(&p, "Id").is_empty() => Ok(p),
        _ => Err(ActionError::new(format!("this host has no unit {unit}"))),
    }
}

pub async fn inspect(runner: Arc<dyn CommandRunner>, unit: UnitName) -> ActionResult {
    let p = one(&runner, DETAIL_PROPERTIES, unit.as_str()).await?;
    let detail = UnitDetail {
        unit: unit_of(&p),
        fragment_path: Some(text(&p, "FragmentPath")).filter(|s| !s.is_empty()),
        drop_in_paths: words(&p, &["DropInPaths"]),
        requires: words(&p, &["Requires", "Requisite", "BindsTo"]),
        wants: words(&p, &["Wants"]),
        required_by: words(&p, &["RequiredBy", "RequisiteOf", "BoundBy", "ConsistsOf"]),
        wanted_by: words(&p, &["WantedBy"]),
        also_stops: dependents(&runner, &p).await?,
    };
    Ok(serde_json::to_value(detail).expect("UnitDetail serializes"))
}

/// The running units that stop when `p`'s unit stops, followed to the end.
async fn dependents(
    runner: &Arc<dyn CommandRunner>,
    p: &Properties,
) -> Result<Vec<String>, ActionError> {
    let own = text(p, "Id");
    let mut seen = BTreeSet::from([own.clone()]);
    let mut running = BTreeSet::new();
    let mut next = words(p, STOPS_TOO);
    loop {
        next.retain(|n| UnitName::try_from(n.clone()).is_ok() && seen.insert(n.clone()));
        if next.is_empty() {
            break;
        }
        if seen.len() > MAX_DEPENDENTS {
            return Err(ActionError::new(format!(
                "more than {MAX_DEPENDENTS} units depend on {own}; what stops with it cannot be told"
            )));
        }
        let asked: Vec<&str> = next.iter().map(String::as_str).collect();
        let mut found = Vec::new();
        for d in show(runner, DEPENDENT_PROPERTIES, &asked).await? {
            // A unit that is not running stops nothing further.
            if matches!(text(&d, "ActiveState").as_str(), "inactive" | "failed") {
                continue;
            }
            running.insert(text(&d, "Id"));
            found.extend(words(&d, STOPS_TOO));
        }
        next = found;
    }
    running.remove(&own);
    Ok(running.into_iter().collect())
}

/// Whether `unit` is one HazelminX reaches this host through.
fn is_platform(unit: &str, own: Option<&str>) -> bool {
    PLATFORM_UNITS.contains(&unit) || own == Some(unit)
}

/// The unit this process runs in, from its cgroup.
fn own_unit(sysroot: &Path) -> Option<String> {
    let cgroup = std::fs::read_to_string(sysroot.join("proc/self/cgroup")).ok()?;
    cgroup
        .lines()
        .filter_map(|l| l.rsplit('/').next())
        .find(|n| n.ends_with(".service"))
        .map(str::to_string)
}

/// Why `verb` cannot be done to `u`, whose `name` is systemd's own name for
/// it; nothing has been sent yet.
fn refusal(u: &Unit, verb: UnitVerb, own: Option<&str>) -> Option<String> {
    let name = &u.name;
    if let Err(e) = RestartableUnit::try_from(name.clone()) {
        return Some(format!("{name}: {e}"));
    }
    if !CONTROLLED.iter().any(|s| name.ends_with(s)) {
        return Some(format!(
            "{name} is not a service, timer or socket; other units are not controlled from here"
        ));
    }
    let platform = is_platform(name, own);
    let takes_it_down = matches!(verb, UnitVerb::Stop | UnitVerb::Restart | UnitVerb::Disable);
    if platform && takes_it_down {
        return Some(format!(
            "{name} is how HazelminX reaches this host; it is not stopped, restarted or disabled from here"
        ));
    }
    let masked = u.load_state == "masked" || u.unit_file_state.starts_with("masked");
    match verb {
        UnitVerb::Start | UnitVerb::Restart | UnitVerb::Enable if masked => {
            Some(format!("{name} is masked: it cannot be started"))
        }
        UnitVerb::Start | UnitVerb::Restart if !u.can_start => {
            Some(format!("{name} cannot be started by hand"))
        }
        UnitVerb::Stop if !u.can_stop => Some(format!("{name} cannot be stopped by hand")),
        UnitVerb::Restart if !u.can_stop && u.active_state == "active" => {
            Some(format!("{name} cannot be stopped by hand"))
        }
        UnitVerb::Reload if !u.can_reload => {
            Some(format!("{name} does not support reload; nothing was sent"))
        }
        UnitVerb::Reload if u.active_state != "active" => Some(format!(
            "{name} is not running, so there is nothing to reload"
        )),
        UnitVerb::Enable | UnitVerb::Disable
            if !u.unit_file_state.starts_with("enabled") && u.unit_file_state != "disabled" =>
        {
            Some(format!(
                "{name} has no start-at-boot setting to change (its unit file is {})",
                if u.unit_file_state.is_empty() {
                    "missing"
                } else {
                    &u.unit_file_state
                }
            ))
        }
        _ => None,
    }
}

pub async fn control(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    sink: OutputSink,
    unit: RestartableUnit,
    verb: UnitVerb,
) -> ActionResult {
    control_within(runner, sysroot, sink, unit, verb, CONTROL_WAIT).await
}

async fn control_within(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    sink: OutputSink,
    unit: RestartableUnit,
    verb: UnitVerb,
    wait: Duration,
) -> ActionResult {
    let found = one(&runner, CONTROL_PROPERTIES, unit.as_str()).await?;
    let before = unit_of(&found);
    let own = own_unit(sysroot);
    let own = own.as_deref();
    if let Some(why) = refusal(&before, verb, own) {
        return Err(ActionError::new(why));
    }
    // What the action stops besides the unit itself.
    let mut stopped = Vec::new();
    if matches!(verb, UnitVerb::Stop | UnitVerb::Restart) {
        stopped = dependents(&runner, &found).await?;
    }
    if matches!(verb, UnitVerb::Start | UnitVerb::Restart) {
        stopped.extend(words(&found, &["Conflicts", "ConflictedBy"]));
    }
    if let Some(p) = stopped.iter().find(|u| is_platform(u, own)) {
        return Err(ActionError::new(format!(
            "systemctl {} {} would also stop {p}, which is how HazelminX reaches this host; nothing was sent",
            verb.verb(),
            before.name
        )));
    }
    let name = before.name;
    let spec = CommandSpec::new(SYSTEMCTL)
        .arg(verb.verb())
        .arg("--")
        .arg(&name);
    let run = tokio::time::timeout(wait, runner.run(spec, sink)).await;
    let after = unit_of(&one(&runner, LIST_PROPERTIES, &name).await?);
    let state = format!("{} ({})", after.active_state, after.sub_state);
    match run {
        Err(_) => {
            return Err(ActionError::new(format!(
                "systemctl {} {name} did not finish within {} seconds; systemd goes on with it, and the unit is {state} now",
                verb.verb(),
                wait.as_secs()
            )));
        }
        Ok(Err(e)) => return Err(ActionError::new(format!("spawn systemctl: {e}"))),
        Ok(Ok(out)) if !out.success() => {
            return Err(ActionError::new(format!(
                "systemctl {} {name} exited with {:?}, and the unit is {state} now: {}",
                verb.verb(),
                out.exit_code,
                out.stderr_lossy().trim()
            )));
        }
        Ok(Ok(_)) => {}
    }
    // Exit code 0 is not the outcome; what systemd says now is.
    let done = match verb {
        UnitVerb::Start | UnitVerb::Restart | UnitVerb::Reload => after.active_state != "failed",
        UnitVerb::Stop => !matches!(after.active_state.as_str(), "active" | "reloading"),
        UnitVerb::Enable => after.unit_file_state.starts_with("enabled"),
        UnitVerb::Disable => !after.unit_file_state.starts_with("enabled"),
    };
    if !done {
        return Err(ActionError::new(format!(
            "systemctl {} {name} reported success, but the unit is {state} and its unit file {}",
            verb.verb(),
            after.unit_file_state
        )));
    }
    let result = ControlResult {
        unit: name,
        verb,
        active_state: after.active_state,
        sub_state: after.sub_state,
        unit_file_state: after.unit_file_state,
        triggered_by: if verb == UnitVerb::Stop {
            after.triggered_by
        } else {
            Vec::new()
        },
    };
    Ok(serde_json::to_value(result).expect("ControlResult serializes"))
}

#[cfg(test)]
mod tests;
