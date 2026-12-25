//! The host's own accounts (ticket 023.2): `account_list` and
//! `account_inspect` read, `account_apply` ([`apply`]) changes one account.
//!
//! What an account may do with sudo is asked of sudo itself: aliases,
//! negations and groups make the files say something else than they seem to.
//! Password hashes are read to tell set, locked and missing apart and go no
//! further than [`Shadow`].

use crate::command::{CommandOutput, CommandRunner, CommandSpec, OutputSink};
use crate::executor::{ActionError, ActionResult};
use crate::handlers::packages::apply::SYSTEMD_RUN;
use crate::handlers::storage_usage::host_view;
use crate::handlers::{processes, units};
use crate::ledger::entry::UserState;
use crate::ledger::probe::{Accounts, read_accounts, under};
use crate::params::UserName;
use hazelminx_protocol::accounts::{
    Account, AccountProtection, AccountReport, AccountUse, Group, OwnedFiles, PasswordState,
    SudoRule,
};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{Read, Seek, SeekFrom};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use time::OffsetDateTime;

pub mod apply;

const SUDO: &str = "/usr/bin/sudo";
const SSHD: &str = "/usr/sbin/sshd";
const LASTLOG2: &str = "/usr/bin/lastlog2";
/// The kernel's account for ids it cannot map.
const NOBODY: u32 = 65534;
const MAX_ACCOUNTS: usize = 1000;
/// Account names the platform's own programs run as (deploy/sysusers.d).
const PLATFORM_ACCOUNTS: &[&str] = &["hazelminx-core", "hazelminx-agent"];
/// Groups that hand out root on a usual host, with or without a sudo rule.
const ROOT_GROUPS: &[&str] = &[
    "root",
    "sudo",
    "wheel",
    "admin",
    "docker",
    "lxd",
    "incus-admin",
    "libvirt",
    "disk",
    "shadow",
];
/// How long the file systems are searched for an account's files.
const WALK: Duration = Duration::from_secs(10);
const WALK_ROOTS: &[&str] = &["home", "etc", "opt", "srv", "tmp", "usr/local", "var"];
/// Engines keep other systems' files here, with those systems' ids.
const WALK_SKIPS: &[&str] = &["var/lib/docker", "var/lib/containers", "var/lib/containerd"];
const MAX_FILE: u64 = 1024 * 1024;

struct Passwd {
    name: String,
    uid: u32,
    gid: u32,
    full_name: String,
    home: String,
    shell: String,
}

/// What `/etc/shadow` says about one account.
#[derive(Default)]
struct Shadow {
    password: String,
    changed_day: Option<i64>,
    expires_day: Option<i64>,
}

impl Shadow {
    fn state(&self) -> PasswordState {
        let f = &self.password;
        let rest = f.trim_start_matches('!');
        if f.is_empty() {
            PasswordState::Empty
        } else if rest.is_empty() || rest.starts_with('*') {
            PasswordState::None
        } else if rest.len() < f.len() {
            PasswordState::Locked
        } else {
            PasswordState::Set
        }
    }

    fn expired(&self, today: i64) -> bool {
        self.expires_day.is_some_and(|d| d <= today)
    }
}

fn today() -> i64 {
    OffsetDateTime::now_utc()
        .unix_timestamp()
        .div_euclid(86_400)
}

/// The account files of the host, read once.
struct Db {
    users: Vec<Passwd>,
    groups: Accounts,
    shadow: HashMap<String, Shadow>,
    uid_min: u32,
}

fn read_text(sysroot: &Path, rel: &str) -> Result<String, String> {
    let p = sysroot.join(rel);
    std::fs::read(&p)
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .map_err(|e| format!("read {}: {e}", p.display()))
}

fn parse_shadow(text: &str) -> HashMap<String, Shadow> {
    text.lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split(':').collect();
            let day = |i: usize| f.get(i).and_then(|d| d.parse::<i64>().ok());
            Some((
                f.first().filter(|n| !n.is_empty())?.to_string(),
                Shadow {
                    password: f.get(1)?.to_string(),
                    changed_day: day(2),
                    // 0 stands for a password that must be changed elsewhere;
                    // as an expiry date tools disagree about it, and it is
                    // read as the past here.
                    expires_day: day(7).filter(|d| *d >= 0),
                },
            ))
        })
        .collect()
}

fn read_db(sysroot: &Path) -> Result<Db, String> {
    let passwd = read_text(sysroot, "etc/passwd")?;
    let users = passwd
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split(':').collect();
            Some(Passwd {
                name: f.first().filter(|n| !n.is_empty())?.to_string(),
                uid: f.get(2)?.parse().ok()?,
                gid: f.get(3)?.parse().ok()?,
                full_name: f.get(4)?.split(',').next()?.to_string(),
                home: f.get(5)?.to_string(),
                shell: f.get(6)?.to_string(),
            })
        })
        .collect();
    let uid_min = read_text(sysroot, "etc/login.defs")
        .unwrap_or_default()
        .lines()
        .filter_map(|l| l.trim().strip_prefix("UID_MIN")?.trim().parse().ok())
        .next_back()
        .unwrap_or(1000);
    Ok(Db {
        users,
        groups: read_accounts(sysroot)?,
        shadow: parse_shadow(&read_text(sysroot, "etc/shadow")?),
        uid_min,
    })
}

impl Db {
    fn protection(&self, u: &Passwd, agent_uid: Option<u32>) -> Option<AccountProtection> {
        if u.uid == 0 {
            Some(AccountProtection::Root)
        } else if PLATFORM_ACCOUNTS.contains(&u.name.as_str()) || Some(u.uid) == agent_uid {
            Some(AccountProtection::Platform)
        } else if u.uid < self.uid_min || u.uid == NOBODY {
            Some(AccountProtection::System)
        } else {
            None
        }
    }
}

/// What the ledger records about an account before and after.
pub fn user_state(sysroot: &Path, name: &str) -> Result<UserState, String> {
    let mut s = read_accounts(sysroot)?.user(name);
    // The probe also runs where only the two public files can be read.
    if let Some(sh) = read_text(sysroot, "etc/shadow")
        .ok()
        .filter(|_| s.exists)
        .and_then(|t| parse_shadow(&t).remove(name))
    {
        s.expired = Some(sh.expired(today()));
        s.password_locked = Some(sh.password.starts_with('!'));
        s.password_changed_day = sh.changed_day;
    }
    Ok(s)
}

async fn run(
    runner: &Arc<dyn CommandRunner>,
    program: &str,
    args: &[&str],
) -> Result<CommandOutput, ActionError> {
    let mut spec = CommandSpec::new(program).env("TZ", "UTC");
    for a in args {
        spec = spec.arg(a);
    }
    runner
        .run(spec, OutputSink::discard())
        .await
        .map_err(|e| ActionError::new(format!("run {program}: {e}")))
}

/// Runs a tool that works on people's homes. The executor's own unit cannot
/// see them (`ProtectHome`), so systemd runs it as a unit of its own.
async fn run_outside(
    runner: &Arc<dyn CommandRunner>,
    sysroot: &Path,
    program: &str,
    args: &[&str],
) -> Result<CommandOutput, ActionError> {
    if !sysroot.join("run/systemd/system").exists() {
        return run(runner, program, args).await;
    }
    let path = format!("--setenv=PATH={}", crate::command::BASE_PATH);
    let mut all = vec![
        "--quiet",
        "--wait",
        "--pipe",
        "--collect",
        "--service-type=exec",
        "--description=HazelminX account change",
        "--setenv=LC_ALL=C.UTF-8",
        &path,
        "--",
        program,
    ];
    // systemd puts variables into a command line; `$$` is a plain `$`.
    let args: Vec<String> = args.iter().map(|a| a.replace('$', "$$")).collect();
    all.extend(args.iter().map(String::as_str));
    run(runner, SYSTEMD_RUN, &all).await
}

/// What sshd's settings come to.
async fn ssh_policy(
    runner: &Arc<dyn CommandRunner>,
    sysroot: &Path,
) -> Result<SshKeys, ActionError> {
    if !under(sysroot, Path::new(SSHD)).exists() {
        return Ok(SshKeys::default());
    }
    let mut out = run(runner, SSHD, &["-T"]).await?;
    // Where a socket starts it, this directory is made with the first login
    // since the boot, and until then sshd does not even show its settings.
    let missing = "/run/sshd";
    if !out.success() && out.stderr_lossy().contains(missing) {
        let _ = std::fs::DirBuilder::new()
            .mode(0o755)
            .create(under(sysroot, Path::new(missing)));
        out = run(runner, SSHD, &["-T"]).await?;
    }
    Ok(SshKeys::parse(&if out.success() {
        out.stdout_lossy()
    } else {
        String::new()
    }))
}

/// Reads `sudo -ll -U <account>`. `None` when it is not an answer.
fn parse_sudo(text: &str) -> Option<Vec<SudoRule>> {
    if text.contains("is not allowed to run sudo") {
        return Some(Vec::new());
    }
    let start = text.find("may run the following commands")?;
    let mut rules = Vec::new();
    let mut rule: Option<(SudoRule, bool)> = None;
    let mut commands = false;
    let mut done = |r: Option<(SudoRule, bool)>| {
        if let Some((mut r, as_root)) = r {
            r.all &= as_root;
            rules.push(r);
        }
    };
    for line in text[start..].lines().skip(1) {
        let l = line.trim();
        if let Some(file) = l.strip_prefix("Sudoers entry:") {
            let file = Some(file.trim().to_string()).filter(|f| f.starts_with('/'));
            let new = SudoRule {
                file,
                all: false,
                no_password: false,
            };
            // Without a RunAsUsers line it is root.
            done(rule.replace((new, true)));
            commands = false;
        } else if let Some((r, as_root)) = rule.as_mut() {
            if let Some(users) = l.strip_prefix("RunAsUsers:") {
                *as_root = users
                    .split(',')
                    .any(|u| matches!(u.trim(), "ALL" | "root" | "#0"));
            } else if let Some(options) = l.strip_prefix("Options:") {
                r.no_password = options.split(',').any(|o| o.trim() == "!authenticate");
            } else if l == "Commands:" {
                commands = true;
            } else if commands {
                // The last one that matches decides.
                match l {
                    "ALL" => r.all = true,
                    "!ALL" => r.all = false,
                    _ => {}
                }
            }
        }
    }
    done(rule);
    Some(rules)
}

async fn sudo_rules(
    runner: &Arc<dyn CommandRunner>,
    name: &str,
) -> Result<Vec<SudoRule>, ActionError> {
    let out = run(runner, SUDO, &["-n", "-ll", "-U", name]).await?;
    parse_sudo(&out.stdout_lossy())
        .filter(|_| out.success())
        .ok_or_else(|| {
            ActionError::new(format!(
                "sudo did not say what {name} may do (exit {:?}): {}",
                out.exit_code,
                first_line(&out.stderr_lossy())
            ))
        })
}

fn first_line(s: &str) -> String {
    let l = s.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    l.trim().chars().take(200).collect()
}

/// Whom sshd lets in with a key, from `sshd -T`. Where it cannot be told, a
/// key counts for nothing: that errs towards keeping an account.
#[derive(Default)]
struct SshKeys {
    accepted: bool,
    root: bool,
    allow_users: Vec<String>,
    allow_groups: Vec<String>,
    deny_users: Vec<String>,
    deny_groups: Vec<String>,
}

impl SshKeys {
    fn parse(text: &str) -> Self {
        let mut s = SshKeys::default();
        let mut own_file = false;
        for l in text.lines() {
            let mut w = l.split_whitespace();
            let key = w.next().unwrap_or("").to_ascii_lowercase();
            let values: Vec<String> = w.map(str::to_string).collect();
            let first = values.first().map_or("", String::as_str);
            match key.as_str() {
                "pubkeyauthentication" => s.accepted = first == "yes",
                "permitrootlogin" => {
                    s.root = matches!(first, "yes" | "without-password" | "prohibit-password")
                }
                "authorizedkeysfile" => {
                    own_file = values
                        .iter()
                        .any(|v| v.trim_start_matches("%h/") == ".ssh/authorized_keys")
                }
                "allowusers" => s.allow_users.extend(values),
                "allowgroups" => s.allow_groups.extend(values),
                "denyusers" => s.deny_users.extend(values),
                "denygroups" => s.deny_groups.extend(values),
                _ => {}
            }
        }
        s.accepted &= own_file;
        s
    }

    fn lets_in(&self, name: &str, uid: u32, groups: &[String]) -> bool {
        // A pattern that is not a plain name denies and never allows.
        let denied =
            |list: &[String], n: &str| list.iter().any(|p| p == n || p.contains(['*', '?', '@']));
        let allowed =
            |list: &[String], n: &str| list.is_empty() || list.iter().any(|p| p == n || p == "*");
        self.accepted
            && (uid != 0 || self.root)
            && !denied(&self.deny_users, name)
            && !groups.iter().any(|g| denied(&self.deny_groups, g))
            && allowed(&self.allow_users, name)
            && (self.allow_groups.is_empty()
                || groups.iter().any(|g| allowed(&self.allow_groups, g)))
    }
}

/// Reads a file an account's owner controls: never through a link, never a
/// pipe that would not end.
fn read_theirs(full: &Path) -> std::io::Result<Option<Vec<u8>>> {
    let f = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(full);
    let f = match f {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    if !f.metadata()?.is_file() {
        return Err(std::io::Error::other("not a regular file"));
    }
    let mut b = Vec::new();
    f.take(MAX_FILE).read_to_end(&mut b)?;
    Ok(Some(b))
}

fn ssh_keys(homes: &Path, home: &str) -> Option<u32> {
    let file = under(homes, Path::new(home)).join(".ssh/authorized_keys");
    let bytes = match read_theirs(&file) {
        Ok(b) => b.unwrap_or_default(),
        // No home at all, or something else where the directory should be.
        Err(e) if e.kind() == std::io::ErrorKind::NotADirectory => return Some(0),
        Err(_) => return None,
    };
    let n = String::from_utf8_lossy(&bytes)
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .count();
    Some(n as u32)
}

fn is_login_shell(shell: &str) -> bool {
    // An empty field stands for /bin/sh.
    !matches!(
        shell.rsplit('/').next().unwrap_or(""),
        "nologin" | "false" | "true" | "sync" | "shutdown" | "halt" | "git-shell"
    )
}

fn shells(sysroot: &Path) -> Vec<String> {
    let set: BTreeSet<String> = read_text(sysroot, "etc/shells")
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with('/') && is_login_shell(l))
        .map(str::to_string)
        .collect();
    set.into_iter().collect()
}

/// Groups a sudo rule names.
fn sudo_groups(sysroot: &Path) -> BTreeSet<String> {
    let dir = sysroot.join("etc/sudoers.d");
    let files = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .chain([sysroot.join("etc/sudoers")]);
    files
        .filter_map(|p| std::fs::read(p).ok())
        .flat_map(|b| {
            String::from_utf8_lossy(&b)
                .lines()
                .filter_map(|l| l.trim().strip_prefix('%'))
                .filter_map(|l| l.split([' ', '\t', '=', ',']).next())
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .collect()
}

/// When each account last logged in, by whichever record the host keeps.
enum Logins {
    /// `/var/log/lastlog`: one record per uid.
    File(std::fs::File),
    Listed(HashMap<String, OffsetDateTime>),
    Unknown(String),
}

impl Logins {
    async fn read(runner: &Arc<dyn CommandRunner>, sysroot: &Path) -> Self {
        if under(sysroot, Path::new(LASTLOG2)).exists() {
            return match run(runner, LASTLOG2, &[]).await {
                Ok(o) if o.success() => Logins::Listed(parse_lastlog2(&o.stdout_lossy())),
                _ => Logins::Unknown("lastlog2 did not answer".into()),
            };
        }
        match std::fs::File::open(sysroot.join("var/log/lastlog")) {
            Ok(f) => Logins::File(f),
            Err(_) => Logins::Unknown("this host keeps no record of last logins".into()),
        }
    }

    fn of(&mut self, u: &Passwd) -> Option<OffsetDateTime> {
        match self {
            Logins::Listed(m) => m.get(&u.name).copied(),
            Logins::Unknown(_) => None,
            Logins::File(f) => {
                // struct lastlog: the time, 32 bytes of line, 256 of host.
                f.seek(SeekFrom::Start(u64::from(u.uid) * 292)).ok()?;
                let mut t = [0u8; 4];
                f.read_exact(&mut t).ok()?;
                let t = i32::from_ne_bytes(t);
                (t > 0).then(|| OffsetDateTime::from_unix_timestamp(t.into()).ok())?
            }
        }
    }
}

/// `alice pts/0 192.0.2.1 Fri Dec 26 10:00:00 +0000 2026`; the middle columns
/// can be empty.
fn parse_lastlog2(text: &str) -> HashMap<String, OffsetDateTime> {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    text.lines()
        .filter_map(|l| {
            let w: Vec<&str> = l.split_whitespace().collect();
            let [name, .., _, month, day, clock, offset, year] = w[..] else {
                return None;
            };
            let month = MONTHS.iter().position(|m| *m == month)? + 1;
            let (h, m) = offset.split_at_checked(3)?;
            let at = format!("{year}-{month:02}-{day:0>2}T{clock}{h}:{m}");
            let at =
                OffsetDateTime::parse(&at, &time::format_description::well_known::Rfc3339).ok()?;
            Some((name.to_string(), at))
        })
        .collect()
}

/// Reads every account. `agent_uid` is who HazelminX's agent runs as.
async fn collect(
    runner: &Arc<dyn CommandRunner>,
    sysroot: &Path,
    agent_uid: Option<u32>,
) -> Result<AccountReport, ActionError> {
    let db = read_db(sysroot).map_err(ActionError::new)?;
    if db.users.len() > MAX_ACCOUNTS {
        return Err(ActionError::new(format!(
            "this host has {} accounts, more than the {MAX_ACCOUNTS} that can be read",
            db.users.len()
        )));
    }
    let keys = ssh_policy(runner, sysroot).await?;
    let (homes, _) = host_view(sysroot);
    let mut logins = Logins::read(runner, sysroot).await;
    let mut sudo_unavailable = (!under(sysroot, Path::new(SUDO)).exists())
        .then(|| "sudo is not installed on this host".to_string());
    let now = today();
    let mut accounts = Vec::new();
    for u in &db.users {
        let none = Shadow {
            password: "!".into(),
            ..Shadow::default()
        };
        let shadow = db.shadow.get(&u.name).unwrap_or(&none);
        let groups = db.groups.user(&u.name).groups;
        let sudo = match (&sudo_unavailable, UserName::try_from(u.name.clone())) {
            (None, Ok(n)) => match sudo_rules(runner, n.as_str()).await {
                Ok(r) => Some(r),
                // Broken for one is broken for all: its settings do not load.
                Err(e) => {
                    sudo_unavailable = Some(e.to_string());
                    None
                }
            },
            _ => None,
        };
        let password = shadow.state();
        let expired = shadow.expired(now);
        let ssh_keys = ssh_keys(&homes, &u.home);
        let login_shell = is_login_shell(&u.shell);
        let types_password = matches!(password, PasswordState::Set | PasswordState::Empty);
        let logs_in = login_shell
            && !expired
            && (types_password
                || (ssh_keys.is_some_and(|n| n > 0) && keys.lets_in(&u.name, u.uid, &groups)));
        let becomes_root = u.uid == 0
            || sudo
                .iter()
                .flatten()
                .any(|r| r.all && (r.no_password || types_password));
        accounts.push(Account {
            protection: db.protection(u, agent_uid),
            last_login: logins.of(u),
            name: u.name.clone(),
            uid: u.uid,
            gid: u.gid,
            full_name: u.full_name.clone(),
            groups,
            home: u.home.clone(),
            shell: u.shell.clone(),
            login_shell,
            password,
            expired,
            ssh_keys,
            sudo,
            reaches_root: logs_in && becomes_root,
        });
    }
    let named = sudo_groups(sysroot);
    let mut groups: Vec<Group> = db
        .groups
        .groups
        .iter()
        .map(|(name, gid, members)| Group {
            gives_root: ROOT_GROUPS.contains(&name.as_str()) || named.contains(name),
            name: name.clone(),
            gid: *gid,
            members: members.iter().filter(|m| !m.is_empty()).cloned().collect(),
        })
        .collect();
    groups.sort_by(|a, b| a.name.cmp(&b.name));
    accounts.sort_by_key(|a| (a.uid, a.name.clone()));
    Ok(AccountReport {
        collected_at: OffsetDateTime::now_utc(),
        accounts,
        groups,
        shells: shells(sysroot),
        sudo_unavailable,
        last_login_unavailable: match logins {
            Logins::Unknown(why) => Some(why),
            _ => None,
        },
    })
}

pub async fn list(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    agent_uid: Option<u32>,
) -> ActionResult {
    let r = collect(&runner, sysroot, agent_uid).await?;
    Ok(serde_json::to_value(r).expect("AccountReport serializes"))
}

/// systemd services whose settings name the account.
async fn services_of(
    runner: &Arc<dyn CommandRunner>,
    sysroot: &Path,
    a: &Account,
) -> Result<Vec<String>, ActionError> {
    if !sysroot.join("run/systemd/system").exists() {
        return Ok(Vec::new());
    }
    let uid = a.uid.to_string();
    // systemd's own for whoever is logged in; it ends with the session, and
    // what runs in it is among the processes.
    let session = format!("user@{uid}.service");
    let found = units::services_with(runner, "User").await?;
    Ok(found
        .into_iter()
        .filter(|(unit, user)| (*user == a.name || *user == uid) && *unit != session)
        .map(|(unit, _)| unit)
        .collect())
}

/// Lines of a system crontab name whom they run as.
fn runs_as(crontab: &str, name: &str) -> bool {
    crontab.lines().any(|l| {
        let w: Vec<&str> = l.split_whitespace().collect();
        match w.first() {
            Some(f) if f.starts_with('@') => w.get(1) == Some(&name),
            Some(f) if f.starts_with(|c: char| c == '*' || c.is_ascii_digit()) => {
                w.get(5) == Some(&name)
            }
            _ => false,
        }
    })
}

fn schedules_of(sysroot: &Path, a: &Account) -> Vec<String> {
    let mut out = BTreeSet::new();
    for dir in ["/var/spool/cron/crontabs", "/var/spool/cron"] {
        let p = format!("{dir}/{}", a.name);
        if std::fs::symlink_metadata(under(sysroot, Path::new(&p))).is_ok_and(|m| m.is_file()) {
            out.insert(p);
        }
    }
    let entries = |dir: &str| {
        std::fs::read_dir(under(sysroot, Path::new(dir)))
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| Some(format!("{dir}/{}", e.file_name().to_str()?)))
            .collect::<Vec<_>>()
    };
    for p in entries("/etc/cron.d")
        .into_iter()
        .chain(["/etc/crontab".to_string()])
    {
        if let Ok(Some(b)) = read_theirs(&under(sysroot, Path::new(&p)))
            && runs_as(&String::from_utf8_lossy(&b), &a.name)
        {
            out.insert(p);
        }
    }
    for p in ["/var/spool/cron/atjobs", "/var/spool/at"]
        .map(entries)
        .concat()
    {
        if std::fs::symlink_metadata(under(sysroot, Path::new(&p)))
            .is_ok_and(|m| m.is_file() && m.uid() == a.uid)
        {
            out.insert(p);
        }
    }
    out.into_iter().collect()
}

/// Counts the account's files, its home as one place and the others by their
/// second directory level.
fn files_of(sysroot: &Path, uid: u32, home: &str, limit: Duration) -> (Vec<OwnedFiles>, bool) {
    let until = Instant::now() + limit;
    let home = under(sysroot, Path::new(home));
    let mut counts: BTreeMap<PathBuf, u64> = BTreeMap::new();
    let mut complete = true;
    // Its home first, so that it is counted even when time runs out.
    let mut todo: Vec<PathBuf> = WALK_ROOTS.iter().rev().map(|r| sysroot.join(r)).collect();
    if home != sysroot {
        todo.push(home.clone());
    }
    let mut seen_home = false;
    let skips: Vec<PathBuf> = WALK_SKIPS.iter().map(|s| sysroot.join(s)).collect();
    while let Some(dir) = todo.pop() {
        if dir == home && std::mem::replace(&mut seen_home, true) {
            continue;
        }
        if Instant::now() > until {
            complete = false;
            break;
        }
        for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = e.path();
            // Not followed: a link counts as itself.
            let Ok(md) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            if md.uid() == uid {
                let place = if path.starts_with(&home) && home != sysroot {
                    home.clone()
                } else {
                    let rel = path.strip_prefix(sysroot).unwrap_or(&path);
                    let depth = rel.components().count().saturating_sub(1).clamp(1, 2);
                    sysroot.join(rel.components().take(depth).collect::<PathBuf>())
                };
                *counts.entry(place).or_default() += 1;
            }
            if md.is_dir() && !skips.contains(&path) {
                todo.push(path);
            }
        }
    }
    let files = counts
        .into_iter()
        .map(|(p, files)| OwnedFiles {
            directory: format!("/{}", p.strip_prefix(sysroot).unwrap_or(&p).display()),
            files,
        })
        .collect();
    (files, complete)
}

/// Accounts whose home is `a`'s or inside it.
fn shares_home(accounts: &[Account], a: &Account) -> Vec<String> {
    let home = Path::new(&a.home);
    accounts
        .iter()
        .filter(|o| o.name != a.name && Path::new(&o.home).starts_with(home))
        .map(|o| o.name.clone())
        .collect()
}

fn others_reach_root(accounts: &[Account], name: &str) -> bool {
    accounts.iter().any(|a| a.name != name && a.reaches_root)
}

pub async fn inspect(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    agent_uid: Option<u32>,
    name: UserName,
) -> ActionResult {
    let report = collect(&runner, sysroot, agent_uid).await?;
    let a = report
        .accounts
        .iter()
        .find(|a| a.name == name.as_str())
        .ok_or_else(|| {
            ActionError::new(format!(
                "this host has no account {} of its own",
                name.as_str()
            ))
        })?
        .clone();
    let services = services_of(&runner, sysroot, &a).await?;
    let (root, uid, home) = (sysroot.to_path_buf(), a.uid, a.home.clone());
    let ((processes, skipped_processes), (files, files_complete)) =
        tokio::task::spawn_blocking(move || {
            Ok::<_, ActionError>((
                processes::of_uid(&root, uid)?,
                files_of(&host_view(&root).0, uid, &home, WALK),
            ))
        })
        .await
        .map_err(|e| ActionError::new(format!("account task: {e}")))??;
    let r = AccountUse {
        collected_at: OffsetDateTime::now_utc(),
        schedules: schedules_of(sysroot, &a),
        shares_home_with: shares_home(&report.accounts, &a),
        others_reach_root: others_reach_root(&report.accounts, &a.name),
        account: a,
        processes,
        skipped_processes,
        services,
        files,
        files_complete,
    };
    Ok(serde_json::to_value(r).expect("AccountUse serializes"))
}

#[cfg(test)]
mod tests;
