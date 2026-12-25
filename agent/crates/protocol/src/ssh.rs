//! `host.ssh` v1: how a host's sshd is set, its host keys, and the public
//! keys that open each account (ticket 026.1). No private key is ever read,
//! and the values of a key's options stay on the host.

use crate::accounts::AccountProtection;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;

/// One line of an `authorized_keys` file that holds a key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AuthorizedKey {
    #[serde(rename = "type")]
    pub kind: String,
    /// `SHA256:…`, as OpenSSH shows it.
    pub fingerprint: String,
    /// The name given to it in HazelminX.
    pub label: Option<String>,
    pub comment: String,
    /// Names of the options that limit it, such as `command` or `from`.
    pub options: Vec<String>,
    /// Turned off by HazelminX: sshd skips it, and it can be put back.
    pub disabled: bool,
}

/// One file sshd looks for an account's keys in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KeyFile {
    pub path: String,
    /// Of its content; `null` when there is no such file, or it was not read.
    pub sha256: Option<String>,
    pub keys: Vec<AuthorizedKey>,
    /// Lines that are neither empty, a comment nor a key.
    pub unknown_lines: u32,
    /// Why HazelminX does not change it. sshd usually skips such a file too.
    pub problem: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AccountKeys {
    pub name: String,
    pub uid: u32,
    pub protection: Option<AccountProtection>,
    /// sshd lets it in with a key; `null` when its settings are not known.
    pub key_login: Option<bool>,
    /// sshd lets it in with a password; `null` when that is not known.
    pub password_login: Option<bool>,
    pub files: Vec<KeyFile>,
}

/// A key the host proves itself with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostKey {
    /// The public half.
    pub path: String,
    #[serde(rename = "type")]
    pub kind: Option<String>,
    pub fingerprint: Option<String>,
    /// Why there is no fingerprint.
    pub problem: Option<String>,
}

/// What sshd says its settings come to, before any `Match` block.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SshdSettings {
    pub ports: Vec<u16>,
    pub listen: Vec<String>,
    /// Where systemd listens in sshd's place; then `ports` do not decide.
    pub socket_listen: Vec<String>,
    /// Any of the ways to type a password.
    pub password_login: bool,
    pub key_login: bool,
    /// `yes`, `no`, `prohibit-password` or `forced-commands-only`.
    pub root_login: String,
    /// Keys also come from a program (`AuthorizedKeysCommand`).
    pub keys_command: bool,
    pub host_keys: Vec<HostKey>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SshReport {
    #[serde(with = "time::serde::rfc3339")]
    pub collected_at: OffsetDateTime,
    pub installed: bool,
    /// `null` when sshd is not installed or does not accept its settings.
    pub settings: Option<SshdSettings>,
    /// What sshd says is wrong with its settings.
    pub problem: Option<String>,
    pub accounts: Vec<AccountKeys>,
}

/// The answer to a change: the file as it is now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SshKeysChanged {
    pub file: KeyFile,
}
