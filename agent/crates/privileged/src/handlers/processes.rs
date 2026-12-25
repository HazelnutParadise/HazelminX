//! The host's processes (ticket 023.1): `process_list` reads,
//! `process_control` ends one process or changes its priority.
//!
//! A PID is reused, so a process is named by its PID, its start time and the
//! boot. `process_control` first takes a pidfd, which stays with the process
//! it was opened for, and only then compares the identity: what is signalled
//! through the pidfd is what was compared, whatever happens to the PID.
//!
//! Arguments can hold passwords. Only the program's name leaves this module,
//! and for an interpreter the file name of the script it runs.

use crate::executor::{ActionError, ActionResult};
use crate::handlers::units::{PLATFORM_UNITS, own_unit};
use crate::ledger::entry::ProcessState;
use hazelminx_protocol::processes::{Process, ProcessRef, ProcessReport, Protection};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};
use time::OffsetDateTime;

/// More processes than this are not listed; the answer says how many were
/// left.
pub const MAX_PROCESSES: usize = 1000;
/// How long the CPU share is measured.
const SAMPLE: Duration = Duration::from_millis(500);
/// How long an ended process may take to be gone before the answer says it
/// is still there.
const TERMINATE_WAIT: Duration = Duration::from_secs(10);
const KILL_WAIT: Duration = Duration::from_secs(5);
const MAX_NAME: usize = 100;
/// `PF_KTHREAD` in the kernel's process flags.
const KERNEL_THREAD: u64 = 0x0020_0000;
/// Programs whose first argument says what they are.
const INTERPRETERS: &[&str] = &[
    "node", "nodejs", "deno", "bun", "python", "ruby", "perl", "php", "sh", "bash", "dash", "zsh",
];
/// HazelminX's own programs, for a host where they do not run as units.
const PLATFORM_PROGRAMS: &[&str] = &["hazelminx-agent", "hazelminx-privileged", "hazelminx-core"];

/// A scheduling priority Linux knows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "i32", into = "i32")]
pub struct Nice(i32);

impl TryFrom<i32> for Nice {
    type Error = String;
    fn try_from(n: i32) -> Result<Self, String> {
        if (-20..=19).contains(&n) {
            Ok(Nice(n))
        } else {
            Err(format!("priority {n} is not between -20 and 19"))
        }
    }
}

impl From<Nice> for i32 {
    fn from(n: Nice) -> i32 {
        n.0
    }
}

/// What `process_control` does to the process.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "verb", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProcessAct {
    /// Asks it to end (SIGTERM).
    Terminate {},
    /// Ends it at once (SIGKILL).
    Kill {},
    Priority {
        nice: Nice,
    },
}

impl ProcessAct {
    /// The spelling in a grant's binding.
    pub fn binding(self) -> String {
        match self {
            ProcessAct::Terminate {} => "terminate".into(),
            ProcessAct::Kill {} => "kill".into(),
            ProcessAct::Priority { nice } => format!("priority={}", nice.0),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlResult {
    pub process: ProcessRef,
    /// The process was gone when the answer was made.
    pub exited: bool,
    /// Its priority as read back, while it is there.
    pub nice: Option<i32>,
}

/// The kernel calls that act on a process, apart so that tests can let one
/// process take another's PID.
pub trait Kernel: Send + Sync {
    /// Takes hold of the process that has this PID now.
    fn open(&self, pid: u32) -> std::io::Result<Box<dyn Held>>;
}

pub trait Held: Send {
    fn terminate(&self) -> std::io::Result<()>;
    fn kill(&self) -> std::io::Result<()>;
    /// Whether it ended, waiting up to `wait` for that.
    fn exited(&self, wait: Duration) -> std::io::Result<bool>;
    /// Sets one of its threads' priority, by thread id.
    fn set_nice(&self, tid: u32, nice: i32) -> std::io::Result<()>;
}

/// One `/proc/<pid>/stat`.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Stat {
    comm: String,
    state: String,
    ppid: u32,
    flags: u64,
    cpu_ticks: u64,
    nice: i32,
    threads: u32,
    start_ticks: u64,
    rss_pages: u64,
}

/// The name is in parentheses and may itself hold spaces and parentheses, so
/// the fields start after the last one.
fn parse_stat(text: &str) -> Option<Stat> {
    let (open, close) = (text.find('(')?, text.rfind(')')?);
    let f: Vec<&str> = text.get(close + 1..)?.split_whitespace().collect();
    let num = |i: usize| f.get(i)?.parse::<u64>().ok();
    Some(Stat {
        comm: text.get(open + 1..close)?.to_string(),
        state: f.first()?.to_string(),
        ppid: num(1)? as u32,
        flags: num(6)?,
        cpu_ticks: num(11)?.checked_add(num(12)?)?,
        nice: f.get(16)?.parse().ok()?,
        threads: num(17)? as u32,
        start_ticks: num(19)?,
        rss_pages: num(21)?,
    })
}

fn stat_of(sysroot: &Path, pid: u32) -> Option<Stat> {
    let raw = std::fs::read(sysroot.join(format!("proc/{pid}/stat"))).ok()?;
    parse_stat(&String::from_utf8_lossy(&raw))
}

/// What the ledger records about a process before and after.
pub fn state(sysroot: &Path, pid: u32, start_ticks: u64) -> ProcessState {
    match stat_of(sysroot, pid) {
        Some(s) if s.start_ticks == start_ticks && s.state != "Z" && s.state != "X" => {
            ProcessState {
                exists: true,
                nice: Some(s.nice),
            }
        }
        _ => ProcessState::default(),
    }
}

fn boot_id(sysroot: &Path) -> Result<String, ActionError> {
    std::fs::read_to_string(sysroot.join("proc/sys/kernel/random/boot_id"))
        .map(|s| s.trim().to_string())
        .map_err(|e| ActionError::new(format!("read the boot id: {e}")))
}

fn pids(sysroot: &Path) -> Result<Vec<u32>, ActionError> {
    let dir = std::fs::read_dir(sysroot.join("proc"))
        .map_err(|e| ActionError::new(format!("read /proc: {e}")))?;
    Ok(dir
        .flatten()
        .filter_map(|e| e.file_name().to_str()?.parse().ok())
        .collect())
}

fn plain_file_name(s: &str) -> Option<&str> {
    let base = s.rsplit('/').next()?;
    (!base.is_empty()
        && base.len() <= 64
        && base
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-+".contains(c)))
    .then_some(base)
}

/// The program, and the script of an interpreter. A process can write
/// anything over its own arguments, so nothing after the first blank counts
/// and what does not look like a file name is left out.
fn display_name(comm: &str, cmdline: &[u8]) -> String {
    let args: Vec<String> = cmdline
        .split(|b| *b == 0)
        .map(|a| String::from_utf8_lossy(a).into_owned())
        .collect();
    let program = args
        .first()
        .and_then(|a| a.split_whitespace().next())
        .map(|a| a.trim_start_matches('-').trim_end_matches(':'))
        .and_then(plain_file_name)
        .unwrap_or(comm);
    let family = program.trim_end_matches(|c: char| c == '.' || c.is_ascii_digit());
    let script = args
        .get(1)
        .filter(|a| INTERPRETERS.contains(&family) && !a.starts_with('-'))
        .and_then(|a| plain_file_name(a));
    let name = match script {
        Some(s) => format!("{program} {s}"),
        None => program.to_string(),
    };
    name.chars()
        .filter(|c| !c.is_control())
        .take(MAX_NAME)
        .collect()
}

/// The path of a process in the hierarchy systemd keeps.
fn cgroup_path(sysroot: &Path, pid: u32) -> String {
    let raw = std::fs::read(sysroot.join(format!("proc/{pid}/cgroup"))).unwrap_or_default();
    let text = String::from_utf8_lossy(&raw);
    text.lines()
        .find_map(|l| l.strip_prefix("0::"))
        .or_else(|| {
            text.lines()
                .find_map(|l| l.split_once(":name=systemd:").map(|x| x.1))
        })
        .unwrap_or("")
        .to_string()
}

/// Where this host's own hierarchy starts: above PID 1's `init.scope`. Not
/// `/` when the host is itself a container.
fn host_cgroup(sysroot: &Path) -> String {
    let path = cgroup_path(sysroot, 1);
    path.strip_suffix("/init.scope").unwrap_or("").to_string()
}

/// The service and the container a cgroup path names, `host` being where
/// this host's own paths start.
fn belongs_to(path: &str, host: &str) -> (Option<String>, Option<String>) {
    let path = path.strip_prefix(host).unwrap_or(path);
    let id = |p: &str| {
        let id = p.strip_suffix(".scope").unwrap_or(p).rsplit('-').next()?;
        (id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit())).then(|| id.to_string())
    };
    let container = path.split('/').find_map(id);
    // What is below a container are its own units, and below
    // `user@<uid>.service` a person's own; the host's systemd knows neither.
    let ours: Vec<&str> = path.split('/').take_while(|p| id(p).is_none()).collect();
    let unit = (!ours.iter().any(|p| p.starts_with("user@")))
        .then(|| ours.iter().rev().find(|p| p.ends_with(".service")))
        .flatten()
        .map(|p| p.to_string());
    (unit, container)
}

fn uid_of(sysroot: &Path, pid: u32) -> Option<u32> {
    let s = std::fs::read(sysroot.join(format!("proc/{pid}/status"))).ok()?;
    String::from_utf8_lossy(&s)
        .lines()
        .find_map(|l| l.strip_prefix("Uid:"))?
        .split_whitespace()
        .next()?
        .parse()
        .ok()
}

fn accounts(sysroot: &Path) -> HashMap<u32, String> {
    let text = std::fs::read(sysroot.join("etc/passwd")).unwrap_or_default();
    let mut out = HashMap::new();
    for line in String::from_utf8_lossy(&text).lines() {
        let mut f = line.split(':');
        if let (Some(name), Some(uid)) = (f.next(), f.nth(1).and_then(|u| u.parse().ok())) {
            // The first name of a uid is the one the system uses.
            out.entry(uid).or_insert_with(|| name.to_string());
        }
    }
    out
}

/// What must not be touched: PID 1, and HazelminX with everything it runs
/// under.
struct Guard {
    lineage: HashSet<u32>,
    own_unit: Option<String>,
}

impl Guard {
    fn new(sysroot: &Path, own_pid: u32) -> Self {
        let mut lineage = HashSet::new();
        let mut pid = own_pid;
        while pid > 0 && lineage.insert(pid) {
            pid = stat_of(sysroot, pid).map_or(0, |s| s.ppid);
        }
        Guard {
            lineage,
            own_unit: own_unit(sysroot),
        }
    }

    fn check(&self, sysroot: &Path, pid: u32, unit: Option<&str>) -> Option<Protection> {
        if pid == 1 {
            return Some(Protection::Init);
        }
        let program = || {
            let exe = std::fs::read_link(sysroot.join(format!("proc/{pid}/exe"))).ok()?;
            let name = exe
                .file_name()?
                .to_str()?
                .trim_end_matches(" (deleted)")
                .to_string();
            Some(PLATFORM_PROGRAMS.contains(&name.as_str()))
        };
        let platform = self.lineage.contains(&pid)
            || unit.is_some_and(|u| {
                PLATFORM_UNITS.contains(&u) || self.own_unit.as_deref() == Some(u)
            })
            || program().unwrap_or(false);
        platform.then_some(Protection::Platform)
    }
}

/// How the kernel counts: ticks per second and bytes per page.
#[derive(Clone, Copy)]
struct Scale {
    ticks: u64,
    page: u64,
}

impl Scale {
    fn host() -> Self {
        #[cfg(unix)]
        // SAFETY: sysconf takes a constant and touches no memory of ours.
        let get = |name, default| match unsafe { libc::sysconf(name) } {
            n if n > 0 => n as u64,
            _ => default,
        };
        #[cfg(unix)]
        return Scale {
            ticks: get(libc::_SC_CLK_TCK, 100),
            page: get(libc::_SC_PAGESIZE, 4096),
        };
        #[cfg(not(unix))]
        Scale {
            ticks: 100,
            page: 4096,
        }
    }
}

fn boot_time(sysroot: &Path) -> Option<i64> {
    std::fs::read_to_string(sysroot.join("proc/stat"))
        .ok()?
        .lines()
        .find_map(|l| l.strip_prefix("btime "))?
        .trim()
        .parse()
        .ok()
}

type Sample = HashMap<(u32, u64), u64>;

fn cpu_sample(sysroot: &Path) -> Result<Sample, ActionError> {
    Ok(pids(sysroot)?
        .into_iter()
        .filter_map(|pid| stat_of(sysroot, pid).map(|s| ((pid, s.start_ticks), s.cpu_ticks)))
        .collect())
}

/// Every process, or those with the PIDs `only`.
fn collect(
    sysroot: &Path,
    only: Option<&HashSet<u32>>,
    before: &Sample,
    elapsed: Duration,
    scale: Scale,
    own_pid: u32,
) -> Result<ProcessReport, ActionError> {
    let boot_id = boot_id(sysroot)?;
    let booted = boot_time(sysroot);
    let names = accounts(sysroot);
    let host = host_cgroup(sysroot);
    let guard = Guard::new(sysroot, own_pid);
    let mut kernel_threads = 0;
    let mut processes = Vec::new();
    for pid in pids(sysroot)? {
        if only.is_some_and(|p| !p.contains(&pid)) {
            continue;
        }
        // One that ended since the directory was read is simply not there.
        let Some(s) = stat_of(sysroot, pid) else {
            continue;
        };
        if s.flags & KERNEL_THREAD != 0 {
            kernel_threads += 1;
            continue;
        }
        let file =
            |n: &str| std::fs::read(sysroot.join(format!("proc/{pid}/{n}"))).unwrap_or_default();
        let (unit, container_id) = belongs_to(&cgroup_path(sysroot, pid), &host);
        let uid = uid_of(sysroot, pid);
        let cpu_percent = before.get(&(pid, s.start_ticks)).map(|was| {
            let seconds = s.cpu_ticks.saturating_sub(*was) as f64 / scale.ticks as f64;
            (seconds / elapsed.as_secs_f64().max(0.001) * 1000.0).round() / 10.0
        });
        processes.push(Process {
            protection: guard.check(sysroot, pid, unit.as_deref()),
            process: ProcessRef {
                pid,
                start_ticks: s.start_ticks,
                boot_id: boot_id.clone(),
            },
            parent_pid: s.ppid,
            name: display_name(&s.comm, &file("cmdline")),
            uid,
            user: uid.and_then(|u| names.get(&u).cloned()),
            started_at: booted.and_then(|b| {
                OffsetDateTime::from_unix_timestamp(b + (s.start_ticks / scale.ticks) as i64).ok()
            }),
            cpu_percent,
            memory_bytes: s.rss_pages * scale.page,
            state: s.state,
            nice: s.nice,
            threads: s.threads,
            unit,
            container_id,
        });
    }
    processes.sort_by(|a, b| {
        b.cpu_percent
            .unwrap_or(0.0)
            .total_cmp(&a.cpu_percent.unwrap_or(0.0))
            .then(b.memory_bytes.cmp(&a.memory_bytes))
            .then(a.process.pid.cmp(&b.process.pid))
    });
    let skipped = processes.len().saturating_sub(MAX_PROCESSES) as u64;
    processes.truncate(MAX_PROCESSES);
    Ok(ProcessReport {
        collected_at: OffsetDateTime::now_utc(),
        processes,
        skipped,
        kernel_threads,
    })
}

/// The processes that run as `uid`, by any of the ids a process has.
/// And how many more there are than the list holds.
pub(super) fn of_uid(sysroot: &Path, uid: u32) -> Result<(Vec<Process>, u64), ActionError> {
    let has = |pid: &u32| {
        std::fs::read(sysroot.join(format!("proc/{pid}/status"))).is_ok_and(|s| {
            String::from_utf8_lossy(&s)
                .lines()
                .find_map(|l| l.strip_prefix("Uid:"))
                .is_some_and(|l| l.split_whitespace().any(|u| u.parse() == Ok(uid)))
        })
    };
    let own: HashSet<u32> = pids(sysroot)?.into_iter().filter(has).collect();
    if own.is_empty() {
        return Ok((Vec::new(), 0));
    }
    let r = collect(
        sysroot,
        Some(&own),
        &Sample::new(),
        SAMPLE,
        Scale::host(),
        std::process::id(),
    )?;
    Ok((r.processes, r.skipped))
}

pub async fn list(sysroot: &Path, only: Option<u32>) -> ActionResult {
    let root = sysroot.to_path_buf();
    let report = tokio::task::spawn_blocking(move || {
        let start = Instant::now();
        let before = cpu_sample(&root)?;
        std::thread::sleep(SAMPLE);
        collect(
            &root,
            only.map(|p| HashSet::from([p])).as_ref(),
            &before,
            start.elapsed(),
            Scale::host(),
            std::process::id(),
        )
    })
    .await
    .map_err(|e| ActionError::new(format!("process task: {e}")))??;
    Ok(serde_json::to_value(report).expect("ProcessReport serializes"))
}

/// Ends the process or changes its priority, only while it is still the one
/// `target` names.
pub async fn control(
    sysroot: &Path,
    kernel: Arc<dyn Kernel>,
    target: ProcessRef,
    act: ProcessAct,
) -> ActionResult {
    let root = sysroot.to_path_buf();
    let r = tokio::task::spawn_blocking(move || {
        control_now(&root, &*kernel, target, act, std::process::id())
    })
    .await
    .map_err(|e| ActionError::new(format!("process task: {e}")))??;
    Ok(serde_json::to_value(r).expect("ControlResult serializes"))
}

fn control_now(
    sysroot: &Path,
    kernel: &dyn Kernel,
    target: ProcessRef,
    act: ProcessAct,
    own_pid: u32,
) -> Result<ControlResult, ActionError> {
    let pid = target.pid;
    let gone = || {
        ActionError::new(format!(
            "process {pid} is not there any more; nothing was done"
        ))
    };
    if boot_id(sysroot)? != target.boot_id {
        return Err(ActionError::new(format!(
            "the host restarted since: process {pid} is another one now; nothing was done"
        )));
    }
    let held = kernel.open(pid).map_err(|e| match e.raw_os_error() {
        Some(ESRCH) => gone(),
        _ => ActionError::new(format!("take hold of process {pid}: {e}; nothing was done")),
    })?;
    // Read after the process is held: what is compared is what is acted on.
    let s = stat_of(sysroot, pid).ok_or_else(gone)?;
    if s.start_ticks != target.start_ticks {
        return Err(ActionError::new(format!(
            "PID {pid} belongs to another process now; nothing was done"
        )));
    }
    if s.flags & KERNEL_THREAD != 0 {
        return Err(ActionError::new(format!(
            "{pid} is a kernel thread; nothing was done"
        )));
    }
    let (unit, _) = belongs_to(&cgroup_path(sysroot, pid), &host_cgroup(sysroot));
    match Guard::new(sysroot, own_pid).check(sysroot, pid, unit.as_deref()) {
        Some(Protection::Init) => {
            return Err(ActionError::new(
                "PID 1 carries the whole host; nothing was done",
            ));
        }
        Some(Protection::Platform) => {
            return Err(ActionError::new(format!(
                "process {pid} is part of HazelminX; nothing was done"
            )));
        }
        None => {}
    }
    // It may have ended between taking hold and reading, and its PID may have
    // been taken by a process with the same start tick.
    let ended = |wait| {
        held.exited(wait)
            .map_err(|e| ActionError::new(format!("watch process {pid}: {e}")))
    };
    if ended(Duration::ZERO)? {
        return Err(gone());
    }
    let failed =
        |what: &str, e: std::io::Error| ActionError::new(format!("{what} process {pid}: {e}"));
    let exited = match act {
        ProcessAct::Terminate {} => {
            held.terminate().map_err(|e| failed("end", e))?;
            ended(TERMINATE_WAIT)?
        }
        ProcessAct::Kill {} => {
            held.kill().map_err(|e| failed("end", e))?;
            ended(KILL_WAIT)?
        }
        ProcessAct::Priority { nice } => {
            set_priority(sysroot, &*held, pid, nice.0)?;
            ended(Duration::ZERO)?
        }
    };
    let nice = (!exited)
        .then(|| stat_of(sysroot, pid).map(|s| s.nice))
        .flatten();
    if let (ProcessAct::Priority { nice: want }, false) = (act, exited)
        && nice != Some(want.0)
    {
        return Err(ActionError::new(format!(
            "process {pid} has priority {nice:?} and not {}",
            want.0
        )));
    }
    Ok(ControlResult {
        process: target,
        exited,
        nice,
    })
}

/// Linux keeps a priority per thread, so every thread gets it. The kernel has
/// no call that sets it through a held process, only by id: right before each
/// thread it is checked that the process is there and that the thread is still
/// one of its own, since the id of a thread that ended is given out again.
fn set_priority(sysroot: &Path, held: &dyn Held, pid: u32, nice: i32) -> Result<(), ActionError> {
    let mut done = HashSet::new();
    // Again for threads that started meanwhile, which take over the priority
    // of the thread that started them.
    for _ in 0..3 {
        let dir = std::fs::read_dir(sysroot.join(format!("proc/{pid}/task")))
            .map_err(|e| ActionError::new(format!("read the threads of process {pid}: {e}")))?;
        let new: Vec<u32> = dir
            .flatten()
            .filter_map(|e| e.file_name().to_str()?.parse().ok())
            .filter(|t| !done.contains(t))
            .collect();
        if new.is_empty() {
            break;
        }
        for tid in new {
            if held.exited(Duration::ZERO).unwrap_or(true) {
                return Err(ActionError::new(format!("process {pid} ended meanwhile")));
            }
            if !sysroot.join(format!("proc/{pid}/task/{tid}")).exists() {
                done.insert(tid);
                continue;
            }
            match held.set_nice(tid, nice) {
                Err(e) if e.raw_os_error() != Some(ESRCH) => {
                    return Err(ActionError::new(format!(
                        "set the priority of process {pid}: {e}"
                    )));
                }
                _ => done.insert(tid),
            };
        }
    }
    Ok(())
}

const ESRCH: i32 = 3;

/// The running kernel.
pub struct HostKernel;

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use std::io::{Error, Result};
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};

    struct PidFd(OwnedFd);

    impl PidFd {
        fn signal(&self, sig: libc::c_int) -> Result<()> {
            // SAFETY: the descriptor is open while self lives; a null siginfo
            // asks for a plain kill().
            let r = unsafe {
                libc::syscall(
                    libc::SYS_pidfd_send_signal,
                    self.0.as_raw_fd(),
                    sig,
                    std::ptr::null::<libc::siginfo_t>(),
                    0,
                )
            };
            if r == 0 {
                Ok(())
            } else {
                Err(Error::last_os_error())
            }
        }
    }

    impl Kernel for HostKernel {
        fn open(&self, pid: u32) -> Result<Box<dyn Held>> {
            // SAFETY: takes two integers and returns a new descriptor.
            let fd = unsafe { libc::syscall(libc::SYS_pidfd_open, pid as libc::pid_t, 0) };
            if fd < 0 {
                return Err(Error::last_os_error());
            }
            // SAFETY: the call above just returned it and nobody else has it.
            Ok(Box::new(PidFd(unsafe { OwnedFd::from_raw_fd(fd as i32) })))
        }
    }

    impl Held for PidFd {
        fn terminate(&self) -> Result<()> {
            self.signal(libc::SIGTERM)
        }

        fn kill(&self) -> Result<()> {
            self.signal(libc::SIGKILL)
        }

        fn exited(&self, wait: Duration) -> Result<bool> {
            let until = Instant::now() + wait;
            loop {
                let mut p = libc::pollfd {
                    fd: self.0.as_raw_fd(),
                    events: libc::POLLIN,
                    revents: 0,
                };
                let left = until.saturating_duration_since(Instant::now());
                // SAFETY: one pollfd that lives across the call.
                match unsafe { libc::poll(&mut p, 1, left.as_millis() as i32) } {
                    n if n >= 0 => return Ok(n > 0),
                    _ => {
                        let e = Error::last_os_error();
                        if e.kind() != std::io::ErrorKind::Interrupted {
                            return Err(e);
                        }
                    }
                }
            }
        }

        fn set_nice(&self, tid: u32, nice: i32) -> Result<()> {
            // SAFETY: takes integers only.
            if unsafe { libc::setpriority(libc::PRIO_PROCESS, tid, nice) } == 0 {
                Ok(())
            } else {
                Err(Error::last_os_error())
            }
        }
    }
}

#[cfg(not(target_os = "linux"))]
impl Kernel for HostKernel {
    fn open(&self, _pid: u32) -> std::io::Result<Box<dyn Held>> {
        Err(std::io::Error::other("processes are only managed on Linux"))
    }
}

#[cfg(test)]
mod tests;
