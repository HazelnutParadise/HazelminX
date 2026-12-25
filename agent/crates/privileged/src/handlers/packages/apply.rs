//! Carrying out a package change (ticket 021.2).
//!
//! The action holds the approved plan: every package with its versions. The
//! change is worked out again right before it runs and must come to exactly
//! that plan; afterwards the installed packages are read again and must
//! have changed by exactly that plan. The package manager's exit code alone
//! decides nothing.
//!
//! Under systemd the package manager runs as a unit of its own, not as the
//! executor's child. The executor's `UMask=0077` would leave files that
//! package scripts write readable to root only, its sandbox keeps kernel
//! modules from being written, and stopping it would kill dpkg halfway.
//! Its output goes to a file: with a pipe, dnf gives up halfway once the
//! executor is gone.

use super::*;
use crate::command::StreamKind;
use hazelminx_protocol::packages::*;
use sha2::{Digest, Sha256};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Instant, SystemTime};
use tokio::io::AsyncReadExt;

pub const SYSTEMD_RUN: &str = "/usr/bin/systemd-run";
/// One name, so systemd itself refuses a second change at the same time.
pub const UNIT: &str = "hazelminx-packages.service";
/// The whole output of the last change. Not below `/var/log/hazelminx`:
/// that directory is the agent's, which could put a link in the log's place
/// and have root write wherever it points.
pub const LOG: &str = "/var/lib/hazelminx/packages/last.log";
/// How long a change waits for another package manager to finish (T-007).
pub const LOCK_WAIT: Duration = Duration::from_secs(120);
/// How long the executor watches a change. It is never killed: a stopped
/// dpkg leaves packages half installed.
pub const CHANGE_WAIT: Duration = Duration::from_secs(3600);
/// Packages one plan may hold.
pub const MAX_PLAN: usize = 3000;
const MAX_VERSION: usize = 128;
/// Bytes of the end of the output an error quotes.
const TAIL: usize = 2000;
/// Files looked at below `/etc` for new versions of settings.
const MAX_WALK: usize = 200_000;

/// What was approved. Reading it checks every name and version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "RawPlan", into = "RawPlan")]
pub struct PackagePlan {
    install: Vec<PackageStep>,
    upgrade: Vec<PackageStep>,
    remove: Vec<PackageStep>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawPlan {
    install: Vec<PackageStep>,
    upgrade: Vec<PackageStep>,
    remove: Vec<PackageStep>,
}

impl From<PackagePlan> for RawPlan {
    fn from(p: PackagePlan) -> RawPlan {
        RawPlan {
            install: p.install,
            upgrade: p.upgrade,
            remove: p.remove,
        }
    }
}

impl TryFrom<RawPlan> for PackagePlan {
    type Error = crate::params::ParamError;
    fn try_from(p: RawPlan) -> Result<Self, Self::Error> {
        let bad = |m: &str| Err(Self::Error::new(m));
        let count = p.install.len() + p.upgrade.len() + p.remove.len();
        if count == 0 || count > MAX_PLAN {
            return bad("a package plan holds 1 to 3000 packages");
        }
        let version = |v: &str| {
            !v.is_empty() && v.len() <= MAX_VERSION && v.bytes().all(|b| b.is_ascii_graphic())
        };
        for (steps, from, to) in [
            (&p.install, false, true),
            (&p.upgrade, true, true),
            (&p.remove, true, false),
        ] {
            for s in steps {
                PackageName::try_from(s.name.clone())?;
                if s.from.is_some() != from || s.to.is_some() != to {
                    return bad("a package plan names a version that does not fit its step");
                }
                if !s.from.iter().chain(&s.to).all(|v| version(v)) {
                    return bad("a package plan holds an unreadable version");
                }
            }
        }
        Ok(Self::sorted(p.install, p.upgrade, p.remove))
    }
}

impl PackagePlan {
    fn sorted(
        mut install: Vec<PackageStep>,
        mut upgrade: Vec<PackageStep>,
        mut remove: Vec<PackageStep>,
    ) -> Self {
        for l in [&mut install, &mut upgrade, &mut remove] {
            l.sort_by(|a, b| (&a.name, &a.from, &a.to).cmp(&(&b.name, &b.from, &b.to)));
            // dnf lists a package once for each architecture.
            l.dedup();
        }
        PackagePlan {
            install,
            upgrade,
            remove,
        }
    }

    pub fn install(&self) -> impl Iterator<Item = PackageName> {
        names(&self.install)
    }
    pub fn upgrade(&self) -> impl Iterator<Item = PackageName> {
        names(&self.upgrade)
    }
    pub fn remove(&self) -> impl Iterator<Item = PackageName> {
        names(&self.remove)
    }

    /// `+ name to`, `~ name from to` and `- name from`, a line each, sorted
    /// by name within its kind, none twice.
    fn lines(&self) -> Vec<String> {
        let v = |v: &Option<String>| v.clone().unwrap_or_default();
        let one = |l: &[PackageStep], f: &dyn Fn(&PackageStep) -> String| {
            l.iter().map(f).collect::<Vec<_>>()
        };
        [
            one(&self.install, &|s| format!("+ {} {}", s.name, v(&s.to))),
            one(&self.upgrade, &|s| {
                format!("~ {} {} {}", s.name, v(&s.from), v(&s.to))
            }),
            one(&self.remove, &|s| format!("- {} {}", s.name, v(&s.from))),
        ]
        .concat()
    }
}

fn names(steps: &[PackageStep]) -> impl Iterator<Item = PackageName> {
    steps
        .iter()
        .map(|s| PackageName::try_from(s.name.clone()).expect("checked when the plan was read"))
}

/// What a grant for this change is bound to. Core works it out from the
/// steps the user was shown, so nobody between can pair one list with the
/// approval of another.
pub fn binding(change: &PackageChange, plan: &PackagePlan) -> String {
    let (op, names) = match change {
        PackageChange::Install { names } => ("install", Some(names)),
        PackageChange::Upgrade { names } => ("upgrade", Some(names)),
        PackageChange::UpgradeAll {} => ("upgrade_all", None),
        PackageChange::Remove { names } => ("remove", Some(names)),
    };
    let mut text = format!("package_apply:{op}");
    for n in names.iter().flat_map(|n| n.iter()) {
        text.push(' ');
        text.push_str(n);
    }
    for l in plan.lines() {
        text.push('\n');
        text.push_str(&l);
    }
    hex::encode(Sha256::digest(text.as_bytes()))
}

type Installed = BTreeSet<(String, String)>;

pub async fn apply(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    sink: OutputSink,
    change: PackageChange,
    plan: PackagePlan,
) -> ActionResult {
    apply_within(runner, sysroot, sink, change, plan, LOCK_WAIT).await
}

/// Changes this process is working on. Before the package manager starts
/// there may be a long wait for its lock, and [`state`] must not call that
/// "nothing is running".
static AT_WORK: AtomicUsize = AtomicUsize::new(0);

struct AtWork;

impl AtWork {
    fn begin() -> Self {
        AT_WORK.fetch_add(1, Ordering::SeqCst);
        AtWork
    }
}

impl Drop for AtWork {
    fn drop(&mut self) {
        AT_WORK.fetch_sub(1, Ordering::SeqCst);
    }
}

/// [`apply`] with its own patience for other package managers.
pub async fn apply_within(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    sink: OutputSink,
    change: PackageChange,
    plan: PackagePlan,
    lock_wait: Duration,
) -> ActionResult {
    let _at_work = AtWork::begin();
    let manager = detect(sysroot)?;
    refuse_vital(sysroot, &plan)?;
    let deadline = Instant::now() + lock_wait;
    loop {
        wait_for_locks(sysroot, &sink, deadline, lock_wait).await?;
        // Worked out after the wait: whoever held the lock may have changed
        // the packages.
        let now = match manager {
            PackageManager::Apt => apt::simulate(&*runner, &change).await?,
            PackageManager::Dnf => dnf::simulate(&*runner, &change).await?,
        };
        if !now.essential.is_empty() {
            return Err(ActionError::new(essential_refusal(&now.essential)));
        }
        same(
            &plan,
            PackagePlan::sorted(now.install, now.upgrade, now.remove),
        )?;

        let (before, _) = installed(&*runner, manager).await?;
        let started = SystemTime::now();
        let spec = match manager {
            PackageManager::Apt => apt::doing(&change, plan.remove.is_empty()),
            PackageManager::Dnf => dnf::doing(&change),
        };
        let program = spec.program.display().to_string();
        let end = carry_out(runner.clone(), sysroot, &sink, spec).await?;
        let (after, unfinished) = installed(&*runner, manager).await?;
        let changed = difference(&before, &after);

        if end.code != Some(0)
            && before == after
            && unfinished.is_empty()
            && end.locked(manager, sysroot)
        {
            // Another package manager was faster. Nothing changed; again
            // from the start until the wait is over.
            tokio::time::sleep(Duration::from_secs(1)).await;
            if Instant::now() < deadline {
                continue;
            }
            return Err(ActionError::new(format!(
                "nothing was changed: the package manager was in use for {} seconds: {}",
                lock_wait.as_secs(),
                end.tail()
            )));
        }

        let mut wanted = before.clone();
        for s in plan.upgrade.iter().chain(&plan.remove) {
            wanted.remove(&(s.name.clone(), s.from.clone().unwrap_or_default()));
        }
        for s in plan.install.iter().chain(&plan.upgrade) {
            wanted.insert((s.name.clone(), s.to.clone().unwrap_or_default()));
        }
        if end.code != Some(0) || after != wanted || !unfinished.is_empty() {
            let mut m = match end.code {
                Some(0) => format!("{program} finished, but the packages are not as approved"),
                Some(c) => format!("{program} exited with {c}"),
                None => format!("{program} was stopped"),
            };
            m.push_str(&match changed.lines() {
                l if l.is_empty() && !unfinished.is_empty() => String::new(),
                l if l.is_empty() => "; nothing was changed".to_string(),
                l => format!("; changed before that: {}", few(&l)),
            });
            if !unfinished.is_empty() {
                m.push_str(&format!("; not fully set up: {}", few(&unfinished)));
            }
            m.push_str(&format!("\n{}", end.tail()));
            return Err(ActionError::new(m));
        }
        let root = sysroot.to_path_buf();
        let (settings, outdated) = tokio::task::spawn_blocking(move || {
            (settings_since(&root, started), usage::outdated(&root))
        })
        .await
        .map_err(|e| ActionError::new(format!("settings task: {e}")))?;
        return json(PackagesApplied {
            manager,
            install: changed.install,
            upgrade: changed.upgrade,
            remove: changed.remove,
            settings,
            outdated,
        });
    }
}

/// HazelminX's own packages, systemd (the executor runs under it) and the
/// running kernel. What the distribution calls essential is refused after
/// the simulation.
fn refuse_vital(sysroot: &Path, plan: &PackagePlan) -> Result<(), ActionError> {
    let refuse = |why: String| Err(ActionError::new(format!("refused: {why}")));
    let all = plan.install.iter().chain(&plan.upgrade).chain(&plan.remove);
    if let Some(s) = all.into_iter().find(|s| s.name.starts_with("hazelminx")) {
        return refuse(format!("{} is part of HazelminX", s.name));
    }
    let release = std::fs::read_to_string(sysroot.join("proc/sys/kernel/osrelease"))
        .unwrap_or_default()
        .trim()
        .to_string();
    for s in &plan.remove {
        if s.name.split(':').next() == Some("systemd") {
            return refuse("systemd runs this host's services".into());
        }
        if !release.is_empty() && is_running_kernel(s, &release) {
            return refuse(format!("{} belongs to the running kernel", s.name));
        }
    }
    Ok(())
}

/// Debian names the release in the package (`linux-image-6.12.2-arm64`),
/// Red Hat in its version (`kernel-core`, `6.12.0-55.el10` for the release
/// `6.12.0-55.el10.x86_64`).
fn is_running_kernel(s: &PackageStep, release: &str) -> bool {
    if s.name.starts_with("linux-") {
        return s.name.contains(release);
    }
    let from = s.from.as_deref().unwrap_or_default();
    let from = from.split_once(':').map_or(from, |(_, v)| v);
    s.name.starts_with("kernel")
        && !from.is_empty()
        && release
            .strip_prefix(from)
            .is_some_and(|r| r.is_empty() || r.starts_with(['.', '+']))
}

/// Why [`apply`] would refuse this change, as far as that can be known now.
pub fn refusal(sysroot: &Path, s: &PackageSimulation) -> Option<String> {
    let raw = RawPlan {
        install: s.install.clone(),
        upgrade: s.upgrade.clone(),
        remove: s.remove.clone(),
    };
    if raw.install.is_empty() && raw.upgrade.is_empty() && raw.remove.is_empty() {
        return None;
    }
    if !s.essential.is_empty() {
        return Some(essential_refusal(&s.essential));
    }
    let plan = match PackagePlan::try_from(raw) {
        Ok(p) => p,
        Err(e) => return Some(e.to_string()),
    };
    refuse_vital(sysroot, &plan).err().map(|e| e.message)
}

fn essential_refusal(names: &[String]) -> String {
    format!(
        "refused: the distribution marks {} as essential",
        names.join(", ")
    )
}

/// The packages of a plan, to ask what became of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<PackageName>", into = "Vec<PackageName>")]
pub struct PlanNames(Vec<PackageName>);

impl TryFrom<Vec<PackageName>> for PlanNames {
    type Error = crate::params::ParamError;
    fn try_from(names: Vec<PackageName>) -> Result<Self, Self::Error> {
        if names.is_empty() || names.len() > MAX_PLAN {
            return Err(Self::Error::new("ask for 1 to 3000 packages"));
        }
        Ok(PlanNames(names))
    }
}

impl From<PlanNames> for Vec<PackageName> {
    fn from(v: PlanNames) -> Self {
        v.0
    }
}

/// What the package database holds about `names` now, and whether a change
/// is still under way: the package manager outlives the executor.
pub async fn state(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    names: PlanNames,
) -> ActionResult {
    // Asked first: a change that ends in between is then read as still
    // running, and read again.
    let at_work = AT_WORK.load(Ordering::SeqCst) > 0;
    state_while(runner, sysroot, names, at_work).await
}

async fn state_while(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    names: PlanNames,
    at_work: bool,
) -> ActionResult {
    let manager = detect(sysroot)?;
    let mut changing = at_work;
    if !changing && sysroot.join("run/systemd/system").is_dir() {
        let spec = CommandSpec::new(crate::handlers::units::SYSTEMCTL)
            .arg("show")
            .arg("--property=ActiveState")
            .arg("--value")
            .arg("--")
            .arg(UNIT);
        changing = !matches!(run_ok(&*runner, spec).await?.trim(), "inactive" | "failed");
    }
    let wanted: BTreeSet<&str> = names.0.iter().map(PackageName::as_str).collect();
    let (all, unfinished) = installed(&*runner, manager).await?;
    let root = sysroot.to_path_buf();
    let outdated = tokio::task::spawn_blocking(move || usage::outdated(&root))
        .await
        .ok()
        .flatten();
    json(PackageState {
        manager,
        installed: all
            .into_iter()
            .filter(|(n, _)| wanted.contains(n.as_str()))
            .map(|(name, version)| InstalledPackage { name, version })
            .collect(),
        unfinished: unfinished
            .into_iter()
            .filter(|n| wanted.contains(n.as_str()))
            .collect(),
        changing,
        outdated,
    })
}

/// The approved plan against what would happen now.
fn same(approved: &PackagePlan, now: PackagePlan) -> Result<(), ActionError> {
    if *approved == now {
        return Ok(());
    }
    let (a, n) = (approved.lines(), now.lines());
    let only = |x: &[String], y: &[String]| {
        let y: BTreeSet<_> = y.iter().collect();
        few(&x
            .iter()
            .filter(|l| !y.contains(l))
            .cloned()
            .collect::<Vec<_>>())
    };
    Err(ActionError::new(format!(
        "nothing was changed: the change would no longer be the approved one. Approved only: {}. Now only: {}",
        only(&a, &n),
        only(&n, &a)
    )))
}

fn few(l: &[String]) -> String {
    match l.len() {
        0 => "nothing".into(),
        n if n > 20 => format!("{} and {} more", l[..20].join(", "), n - 20),
        _ => l.join(", "),
    }
}

async fn wait_for_locks(
    sysroot: &Path,
    sink: &OutputSink,
    deadline: Instant,
    lock_wait: Duration,
) -> Result<(), ActionError> {
    let mut told = String::new();
    while let Some(who) = locks::holder(sysroot) {
        if Instant::now() >= deadline {
            return Err(ActionError::new(format!(
                "nothing was changed: {who}, and did not finish within {} seconds",
                lock_wait.as_secs()
            )));
        }
        if who != told {
            sink.send(StreamKind::Stdout, format!("Waiting: {who}\n").into_bytes())
                .await;
            told = who;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Ok(())
}

pub(super) struct End {
    pub(super) code: Option<i32>,
    pub(super) text: String,
}

impl End {
    /// The end of the output. A line that was written over again and again,
    /// as progress is, counts as its last state.
    fn tail(&self) -> String {
        let shown = |l: &str| l.trim_end().rsplit('\r').next().unwrap_or("").to_string();
        let t: Vec<String> = self.text.lines().map(shown).collect();
        let t = t.join("\n");
        let t = t.trim();
        let mut at = t.len().saturating_sub(TAIL);
        while !t.is_char_boundary(at) {
            at += 1;
        }
        t[at..].to_string()
    }

    /// The package manager gave up because of a lock, and for no other
    /// reason: a package script that fails must not be run again.
    pub(super) fn locked(&self, manager: PackageManager, sysroot: &Path) -> bool {
        match manager {
            PackageManager::Apt => self.text.contains("Could not get lock"),
            // 200 is dnf 4's code with `exit_on_lock`. dnf 5 does not say
            // that it was the lock of rpm itself.
            PackageManager::Dnf => {
                self.code == Some(200)
                    || self.text.contains("transaction lock")
                    || (self.text.contains("Rpm transaction failed.")
                        && !self.text.contains("scriptlet")
                        && locks::holder(sysroot).is_some())
            }
        }
    }
}

pub(super) async fn carry_out(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    sink: &OutputSink,
    spec: CommandSpec,
) -> Result<End, ActionError> {
    if !sysroot.join("run/systemd/system").is_dir() {
        // No systemd, so no sandbox and no unit either: a container.
        let out = runner
            .run(spec, sink.clone())
            .await
            .map_err(|e| ActionError::new(format!("start the package manager: {e}")))?;
        return Ok(End {
            code: out.exit_code,
            text: format!("{}\n{}", out.stdout_lossy(), out.stderr_lossy()),
        });
    }
    let log = sysroot.join(LOG.trim_start_matches('/'));
    fresh(&log).map_err(|e| ActionError::new(format!("prepare {LOG}: {e}")))?;
    let mut run = tokio::spawn(runner.run(as_unit(spec), OutputSink::discard()));
    let mut follow = Follow::new(log);
    let deadline = tokio::time::Instant::now() + CHANGE_WAIT;
    let out = loop {
        tokio::select! {
            done = &mut run => break done,
            _ = tokio::time::sleep(Duration::from_millis(200)) => follow.read(sink).await,
        }
        if tokio::time::Instant::now() >= deadline {
            // The task is let go, not stopped.
            return Err(ActionError::new(format!(
                "the change is still running after {} minutes as {UNIT}; its output is in {LOG}",
                CHANGE_WAIT.as_secs() / 60
            )));
        }
    };
    follow.read(sink).await;
    let out = out
        .map_err(|e| ActionError::new(format!("package task: {e}")))?
        .map_err(|e| ActionError::new(format!("start {SYSTEMD_RUN}: {e}")))?;
    let mut text = follow.text();
    if text.trim().is_empty() {
        // systemd refused to start it, and says why itself.
        text = out.stderr_lossy();
    }
    Ok(End {
        code: out.exit_code,
        text,
    })
}

/// A new, empty log that only root reads: package scripts may print secrets.
/// systemd opens it by name, so nobody else may be able to replace it.
fn fresh(log: &Path) -> std::io::Result<()> {
    let dir = log.parent().expect("the log is in a directory");
    if let Some(parent) = dir.parent() {
        std::fs::create_dir_all(parent)?;
    }
    match std::fs::DirBuilder::new().mode(0o700).create(dir) {
        Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return Err(e),
        _ => {}
    }
    // SAFETY: geteuid has no preconditions and cannot fail.
    let me = unsafe { libc::geteuid() };
    for d in [Some(dir), dir.parent()].into_iter().flatten() {
        let md = std::fs::symlink_metadata(d)?;
        if !md.is_dir() || md.uid() != me || md.mode() & 0o022 != 0 {
            return Err(std::io::Error::other(format!(
                "{} can be changed by others",
                d.display()
            )));
        }
    }
    match std::fs::remove_file(log) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(log)
        .map(|_| ())
}

fn as_unit(spec: CommandSpec) -> CommandSpec {
    let mut unit = [
        "--quiet",
        "--wait",
        "--collect",
        "--service-type=exec",
        "--description=HazelminX package change",
    ]
    .iter()
    .fold(CommandSpec::new(SYSTEMD_RUN), |s, a| s.arg(a))
    .arg(format!("--unit={UNIT}"))
    .arg(format!("--property=StandardOutput=append:{LOG}"))
    .arg(format!("--property=StandardError=append:{LOG}"));
    // The unit starts with systemd's environment, not with this one.
    let base = [
        ("PATH", crate::command::BASE_PATH),
        ("LANG", "C.UTF-8"),
        ("LC_ALL", "C.UTF-8"),
    ];
    for (k, v) in base {
        unit = unit.arg(format!("--setenv={k}={v}"));
    }
    for (k, v) in &spec.env {
        unit = unit.arg(format!(
            "--setenv={}={}",
            k.to_string_lossy(),
            v.to_string_lossy()
        ));
    }
    unit = unit.arg("--").arg(&spec.program);
    spec.args.iter().fold(unit, |s, a| s.arg(a))
}

/// Forwards a growing file and keeps its end.
struct Follow {
    path: PathBuf,
    file: Option<tokio::fs::File>,
    end: Vec<u8>,
}

impl Follow {
    const KEEP: usize = 64 * 1024;

    fn new(path: PathBuf) -> Self {
        Follow {
            path,
            file: None,
            end: vec![],
        }
    }

    async fn read(&mut self, sink: &OutputSink) {
        if self.file.is_none() {
            self.file = tokio::fs::File::open(&self.path).await.ok();
        }
        let Some(f) = &mut self.file else { return };
        let mut buf = vec![0u8; 32 * 1024];
        while let Ok(n) = f.read(&mut buf).await {
            if n == 0 {
                break;
            }
            self.end.extend_from_slice(&buf[..n]);
            if self.end.len() > 2 * Self::KEEP {
                self.end.drain(..self.end.len() - Self::KEEP);
            }
            sink.send(StreamKind::Stdout, buf[..n].to_vec()).await;
        }
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.end).into_owned()
    }
}

/// Installed packages with their versions, and those the package manager
/// did not finish setting up.
async fn installed(
    runner: &dyn CommandRunner,
    manager: PackageManager,
) -> Result<(Installed, Vec<String>), ActionError> {
    use crate::ledger::probe::{DPKG_QUERY, RPM, rpm_version};
    let spec = match manager {
        PackageManager::Apt => CommandSpec::new(DPKG_QUERY).arg("-W").arg(
            "-f=${Package}\t${Version}\t${db:Status-Abbrev}\t${Architecture}\t${binary:Package}\n",
        ),
        PackageManager::Dnf => CommandSpec::new(RPM)
            .arg("-qa")
            .arg("--qf")
            .arg("%{NAME}\t%{EPOCH}:%{VERSION}-%{RELEASE}\n"),
    };
    let text = run_ok(runner, spec).await?;
    let rows = text.lines().map(|l| l.split('\t').collect::<Vec<_>>());
    let mut all = Installed::new();
    let mut unfinished = vec![];
    match manager {
        PackageManager::Dnf => {
            for r in rows {
                // Signing keys are listed like packages.
                if let [name, v] = r[..]
                    && name != "gpg-pubkey"
                {
                    all.insert((name.into(), rpm_version(v).trim_start_matches("0:").into()));
                }
            }
        }
        PackageManager::Apt => {
            let native = run_ok(
                runner,
                CommandSpec::new(apt::DPKG).arg("--print-architecture"),
            )
            .await?
            .trim()
            .to_string();
            for r in rows {
                let [name, version, status, arch, _] = r[..] else {
                    continue;
                };
                // apt writes the architecture only when it is a foreign one.
                let name = if arch == native || arch == "all" {
                    name.to_string()
                } else {
                    format!("{name}:{arch}")
                };
                match status.as_bytes().get(1) {
                    Some(b'i') => {
                        all.insert((name, version.to_string()));
                    }
                    // Not installed, or only its settings are left.
                    None | Some(b'n' | b'c') => {}
                    Some(_) => unfinished.push(name),
                }
            }
        }
    }
    Ok((all, unfinished))
}

/// What changed, as steps. A name with one version gone and one new is an
/// update.
fn difference(before: &Installed, after: &Installed) -> PackagePlan {
    let mut gone: Vec<_> = before.difference(after).cloned().collect();
    let (mut install, mut upgrade) = (vec![], vec![]);
    for (name, to) in after.difference(before) {
        match gone.iter().position(|(n, _)| n == name) {
            Some(i) => upgrade.push(step(name, Some(gone.remove(i).1), Some(to.clone()))),
            None => install.push(step(name, None, Some(to.clone()))),
        }
    }
    let remove = gone
        .into_iter()
        .map(|(n, from)| step(&n, Some(from), None))
        .collect();
    PackagePlan::sorted(install, upgrade, remove)
}

/// Settings files below `/etc` the change put next to one the administrator
/// had edited. Found by when they appeared: a package brings its own
/// modification times.
fn settings_since(sysroot: &Path, started: SystemTime) -> Vec<PackageSettings> {
    let since = started
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);
    let etc = sysroot.join("etc");
    let mut dirs = vec![etc];
    let mut found = vec![];
    let mut seen = 0;
    while let Some(dir) = dirs.pop() {
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            seen += 1;
            if seen > MAX_WALK || found.len() >= MAX_LISTED {
                break;
            }
            // Of the entry itself; a link is not followed.
            let Ok(md) = e.metadata() else { continue };
            if md.is_dir() {
                dirs.push(e.path());
                continue;
            }
            let name = e.path().to_string_lossy().into_owned();
            let kept = [".dpkg-dist", ".ucf-dist", ".rpmnew"];
            let edition = if kept.iter().any(|x| name.ends_with(x)) {
                SettingsEdition::New
            } else if [".dpkg-old", ".rpmsave"].iter().any(|x| name.ends_with(x)) {
                SettingsEdition::Previous
            } else {
                continue;
            };
            if md.is_file() && md.ctime() >= since {
                let rel = e.path();
                let rel = rel.strip_prefix(sysroot).unwrap_or(&rel);
                let copy = format!("/{}", rel.display());
                found.push(PackageSettings {
                    file: copy.rsplit_once('.').map_or("", |(f, _)| f).to_string(),
                    copy,
                    edition,
                });
            }
        }
    }
    found.sort_by(|a, b| a.copy.cmp(&b.copy));
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::{RecordingRunner, output};
    use serde_json::{Value, json};

    fn change(v: Value) -> PackageChange {
        serde_json::from_value(v).unwrap()
    }
    fn plan(install: Value, upgrade: Value, remove: Value) -> Value {
        json!({"install": install, "upgrade": upgrade, "remove": remove})
    }
    fn jq() -> PackagePlan {
        serde_json::from_value(plan(
            json!([{"name": "jq", "from": null, "to": "1.7"}]),
            json!([]),
            json!([]),
        ))
        .unwrap()
    }
    fn apt_host() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (p, t) in [
            ("usr/bin/apt-get", ""),
            ("proc/sys/kernel/osrelease", "6.12.2-arm64\n"),
        ] {
            let p = dir.path().join(p);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, t).unwrap();
        }
        dir
    }
    const POLICY: &str = "jq:\n  Installed: (none)\n  Candidate: 1.7\n";
    const SIM: &str = "Inst jq (1.7 Debian:13/stable [arm64])\n";
    const BASE: &str = "bash\t5.2\tii \tarm64\tbash\n";

    /// What a run answers up to and including the change itself.
    fn until_run(sim: &str) -> Vec<CommandOutput> {
        vec![
            output(0, POLICY),
            output(0, sim),
            output(0, ""),
            output(0, BASE),
            output(0, "arm64\n"),
        ]
    }
    async fn install_jq(replies: Vec<CommandOutput>) -> (ActionResult, Arc<RecordingRunner>) {
        let dir = apt_host();
        let runner = Arc::new(RecordingRunner::with_replies(replies));
        let r = apply_within(
            runner.clone(),
            dir.path(),
            OutputSink::discard(),
            change(json!({"op": "install", "names": ["jq"]})),
            jq(),
            Duration::ZERO,
        )
        .await;
        (r, runner)
    }
    fn really_ran(runner: &RecordingRunner) -> bool {
        runner
            .calls()
            .iter()
            .any(|c| c.args.iter().any(|a| a == "-y"))
    }

    #[test]
    fn a_plan_is_read_strictly() {
        let step = |n: &str, f: Value, t: Value| json!([{"name": n, "from": f, "to": t}]);
        let none = || json!([]);
        let ok = |v: Value| serde_json::from_value::<PackagePlan>(v).is_ok();
        assert!(ok(plan(
            step("libc6:i386", json!(null), json!("1:2")),
            none(),
            none()
        )));
        for bad in [
            plan(none(), none(), none()),
            plan(step("jq-", json!(null), json!("1")), none(), none()),
            plan(step("jq:any", json!(null), json!("1")), none(), none()),
            plan(step("jq", json!("1"), json!("2")), none(), none()),
            plan(none(), step("jq", json!(null), json!("2")), none()),
            plan(none(), none(), step("jq", json!("1"), json!("2"))),
            plan(
                step("jq", json!(null), json!("1\n- bash 5")),
                none(),
                none(),
            ),
            plan(step("jq", json!(null), json!("")), none(), none()),
        ] {
            assert!(!ok(bad.clone()), "{bad}");
        }
    }

    #[test]
    fn a_grant_is_bound_to_every_package_and_version() {
        let c = change(json!({"op": "install", "names": ["jq"]}));
        let of = |v: Value| binding(&c, &serde_json::from_value(v).unwrap());
        let a = json!({"name": "a", "from": null, "to": "1"});
        let b = json!({"name": "b", "from": null, "to": "1"});
        let ab = of(plan(json!([a, b]), json!([]), json!([])));
        assert_eq!(ab, of(plan(json!([b, a, a]), json!([]), json!([]))));
        // Core's package plan gives the same value.
        assert_eq!(
            ab,
            "11b88efb7e0e7d8891a84f0fa2969114a7f165e61874afc36db770541b3e1422"
        );
        assert_ne!(ab, of(plan(json!([a]), json!([]), json!([]))));
        assert_ne!(
            of(plan(json!([a]), json!([]), json!([]))),
            of(plan(
                json!([]),
                json!([]),
                json!([{"name": "a", "from": "1", "to": null}])
            ))
        );
        let other = change(json!({"op": "upgrade_all"}));
        assert_ne!(binding(&c, &jq()), binding(&other, &jq()));
    }

    #[tokio::test]
    async fn a_change_as_approved_is_carried_out_and_read_back() {
        let mut r = until_run(SIM);
        r.push(output(0, "Setting up jq\n"));
        r.push(output(0, &format!("{BASE}jq\t1.7\tii \tarm64\tjq\n")));
        r.push(output(0, "arm64\n"));
        let (r, runner) = install_jq(r).await;
        let done: PackagesApplied = serde_json::from_value(r.unwrap()).unwrap();
        assert_eq!(done.install, [step("jq", None, Some("1.7".into()))]);
        assert!(done.upgrade.is_empty() && done.remove.is_empty());
        let run = &runner.calls()[5];
        assert!(run.args.iter().any(|a| a == "--no-remove"));
        assert!(run.args.ends_with(&["install", "--", "jq"].map(Into::into)));
    }

    fn simulated() -> PackageSimulation {
        PackageSimulation {
            manager: PackageManager::Apt,
            install: vec![],
            upgrade: vec![],
            remove: vec![],
            essential: vec![],
            download_bytes: None,
            disk_bytes: None,
            services: None,
            reboot: vec![],
            refusal: None,
        }
    }

    #[test]
    fn what_would_be_refused_is_said_in_the_simulation() {
        let dir = apt_host();
        let mut s = simulated();
        assert_eq!(refusal(dir.path(), &s), None);
        s.remove = vec![step("vim", Some("9".into()), None)];
        assert_eq!(refusal(dir.path(), &s), None);
        s.essential = vec!["bash".into()];
        assert!(refusal(dir.path(), &s).unwrap().contains("bash"));
        s.essential = vec![];
        s.install = (0..=MAX_PLAN)
            .map(|i| step(&format!("p{i}"), None, Some("1".into())))
            .collect();
        assert!(refusal(dir.path(), &s).is_some());
    }

    #[tokio::test]
    async fn the_state_is_that_of_the_packages_asked_for() {
        let dir = apt_host();
        std::fs::create_dir_all(dir.path().join("run/systemd/system")).unwrap();
        let ask = async |active: &str| -> PackageState {
            let runner = Arc::new(RecordingRunner::with_replies([
                output(0, active),
                output(
                    0,
                    "jq\t1.7\tii \tarm64\tjq\nvim\t9\tii \tarm64\tvim\nlibx\t1\tiF \tarm64\tlibx\ncurl\t8\tiU \tarm64\tcurl\n",
                ),
                output(0, "arm64\n"),
            ]));
            let names = serde_json::from_value(json!(["jq", "libx", "gone"])).unwrap();
            serde_json::from_value(state_while(runner, dir.path(), names, false).await.unwrap())
                .unwrap()
        };
        let s = ask("inactive\n").await;
        assert_eq!(
            s.installed,
            [InstalledPackage {
                name: "jq".into(),
                version: "1.7".into()
            }]
        );
        assert_eq!(s.unfinished, ["libx"]);
        assert!(!s.changing);
        for running in ["active\n", "activating\n", "deactivating\n"] {
            assert!(ask(running).await.changing, "{running}");
        }
        assert!(serde_json::from_value::<PlanNames>(json!([])).is_err());
        assert!(serde_json::from_value::<PlanNames>(json!(["jq", "a b"])).is_err());
    }

    #[tokio::test]
    async fn anything_but_the_approved_plan_changes_nothing() {
        for now in [
            "Inst jq (1.8 Debian:13/stable [arm64])\n".to_string(),
            format!("{SIM}Remv vim [9]\n"),
            format!("{SIM}Inst libjq1 (1.7 Debian:13/stable [arm64])\n"),
            String::new(),
        ] {
            let (r, runner) = install_jq(until_run(&now)).await;
            let e = r.unwrap_err().message;
            assert!(e.contains("no longer be the approved one"), "{e}");
            assert!(!really_ran(&runner), "{now}");
        }
    }

    #[tokio::test]
    async fn exit_code_zero_is_not_enough() {
        let mut r = until_run(SIM);
        r.push(output(0, "all fine\n"));
        r.push(output(0, BASE));
        r.push(output(0, "arm64\n"));
        let e = install_jq(r).await.0.unwrap_err().message;
        assert!(
            e.contains("not as approved") && e.contains("nothing was changed"),
            "{e}"
        );
    }

    #[tokio::test]
    async fn a_change_that_broke_halfway_says_what_is_there_now() {
        let mut r = until_run(SIM);
        r.push(output(100, "dpkg: error processing package jq\n"));
        r.push(output(
            0,
            &format!("{BASE}jq\t1.7\tiF \tarm64\tjq\nlibjq1\t1.7\tii \tarm64\tlibjq1\n"),
        ));
        r.push(output(0, "arm64\n"));
        let e = install_jq(r).await.0.unwrap_err().message;
        for part in [
            "exited with 100",
            "+ libjq1 1.7",
            "not fully set up: jq",
            "error processing",
        ] {
            assert!(e.contains(part), "{part}: {e}");
        }
    }

    #[test]
    fn a_log_others_could_replace_is_refused() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("packages");
        let log = dir.join("last.log");
        fresh(&log).unwrap();
        fresh(&log).unwrap();
        assert_eq!(std::fs::metadata(&dir).unwrap().mode() & 0o777, 0o700);
        assert_eq!(std::fs::metadata(&log).unwrap().mode() & 0o777, 0o600);
        for open in [&dir, &root.path().to_path_buf()] {
            let was = std::fs::metadata(open).unwrap().permissions();
            std::fs::set_permissions(open, PermissionsExt::from_mode(0o775)).unwrap();
            assert!(fresh(&log).is_err());
            std::fs::set_permissions(open, was).unwrap();
        }
        std::fs::rename(&dir, root.path().join("real")).unwrap();
        std::os::unix::fs::symlink(root.path().join("real"), &dir).unwrap();
        assert!(fresh(&log).is_err(), "a link in its place");
    }

    #[test]
    fn a_failed_script_is_not_a_lock() {
        let dir = tempfile::tempdir().unwrap();
        let of = |code, text: &str| {
            End {
                code: Some(code),
                text: text.into(),
            }
            .locked(PackageManager::Dnf, dir.path())
        };
        assert!(of(200, ""));
        assert!(of(
            1,
            "RPM: error: can't create transaction lock on /var/lib/rpm/.rpm.lock"
        ));
        assert!(!of(
            1,
            "%pre scriptlet failed\nTransaction failed: Rpm transaction failed."
        ));
        assert!(!of(1, "Transaction failed: Rpm transaction failed."));
        let end = End {
            code: None,
            text: "a\n(Reading 5%\r(Reading 90%\r(Reading done.\nz\n".into(),
        };
        assert_eq!(end.tail(), "a\n(Reading done.\nz");
    }

    #[tokio::test]
    async fn vital_packages_are_never_removed() {
        let dir = apt_host();
        for name in ["hazelminx-agent", "systemd", "linux-image-6.12.2-arm64"] {
            let runner = Arc::new(RecordingRunner::default());
            let p = plan(
                json!([]),
                json!([]),
                json!([{"name": name, "from": "1", "to": null}]),
            );
            let e = apply(
                runner.clone(),
                dir.path(),
                OutputSink::discard(),
                change(json!({"op": "remove", "names": [name]})),
                serde_json::from_value(p).unwrap(),
            )
            .await
            .unwrap_err();
            assert!(e.message.starts_with("refused"), "{name}: {}", e.message);
            // Said before anybody approves it, too.
            let mut s = simulated();
            s.remove = vec![step(name, Some("1".into()), None)];
            assert_eq!(refusal(dir.path(), &s), Some(e.message));
            assert!(runner.calls().is_empty());
        }
        let mut r =
            until_run("WARNING: The following essential packages will be removed.\n  bash\n");
        r.truncate(3);
        let (r, runner) = install_jq(r).await;
        assert!(r.unwrap_err().message.contains("essential"));
        assert!(!really_ran(&runner));
    }

    #[test]
    fn the_running_kernel_is_recognised() {
        let s = |n: &str, v: &str| step(n, Some(v.into()), None);
        let deb = "6.12.2-arm64";
        assert!(is_running_kernel(
            &s("linux-image-6.12.2-arm64", "6.12.2-1"),
            deb
        ));
        assert!(!is_running_kernel(
            &s("linux-image-6.12.1-arm64", "6.12.1-1"),
            deb
        ));
        assert!(!is_running_kernel(&s("linux-libc-dev", "6.12.2-1"), deb));
        let rpm = "6.12.0-55.el10.x86_64";
        assert!(is_running_kernel(&s("kernel-core", "6.12.0-55.el10"), rpm));
        assert!(is_running_kernel(
            &s("kernel-modules", "1:6.12.0-55.el10"),
            rpm
        ));
        assert!(!is_running_kernel(&s("kernel-core", "6.12.0-5"), rpm));
    }

    #[tokio::test]
    async fn under_systemd_it_runs_as_its_own_unit_and_the_log_is_followed() {
        let dir = apt_host();
        std::fs::create_dir_all(dir.path().join("run/systemd/system")).unwrap();
        let runner = Arc::new(RecordingRunner::with_replies([output(4, "")]));
        let spec = apt::doing(&change(json!({"op": "upgrade_all"})), true);
        let (sink, mut rx) = OutputSink::channel();
        let end = carry_out(runner.clone(), dir.path(), &sink, spec)
            .await
            .unwrap();
        assert_eq!(end.code, Some(4));
        let call = &runner.calls()[0];
        assert_eq!(call.program, Path::new(SYSTEMD_RUN));
        let args: Vec<_> = call.args.iter().map(|a| a.to_string_lossy()).collect();
        let cut = args.iter().position(|a| a == "--").unwrap();
        assert_eq!(args[cut + 1], APT_GET);
        assert!(args[..cut].contains(&"--setenv=DEBIAN_FRONTEND=noninteractive".into()));

        let log = dir.path().join("log");
        std::fs::write(&log, "one\n").unwrap();
        let mut f = Follow::new(log.clone());
        f.read(&sink).await;
        std::fs::write(&log, "one\ntwo\n").unwrap();
        f.read(&sink).await;
        assert_eq!(f.text(), "one\ntwo\n");
        assert_eq!(rx.recv().await.unwrap().data, b"one\n");
        assert_eq!(rx.recv().await.unwrap().data, b"two\n");
    }
}
