//! `host.accounts` v1: the host's own users and groups, read by the
//! privileged executor (ticket 023.2). Password hashes never leave it. A
//! `null` is "not known", never a guess.

use crate::processes::Process;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;

/// Why an account is not to be changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AccountProtection {
    /// uid 0. Only its password can be changed.
    Root,
    /// Belongs to the system or to a service.
    System,
    /// HazelminX runs as it.
    Platform,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PasswordState {
    Set,
    /// There is one, but it is locked.
    Locked,
    /// None was ever set; nobody can log in with one.
    None,
    /// Anybody can log in without one.
    Empty,
}

/// One rule that lets an account use sudo, as sudo itself reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SudoRule {
    /// The file it comes from; sudo-rs and old versions do not say.
    pub file: Option<String>,
    /// Any command as root.
    pub all: bool,
    /// Without being asked for the password.
    pub no_password: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Account {
    pub name: String,
    pub uid: u32,
    pub gid: u32,
    pub full_name: String,
    /// Names of the primary and the other groups, sorted.
    pub groups: Vec<String>,
    pub home: String,
    pub shell: String,
    /// The shell is one a person can use.
    pub login_shell: bool,
    pub password: PasswordState,
    /// Disabled: past its expiry date, which shuts out SSH keys as well.
    pub expired: bool,
    /// Keys that may log in over SSH, from its `authorized_keys`.
    pub ssh_keys: Option<u32>,
    /// `null` when sudo could not be asked; empty when it allows nothing.
    pub sudo: Option<Vec<SudoRule>>,
    /// Somebody can log in with it and become root.
    pub reaches_root: bool,
    #[serde(with = "time::serde::rfc3339::option")]
    pub last_login: Option<OffsetDateTime>,
    pub protection: Option<AccountProtection>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Group {
    pub name: String,
    pub gid: u32,
    /// Accounts it is not the primary group of.
    pub members: Vec<String>,
    /// Being in it is as good as being root on a usual host.
    pub gives_root: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AccountReport {
    #[serde(with = "time::serde::rfc3339")]
    pub collected_at: OffsetDateTime,
    pub accounts: Vec<Account>,
    pub groups: Vec<Group>,
    /// Shells a new account can have.
    pub shells: Vec<String>,
    /// Why no `sudo` is given, when that is so for every account.
    pub sudo_unavailable: Option<String>,
    /// Why no `lastLogin` is given, when that is so for every account.
    pub last_login_unavailable: Option<String>,
}

/// Files an account owns below one directory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OwnedFiles {
    pub directory: String,
    pub files: u64,
}

/// What still uses an account.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AccountUse {
    #[serde(with = "time::serde::rfc3339")]
    pub collected_at: OffsetDateTime,
    pub account: Account,
    pub processes: Vec<Process>,
    /// Left out of `processes` because there are too many.
    pub skipped_processes: u64,
    /// systemd services that are set to run as it.
    pub services: Vec<String>,
    /// Files with scheduled commands that run as it.
    pub schedules: Vec<String>,
    /// Where its files are, its home among them.
    pub files: Vec<OwnedFiles>,
    /// Every directory was looked through; otherwise there can be more.
    pub files_complete: bool,
    /// Other accounts whose home is the same or inside.
    pub shares_home_with: Vec<String>,
    /// Another account can still log in and become root without this one.
    pub others_reach_root: bool,
}

/// The answer to a change: the account as it is now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AccountChanged {
    /// `null` once it is deleted.
    pub account: Option<Account>,
    /// The home was asked to be removed and is still there.
    pub home_kept: bool,
}
