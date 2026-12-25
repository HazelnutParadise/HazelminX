//! Changing a unit's settings (ticket 022.3): `unit_config_read` and
//! `unit_config_write`.
//!
//! Only one file is ever written: HazelminX's own drop-in,
//! `/etc/systemd/system/<unit>.d/90-hazelminx.conf`. The package's unit file
//! and other people's drop-ins are read, never changed.
//!
//! The new content is checked before it is put in place. `systemd-analyze
//! verify` reads units from `SYSTEMD_UNIT_PATH` first, and a file there hides
//! one of the same name further down, so a private directory shows exactly
//! what the unit would become while `/etc` is still as it was. Its exit code
//! is no use: it is 0 for an unknown key or a bad value, and 1 for a missing
//! manual page. What counts is a complaint that is not there without this
//! drop-in.
//!
//! The host ledger keeps the old content before the write. When systemd does
//! not take the new settings after all, the old file is put back. The unit is
//! never restarted here.

use super::units::{
    CONTROLLED, Properties, is_platform, one, own_unit, read as systemctl, text, words,
};
use crate::command::{CommandRunner, CommandSpec, OutputSink};
use crate::compose_manifest::Sha256Hex;
use crate::executor::{ActionError, ActionResult};
use crate::ledger::probe::under;
use crate::ledger::store::{random_id, sha256_hex, sync_dir};
use crate::params::{ParamError, RestartableUnit};
use hazelminx_protocol::units::{UnitConfig, UnitFile};
use serde::{Deserialize, Serialize};
use std::fs::{DirBuilder, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use time::OffsetDateTime;

pub const SYSTEMD_ANALYZE: &str = "/usr/bin/systemd-analyze";
pub const DROP_IN: &str = "90-hazelminx.conf";
/// Longest settings file that is written, or sent whole when read.
pub const MAX_SETTINGS: usize = 64 * 1024;
/// All files of one answer together; later ones come without content.
const MAX_ANSWER: usize = 256 * 1024;
const VERIFY_WAIT: Duration = Duration::from_secs(60);
/// Complaints quoted in a refusal.
const MAX_COMPLAINTS: usize = 10;

/// The text of a drop-in: something, printable, and not too long.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct UnitSettings(String);

impl UnitSettings {
    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn sha256(&self) -> String {
        sha256_hex(self.0.as_bytes())
    }
}

impl TryFrom<String> for UnitSettings {
    type Error = ParamError;
    fn try_from(v: String) -> Result<Self, ParamError> {
        if v.trim().is_empty() {
            return Err(ParamError::new("the settings are empty"));
        }
        if v.len() > MAX_SETTINGS {
            return Err(ParamError::new("the settings are longer than 64 KiB"));
        }
        if v.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
            return Err(ParamError::new("the settings contain control characters"));
        }
        Ok(Self(v))
    }
}

impl From<UnitSettings> for String {
    fn from(v: UnitSettings) -> String {
        v.0
    }
}

pub fn drop_in_dir(unit: &RestartableUnit) -> String {
    format!("/etc/systemd/system/{}.d", unit.as_str())
}

pub fn drop_in_path(unit: &RestartableUnit) -> String {
    format!("{}/{DROP_IN}", drop_in_dir(unit))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteResult {
    pub unit: String,
    pub path: String,
    /// `None` after a removal.
    pub sha256: Option<String>,
    /// `None` when there was no drop-in before.
    pub previous_sha256: Option<String>,
    /// Where the host keeps the previous content.
    pub backup_path: Option<String>,
    /// The unit runs with the old settings until it is restarted.
    pub active_state: String,
}

const CONFIG_PROPERTIES: &str =
    "Id,LoadState,ActiveState,FragmentPath,DropInPaths,NeedDaemonReload";

/// Why `unit`'s settings are not changed from here.
fn refusal(p: &Properties, unit: &str, own: Option<&str>) -> Option<String> {
    let name = text(p, "Id");
    if name != unit {
        // The ledger and the grant name the file by `unit`; systemd's own
        // name must be the same one.
        return Some(format!(
            "{unit} is another name for {name}; change the settings under that name"
        ));
    }
    if !CONTROLLED.iter().any(|s| name.ends_with(s)) {
        return Some(format!(
            "{name} is not a service, timer or socket; other units are not changed from here"
        ));
    }
    if is_platform(&name, own) {
        return Some(format!(
            "{name} is how HazelminX reaches this host; its settings are not changed from here"
        ));
    }
    match text(p, "LoadState").as_str() {
        // A unit whose settings are broken now can be repaired.
        "loaded" | "bad-setting" | "error" => None,
        other => Some(format!("{name} is {other}; it has no settings to change")),
    }
}

fn fail(what: &str, path: &Path, e: io::Error) -> ActionError {
    ActionError::new(format!("{what} {}: {e}", path.display()))
}

/// Reads a file that must be a regular one, without following a link in its
/// last component. `None` when there is none.
pub(crate) fn read_own(full: &Path) -> Result<Option<Vec<u8>>, ActionError> {
    let f = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(full);
    let f = match f {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) if e.raw_os_error() == Some(libc::ELOOP) => {
            return Err(ActionError::new(format!(
                "{} is a symbolic link; it is not followed",
                full.display()
            )));
        }
        Err(e) => return Err(fail("open", full, e)),
    };
    let md = f.metadata().map_err(|e| fail("stat", full, e))?;
    if !md.is_file() {
        return Err(ActionError::new(format!(
            "{} is not a regular file",
            full.display()
        )));
    }
    let mut bytes = Vec::new();
    f.take(MAX_SETTINGS as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| fail("read", full, e))?;
    if bytes.len() > MAX_SETTINGS {
        return Err(ActionError::new(format!(
            "{} is longer than {MAX_SETTINGS} bytes; it was not written by HazelminX",
            full.display()
        )));
    }
    Ok(Some(bytes))
}

fn unit_file(path: String, bytes: Vec<u8>) -> UnitFile {
    UnitFile {
        path,
        sha256: sha256_hex(&bytes),
        content: String::from_utf8(bytes).ok(),
    }
}

/// The directory of the drop-in must be a directory, not a link to one.
fn check_dir(full: &Path) -> Result<bool, ActionError> {
    match std::fs::symlink_metadata(full) {
        Ok(md) if md.is_dir() => Ok(true),
        Ok(_) => Err(ActionError::new(format!(
            "{} is not a directory; nothing was changed",
            full.display()
        ))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(fail("stat", full, e)),
    }
}

pub async fn read(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    unit: RestartableUnit,
) -> ActionResult {
    let p = one(&runner, CONFIG_PROPERTIES, unit.as_str()).await?;
    let own_unit = own_unit(sysroot);
    let own_path = drop_in_path(&unit);
    let mut left = MAX_ANSWER;
    let mut files = Vec::new();
    for path in [text(&p, "FragmentPath")]
        .into_iter()
        .chain(words(&p, &["DropInPaths"]))
        .filter(|f| !f.is_empty() && *f != own_path)
    {
        let full = under(sysroot, Path::new(&path));
        let mut bytes = Vec::new();
        // These may be links: systemd itself says it read them.
        let f = File::open(&full).map_err(|e| fail("open", &full, e))?;
        if !f.metadata().is_ok_and(|m| m.is_file()) {
            continue;
        }
        f.take(ledger_limit())
            .read_to_end(&mut bytes)
            .map_err(|e| fail("read", &full, e))?;
        let long = bytes.len() > MAX_SETTINGS || bytes.len() > left;
        let mut file = unit_file(path, bytes);
        if long {
            file.content = None;
        }
        left -= file.content.as_ref().map_or(0, String::len);
        files.push(file);
    }
    check_dir(&under(sysroot, Path::new(&drop_in_dir(&unit))))?;
    let own = read_own(&under(sysroot, Path::new(&own_path)))?;
    let r = UnitConfig {
        collected_at: OffsetDateTime::now_utc(),
        unit: text(&p, "Id"),
        files,
        own: own.map(|b| unit_file(own_path.clone(), b)),
        own_path,
        needs_reload: text(&p, "NeedDaemonReload") == "yes",
        refusal: refusal(&p, unit.as_str(), own_unit.as_deref()),
    };
    Ok(serde_json::to_value(r).expect("UnitConfig serializes"))
}

/// Read this much of a file to tell its digest.
fn ledger_limit() -> u64 {
    crate::ledger::probe::BACKUP_LIMIT_BYTES
}

/// A private directory that is removed again.
struct Trial(PathBuf);

impl Trial {
    fn new(sysroot: &Path) -> Result<Self, ActionError> {
        let id = random_id().map_err(|e| ActionError::new(e.to_string()))?;
        let dir = sysroot.join(format!("run/hazelminx-verify-{id}"));
        DirBuilder::new()
            .mode(0o700)
            .create(&dir)
            .map_err(|e| fail("create", &dir, e))?;
        Ok(Self(dir))
    }
}

impl Drop for Trial {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Creates `full` with 0644 whatever the umask, and flushes it.
pub(crate) fn create(full: &Path, bytes: &[u8]) -> Result<(), ActionError> {
    create_with(full, bytes, 0o644)
}

pub(crate) fn create_with(full: &Path, bytes: &[u8], mode: u32) -> Result<(), ActionError> {
    let mut f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .custom_flags(libc::O_NOFOLLOW)
        .mode(mode)
        .open(full)
        .map_err(|e| fail("create", full, e))?;
    f.write_all(bytes)
        .and_then(|()| f.set_permissions(std::fs::Permissions::from_mode(mode)))
        .and_then(|()| f.sync_all())
        .map_err(|e| {
            let _ = std::fs::remove_file(full);
            fail("write", full, e)
        })
}

/// What systemd says about `unit` with `content` as its HazelminX drop-in;
/// an empty one is the same as none.
async fn complaints(
    runner: &Arc<dyn CommandRunner>,
    sysroot: &Path,
    unit: &RestartableUnit,
    content: &str,
) -> Result<Vec<String>, ActionError> {
    let trial = Trial::new(sysroot)?;
    let dir = trial.0.join(format!("{}.d", unit.as_str()));
    DirBuilder::new()
        .mode(0o755)
        .create(&dir)
        .map_err(|e| fail("create", &dir, e))?;
    let file = dir.join(DROP_IN);
    create(&file, content.as_bytes())?;
    // The empty entry at the end stands for the usual directories.
    let path = format!("{}:", trial.0.display());
    let spec = CommandSpec::new(SYSTEMD_ANALYZE)
        .env("SYSTEMD_UNIT_PATH", path)
        .env("SYSTEMD_COLORS", "0")
        .arg("verify")
        .arg("--man=no")
        .arg("--")
        .arg(unit.as_str());
    let out = tokio::time::timeout(VERIFY_WAIT, runner.run(spec, OutputSink::discard()))
        .await
        .map_err(|_| ActionError::new("systemd-analyze did not finish; nothing was changed"))?
        .map_err(|e| ActionError::new(format!("spawn systemd-analyze: {e}")))?;
    if out.truncated {
        return Err(ActionError::new(
            "systemd-analyze printed more than can be read; nothing was changed",
        ));
    }
    let shown = drop_in_path(unit);
    let mut lines: Vec<String> = out
        .stderr_lossy()
        .lines()
        .chain(out.stdout_lossy().lines())
        .map(|l| l.trim().replace(&*file.to_string_lossy(), &shown))
        .filter(|l| !l.is_empty())
        .collect();
    if lines.is_empty() && !out.success() {
        lines.push(format!("systemd-analyze exited with {:?}", out.exit_code));
    }
    Ok(lines)
}

/// Words a complaint without the values. systemd quotes the setting it cannot
/// read, sometimes as the whole assignment (`Environment="A=1 PASSWORD=x` with
/// its quote left open), and the answer is kept in a job that more people may
/// read than may read the settings. So of a line in the drop-in only the place
/// and the name of its setting are said, whatever systemd wrote about it.
fn without_values(line: &str, shown: &str, content: &str) -> String {
    let at = line
        .strip_prefix(shown)
        .and_then(|l| l.strip_prefix(':'))
        .and_then(|l| l.split_once(": "));
    let Some((number, what)) = at else {
        return line.to_string();
    };
    // These name the setting or its section and never a value.
    if [
        "Unknown key",
        "Unknown section",
        "Missing '='",
        "Assignment outside of section",
    ]
    .iter()
    .any(|p| what.starts_with(p))
    {
        return line.to_string();
    }
    let key = number.parse().ok().and_then(|n| key_at(content, n));
    match key {
        Some(k) => format!("{shown}:{number}: systemd cannot read the value of {k}="),
        None => format!("{shown}:{number}: systemd cannot read this line"),
    }
}

/// The name of the setting that line `number` (from 1) belongs to. A line that
/// ends in a backslash goes on in the next one, and systemd names the last.
fn key_at(content: &str, number: usize) -> Option<&str> {
    let mut key = None;
    let mut joined = false;
    for l in content.lines().take(number) {
        let comment = l.trim_start().starts_with(['#', ';']);
        if joined && comment {
            continue;
        }
        if !joined {
            key = l.split_once('=').map(|(k, _)| k.trim());
        }
        joined = !comment && l.ends_with('\\');
    }
    key.filter(|k| {
        !k.is_empty() && k.len() <= 64 && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    })
}

/// Puts `bytes` in place in one step, or removes the file.
fn put(dir: &Path, bytes: Option<&[u8]>) -> Result<(), ActionError> {
    let full = dir.join(DROP_IN);
    let Some(bytes) = bytes else {
        match std::fs::remove_file(&full) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(fail("remove", &full, e)),
        }
        sync_dir(dir).map_err(|e| ActionError::new(e.to_string()))?;
        // Only when it is empty: somebody else's drop-ins stay.
        let _ = std::fs::remove_dir(dir);
        return Ok(());
    };
    if !check_dir(dir)? {
        DirBuilder::new()
            .mode(0o755)
            .create(dir)
            .map_err(|e| fail("create", dir, e))?;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| fail("chmod", dir, e))?;
    }
    let id = random_id().map_err(|e| ActionError::new(e.to_string()))?;
    // systemd reads only names that end in .conf.
    let tmp = dir.join(format!(".{DROP_IN}.{id}.tmp"));
    create(&tmp, bytes)?;
    std::fs::rename(&tmp, &full).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        fail("replace", &full, e)
    })?;
    sync_dir(dir).map_err(|e| ActionError::new(e.to_string()))
}

/// Has systemd read its files again and says what became of the unit.
async fn reload(runner: &Arc<dyn CommandRunner>, unit: &str) -> Result<Properties, ActionError> {
    systemctl(runner, &["daemon-reload"]).await?;
    let p = one(runner, CONFIG_PROPERTIES, unit).await?;
    match text(&p, "LoadState").as_str() {
        "loaded" => Ok(p),
        other => Err(ActionError::new(format!("systemd says {unit} is {other}"))),
    }
}

pub async fn write(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    backups: Option<PathBuf>,
    unit: RestartableUnit,
    expected: Option<Sha256Hex>,
    content: Option<UnitSettings>,
) -> ActionResult {
    let p = one(&runner, CONFIG_PROPERTIES, unit.as_str()).await?;
    if let Some(why) = refusal(&p, unit.as_str(), own_unit(sysroot).as_deref()) {
        return Err(ActionError::new(why));
    }
    let path = drop_in_path(&unit);
    let dir = under(sysroot, Path::new(&drop_in_dir(&unit)));
    let full = dir.join(DROP_IN);
    // Reads the drop-in and refuses when it is not the one the change was
    // made from.
    let unchanged = || -> Result<Option<Vec<u8>>, ActionError> {
        check_dir(&dir)?;
        let now = read_own(&full)?;
        if now.as_deref().map(sha256_hex).as_deref() != expected.as_ref().map(|s| s.as_str()) {
            return Err(ActionError::new(format!(
                "{path} was changed by somebody else after it was read; nothing was changed"
            )));
        }
        Ok(now)
    };
    unchanged()?;

    let without = complaints(&runner, sysroot, &unit, "").await?;
    let with = match &content {
        Some(c) => complaints(&runner, sysroot, &unit, c.as_str()).await?,
        None => Vec::new(),
    };
    let new: Vec<String> = with
        .iter()
        .filter(|l| !without.contains(l))
        .take(MAX_COMPLAINTS)
        .map(|l| without_values(l, &path, content.as_ref().map_or("", |c| c.as_str())))
        .collect();
    if !new.is_empty() {
        return Err(ActionError::new(format!(
            "systemd does not accept the settings; nothing was changed: {}",
            new.join("; ")
        )));
    }

    // The check took a moment; look again right before the write.
    let before = unchanged()?;
    put(&dir, content.as_ref().map(|c| c.as_str().as_bytes()))?;
    let after = match reload(&runner, unit.as_str()).await {
        Ok(p) => p,
        Err(why) => {
            let back = put(&dir, before.as_deref());
            let again = systemctl(&runner, &["daemon-reload"]).await;
            return Err(ActionError::new(match (back, again) {
                (Ok(()), Ok(_)) => format!("{why}; the previous settings were put back"),
                (Ok(()), Err(e)) => format!(
                    "{why}; the previous settings were put back, but systemd did not read them again: {e}"
                ),
                (Err(e), _) => {
                    format!("{why}; the previous settings could NOT be put back: {e}")
                }
            }));
        }
    };
    let previous = before.as_deref().map(sha256_hex);
    let result = WriteResult {
        unit: unit.as_str().to_string(),
        path,
        sha256: content.as_ref().map(UnitSettings::sha256),
        backup_path: backups
            .zip(previous.as_ref())
            .map(|(d, sha)| d.join(sha).display().to_string()),
        previous_sha256: previous,
        active_state: text(&after, "ActiveState"),
    };
    Ok(serde_json::to_value(result).expect("WriteResult serializes"))
}

#[cfg(test)]
mod tests;
