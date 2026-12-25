//! `account_apply`: one change to one account, with the host's own tools.
//!
//! An account is named by its name and uid, so a change planned for one is
//! not carried out on another that got its name since. Every change reads the
//! host again and says what is there now, not what was asked for.

use super::{
    collect, first_line, may_reach_root, others_reach_root, read_db, run, run_outside, shares_home,
    shells, sudo_rules,
};
use crate::command::{CommandOutput, CommandRunner, CommandSpec, OutputSink, Secret};
use crate::executor::{ActionError, ActionResult};
use crate::handlers::processes;
use crate::handlers::storage_usage::host_view;
use crate::handlers::unit_config::{create_with, read_own};
use crate::ledger::entry::{ChangeKind, Target};
use crate::ledger::probe::under;
use crate::ledger::recorder::Declared;
use crate::ledger::store::{random_id, sha256_hex, sync_dir};
use crate::params::{HostPath, Password, UserName};
use hazelminx_protocol::accounts::{
    Account, AccountChanged, AccountProtection, AccountReport, PasswordState,
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Arc;

const USERADD: &str = "/usr/sbin/useradd";
const USERMOD: &str = "/usr/sbin/usermod";
const USERDEL: &str = "/usr/sbin/userdel";
const GPASSWD: &str = "/usr/bin/gpasswd";
const CHPASSWD: &str = "/usr/sbin/chpasswd";
const VISUDO: &str = "/usr/sbin/visudo";
const SUDOERS_DIR: &str = "/etc/sudoers.d";
/// `userdel -r` could not remove the home; the account is gone.
const HOME_NOT_REMOVED: i32 = 12;
const MAX_GROUPS: usize = 32;

/// One change at a time: each decides from what it read a moment before.
pub(in crate::handlers) static ONE_AT_A_TIME: tokio::sync::Mutex<()> =
    tokio::sync::Mutex::const_new(());

/// A person's name for a new account; `/etc/passwd` keeps it.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct FullName(String);

impl TryFrom<String> for FullName {
    type Error = String;
    fn try_from(s: String) -> Result<Self, String> {
        if s.chars().count() > 100 {
            return Err("full name is longer than 100 characters".into());
        }
        // A colon ends the field and a comma starts the next part of it.
        if s.chars().any(|c| c.is_control() || matches!(c, ':' | ',')) {
            return Err("full name contains a character /etc/passwd cannot hold".into());
        }
        Ok(FullName(s))
    }
}

impl From<FullName> for String {
    fn from(v: FullName) -> String {
        v.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<UserName>", into = "Vec<UserName>")]
pub struct GroupNames(Vec<UserName>);

impl TryFrom<Vec<UserName>> for GroupNames {
    type Error = String;
    fn try_from(mut v: Vec<UserName>) -> Result<Self, String> {
        if v.len() > MAX_GROUPS {
            return Err(format!("more than {MAX_GROUPS} groups"));
        }
        v.sort();
        v.dedup();
        Ok(GroupNames(v))
    }
}

impl From<GroupNames> for Vec<UserName> {
    fn from(v: GroupNames) -> Self {
        v.0
    }
}

impl GroupNames {
    fn joined(&self) -> String {
        let names: Vec<&str> = self.0.iter().map(UserName::as_str).collect();
        names.join(",")
    }
    fn iter(&self) -> impl Iterator<Item = &UserName> {
        self.0.iter()
    }
}

/// What `account_apply` does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "verb", rename_all = "snake_case", deny_unknown_fields)]
pub enum AccountAct {
    /// Makes an account with a home. Nobody can log in with it until it has
    /// a password or a key.
    Create {
        full_name: FullName,
        shell: HostPath,
        groups: GroupNames,
    },
    /// Shuts out passwords and SSH keys; what runs goes on running.
    Disable {},
    Enable {},
    /// `home` names the directory to remove with it; without it the files
    /// stay.
    Delete {
        #[serde(default)]
        home: Option<HostPath>,
    },
    Groups {
        add: GroupNames,
        remove: GroupNames,
    },
    Password {
        password: Password,
    },
    /// Any command as root, asked for the account's password; or HazelminX's
    /// own rule for that taken back.
    Sudo {
        allow: bool,
    },
}

/// The file with HazelminX's rule for one account. sudo skips names that hold
/// a dot, which an account name can.
pub fn sudo_file(name: &UserName) -> String {
    format!(
        "{SUDOERS_DIR}/90-hazelminx-{}",
        name.as_str().replace('.', "%2e")
    )
}

/// The digest a grant for this change is bound to.
pub fn binding(name: &UserName, uid: Option<u32>, act: &AccountAct) -> String {
    let uid = uid.map_or("new".to_string(), |u| u.to_string());
    let act = match act {
        AccountAct::Create {
            full_name,
            shell,
            groups,
        } => format!(
            "create:{}:{}:{}",
            shell.as_path().display(),
            groups.joined(),
            full_name.0
        ),
        AccountAct::Disable {} => "disable".into(),
        AccountAct::Enable {} => "enable".into(),
        AccountAct::Delete { home } => match home {
            Some(h) => format!("delete:{}", h.as_path().display()),
            None => "delete".into(),
        },
        AccountAct::Groups { add, remove } => {
            format!("groups:{}:{}", add.joined(), remove.joined())
        }
        AccountAct::Password { password } => {
            format!("password:{}", sha256_hex(password.expose().as_bytes()))
        }
        AccountAct::Sudo { allow } => format!("sudo:{allow}"),
    };
    sha256_hex(format!("account_apply:{}:{uid}:{act}", name.as_str()).as_bytes())
}

/// What the ledger watches while the change runs.
pub fn declared(name: &UserName, act: &AccountAct) -> Vec<Declared> {
    let user = |change| Declared {
        target: Target::User { name: name.clone() },
        change,
    };
    let path = |p: String, change| Declared {
        target: Target::Path {
            path: HostPath::try_from(p).expect("an account name makes a valid host path"),
        },
        change,
    };
    let group = |g: &UserName| Declared {
        target: Target::Group { name: g.clone() },
        change: ChangeKind::Modify,
    };
    match act {
        AccountAct::Create { groups, .. } => [user(ChangeKind::Create)]
            .into_iter()
            .chain(groups.iter().map(group))
            .collect(),
        AccountAct::Disable {} => vec![user(ChangeKind::Disable)],
        AccountAct::Enable {} => vec![user(ChangeKind::Enable)],
        AccountAct::Password { .. } => vec![user(ChangeKind::Modify)],
        AccountAct::Delete { home } => {
            let mut all = vec![
                user(ChangeKind::Delete),
                path(sudo_file(name), ChangeKind::Delete),
            ];
            all.extend(home.iter().map(|h| Declared {
                target: Target::Path { path: h.clone() },
                change: ChangeKind::Delete,
            }));
            all
        }
        AccountAct::Groups { add, remove } => [user(ChangeKind::Modify)]
            .into_iter()
            .chain(add.iter().chain(remove.iter()).map(group))
            .collect(),
        AccountAct::Sudo { allow } => vec![path(
            sudo_file(name),
            if *allow {
                ChangeKind::Create
            } else {
                ChangeKind::Delete
            },
        )],
    }
}

fn refuse<T>(why: impl std::fmt::Display) -> Result<T, ActionError> {
    Err(ActionError::new(format!("{why}; nothing was changed")))
}

/// Runs one of the host's account tools; anything but success is an error
/// with what the tool said.
async fn tool(
    runner: &Arc<dyn CommandRunner>,
    program: &str,
    args: &[&str],
) -> Result<(), ActionError> {
    succeeded(program, run(runner, program, args).await?)
}

fn succeeded(program: &str, out: CommandOutput) -> Result<(), ActionError> {
    if out.success() {
        return Ok(());
    }
    Err(ActionError::new(format!(
        "{program} exited with {:?}: {}",
        out.exit_code,
        first_line(&out.stderr_lossy())
    )))
}

struct Change<'a> {
    runner: Arc<dyn CommandRunner>,
    sysroot: &'a Path,
    name: UserName,
    report: AccountReport,
}

impl Change<'_> {
    fn account(&self) -> &Account {
        self.report
            .accounts
            .iter()
            .find(|a| a.name == self.name.as_str())
            .expect("checked before")
    }

    /// Taking `what` from the only account that leads to root would leave
    /// nobody who could give it back.
    fn keeps_a_way_in(&self, what: &str) -> Result<(), ActionError> {
        if may_reach_root(self.account())
            && !others_reach_root(&self.report.accounts, self.name.as_str())
        {
            return refuse(format!(
                "{} is the only account that can log in and become root; {what} would lock everybody out",
                self.name.as_str()
            ));
        }
        Ok(())
    }

    fn groups_exist(&self, names: &GroupNames) -> Result<(), ActionError> {
        for g in names.iter() {
            if !self.report.groups.iter().any(|x| x.name == g.as_str()) {
                return refuse(format!("this host has no group {}", g.as_str()));
            }
        }
        Ok(())
    }

    async fn create(
        &self,
        full_name: &FullName,
        shell: &HostPath,
        groups: &GroupNames,
    ) -> Result<(), ActionError> {
        let name = self.name.as_str();
        let plain = name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-'));
        if !plain || name.starts_with("hazelminx") {
            return refuse(format!(
                "{name} cannot be a new account's name: lower-case letters, digits, '_' and '-' only, and not HazelminX's own"
            ));
        }
        if self.report.accounts.iter().any(|a| a.name == name) {
            return refuse(format!("this host already has an account {name}"));
        }
        let shell = shell.as_path().display().to_string();
        if !shells(self.sysroot).contains(&shell) {
            return refuse(format!("{shell} is not one of this host's shells"));
        }
        self.groups_exist(groups)?;
        let joined = groups.joined();
        let mut args = vec!["-m", "-s", &shell, "-c", &full_name.0];
        if !joined.is_empty() {
            args.extend(["-G", &joined]);
        }
        args.extend(["--", name]);
        let out = run_outside(&self.runner, self.sysroot, USERADD, &args).await?;
        succeeded(USERADD, out)
    }

    async fn enable(&self) -> Result<(), ActionError> {
        let name = self.name.as_str();
        // Two steps: with no password to unlock, `-U` fails on Fedora and
        // Rocky and takes the expiry date's change with it.
        tool(&self.runner, USERMOD, &["-e", "", "--", name]).await?;
        if self.account().password == PasswordState::Locked {
            tool(&self.runner, USERMOD, &["-U", "--", name]).await?;
        }
        Ok(())
    }

    async fn delete(&self, home: Option<&HostPath>) -> Result<bool, ActionError> {
        let (a, name) = (self.account(), self.name.as_str());
        self.keeps_a_way_in("deleting it")?;
        if let Some(h) = home {
            if h.as_path() != Path::new(&a.home) {
                return refuse(format!("the home of {name} is another one now"));
            }
            let shared = shares_home(&self.report.accounts, a);
            if !shared.is_empty() {
                return refuse(format!(
                    "{} is also the home of {}",
                    a.home,
                    shared.join(", ")
                ));
            }
        }
        // userdel deletes an account that is in use, and the next one gets
        // its uid together with what still runs.
        let running: Vec<String> = processes::of_uid(self.sysroot, a.uid)?
            .0
            .into_iter()
            .filter(|p| p.container_id.is_none())
            .take(5)
            .map(|p| format!("{} ({})", p.name, p.process.pid))
            .collect();
        if !running.is_empty() {
            return refuse(format!("{name} still runs {}", running.join(", ")));
        }
        let rule = self.put_rule(None)?;
        let mut args = vec!["--", name];
        if home.is_some() {
            args.insert(0, "-r");
        }
        let out = run_outside(&self.runner, self.sysroot, USERDEL, &args).await;
        let gone = !read_db(self.sysroot)
            .map_err(ActionError::new)?
            .users
            .iter()
            .any(|u| u.name == name);
        if gone {
            let kept = home.is_some()
                && out
                    .as_ref()
                    .is_ok_and(|o| o.exit_code == Some(HOME_NOT_REMOVED));
            let there =
                home.is_some_and(|h| under(&host_view(self.sysroot).0, h.as_path()).exists());
            return Ok(kept || there);
        }
        let back = self.put_rule(rule.as_deref());
        let why = match out {
            Ok(o) => format!(
                "{USERDEL} exited with {:?}: {}",
                o.exit_code,
                first_line(&o.stderr_lossy())
            ),
            Err(e) => e.to_string(),
        };
        Err(ActionError::new(match back {
            Ok(_) => format!("{why}; {name} is still there"),
            Err(e) => format!(
                "{why}; {name} is still there, but its sudo rule could NOT be put back: {e}"
            ),
        }))
    }

    async fn groups(&self, add: &GroupNames, remove: &GroupNames) -> Result<(), ActionError> {
        let (a, name) = (self.account(), self.name.as_str());
        self.groups_exist(add)?;
        self.groups_exist(remove)?;
        if add.0.is_empty() && remove.0.is_empty() {
            return refuse("no group was named");
        }
        if let Some(g) = add.iter().find(|g| remove.0.contains(g)) {
            return refuse(format!("{} is both added and removed", g.as_str()));
        }
        for g in remove.iter() {
            let group = self.report.groups.iter().find(|x| x.name == g.as_str());
            if group.is_some_and(|x| x.gid == a.gid) {
                return refuse(format!("{} is the main group of {name}", g.as_str()));
            }
            if group.is_some_and(|x| x.gives_root) {
                self.keeps_a_way_in(&format!("leaving the group {}", g.as_str()))?;
            }
        }
        let joined = add.joined();
        if !joined.is_empty() {
            tool(&self.runner, USERMOD, &["-a", "-G", &joined, "--", name]).await?;
        }
        for g in remove
            .iter()
            .filter(|g| a.groups.iter().any(|x| x == g.as_str()))
        {
            if let Err(e) = tool(&self.runner, GPASSWD, &["-d", name, g.as_str()]).await {
                let now = read_db(self.sysroot).map_err(ActionError::new)?;
                let left = now.groups.user(name).groups;
                return Err(ActionError::new(format!(
                    "{e}; {name} is in these groups now: {}",
                    left.join(", ")
                )));
            }
        }
        Ok(())
    }

    async fn password(&self, password: &Password) -> Result<(), ActionError> {
        let name = self.name.as_str();
        let field = || -> Result<Option<String>, ActionError> {
            let mut db = read_db(self.sysroot).map_err(ActionError::new)?;
            Ok(db.shadow.remove(name).map(|s| s.password))
        };
        let before = field()?;
        let line = Secret::new(format!("{name}:{}\n", password.expose()));
        let out = self
            .runner
            .run(
                CommandSpec::new(CHPASSWD).stdin(line),
                OutputSink::discard(),
            )
            .await
            .map_err(|e| ActionError::new(format!("run {CHPASSWD}: {e}")))?;
        // What it printed is left out: no tool promises not to repeat it.
        if !out.success() {
            return Err(ActionError::new(format!(
                "the host did not accept the password ({CHPASSWD} exited with {:?})",
                out.exit_code
            )));
        }
        if field()? == before {
            return Err(ActionError::new(format!(
                "{CHPASSWD} said it was done, but the password of {name} is still the old one"
            )));
        }
        Ok(())
    }

    /// Puts HazelminX's rule file in place, or removes it. Answers what was
    /// there.
    fn put_rule(&self, bytes: Option<&[u8]>) -> Result<Option<Vec<u8>>, ActionError> {
        let fail = |what: &str, e: std::io::Error| ActionError::new(format!("{what}: {e}"));
        let full = under(self.sysroot, Path::new(&sudo_file(&self.name)));
        let was = read_own(&full)?;
        if was.as_deref() == bytes {
            return Ok(was);
        }
        let dir = full.parent().expect("inside /etc/sudoers.d");
        match bytes {
            None => std::fs::remove_file(&full).map_err(|e| fail("remove the sudo rule", e))?,
            Some(b) => {
                let id = random_id().map_err(|e| ActionError::new(e.to_string()))?;
                // sudo skips names with a dot, so it never reads half a file.
                let tmp = dir.join(format!(".hazelminx.{id}.tmp"));
                create_with(&tmp, b, 0o440)?;
                std::fs::rename(&tmp, &full).map_err(|e| {
                    let _ = std::fs::remove_file(&tmp);
                    fail("put the sudo rule in place", e)
                })?;
            }
        }
        sync_dir(dir).map_err(|e| ActionError::new(e.to_string()))?;
        Ok(was)
    }

    async fn settings_ok(&self) -> Result<(), ActionError> {
        tool(&self.runner, VISUDO, &["-c"]).await
    }

    async fn sudo(&self, allow: bool) -> Result<(), ActionError> {
        let name = self.name.as_str();
        if let Some(why) = &self.report.sudo_unavailable {
            return refuse(why);
        }
        let dir = under(self.sysroot, Path::new(SUDOERS_DIR));
        if !std::fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
            return refuse(format!("{SUDOERS_DIR} is not a directory on this host"));
        }
        let rule = allow.then(|| {
            format!("# Written by HazelminX for the account {name}. Take it back there.\n{name} ALL=(ALL:ALL) ALL\n")
        });
        // sudo reads a name in capitals as an alias.
        if allow && (name.ends_with('$') || !name.bytes().any(|b| b.is_ascii_lowercase())) {
            return refuse(format!("sudo cannot be given to an account named {name}"));
        }
        if !allow {
            let full = under(self.sysroot, Path::new(&sudo_file(&self.name)));
            if read_own(&full)?.is_none() {
                return refuse(format!(
                    "HazelminX gave {name} no sudo; it comes from elsewhere if there is any"
                ));
            }
            self.keeps_a_way_in("taking its sudo back")?;
        }
        if let Err(e) = self.settings_ok().await {
            return refuse(format!(
                "this host's sudo settings have an error already: {e}"
            ));
        }
        if let Some(rule) = &rule {
            let id = random_id().map_err(|e| ActionError::new(e.to_string()))?;
            let tmp = dir.join(format!(".hazelminx.{id}.check"));
            create_with(&tmp, rule.as_bytes(), 0o440)?;
            let shown = Path::new(SUDOERS_DIR).join(tmp.file_name().expect("has a name"));
            let ok = tool(
                &self.runner,
                VISUDO,
                &["-c", "-f", &shown.display().to_string()],
            )
            .await;
            let _ = std::fs::remove_file(&tmp);
            if let Err(e) = ok {
                return refuse(e);
            }
        }
        let was = self.put_rule(rule.as_deref().map(str::as_bytes))?;
        let checked = match self.settings_ok().await {
            Err(e) => Err(e),
            Ok(()) => match sudo_rules(&self.runner, name).await {
                // A host can leave /etc/sudoers.d out of its settings.
                Ok(r) if allow && !r.iter().any(|r| r.all) => Err(ActionError::new(format!(
                    "sudo on this host does not read {SUDOERS_DIR}: {name} got nothing"
                ))),
                Ok(_) => Ok(()),
                Err(e) => Err(e),
            },
        };
        let Err(why) = checked else {
            return Ok(());
        };
        Err(ActionError::new(match self.put_rule(was.as_deref()) {
            Ok(_) => format!("{why}; the previous settings were put back"),
            Err(e) => format!("{why}; the previous settings could NOT be put back: {e}"),
        }))
    }
}

/// Whether the host now is what the change was for.
fn came_true(act: &AccountAct, before: Option<&Account>, now: Option<&Account>) -> bool {
    match (act, now) {
        (AccountAct::Delete { .. }, now) => now.is_none(),
        (_, None) => false,
        (AccountAct::Create { groups, .. }, Some(a)) => groups
            .iter()
            .all(|g| a.groups.iter().any(|x| x == g.as_str())),
        (AccountAct::Disable {}, Some(a)) => a.expired && a.password != PasswordState::Set,
        (AccountAct::Enable {}, Some(a)) => {
            !a.expired
                && (before.is_none_or(|b| b.password != PasswordState::Locked)
                    || a.password == PasswordState::Set)
        }
        (AccountAct::Groups { add, remove }, Some(a)) => {
            let in_it = |g: &UserName| a.groups.iter().any(|x| x == g.as_str());
            add.iter().all(in_it) && !remove.iter().any(in_it)
        }
        // Checked against the hash and by sudo itself.
        (AccountAct::Password { .. } | AccountAct::Sudo { .. }, Some(_)) => true,
    }
}

pub async fn apply(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    agent_uid: Option<u32>,
    name: UserName,
    uid: Option<u32>,
    act: AccountAct,
) -> ActionResult {
    let _one = ONE_AT_A_TIME.lock().await;
    let c = Change {
        report: collect(&runner, sysroot, agent_uid).await?,
        runner,
        sysroot,
        name,
    };
    let n = c.name.as_str();
    let found = c.report.accounts.iter().find(|a| a.name == n);
    let creates = matches!(act, AccountAct::Create { .. });
    if creates != uid.is_none() {
        return refuse("only a new account comes without a uid");
    }
    if !creates {
        match found {
            None => return refuse(format!("this host has no account {n} of its own")),
            Some(a) if Some(a.uid) != uid => {
                return refuse(format!(
                    "{n} is another account now, with the uid {}",
                    a.uid
                ));
            }
            Some(a) => match a.protection {
                Some(AccountProtection::Root) if !matches!(act, AccountAct::Password { .. }) => {
                    return refuse(format!("{n} is root; only its password can be changed"));
                }
                Some(AccountProtection::System) => {
                    return refuse(format!("{n} belongs to the system"));
                }
                Some(AccountProtection::Platform) => {
                    return refuse(format!("HazelminX runs as {n}"));
                }
                _ => {}
            },
        }
        // Two names for one uid are one account to the kernel.
        if let Some(o) = c
            .report
            .accounts
            .iter()
            .find(|o| Some(o.uid) == uid && o.name != n)
            && uid != Some(0)
        {
            return refuse(format!(
                "{n} and {} are the same account to the system",
                o.name
            ));
        }
    }
    let mut home_kept = false;
    match &act {
        AccountAct::Create {
            full_name,
            shell,
            groups,
        } => c.create(full_name, shell, groups).await?,
        AccountAct::Disable {} => {
            c.keeps_a_way_in("disabling it")?;
            tool(&c.runner, USERMOD, &["-L", "-e", "1", "--", n]).await?;
        }
        AccountAct::Enable {} => c.enable().await?,
        AccountAct::Delete { home } => home_kept = c.delete(home.as_ref()).await?,
        AccountAct::Groups { add, remove } => c.groups(add, remove).await?,
        AccountAct::Password { password } => c.password(password).await?,
        AccountAct::Sudo { allow } => c.sudo(*allow).await?,
    }
    let now = collect(&c.runner, sysroot, agent_uid).await?;
    let account = now.accounts.into_iter().find(|a| a.name == n);
    if !came_true(&act, found, account.as_ref()) {
        return Err(ActionError::new(format!(
            "the host's tools said it was done, but {n} is not as it was asked for"
        )));
    }
    let r = AccountChanged { account, home_kept };
    Ok(serde_json::to_value(r).expect("AccountChanged serializes"))
}
