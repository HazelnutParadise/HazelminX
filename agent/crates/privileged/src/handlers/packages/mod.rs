//! Operating system packages: search, one package, updates, sources, what a
//! change would do (ticket 021.1), and the change itself (ticket 021.2, in
//! [`apply`]).
//!
//! Package managers do more with a name than look it up. `apt-get install
//! openssl-` removes openssl, `apt-get remove jq+` installs jq, and a name
//! apt does not know becomes a pattern that can match hundreds of packages.
//! So every name is first looked up, and only a package with exactly that
//! name goes on.
//!
//! Only [`apply`] changes the host. The simulation never relies on answering
//! "no" to a question: `APT::Get::Assume-Yes` in the host's own settings
//! wins over `--assume-no`, and the packages would really be installed.

pub mod apply;
pub mod apt;
pub mod dnf;
mod locks;
pub mod source;
pub mod usage;

use crate::command::{CommandOutput, CommandRunner, CommandSpec, OutputSink};
use crate::executor::{ActionError, ActionResult};
use crate::params::PackageName;
use hazelminx_protocol::packages::{PackageManager, PackageStep};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

pub const APT_GET: &str = "/usr/bin/apt-get";
pub const DNF: &str = "/usr/bin/dnf";
/// How long one package manager command may take. dnf may fetch its lists
/// first.
pub const COMMAND_WAIT: Duration = Duration::from_secs(180);
/// Packages a search lists.
pub const MAX_FOUND: usize = 100;
/// Dependencies, versions or sources listed for one answer.
pub const MAX_LISTED: usize = 500;
/// Packages one change may name.
pub const MAX_NAMES: usize = 1000;
/// Characters kept of a summary.
const MAX_SUMMARY: usize = 200;
/// Characters kept of a package manager's own error text.
const MAX_ERROR: usize = 1000;

/// What the user searches for: words of a name or a description.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct PackageQuery(String);

impl PackageQuery {
    pub fn words(&self) -> impl Iterator<Item = &str> {
        self.0.split_whitespace()
    }
}

impl TryFrom<String> for PackageQuery {
    type Error = crate::params::ParamError;
    fn try_from(value: String) -> Result<Self, Self::Error> {
        let words: Vec<&str> = value.split_whitespace().collect();
        if value.len() > 64 || words.is_empty() || words.len() > 5 {
            return Err(Self::Error::new(
                "a package search is 1 to 5 words, 64 bytes at most",
            ));
        }
        for w in &words {
            if w.len() < 2 {
                return Err(Self::Error::new("a search word has at least 2 characters"));
            }
            if !w.as_bytes()[0].is_ascii_alphanumeric()
                || !w
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'_' | b'-'))
            {
                return Err(Self::Error::new(
                    "a search word starts with a letter or digit and holds only [A-Za-z0-9+._-]",
                ));
            }
        }
        Ok(PackageQuery(words.join(" ")))
    }
}

impl From<PackageQuery> for String {
    fn from(v: PackageQuery) -> String {
        v.0
    }
}

/// The packages a change names: at least one, none twice.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<PackageName>", into = "Vec<PackageName>")]
pub struct PackageNames(Vec<PackageName>);

impl PackageNames {
    pub fn iter(&self) -> impl Iterator<Item = &str> {
        self.0.iter().map(PackageName::as_str)
    }
}

impl TryFrom<Vec<PackageName>> for PackageNames {
    type Error = crate::params::ParamError;
    fn try_from(names: Vec<PackageName>) -> Result<Self, Self::Error> {
        if names.is_empty() || names.len() > MAX_NAMES {
            return Err(Self::Error::new(
                "a package change names 1 to 1000 packages",
            ));
        }
        if names.iter().collect::<BTreeSet<_>>().len() != names.len() {
            return Err(Self::Error::new("a package is named twice"));
        }
        Ok(PackageNames(names))
    }
}

impl From<PackageNames> for Vec<PackageName> {
    fn from(v: PackageNames) -> Self {
        v.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum PackageChange {
    Install {
        names: PackageNames,
    },
    Upgrade {
        names: PackageNames,
    },
    /// Every update there is. It may add packages and never removes one.
    UpgradeAll {},
    Remove {
        names: PackageNames,
    },
}

pub fn detect(sysroot: &Path) -> Result<PackageManager, ActionError> {
    let present = |abs: &str| sysroot.join(abs.trim_start_matches('/')).exists();
    if present(APT_GET) {
        Ok(PackageManager::Apt)
    } else if present(DNF) {
        Ok(PackageManager::Dnf)
    } else {
        Err(ActionError::new(
            "no supported package manager (apt-get or dnf) found",
        ))
    }
}

pub async fn updates(runner: Arc<dyn CommandRunner>, sysroot: &Path) -> ActionResult {
    json(match detect(sysroot)? {
        PackageManager::Apt => apt::updates(&*runner, sysroot).await?,
        PackageManager::Dnf => dnf::updates(&*runner).await?,
    })
}

pub async fn search(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    query: PackageQuery,
) -> ActionResult {
    json(match detect(sysroot)? {
        PackageManager::Apt => apt::search(&*runner, &query).await?,
        PackageManager::Dnf => dnf::search(&*runner, &query).await?,
    })
}

pub async fn show(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    name: PackageName,
) -> ActionResult {
    json(match detect(sysroot)? {
        PackageManager::Apt => apt::show(&*runner, name.as_str()).await?,
        PackageManager::Dnf => dnf::show(&*runner, name.as_str()).await?,
    })
}

pub async fn sources(runner: Arc<dyn CommandRunner>, sysroot: &Path) -> ActionResult {
    json(match detect(sysroot)? {
        PackageManager::Apt => apt::sources(&*runner, sysroot).await?,
        PackageManager::Dnf => dnf::sources(&*runner, sysroot).await?,
    })
}

pub async fn simulate(
    runner: Arc<dyn CommandRunner>,
    sysroot: &Path,
    change: PackageChange,
) -> ActionResult {
    let manager = detect(sysroot)?;
    let mut s = match manager {
        PackageManager::Apt => apt::simulate(&*runner, &change).await?,
        PackageManager::Dnf => dnf::simulate(&*runner, &change).await?,
    };
    let replaced: Vec<&PackageStep> = s.upgrade.iter().chain(&s.remove).collect();
    let services = usage::services(&*runner, sysroot, manager, &replaced).await;
    let brought: Vec<&PackageStep> = s.install.iter().chain(&s.upgrade).collect();
    s.reboot = usage::needs_reboot(&brought);
    s.services = services;
    s.refusal = apply::refusal(sysroot, &s);
    json(s)
}

fn json(v: impl Serialize) -> ActionResult {
    Ok(serde_json::to_value(v).expect("package answers serialize"))
}

/// Runs one command to its end within [`COMMAND_WAIT`]. Its output is parsed
/// here, never streamed.
async fn run(runner: &dyn CommandRunner, spec: CommandSpec) -> Result<CommandOutput, ActionError> {
    let program = spec.program.display().to_string();
    match tokio::time::timeout(COMMAND_WAIT, runner.run(spec, OutputSink::discard())).await {
        Err(_) => Err(ActionError::new(format!(
            "{program} did not finish within {} seconds and was stopped",
            COMMAND_WAIT.as_secs()
        ))),
        Ok(Err(e)) => Err(ActionError::new(format!("start {program}: {e}"))),
        Ok(Ok(out)) => Ok(out),
    }
}

/// [`run`], where any exit code but 0 is a failure and so is an answer too
/// long to read whole.
async fn run_ok(runner: &dyn CommandRunner, spec: CommandSpec) -> Result<String, ActionError> {
    let program = spec.program.display().to_string();
    let out = run(runner, spec).await?;
    if !out.success() {
        return Err(failed(&program, &out));
    }
    if out.truncated {
        return Err(ActionError::new(format!("{program} answered too much")));
    }
    Ok(out.stdout_lossy())
}

fn failed(program: &str, out: &CommandOutput) -> ActionError {
    let text = out.stderr_lossy();
    let text: String = text.trim().chars().take(MAX_ERROR).collect();
    ActionError::new(format!("{program} exited with {:?}: {text}", out.exit_code))
}

fn no_package(name: &str, why: &str) -> ActionError {
    ActionError::new(format!("package {name} {why}"))
}

fn short(text: &str) -> String {
    text.trim().chars().take(MAX_SUMMARY).collect()
}

/// Exact name first, then names starting with the search, then names
/// holding it, then the rest; alphabetical within each.
fn rank(name: &str, query: &PackageQuery) -> (u8, String) {
    let first = query.words().next().unwrap_or_default().to_lowercase();
    let lower = name.to_lowercase();
    let class = if lower == first {
        0
    } else if lower.starts_with(&first) {
        1
    } else if lower.contains(&first) {
        2
    } else {
        3
    };
    (class, lower)
}

/// A source's address without what may be a secret: user name, password and
/// query string.
fn public_url(url: &str) -> String {
    let url = url.split(['?', '#']).next().unwrap_or_default();
    match url.split_once("://") {
        Some((scheme, rest)) => {
            let (host, path) = match rest.find('/') {
                Some(i) => rest.split_at(i),
                None => (rest, ""),
            };
            let host = host.rsplit_once('@').map_or(host, |(_, h)| h);
            format!("{scheme}://{host}{path}")
        }
        None => url.to_string(),
    }
}

/// `411`, `kB` → bytes. apt counts in 1000, dnf in 1024.
fn bytes(number: &str, unit: &str, base: f64) -> Option<u64> {
    let n: f64 = number.replace(',', "").parse().ok()?;
    let power = match unit.chars().next().map(|c| c.to_ascii_uppercase()) {
        None | Some('B') => 0,
        Some('K') => 1,
        Some('M') => 2,
        Some('G') => 3,
        Some('T') => 4,
        _ => return None,
    };
    let v = n * base.powi(power);
    (v.is_finite() && v >= 0.0).then_some(v.round() as u64)
}

fn step(name: &str, from: Option<String>, to: Option<String>) -> PackageStep {
    PackageStep {
        name: name.to_string(),
        from,
        to,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::RecordingRunner;

    #[test]
    fn a_search_is_plain_words() {
        for ok in ["jq", "g++", "python3.12 dev", "  docker   ce "] {
            assert!(PackageQuery::try_from(ok.to_string()).is_ok(), "{ok}");
        }
        for bad in [
            "",
            " ",
            "a",
            ".*",
            "-o Dir=x",
            "jq;id",
            "jq*",
            "a|b",
            "中文字",
            "aa bb cc dd ee ff",
        ] {
            assert!(PackageQuery::try_from(bad.to_string()).is_err(), "{bad}");
        }
        assert!(PackageQuery::try_from("x".repeat(65)).is_err());
    }

    #[test]
    fn a_change_names_real_packages_once() {
        let of = |v| serde_json::from_value::<PackageChange>(v);
        use serde_json::json;
        assert!(of(json!({"op": "install", "names": ["jq", "g++"]})).is_ok());
        assert!(of(json!({"op": "upgrade_all"})).is_ok());
        for bad in [
            json!({"op": "install", "names": []}),
            json!({"op": "install", "names": ["jq", "jq"]}),
            json!({"op": "install", "names": ["openssl-"]}),
            json!({"op": "install", "names": ["./x.deb"]}),
            json!({"op": "install", "names": ["-oDPkg::Pre-Invoke::=id"]}),
            json!({"op": "install", "names": ["jq=1.7"]}),
            json!({"op": "install", "names": ["jq/sid"]}),
            json!({"op": "install", "names": ["lamp-server^"]}),
            json!({"op": "remove", "names": ["lib*"]}),
            json!({"op": "upgrade_all", "names": ["jq"]}),
            json!({"op": "purge", "names": ["jq"]}),
        ] {
            assert!(of(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn urls_lose_their_secrets() {
        for (url, want) in [
            ("https://bob:pw@repo.example/x", "https://repo.example/x"),
            ("https://bob:p@w@repo.example", "https://repo.example"),
            (
                "https://repo.example/x?token=s3cret",
                "https://repo.example/x",
            ),
            (
                "http://deb.debian.org/debian",
                "http://deb.debian.org/debian",
            ),
            ("https://repo.example/a@b/c", "https://repo.example/a@b/c"),
            ("file:///srv/repo", "file:///srv/repo"),
        ] {
            assert_eq!(public_url(url), want);
        }
    }

    #[test]
    fn sizes() {
        assert_eq!(bytes("1,299", "kB", 1000.0), Some(1_299_000));
        assert_eq!(bytes("2.5", "MiB", 1024.0), Some(2_621_440));
        assert_eq!(bytes("180", "k", 1024.0), Some(184_320));
        assert_eq!(bytes("0.0", "B", 1024.0), Some(0));
        assert_eq!(bytes("x", "B", 1024.0), None);
    }

    #[tokio::test]
    async fn a_host_without_apt_or_dnf_says_so_and_runs_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let runner = Arc::new(RecordingRunner::default());
        let name = || PackageName::try_from("jq".to_string()).unwrap();
        for answer in [
            updates(runner.clone(), dir.path()).await,
            sources(runner.clone(), dir.path()).await,
            show(runner.clone(), dir.path(), name()).await,
            search(runner.clone(), dir.path(), PackageQuery("jq".into())).await,
            simulate(runner.clone(), dir.path(), PackageChange::UpgradeAll {}).await,
        ] {
            let err = answer.unwrap_err();
            assert!(err.message.contains("no supported package manager"));
        }
        assert!(runner.calls().is_empty());
    }
}
