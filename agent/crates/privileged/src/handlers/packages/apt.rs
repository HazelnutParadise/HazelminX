//! apt (Debian, Ubuntu).

use super::*;
use hazelminx_protocol::packages::*;
use std::collections::HashMap;
use time::OffsetDateTime;

pub const APT_CACHE: &str = "/usr/bin/apt-cache";
pub const DPKG: &str = "/usr/bin/dpkg";
const MANAGER: PackageManager = PackageManager::Apt;
const LISTS: &str = "var/lib/apt/lists";
const TARGET_FORMAT: &str = "$(SITE)|$(RELEASE)|$(COMPONENT)|$(TRUSTED)|$(SOURCESENTRY)";

/// apt-get in a mode that only tells: `-s` or `--print-uris`. Settings of the
/// host's own that would change the answer are set back: a quieter output
/// hides sizes, and with `Assume-Yes` apt refuses to plan the removal of an
/// essential package.
fn telling(mode: &str) -> CommandSpec {
    [
        "quiet=1",
        "APT::Get::Assume-Yes=false",
        "Debug::NoLocking=1",
    ]
    .iter()
    .fold(CommandSpec::new(APT_GET).arg(mode), |s, o| {
        s.arg("-o").arg(o)
    })
}

fn cache(verb: &str) -> CommandSpec {
    CommandSpec::new(APT_CACHE).arg(verb)
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
struct Known {
    installed: Option<String>,
    candidate: Option<String>,
}

/// The versions of the packages with exactly these names. apt-cache treats a
/// name it does not know as a pattern, so its answer may hold others.
async fn known(
    runner: &dyn CommandRunner,
    names: &[&str],
) -> Result<HashMap<String, Known>, ActionError> {
    let mut spec = cache("policy").arg("--");
    for n in names {
        spec = spec.arg(n);
    }
    // Cut at the capture limit when a pattern matched thousands; the names
    // that are missing then are reported as unknown.
    let out = run(runner, spec).await?;
    if !out.success() {
        return Err(failed(APT_CACHE, &out));
    }
    let mut all = parse_policy(&out.stdout_lossy());
    all.retain(|n, _| names.contains(&n.as_str()));
    Ok(all)
}

fn parse_policy(text: &str) -> HashMap<String, Known> {
    let mut out: HashMap<String, Known> = HashMap::new();
    let mut at: Option<String> = None;
    for line in text.lines() {
        if !line.starts_with(' ') {
            at = line.strip_suffix(':').map(str::to_string);
            if let Some(n) = &at {
                out.insert(n.clone(), Known::default());
            }
            continue;
        }
        let Some(k) = at.as_ref().and_then(|n| out.get_mut(n)) else {
            continue;
        };
        let version = |v: &str| (v != "(none)").then(|| v.to_string());
        if let Some(v) = line.strip_prefix("  Installed: ") {
            k.installed = version(v.trim());
        } else if let Some(v) = line.strip_prefix("  Candidate: ") {
            k.candidate = version(v.trim());
        }
    }
    out
}

pub async fn search(
    runner: &dyn CommandRunner,
    query: &PackageQuery,
) -> Result<PackageSearch, ActionError> {
    let mut spec = cache("search").arg("--");
    for w in query.words() {
        // The words are patterns to apt-cache.
        spec = spec.arg(w.replace('.', "\\.").replace('+', "\\+"));
    }
    let out = run(runner, spec).await?;
    if !out.success() {
        return Err(failed(APT_CACHE, &out));
    }
    let text = out.stdout_lossy();
    let mut found: Vec<(&str, &str)> = text.lines().filter_map(|l| l.split_once(" - ")).collect();
    found.sort_by_cached_key(|(n, _)| rank(n, query));
    let more = out.truncated || found.len() > MAX_FOUND;
    found.truncate(MAX_FOUND);
    if found.is_empty() {
        return Ok(PackageSearch {
            manager: MANAGER,
            packages: vec![],
            more,
        });
    }
    let names: Vec<&str> = found.iter().map(|(n, _)| *n).collect();
    let known = known(runner, &names).await?;
    Ok(PackageSearch {
        manager: MANAGER,
        packages: found
            .iter()
            .map(|(name, summary)| {
                let k = known.get(*name).cloned().unwrap_or_default();
                PackageSummary {
                    name: name.to_string(),
                    summary: short(summary),
                    installed: k.installed,
                    candidate: k.candidate,
                }
            })
            .collect(),
        more,
    })
}

pub async fn show(runner: &dyn CommandRunner, name: &str) -> Result<PackageDetail, ActionError> {
    let k = known(runner, &[name])
        .await?
        .remove(name)
        .filter(|k| k.installed.is_some() || k.candidate.is_some())
        .ok_or_else(|| no_package(name, "does not exist on this host"))?;
    let fields = run_ok(
        runner,
        cache("show").arg("--no-all-versions").arg("--").arg(name),
    )
    .await?;
    let field = |key: &str| {
        fields
            .lines()
            .find_map(|l| l.strip_prefix(key)?.strip_prefix(": "))
            .map(str::trim)
    };
    let versions = run_ok(runner, cache("madison").arg("--").arg(name)).await?;
    Ok(PackageDetail {
        manager: MANAGER,
        package: PackageSummary {
            name: name.to_string(),
            summary: short(
                field("Description")
                    .or_else(|| field("Description-en"))
                    .unwrap_or_default(),
            ),
            installed: k.installed,
            candidate: k.candidate,
        },
        versions: versions
            .lines()
            .filter_map(|l| {
                let mut cols = l.split(" | ").map(str::trim);
                if cols.next()? != name {
                    return None;
                }
                Some(PackageVersion {
                    version: cols.next()?.to_string(),
                    source: public_source(cols.next()?),
                })
            })
            .take(MAX_LISTED)
            .collect(),
        depends: ["Pre-Depends", "Depends"]
            .iter()
            .filter_map(|k| field(k))
            .flat_map(|v| v.split(", "))
            .map(str::to_string)
            .take(MAX_LISTED)
            .collect(),
        installed_bytes: field("Installed-Size")
            .and_then(|v| v.parse::<u64>().ok())
            .and_then(|kib| kib.checked_mul(1024)),
    })
}

/// `https://u:p@host/debian trixie/main arm64 Packages` without the secret.
fn public_source(text: &str) -> String {
    match text.split_once(' ') {
        Some((url, rest)) => format!("{} {rest}", public_url(url)),
        None => public_url(text),
    }
}

pub async fn updates(
    runner: &dyn CommandRunner,
    sysroot: &Path,
) -> Result<PackageUpdates, ActionError> {
    let text = run_ok(
        runner,
        change_args(telling("-s"), &PackageChange::UpgradeAll {}),
    )
    .await?;
    Ok(PackageUpdates {
        manager: MANAGER,
        updates: parse_steps(&text)
            .into_iter()
            .filter_map(|s| {
                // A new package an update needs is not itself an update.
                let current = s.from?;
                Some(PackageUpdate {
                    reboot: super::usage::restarts_host(&s.name),
                    name: s.name,
                    current: Some(current),
                    candidate: s.to?,
                    security: s.sources.iter().any(|x| is_security(x)),
                    sources: s.sources,
                })
            })
            .collect(),
        lists_refreshed_at: refreshed_at(sysroot),
    })
}

/// `Debian-Security:13/stable-security`, `Ubuntu:24.04/noble-security`,
/// `UbuntuESM:24.04/noble-infra-security`: the suite says it.
fn is_security(source: &str) -> bool {
    source
        .rsplit_once('/')
        .is_some_and(|(_, suite)| suite.ends_with("-security"))
}

/// apt renames what it fetched into place, so its directories change on
/// every refresh. The files keep the time the server gave them.
fn refreshed_at(sysroot: &Path) -> Option<OffsetDateTime> {
    let lists = sysroot.join(LISTS);
    let fetched = std::fs::read_dir(&lists).ok()?.flatten().any(|e| {
        let n = e.file_name();
        let n = n.to_string_lossy();
        n.ends_with("Release")
    });
    if !fetched {
        return None;
    }
    [lists.clone(), lists.join("partial")]
        .iter()
        .filter_map(|p| p.metadata().ok()?.modified().ok())
        .max()
        .map(OffsetDateTime::from)
}

#[derive(Debug, PartialEq, Eq)]
struct Step {
    name: String,
    from: Option<String>,
    to: Option<String>,
    sources: Vec<String>,
}

/// `Inst name [current] (candidate source, source [arch]) []` and
/// `Remv name [current]`.
fn parse_steps(text: &str) -> Vec<Step> {
    text.lines()
        .filter_map(|line| {
            let (verb, rest) = line.split_once(' ')?;
            if verb != "Inst" && verb != "Remv" {
                return None;
            }
            let (name, tail) = rest.split_once(' ').unwrap_or((rest, ""));
            let (from, tail) = match tail.strip_prefix('[') {
                Some(t) => {
                    let (v, after) = t.split_once(']')?;
                    (Some(v.to_string()), after.trim_start())
                }
                None => (None, tail),
            };
            let (to, sources) = match (verb, tail.strip_prefix('(')) {
                ("Inst", inner) => {
                    let (inner, _) = inner?.split_once(')')?;
                    // The architecture ends it, with or without a source.
                    let inner = inner.rsplit_once(" [").map_or(inner, |(s, _)| s);
                    let (version, from) = inner.split_once(' ').unwrap_or((inner, ""));
                    (
                        Some(version.to_string()),
                        from.split(", ")
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                            .collect(),
                    )
                }
                _ => (None, vec![]),
            };
            Some(Step {
                name: name.to_string(),
                from,
                to,
                sources,
            })
        })
        .collect()
}

pub async fn sources(
    runner: &dyn CommandRunner,
    sysroot: &Path,
) -> Result<PackageSources, ActionError> {
    let targets = || CommandSpec::new(APT_GET).arg("indextargets");
    let finish = |s: CommandSpec| {
        s.arg("--format")
            .arg(TARGET_FORMAT)
            .arg("Created-By: Packages")
    };
    // Asked plainly, apt leaves out every source it has not fetched. Without
    // the release information it names them all, and says nothing of trust.
    let fetched = run_ok(runner, finish(targets())).await?;
    let all = run_ok(runner, finish(targets().arg("--no-release-info"))).await?;
    let fetched = fetched
        .lines()
        .map(Target::read)
        .collect::<Result<Vec<_>, _>>()?;
    let mut sources: Vec<PackageSource> = Vec::new();
    for line in all.lines() {
        let t = Target::read(line)?;
        let (file, at) = t.entry.rsplit_once(':').unwrap_or((t.entry, ""));
        let written = Entry::read(sysroot, file, at);
        let known = fetched.iter().find(|f| f.place() == t.place());
        let source = PackageSource {
            name: format!("{} {}", t.release, t.component).trim().to_string(),
            url: public_url(t.site),
            trust: match (&written, known) {
                // An entry that cannot be read is not vouched for.
                (None, _) => SourceTrust::Unverified,
                (Some(w), _) if w.trusted => SourceTrust::CheckOff,
                (_, None) => SourceTrust::NotFetched,
                (_, Some(f)) if f.trusted == "yes" => SourceTrust::Verified,
                _ => SourceTrust::Unverified,
            },
            keys: written.map(|w| w.keys).unwrap_or_default(),
            own: source::own(sysroot, MANAGER, file),
            file: file.to_string(),
        };
        // One line per architecture.
        if !sources.contains(&source) {
            sources.push(source);
        }
    }
    sources.truncate(MAX_LISTED);
    Ok(PackageSources {
        manager: MANAGER,
        sources,
    })
}

/// One line of [`TARGET_FORMAT`].
struct Target<'a> {
    site: &'a str,
    release: &'a str,
    component: &'a str,
    trusted: &'a str,
    /// The file and the place in it.
    entry: &'a str,
}

impl<'a> Target<'a> {
    fn read(line: &'a str) -> Result<Self, ActionError> {
        let cols: Vec<&str> = line.split('|').collect();
        let [site, release, component, trusted, entry] = cols[..] else {
            return Err(ActionError::new("apt-get described a source unexpectedly"));
        };
        // apt leaves a field it has no value for as it was written.
        let value = |v: &'a str| if v.starts_with("$(") { "" } else { v };
        Ok(Target {
            site,
            release: value(release),
            component: value(component),
            trusted: value(trusted),
            entry,
        })
    }

    fn place(&self) -> (&str, &str, &str, &str) {
        (self.site, self.release, self.component, self.entry)
    }
}

/// What a source's own entry says. apt reports a source with `trusted=yes`,
/// which turns the signature check off, exactly like a verified one, and
/// older versions do not report the keys; so the file is read.
struct Entry {
    trusted: bool,
    keys: Vec<String>,
}

impl Entry {
    /// `at` is a line number in a `.list` file and counts stanzas in a
    /// `.sources` file.
    fn read(sysroot: &Path, file: &str, at: &str) -> Option<Entry> {
        let at = at.parse::<usize>().ok()?.checked_sub(1)?;
        let text = std::fs::read_to_string(sysroot.join(file.trim_start_matches('/'))).ok()?;
        let options: Vec<(&str, &str)> = if file.ends_with(".sources") {
            stanzas(&text)
                .into_iter()
                .nth(at)?
                .into_iter()
                .filter_map(|l| l.split_once(':'))
                .collect()
        } else {
            text.lines()
                .nth(at)?
                .split_once('[')
                .and_then(|(_, r)| r.split_once(']'))
                .map_or("", |(o, _)| o)
                .split_whitespace()
                .filter_map(|o| o.split_once('='))
                .collect()
        };
        let get = |key: &str| {
            options
                .iter()
                .find(|(k, _)| k.trim().eq_ignore_ascii_case(key))
                .map_or("", |(_, v)| v.trim())
        };
        Some(Entry {
            trusted: matches!(
                get("trusted").to_ascii_lowercase().as_str(),
                "yes" | "true" | "1" | "on" | "with" | "enable"
            ),
            // A key written into the entry itself is not a file.
            keys: get("signed-by")
                .split([',', ' '])
                .filter(|k| k.starts_with('/'))
                .map(str::to_string)
                .collect(),
        })
    }
}

fn stanzas(text: &str) -> Vec<Vec<&str>> {
    let mut out: Vec<Vec<&str>> = vec![vec![]];
    for line in text.lines() {
        if line.trim().is_empty() {
            out.push(vec![]);
        } else if !line.starts_with('#') {
            out.last_mut().expect("never empty").push(line);
        }
    }
    out.retain(|s| !s.is_empty());
    out
}

/// Fetches the index of the one source set up in `entry`. Without
/// `List-Cleanup=0` apt would throw away the indexes of all others.
pub fn fetch_only(entry: &str) -> CommandSpec {
    [
        "quiet=1".to_string(),
        format!("Dir::Etc::sourcelist={entry}"),
        "Dir::Etc::sourceparts=/dev/null".into(),
        "APT::Get::List-Cleanup=0".into(),
        "APT::Update::Error-Mode=any".into(),
        "Acquire::AllowInsecureRepositories=false".into(),
        "Acquire::AllowWeakRepositories=false".into(),
        "Acquire::AllowDowngradeToInsecureRepositories=false".into(),
        "Acquire::Retries=1".into(),
        "Acquire::https::Timeout=30".into(),
    ]
    .iter()
    .fold(CommandSpec::new(APT_GET).arg("update"), |s, o| {
        s.arg("-o").arg(o)
    })
}

/// The real run (ticket 021.2). What the host's own settings may allow
/// beyond the approved plan is set back, and a settings file the
/// administrator edited stays in use.
pub fn doing(change: &PackageChange, removes_nothing: bool) -> CommandSpec {
    let mut spec = CommandSpec::new(APT_GET)
        .env("DEBIAN_FRONTEND", "noninteractive")
        .env("UCF_FORCE_CONFFOLD", "1")
        .env("APT_LISTCHANGES_FRONTEND", "none")
        // It would restart services nobody approved a restart of.
        .env("NEEDRESTART_SUSPEND", "1")
        .arg("-y");
    for o in [
        "quiet=1",
        // The executor waits itself, and works the change out again after.
        "DPkg::Lock::Timeout=0",
        "Dpkg::Options::=--refuse-confnew",
        "Dpkg::Options::=--force-confdef",
        "Dpkg::Options::=--force-confold",
        "APT::Get::Assume-No=false",
        "APT::Get::Force-Yes=false",
        "APT::Get::AllowUnauthenticated=false",
        "APT::Get::Allow-Downgrades=false",
        "APT::Get::Allow-Remove-Essential=false",
        "APT::Get::Allow-Change-Held-Packages=false",
        "APT::Get::Simulate=false",
        "APT::Get::Download-Only=false",
    ] {
        spec = spec.arg("-o").arg(o);
    }
    if removes_nothing {
        spec = spec.arg("--no-remove");
    }
    change_args(spec, change)
}

/// The arguments of a change, the same for its simulation and for the real
/// run.
fn change_args(spec: CommandSpec, change: &PackageChange) -> CommandSpec {
    let named = |spec: CommandSpec, names: &PackageNames| {
        names.iter().fold(spec.arg("--"), |s, n| s.arg(n))
    };
    match change {
        PackageChange::Install { names } => named(spec.arg("install"), names),
        PackageChange::Upgrade { names } => named(spec.arg("install").arg("--only-upgrade"), names),
        PackageChange::UpgradeAll {} => spec.arg("upgrade").arg("--with-new-pkgs"),
        PackageChange::Remove { names } => named(spec.arg("remove"), names),
    }
}

pub async fn simulate(
    runner: &dyn CommandRunner,
    change: &PackageChange,
) -> Result<PackageSimulation, ActionError> {
    if let PackageChange::Install { names }
    | PackageChange::Upgrade { names }
    | PackageChange::Remove { names } = change
    {
        let list: Vec<&str> = names.iter().collect();
        let known = known(runner, &list).await?;
        for n in list {
            let k = known.get(n).cloned().unwrap_or_default();
            match change {
                PackageChange::Install { .. } if k.candidate.is_none() => {
                    return Err(no_package(n, "is in none of the host's sources"));
                }
                PackageChange::Upgrade { .. } | PackageChange::Remove { .. }
                    if k.installed.is_none() =>
                {
                    return Err(no_package(n, "is not installed"));
                }
                _ => {}
            }
        }
    }
    let text = run_ok(runner, change_args(telling("-s"), change)).await?;
    let (mut install, mut upgrade, mut remove) = (vec![], vec![], vec![]);
    for s in parse_steps(&text) {
        let one = step(&s.name, s.from, s.to);
        match (&one.from, &one.to) {
            (_, None) => remove.push(one),
            (None, Some(_)) => install.push(one),
            (Some(_), Some(_)) => upgrade.push(one),
        }
    }
    let (download_bytes, disk_bytes) =
        if install.is_empty() && upgrade.is_empty() && remove.is_empty() {
            (Some(0), Some(0))
        } else {
            // Prints addresses and sizes and ends; it has no question to
            // answer.
            let spec = telling("--print-uris");
            // The plan above stands without its size.
            match run_ok(runner, change_args(spec, change)).await {
                Ok(text) => sizes(&text),
                Err(_) => (None, None),
            }
        };
    Ok(PackageSimulation {
        manager: MANAGER,
        essential: essential(&text),
        install,
        upgrade,
        remove,
        download_bytes,
        disk_bytes,
        // Filled in by the caller: carrying out the change does not need them.
        services: None,
        reboot: vec![],
        refusal: None,
    })
}

/// The names below apt's warning about essential packages.
fn essential(text: &str) -> Vec<String> {
    text.lines()
        .skip_while(|l| !l.starts_with("WARNING: The following essential packages"))
        .skip(1)
        .skip_while(|l| !l.starts_with(' '))
        .take_while(|l| l.starts_with(' '))
        .flat_map(str::split_whitespace)
        // `libfoo (due to bar)` names the cause as well.
        .scan(false, |inside, w| {
            let skip = *inside || w.starts_with('(');
            *inside = skip && !w.ends_with(')');
            Some((!skip).then(|| w.to_string()))
        })
        .flatten()
        .collect()
}

/// Download size from the listed files, disk change from apt's sentence.
fn sizes(text: &str) -> (Option<u64>, Option<i64>) {
    let mut download = Some(0u64);
    let mut disk = None;
    for line in text.lines() {
        if line.starts_with('\'') {
            let size = line.split_whitespace().nth(2).and_then(|s| s.parse().ok());
            download = download
                .zip(size)
                .and_then(|(a, b): (u64, u64)| a.checked_add(b));
        } else if let Some(rest) = line.strip_prefix("After this operation, ") {
            let mut words = rest.split_whitespace();
            disk = words
                .next()
                .zip(words.next())
                .and_then(|(n, u)| bytes(n, u, 1000.0))
                .and_then(|b| i64::try_from(b).ok())
                .map(|b| if rest.contains("freed") { -b } else { b });
        }
    }
    (download, disk)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::{RecordingRunner, output};

    fn change(v: serde_json::Value) -> PackageChange {
        serde_json::from_value(v).unwrap()
    }

    const POLICY_JQ: &str = "jq:\n  Installed: (none)\n  Candidate: 1.7.1-6+deb13u4\n  Version table:\n     1.7.1-6+deb13u4 500\n";

    #[test]
    fn steps_as_apt_writes_them() {
        let text = "Reading package lists...\n\
Inst libc6 [2.41-12] (2.41-12+deb13u6 Debian-Security:13/stable-security [arm64]) []\n\
Inst jq (1.7.1-6 Debian:13.8/stable, Debian-Security:13/stable-security [arm64])\n\
Inst local (1.0 [all])\n\
Remv tzdata [2025b-4]\n\
Conf libc6 (2.41-12+deb13u6 Debian-Security:13/stable-security [arm64])\n";
        let s = parse_steps(text);
        assert_eq!(s.len(), 4);
        assert_eq!(s[0].from.as_deref(), Some("2.41-12"));
        assert_eq!(s[0].to.as_deref(), Some("2.41-12+deb13u6"));
        assert_eq!(s[0].sources, ["Debian-Security:13/stable-security"]);
        assert_eq!(s[1].sources.len(), 2);
        assert_eq!((s[2].to.as_deref(), s[2].sources.len()), (Some("1.0"), 0));
        assert_eq!((s[3].from.as_deref(), &s[3].to), (Some("2025b-4"), &None));
    }

    #[test]
    fn security_is_the_suite_not_the_name() {
        for yes in [
            "Debian-Security:13/stable-security",
            "Ubuntu:24.04/noble-security",
            "UbuntuESMApps:24.04/noble-apps-security",
        ] {
            assert!(is_security(yes), "{yes}");
        }
        for no in [
            "Debian:13.8/stable",
            "Security-Tools:1/stable",
            "x-security",
        ] {
            assert!(!is_security(no), "{no}");
        }
    }

    #[tokio::test]
    async fn updates_need_no_package_name_to_know_security() {
        let dir = tempfile::tempdir().unwrap();
        let runner = RecordingRunner::with_replies([output(
            0,
            "Inst security-notes [1] (2 Debian:13.8/stable [all])\n\
Inst libc6 [2.41-12] (2.41-12+deb13u6 Debian-Security:13/stable-security [arm64])\n\
Inst linux-image-6.12.2 (6.12.2 Debian:13.8/stable [arm64])\n",
        )]);
        let u = updates(&runner, dir.path()).await.unwrap();
        assert_eq!(u.updates.len(), 2, "a new kernel package is not an update");
        assert!(!u.updates[0].security);
        assert!(u.updates[1].security);
        assert!(!u.updates[0].reboot && u.updates[1].reboot);
        assert_eq!(u.lists_refreshed_at, None);
        let args = &runner.calls()[0].args;
        assert_eq!(args[0], "-s");
        assert!(args.iter().any(|a| a == "APT::Get::Assume-Yes=false"));
        assert!(args.ends_with(&["upgrade", "--with-new-pkgs"].map(std::ffi::OsString::from)));
    }

    #[tokio::test]
    async fn a_name_apt_reads_as_a_pattern_is_refused() {
        // `apt-get remove jq+` installs jq; `libonig.` matches others.
        for name in ["jq+", "libonig."] {
            for op in ["install", "remove", "upgrade"] {
                let runner = RecordingRunner::with_replies([output(0, POLICY_JQ)]);
                let c = change(serde_json::json!({"op": op, "names": [name]}));
                assert!(simulate(&runner, &c).await.is_err(), "{op} {name}");
                assert_eq!(runner.calls().len(), 1, "{op} {name}: apt-get was run");
            }
        }
        // A virtual package has no version of its own.
        let runner = RecordingRunner::with_replies([output(
            0,
            "mail-transport-agent:\n  Installed: (none)\n  Candidate: (none)\n",
        )]);
        let c = change(serde_json::json!({"op": "install", "names": ["mail-transport-agent"]}));
        assert!(simulate(&runner, &c).await.is_err());
    }

    #[tokio::test]
    async fn a_simulation_never_asks_a_question() {
        let runner = RecordingRunner::with_replies([
            output(0, POLICY_JQ),
            output(0, "Inst jq (1.7.1-6+deb13u4 Debian:13.8/stable [arm64])\n"),
            output(
                0,
                "Need to get 411 kB of archives.\nAfter this operation, 1299 kB of additional disk space will be used.\n'http://x/a.deb' a.deb 180512 MD5Sum:1\n'http://x/b.deb' b.deb 151980 MD5Sum:2\n",
            ),
        ]);
        let c = change(serde_json::json!({"op": "install", "names": ["jq"]}));
        let s = simulate(&runner, &c).await.unwrap();
        assert_eq!(
            s.install,
            [step("jq", None, Some("1.7.1-6+deb13u4".into()))]
        );
        assert_eq!(s.download_bytes, Some(332_492));
        assert_eq!(s.disk_bytes, Some(1_299_000));
        for call in runner.calls().iter().skip(1) {
            let has = |a: &str| call.args.iter().any(|x| x == a);
            assert!(has("-s") || has("--print-uris"), "{:?}", call.args);
            assert!(!has("--assume-no") && !has("-y"), "{:?}", call.args);
        }
    }

    #[tokio::test]
    async fn a_plan_without_its_size_is_still_a_plan() {
        let runner = RecordingRunner::with_replies([
            output(0, "bash:\n  Installed: 5.2\n  Candidate: 5.2\n"),
            output(
                0,
                "WARNING: The following essential packages will be removed.\nx\n  bash\nRemv bash [5.2]\n",
            ),
            output(100, ""),
        ]);
        let c = change(serde_json::json!({"op": "remove", "names": ["bash"]}));
        let s = simulate(&runner, &c).await.unwrap();
        assert_eq!(s.essential, ["bash"]);
        assert_eq!((s.download_bytes, s.disk_bytes), (None, None));
    }

    #[test]
    fn essential_packages_and_freed_space() {
        let text = "The following packages will be REMOVED:\n  bash\nWARNING: The following essential packages will be removed.\nThis should NOT be done unless you know exactly what you are doing!\n  bash libc6 (due to bash) dash\n0 upgraded, 0 newly installed, 1 to remove.\nRemv bash [5.2]\n";
        assert_eq!(essential(text), ["bash", "libc6", "dash"]);
        assert!(essential("Remv jq [1]\n").is_empty());
        assert_eq!(
            sizes("After this operation, 1390 kB disk space will be freed.\n"),
            (Some(0), Some(-1_390_000))
        );
    }

    #[tokio::test]
    async fn a_source_marked_trusted_is_not_called_verified() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path().join("etc/apt/sources.list.d");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(
            d.join("x.list"),
            "# mine\ndeb [arch=arm64 trusted=yes] http://a/debian sid main\n\
deb [signed-by=/k/b.gpg] http://b/debian sid main\ndeb http://new/debian sid main\n",
        )
        .unwrap();
        std::fs::write(
            d.join("y.sources"),
            "# a comment block\n\nTypes: deb\nURIs: http://c\nSigned-By: /k/c.gpg\n\n\nTypes: deb\nURIs: http://d\nTrusted: Yes\n",
        )
        .unwrap();
        let l = |site: &str, trusted: &str, entry: &str| {
            format!("{site}|sid|main|{trusted}|/etc/apt/sources.list.d/{entry}\n")
        };
        let entries = [
            ("http://a/debian", "yes", "x.list:2"),
            ("http://bob:pw@b/debian", "yes", "x.list:3"),
            ("http://bob:pw@b/debian", "yes", "x.list:3"),
            ("http://c", "yes", "y.sources:1"),
            ("http://d", "yes", "y.sources:2"),
            ("http://e", "no", "x.list:3"),
            ("http://f", "yes", "gone.list:1"),
        ];
        let fetched: String = entries.iter().map(|(s, t, e)| l(s, t, e)).collect();
        let all: String = entries
            .iter()
            .map(|(s, _, e)| l(s, "$(TRUSTED)", e))
            .chain([l("http://new/debian", "$(TRUSTED)", "x.list:4")])
            .collect();
        let runner = RecordingRunner::with_replies([output(0, &fetched), output(0, &all)]);
        let s = sources(&runner, dir.path()).await.unwrap().sources;
        let trust: Vec<_> = s.iter().map(|s| (s.url.as_str(), s.trust)).collect();
        use SourceTrust::*;
        assert_eq!(
            trust,
            [
                ("http://a/debian", CheckOff),
                ("http://b/debian", Verified),
                ("http://c", Verified),
                ("http://d", CheckOff),
                ("http://e", Unverified),
                ("http://f", Unverified),
                ("http://new/debian", NotFetched),
            ]
        );
        assert_eq!(s[1].keys, ["/k/b.gpg"]);
        assert_eq!(s[2].keys, ["/k/c.gpg"]);
    }

    #[tokio::test]
    async fn a_search_puts_the_exact_name_first_and_escapes_patterns() {
        let runner = RecordingRunner::with_replies([
            output(
                0,
                "libjq1 - lib\ngojq - go\njq - json - tool\njqp - tui\nzz - uses jq\n",
            ),
            output(0, POLICY_JQ),
        ]);
        let s = search(&runner, &PackageQuery::try_from("jq".to_string()).unwrap())
            .await
            .unwrap();
        let names: Vec<_> = s.packages.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["jq", "jqp", "gojq", "libjq1", "zz"]);
        assert_eq!(s.packages[0].summary, "json - tool");
        assert_eq!(s.packages[0].candidate.as_deref(), Some("1.7.1-6+deb13u4"));
        let runner = RecordingRunner::with_replies([output(0, "")]);
        search(
            &runner,
            &PackageQuery::try_from("g++ v1.2".to_string()).unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(
            runner.calls()[0].args,
            ["search", "--", "g\\+\\+", "v1\\.2"].map(std::ffi::OsString::from)
        );
    }
}
