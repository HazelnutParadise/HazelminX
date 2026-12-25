//! SSH on the host (ticket 026.1): `ssh_read` tells how sshd is set, its
//! host keys and the public keys that open each account; `ssh_key_apply`
//! changes one key in one file.
//!
//! sshd itself is asked where it looks for keys, for each account on its own:
//! `sshd -T` without a name leaves out what `Match` blocks change.

use crate::command::{CommandRunner, CommandSpec, OutputSink};
use crate::compose_manifest::Sha256Hex;
use crate::executor::{ActionError, ActionResult};
use crate::handlers::accounts::apply::ONE_AT_A_TIME;
use crate::handlers::accounts::{
    Passwd, collect, first_line, is_login_shell, may_reach_root, others_reach_root, read_db,
    run_outside,
};
use crate::handlers::storage_usage::host_view;
use crate::ledger::probe::under;
use crate::ledger::store::sha256_hex;
use crate::params::{HostPath, UserName};
use hazelminx_protocol::accounts::{Account, AccountProtection};
use hazelminx_protocol::ssh::{
    AccountKeys, HostKey, KeyFile, SshKeysChanged, SshReport, SshdSettings,
};
use place::{Found, Owner};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use time::OffsetDateTime;

mod keys;
mod place;

pub use keys::{Fingerprint, KeyAct, KeyLabel, PublicKey};

const SSHD: &str = "/usr/sbin/sshd";
const SYSTEMCTL: &str = "/usr/bin/systemctl";
const RESTORECON: &str = "/usr/sbin/restorecon";
/// Where OpenSSH looks when nothing says otherwise.
const USUAL_FILE: &str = ".ssh/authorized_keys";

/// What sshd's settings mean for one account, from `sshd -T`. What cannot be
/// told lets nobody in: that errs towards keeping the other accounts.
#[derive(Default, Clone)]
pub struct SshKeys {
    known: bool,
    accepted: bool,
    root: String,
    password: bool,
    files: Vec<String>,
    allow_users: Vec<String>,
    allow_groups: Vec<String>,
    deny_users: Vec<String>,
    deny_groups: Vec<String>,
}

impl SshKeys {
    pub fn parse(text: &str) -> Self {
        let mut s = SshKeys {
            known: !text.is_empty(),
            ..SshKeys::default()
        };
        let (mut typed, mut asked, mut pam, mut alone) = (false, false, false, true);
        for l in text.lines() {
            let mut w = l.split_whitespace();
            let key = w.next().unwrap_or("").to_ascii_lowercase();
            let values: Vec<String> = w.map(str::to_string).collect();
            let first = values.first().map_or("", String::as_str);
            match key.as_str() {
                "pubkeyauthentication" => s.accepted = first == "yes",
                "passwordauthentication" => typed = first == "yes",
                "kbdinteractiveauthentication" => asked = first == "yes",
                "usepam" => pam = first == "yes",
                // More than the key can be asked for.
                "authenticationmethods" => {
                    alone = values.iter().any(|v| v == "any" || v == "publickey")
                }
                "permitrootlogin" => {
                    s.root = match first {
                        "without-password" => "prohibit-password".into(),
                        other => other.to_string(),
                    }
                }
                "authorizedkeysfile" => {
                    s.files = values.into_iter().filter(|v| v != "none").collect()
                }
                "allowusers" => s.allow_users.extend(values),
                "allowgroups" => s.allow_groups.extend(values),
                "denyusers" => s.deny_users.extend(values),
                "denygroups" => s.deny_groups.extend(values),
                _ => {}
            }
        }
        s.accepted &= alone;
        s.password = typed || (asked && pam);
        s
    }

    fn admits(&self, name: &str, groups: &[String]) -> bool {
        // A pattern that is not a plain name denies and never allows.
        let denied =
            |list: &[String], n: &str| list.iter().any(|p| p == n || p.contains(['*', '?', '@']));
        let allowed =
            |list: &[String], n: &str| list.is_empty() || list.iter().any(|p| p == n || p == "*");
        !denied(&self.deny_users, name)
            && !groups.iter().any(|g| denied(&self.deny_groups, g))
            && allowed(&self.allow_users, name)
            && (self.allow_groups.is_empty()
                || groups.iter().any(|g| allowed(&self.allow_groups, g)))
    }

    /// With a key and nothing else.
    pub fn lets_in(&self, name: &str, uid: u32, groups: &[String]) -> bool {
        self.accepted
            && !self.files.is_empty()
            && (uid != 0 || matches!(self.root.as_str(), "yes" | "prohibit-password"))
            && self.admits(name, groups)
    }

    fn takes_password(&self, name: &str, uid: u32, groups: &[String]) -> bool {
        self.password && (uid != 0 || self.root == "yes") && self.admits(name, groups)
    }

    /// The files sshd looks in for this account.
    fn files_of(&self, u: &Passwd) -> Vec<PathBuf> {
        let usual = [USUAL_FILE.to_string()];
        let patterns = if self.known { &self.files[..] } else { &usual };
        patterns
            .iter()
            .filter_map(|p| expand(p, u))
            .map(|p| Path::new(&u.home).join(p))
            .filter(|p| p.is_absolute())
            .collect()
    }
}

fn expand(pattern: &str, u: &Passwd) -> Option<String> {
    let mut out = String::new();
    let mut chars = pattern.chars();
    while let Some(c) = chars.next() {
        if c != '%' {
            out.push(c);
            continue;
        }
        match chars.next()? {
            '%' => out.push('%'),
            'h' => out.push_str(&u.home),
            'u' => out.push_str(&u.name),
            'U' => out.push_str(&u.uid.to_string()),
            _ => return None,
        }
    }
    Some(out)
}

/// sshd as it is on the host.
pub struct Sshd {
    installed: bool,
    /// `sshd -T`, or what sshd has against its settings.
    text: Result<String, String>,
}

impl Sshd {
    pub async fn ask(runner: &Arc<dyn CommandRunner>, sysroot: &Path) -> Result<Self, ActionError> {
        if !under(sysroot, Path::new(SSHD)).exists() {
            return Ok(Sshd {
                installed: false,
                text: Err("sshd is not installed on this host".into()),
            });
        }
        let mut text = settings(runner, None).await?;
        // Where a socket starts it, this directory is made with the first
        // login since the boot, and until then sshd does not even show its
        // settings.
        let missing = "/run/sshd";
        if text.as_ref().is_err_and(|e| e.contains(missing)) {
            let _ = std::fs::DirBuilder::new()
                .mode(0o755)
                .create(under(sysroot, Path::new(missing)));
            text = settings(runner, None).await?;
        }
        Ok(Sshd {
            installed: true,
            text,
        })
    }

    /// The settings for one account; the general ones for those nobody logs
    /// in with.
    pub async fn about(
        &self,
        runner: &Arc<dyn CommandRunner>,
        name: &str,
        logs_in: bool,
    ) -> Result<SshKeys, ActionError> {
        let Ok(general) = &self.text else {
            return Ok(SshKeys::default());
        };
        if !logs_in || UserName::try_from(name.to_string()).is_err() {
            return Ok(SshKeys::parse(general));
        }
        Ok(SshKeys::parse(
            &settings(runner, Some(name)).await?.unwrap_or_default(),
        ))
    }
}

async fn settings(
    runner: &Arc<dyn CommandRunner>,
    name: Option<&str>,
) -> Result<Result<String, String>, ActionError> {
    let mut spec = CommandSpec::new(SSHD).env("TZ", "UTC").arg("-T");
    if let Some(n) = name {
        // Addresses that stand for nobody, so that an exception for one place
        // is not taken for the rule.
        spec = spec.arg("-C").arg(format!(
            "user={n},host=login.invalid,addr=192.0.2.1,laddr=192.0.2.2,lport=22"
        ));
    }
    let out = runner
        .run(spec, OutputSink::discard())
        .await
        .map_err(|e| ActionError::new(format!("run {SSHD}: {e}")))?;
    Ok(if out.success() {
        Ok(out.stdout_lossy())
    } else {
        Err(first_line(&out.stderr_lossy()))
    })
}

fn owner(u: &Passwd) -> Owner {
    Owner {
        uid: u.uid,
        gid: u.gid,
        home: PathBuf::from(&u.home),
    }
}

fn key_file(path: &Path, found: &Found) -> KeyFile {
    let (keys, unknown_lines) = keys::read(found.bytes.as_deref().unwrap_or_default());
    KeyFile {
        path: path.display().to_string(),
        sha256: found.sha256(),
        keys,
        unknown_lines,
        problem: found.problem.clone(),
    }
}

/// How many keys an account has.
pub(super) struct Count {
    /// `None` when a file could not be read.
    pub all: Option<u32>,
    /// Those that certainly lead to a shell.
    pub opening: u32,
}

pub(super) fn count(homes: &Path, policy: &SshKeys, u: &Passwd) -> Count {
    let mut n = Count {
        all: Some(0),
        opening: 0,
    };
    for p in policy.files_of(u) {
        let found = Found::look(homes, &p, &owner(u), false);
        if found.unread {
            n.all = None;
            continue;
        }
        let f = key_file(&p, &found);
        let on = f.keys.iter().filter(|k| !k.disabled).count() as u32;
        n.all = n.all.map(|a| a + on);
        if f.problem.is_none() {
            n.opening += f.keys.iter().filter(|k| keys::opens_a_shell(k)).count() as u32;
        }
    }
    n
}

fn host_key(sysroot: &Path, private: &str) -> HostKey {
    let path = format!("{private}.pub");
    let read = crate::handlers::unit_config::read_own(&under(sysroot, Path::new(&path)));
    let (key, problem) = match read {
        Ok(Some(text)) => match keys::public_half(&text) {
            Some(k) => (Some(k), None),
            None => (None, Some(format!("{path} holds no public key"))),
        },
        Ok(None) => (None, Some(format!("{path} is not there"))),
        Err(e) => (None, Some(e.to_string())),
    };
    let (kind, fingerprint) = key.unzip();
    HostKey {
        path,
        kind,
        fingerprint,
        problem,
    }
}

/// Addresses systemd listens on for sshd.
async fn sockets(
    runner: &Arc<dyn CommandRunner>,
    sysroot: &Path,
) -> Result<Vec<String>, ActionError> {
    if !sysroot.join("run/systemd/system").exists() {
        return Ok(Vec::new());
    }
    let mut all = Vec::new();
    for unit in ["ssh.socket", "sshd.socket"] {
        let spec = CommandSpec::new(SYSTEMCTL)
            .arg("show")
            .arg("--property=ActiveState,Listen")
            .arg("--")
            .arg(unit);
        let out = runner
            .run(spec, OutputSink::discard())
            .await
            .map_err(|e| ActionError::new(format!("run {SYSTEMCTL}: {e}")))?;
        all.extend(parse_listen(&out.stdout_lossy()));
    }
    // One can be an alias of the other.
    all.sort();
    all.dedup();
    Ok(all)
}

fn parse_listen(text: &str) -> Vec<String> {
    if !text.lines().any(|l| l == "ActiveState=active") {
        return Vec::new();
    }
    text.lines()
        .filter_map(|l| l.strip_prefix("Listen="))
        .filter_map(|l| l.strip_suffix(" (Stream)"))
        .map(str::to_string)
        .collect()
}

fn general(sysroot: &Path, text: &str, socket_listen: Vec<String>) -> SshdSettings {
    let of = |key: &str| {
        text.lines()
            .filter_map(|l| l.split_once(' '))
            .filter(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.trim().to_string())
            .collect::<Vec<_>>()
    };
    let policy = SshKeys::parse(text);
    SshdSettings {
        ports: of("port").iter().filter_map(|p| p.parse().ok()).collect(),
        listen: of("listenaddress"),
        socket_listen,
        password_login: policy.password,
        key_login: policy.accepted,
        root_login: policy.root,
        keys_command: of("authorizedkeyscommand").iter().any(|v| v != "none"),
        host_keys: of("hostkey").iter().map(|k| host_key(sysroot, k)).collect(),
    }
}

pub async fn read(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    agent_uid: Option<u32>,
    name: Option<UserName>,
) -> ActionResult {
    let db = read_db(sysroot).map_err(ActionError::new)?;
    if let Some(n) = &name
        && !db.users.iter().any(|u| u.name == n.as_str())
    {
        return Err(ActionError::new(format!(
            "this host has no account {} of its own",
            n.as_str()
        )));
    }
    let sshd = Sshd::ask(&runner, sysroot).await?;
    let (homes, _) = host_view(sysroot);
    let mut accounts = Vec::new();
    for u in &db.users {
        if name.as_ref().is_some_and(|n| n.as_str() != u.name) {
            continue;
        }
        let logs_in = is_login_shell(&u.shell);
        let policy = sshd.about(&runner, &u.name, logs_in).await?;
        let files: Vec<KeyFile> = policy
            .files_of(u)
            .iter()
            .map(|p| key_file(p, &Found::look(&homes, p, &owner(u), false)))
            .collect();
        let protection = db.protection(u, agent_uid);
        let person = logs_in && matches!(protection, None | Some(AccountProtection::Root));
        // A service's account is worth a line only when a key opens it.
        if name.is_none() && !person && files.iter().all(|f| f.keys.is_empty()) {
            continue;
        }
        let groups = db.groups.user(&u.name).groups;
        accounts.push(AccountKeys {
            name: u.name.clone(),
            uid: u.uid,
            protection,
            key_login: policy
                .known
                .then(|| logs_in && policy.lets_in(&u.name, u.uid, &groups)),
            password_login: policy
                .known
                .then(|| logs_in && policy.takes_password(&u.name, u.uid, &groups)),
            files,
        });
    }
    let settings = match &sshd.text {
        Ok(text) => Some(general(sysroot, text, sockets(&runner, sysroot).await?)),
        Err(_) => None,
    };
    let r = SshReport {
        collected_at: OffsetDateTime::now_utc(),
        installed: sshd.installed,
        settings,
        problem: sshd.text.err(),
        accounts,
    };
    Ok(serde_json::to_value(r).expect("SshReport serializes"))
}

/// The digest a grant for this change is bound to.
pub fn binding(
    name: &UserName,
    uid: u32,
    file: &HostPath,
    expected: Option<&Sha256Hex>,
    act: &KeyAct,
) -> String {
    let text = format!(
        "ssh_key_apply:{}:{uid}:{}:{}:{}",
        name.as_str(),
        expected.map_or("none", |s| s.as_str()),
        file.as_path().display(),
        act.binding()
    );
    sha256_hex(text.as_bytes())
}

fn refuse<T>(why: impl std::fmt::Display) -> Result<T, ActionError> {
    Err(ActionError::new(format!("{why}; nothing was changed")))
}

/// Refuses a change that could leave nobody who can log in and become root.
fn keeps_a_way_in(
    all: &[Account],
    a: &Account,
    left: u32,
    key_login: bool,
) -> Result<(), ActionError> {
    let password = a.reaches_root
        && matches!(
            a.password,
            hazelminx_protocol::accounts::PasswordState::Set
                | hazelminx_protocol::accounts::PasswordState::Empty
        );
    if may_reach_root(a)
        && !password
        && !(a.reaches_root && key_login && left > 0)
        && !others_reach_root(all, &a.name)
    {
        return refuse(format!(
            "{} is the only account that can log in and become root, and only with this key; without it everybody would be locked out",
            a.name
        ));
    }
    Ok(())
}

pub async fn apply(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    agent_uid: Option<u32>,
    (name, uid): (UserName, u32),
    file: HostPath,
    expected: Option<Sha256Hex>,
    act: KeyAct,
) -> ActionResult {
    // Shared with the account changes: both decide who is still let in.
    let _one = ONE_AT_A_TIME.lock().await;
    let n = name.as_str();
    let db = read_db(sysroot).map_err(ActionError::new)?;
    let Some(u) = db.users.iter().find(|u| u.name == n) else {
        return refuse(format!("this host has no account {n} of its own"));
    };
    if u.uid != uid {
        return refuse(format!(
            "{n} is another account now, with the uid {}",
            u.uid
        ));
    }
    match db.protection(u, agent_uid) {
        Some(AccountProtection::System) => return refuse(format!("{n} belongs to the system")),
        Some(AccountProtection::Platform) => return refuse(format!("HazelminX runs as {n}")),
        Some(AccountProtection::Root) | None => {}
    }
    let path = file.as_path();
    let sshd = Sshd::ask(&runner, sysroot).await?;
    if let Err(why) = &sshd.text {
        return refuse(format!("it is not known where sshd looks for keys: {why}"));
    }
    let policy = sshd.about(&runner, n, is_login_shell(&u.shell)).await?;
    let files = policy.files_of(u);
    if !files.iter().any(|f| f == path) {
        return refuse(format!(
            "sshd does not look for the keys of {n} in {}",
            path.display()
        ));
    }
    for o in db.users.iter().filter(|o| o.name != n) {
        let logs_in = is_login_shell(&o.shell);
        if logs_in
            && sshd
                .about(&runner, &o.name, true)
                .await?
                .files_of(o)
                .iter()
                .any(|f| f == path)
        {
            return refuse(format!("{} opens {} as well", path.display(), o.name));
        }
    }
    let (homes, _) = host_view(sysroot);
    let who = owner(u);
    let as_expected = |found: &Found| {
        if let Some(why) = &found.problem {
            return refuse(why);
        }
        if found.sha256().as_deref() != expected.as_ref().map(|e| e.as_str()) {
            return refuse(format!(
                "{} is not what it was when the change was planned",
                path.display()
            ));
        }
        Ok(())
    };
    let mut found = Found::look(&homes, path, &who, false);
    as_expected(&found)?;
    let old = found.bytes.clone().unwrap_or_default();
    let new = match keys::edit(&old, &act) {
        Ok(new) => new,
        Err(why) => return refuse(why),
    };
    if new.len() as u64 > place::MAX_FILE {
        return refuse(format!("{} would become too large", path.display()));
    }
    let opening = |text: &[u8]| {
        let (keys, _) = keys::read(text);
        keys.iter().filter(|k| keys::opens_a_shell(k)).count() as u32
    };
    match &act {
        KeyAct::Add { .. } => {
            let f = act.fingerprint().as_str();
            for other in files.iter().filter(|o| *o != path) {
                let there = key_file(other, &Found::look(&homes, other, &who, false));
                if there.keys.iter().any(|k| k.fingerprint == f) {
                    return refuse(format!("the key {f} is in {} already", other.display()));
                }
            }
        }
        KeyAct::Disable { .. } | KeyAct::Remove { .. } => {
            let report = collect(&runner, sysroot, agent_uid).await?;
            if let Some(a) = report.accounts.iter().find(|a| a.name == n) {
                let left = (count(&homes, &policy, u).opening + opening(&new))
                    .saturating_sub(opening(&old));
                let key_login = policy.lets_in(n, uid, &a.groups);
                keeps_a_way_in(&report.accounts, a, left, key_login)?;
            }
        }
        KeyAct::Label { .. } | KeyAct::Enable { .. } => {}
    }
    let in_home = path.starts_with(&u.home);
    let starts_new = found.bytes.is_none();
    if starts_new && in_home {
        found = Found::look(&homes, path, &who, true);
        as_expected(&found)?;
    }
    // Outside the home only root writes, and sshd reads it as the account.
    let fresh = if in_home {
        (u.uid, u.gid, 0o600)
    } else {
        (0, 0, 0o644)
    };
    if let Err(why) = found.replace(&new, fresh) {
        return refuse(why);
    }
    if starts_new
        && in_home
        && sysroot.join("sys/fs/selinux/enforce").exists()
        && let Some(dir) = path.parent().map(|d| d.display().to_string())
    {
        // A new directory gets the label of the home, which sshd may not read.
        run_outside(&runner, sysroot, RESTORECON, &["-R", "--", &dir]).await?;
    }
    let now = Found::look(&homes, path, &who, false);
    if now.bytes.as_deref() != Some(&new[..]) {
        return Err(ActionError::new(format!(
            "{} was written, but somebody else changed it right after",
            path.display()
        )));
    }
    let r = SshKeysChanged {
        file: key_file(path, &now),
    };
    Ok(serde_json::to_value(r).expect("SshKeysChanged serializes"))
}

#[cfg(test)]
mod tests;
