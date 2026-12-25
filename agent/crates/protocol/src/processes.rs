//! `host.processes` v1: the host's processes read by the privileged executor
//! (ticket 023.1). A `null` is "not provided", never a zero made up for it.

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;

/// Names one process for good. A PID alone is given to another process once
/// its first owner is gone; with the start time and the boot it is not.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProcessRef {
    pub pid: u32,
    /// Clock ticks after the boot, as `/proc/<pid>/stat` gives it.
    pub start_ticks: u64,
    pub boot_id: String,
}

/// Why a process is not to be touched.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Protection {
    /// PID 1: the host goes down with it.
    Init,
    /// HazelminX itself, or a process it runs under.
    Platform,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Process {
    pub process: ProcessRef,
    pub parent_pid: u32,
    /// The program, and for an interpreter the script it runs. Never its
    /// other arguments: they can hold passwords.
    pub name: String,
    pub uid: Option<u32>,
    /// The account, or `null` when the host has no name for the uid.
    pub user: Option<String>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub started_at: Option<OffsetDateTime>,
    /// Share of one CPU in percent, measured over the read. `null` for a
    /// process that started meanwhile.
    pub cpu_percent: Option<f64>,
    pub memory_bytes: u64,
    /// The kernel's state letter: `R`, `S`, `D`, `Z`, `T`, ...
    pub state: String,
    pub nice: i32,
    pub threads: u32,
    /// The systemd service it belongs to, which may start it again.
    pub unit: Option<String>,
    /// The container it belongs to, when it runs in one.
    pub container_id: Option<String>,
    pub protection: Option<Protection>,
}

/// The answer to `processes_request`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProcessReport {
    #[serde(with = "time::serde::rfc3339")]
    pub collected_at: OffsetDateTime,
    /// Busiest first.
    pub processes: Vec<Process>,
    /// Processes left out because the list would be too long.
    pub skipped: u64,
    /// Kernel threads, which are counted and not listed.
    pub kernel_threads: u64,
}
