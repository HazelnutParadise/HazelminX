//! dnf 4 (RHEL, Rocky, Alma) and dnf 5 (Fedora).

use super::*;
use hazelminx_protocol::packages::*;
use std::collections::{BTreeMap, HashMap, HashSet};

const MANAGER: PackageManager = PackageManager::Dnf;
/// dnf 4 ends every record with a newline of its own as well; empty lines
/// are skipped.
const ROW: &str = "%{name}|%{evr}|%{arch}|%{repoid}|%{installsize}|%{summary}\n";

#[derive(Debug, Clone, PartialEq, Eq)]
struct Row {
    name: String,
    evr: String,
    arch: String,
    repo: String,
    installed_bytes: Option<u64>,
    summary: String,
}

/// Every dnf command here says no to whatever dnf may ask. With the host's
/// own `assumeyes`, even a query would accept a source's new signing key.
fn dnf() -> CommandSpec {
    [
        "--assumeno",
        "--setopt=assumeyes=0",
        "--setopt=defaultyes=0",
    ]
    .iter()
    .fold(CommandSpec::new(DNF), |s, a| s.arg(a))
}

fn query() -> CommandSpec {
    dnf().arg("-q").arg("repoquery")
}

async fn rows(runner: &dyn CommandRunner, spec: CommandSpec) -> Result<Vec<Row>, ActionError> {
    Ok(parse_rows(
        &run_ok(runner, spec.arg("--queryformat").arg(ROW)).await?,
    ))
}

fn parse_rows(text: &str) -> Vec<Row> {
    text.lines()
        .filter_map(|l| {
            let mut c = l.splitn(6, '|');
            Some(Row {
                name: c.next()?.to_string(),
                evr: c.next()?.trim_start_matches("0:").to_string(),
                arch: c.next()?.to_string(),
                repo: c.next()?.to_string(),
                installed_bytes: c.next()?.parse().ok(),
                summary: c.next()?.to_string(),
            })
        })
        .collect()
}

/// The newest version of every package that matches `patterns`, and the
/// installed ones. dnf matches architectures, versions and file names too,
/// so the caller compares the names.
async fn both(
    runner: &dyn CommandRunner,
    patterns: &[String],
) -> Result<(Vec<Row>, HashMap<String, Row>), ActionError> {
    let with = |spec: CommandSpec| patterns.iter().fold(spec, |s, p| s.arg(p));
    let available = rows(runner, with(query().arg("--latest-limit=1"))).await?;
    let installed = rows(runner, with(query().arg("--installed"))).await?;
    Ok((
        available,
        installed.into_iter().map(|r| (r.name.clone(), r)).collect(),
    ))
}

pub async fn search(
    runner: &dyn CommandRunner,
    search: &PackageQuery,
) -> Result<PackageSearch, ActionError> {
    let first = search.words().next().unwrap_or_default();
    let (available, installed) = both(runner, &[format!("*{first}*")]).await?;
    let mut found: BTreeMap<(u8, String), PackageSummary> = BTreeMap::new();
    let installed_only = installed.values().map(|r| (r, false));
    for (r, offered) in installed_only.chain(available.iter().map(|r| (r, true))) {
        let lower = r.name.to_lowercase();
        if !search.words().all(|w| lower.contains(&w.to_lowercase())) {
            continue;
        }
        let p = found
            .entry(rank(&r.name, search))
            .or_insert_with(|| PackageSummary {
                name: r.name.clone(),
                summary: short(&r.summary),
                installed: installed.get(&r.name).map(|i| i.evr.clone()),
                candidate: None,
            });
        if offered {
            p.candidate = Some(r.evr.clone());
        }
    }
    Ok(PackageSearch {
        manager: MANAGER,
        more: found.len() > MAX_FOUND,
        packages: found.into_values().take(MAX_FOUND).collect(),
    })
}

pub async fn show(runner: &dyn CommandRunner, name: &str) -> Result<PackageDetail, ActionError> {
    let (mut available, installed) = both(runner, &[name.to_string()]).await?;
    available.retain(|r| r.name == name);
    let installed = installed.get(name);
    let newest = available
        .first()
        .or(installed)
        .ok_or_else(|| no_package(name, "does not exist on this host"))?;
    let mut offered = rows(runner, query().arg(name)).await?;
    offered.retain(|r| r.name == name);
    let mut needs = query().arg("--requires");
    needs = if available.is_empty() {
        needs.arg("--installed")
    } else {
        needs.arg("--latest-limit=1")
    };
    let needs = run_ok(runner, needs.arg(name)).await?;
    Ok(PackageDetail {
        manager: MANAGER,
        package: PackageSummary {
            name: name.to_string(),
            summary: short(&newest.summary),
            installed: installed.map(|r| r.evr.clone()),
            candidate: available.first().map(|r| r.evr.clone()),
        },
        installed_bytes: newest.installed_bytes,
        versions: offered
            .into_iter()
            .take(MAX_LISTED)
            .map(|r| PackageVersion {
                version: r.evr,
                source: r.repo,
            })
            .collect(),
        depends: needs
            .lines()
            .filter(|l| !l.trim().is_empty())
            .take(MAX_LISTED)
            .map(|l| l.trim().to_string())
            .collect(),
    })
}

pub async fn updates(runner: &dyn CommandRunner) -> Result<PackageUpdates, ActionError> {
    let newest = rows(runner, query().arg("--upgrades").arg("--latest-limit=1")).await?;
    if newest.is_empty() {
        return Ok(PackageUpdates {
            manager: MANAGER,
            updates: vec![],
            lists_refreshed_at: None,
        });
    }
    // Without the limit: the fix may be in a version between the installed
    // one and the newest.
    let fixes: HashSet<(String, String)> =
        rows(runner, query().arg("--upgrades").arg("--security"))
            .await?
            .into_iter()
            .map(|r| (r.name, r.arch))
            .collect();
    let installed: HashMap<(String, String), String> = rows(runner, query().arg("--installed"))
        .await?
        .into_iter()
        .map(|r| ((r.name, r.arch), r.evr))
        .collect();
    Ok(PackageUpdates {
        manager: MANAGER,
        updates: newest
            .into_iter()
            .map(|r| {
                let key = (r.name, r.arch);
                PackageUpdate {
                    current: installed.get(&key).cloned(),
                    security: fixes.contains(&key),
                    reboot: super::usage::restarts_host(&key.0),
                    name: key.0,
                    candidate: r.evr,
                    sources: vec![r.repo],
                }
            })
            .collect(),
        lists_refreshed_at: None,
    })
}

#[derive(serde::Deserialize)]
struct Repo {
    name: String,
    repo_file_path: String,
    base_url: Vec<String>,
    metalink: String,
    mirrorlist: String,
    gpg_key: Vec<String>,
    pkg_gpgcheck: bool,
    #[serde(default)]
    repo_gpgcheck: bool,
}

pub async fn sources(
    runner: &dyn CommandRunner,
    sysroot: &Path,
) -> Result<PackageSources, ActionError> {
    // Only dnf 5 answers in JSON; it knows its own defaults best.
    let out = run(runner, dnf().arg("repo").arg("info").arg("--json")).await?;
    let sources = match serde_json::from_slice::<Vec<Repo>>(&out.stdout) {
        Ok(repos) if out.success() => repos
            .into_iter()
            .map(|r| PackageSource {
                url: address(r.base_url.first(), &r.metalink, &r.mirrorlist),
                name: r.name,
                trust: trust(r.pkg_gpgcheck || r.repo_gpgcheck),
                keys: r.gpg_key.iter().map(|k| public_url(k)).collect(),
                own: source::own(sysroot, MANAGER, &r.repo_file_path),
                file: r.repo_file_path,
            })
            .take(MAX_LISTED)
            .collect(),
        _ => from_files(sysroot)?,
    };
    Ok(PackageSources {
        manager: MANAGER,
        sources,
    })
}

/// dnf checks the packages of a source, or its index, which holds their
/// digests; or neither.
fn trust(checked: bool) -> SourceTrust {
    if checked {
        SourceTrust::Verified
    } else {
        SourceTrust::CheckOff
    }
}

fn address(base: Option<&String>, metalink: &str, mirrors: &str) -> String {
    public_url(match base {
        Some(b) => b,
        None if !metalink.is_empty() => metalink,
        None => mirrors,
    })
}

/// dnf 4: the enabled sources of `/etc/yum.repos.d`, with the `gpgcheck` of
/// `dnf.conf` where a source sets none.
fn from_files(sysroot: &Path) -> Result<Vec<PackageSource>, ActionError> {
    let main = std::fs::read_to_string(sysroot.join("etc/dnf/dnf.conf")).unwrap_or_default();
    // dnf 4's own default is not to check.
    let main = ini(&main);
    let by_default = |k: &str| {
        main.iter()
            .find(|(s, _)| s == "main")
            .and_then(|(_, f)| f.get(k))
            .is_some_and(|v| on(v))
    };
    let dir = "etc/yum.repos.d";
    let mut files: Vec<_> = std::fs::read_dir(sysroot.join(dir))
        .map_err(|e| ActionError::new(format!("read /{dir}: {e}")))?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "repo"))
        .collect();
    files.sort();
    let release = std::fs::read_to_string(sysroot.join("etc/os-release")).unwrap_or_default();
    let release = release
        .lines()
        .find_map(|l| l.strip_prefix("VERSION_ID="))
        .map(|v| v.trim_matches('"').split('.').next().unwrap_or_default())
        .filter(|v| !v.is_empty());
    // The two variables sources use in what a person reads.
    let filled = |text: &str| {
        let text = text.replace("$basearch", std::env::consts::ARCH);
        match release {
            Some(r) => text.replace("$releasever", r),
            None => text,
        }
    };
    let mut out = Vec::new();
    for path in files {
        let file = format!(
            "/{dir}/{}",
            path.file_name().unwrap_or_default().to_string_lossy()
        );
        let text = std::fs::read_to_string(&path)
            .map_err(|e| ActionError::new(format!("read {file}: {e}")))?;
        for (id, f) in ini(&text) {
            if id == "main" || f.get("enabled").is_some_and(|v| !on(v)) {
                continue;
            }
            let get = |k: &str| f.get(k).map(String::as_str).unwrap_or_default();
            let base = get("baseurl").split([' ', ',']).next().map(str::to_string);
            out.push(PackageSource {
                url: filled(&address(
                    base.filter(|b| !b.is_empty()).as_ref(),
                    get("metalink"),
                    get("mirrorlist"),
                )),
                trust: trust(
                    ["gpgcheck", "repo_gpgcheck"]
                        .iter()
                        .any(|k| f.get(*k).map_or_else(|| by_default(k), |v| on(v))),
                ),
                keys: get("gpgkey")
                    .split([' ', ','])
                    .filter(|k| !k.is_empty())
                    .map(public_url)
                    .collect(),
                name: match get("name") {
                    "" => id,
                    n => filled(n),
                },
                own: source::own(sysroot, MANAGER, &file),
                file: file.clone(),
            });
        }
    }
    out.truncate(MAX_LISTED);
    Ok(out)
}

fn on(v: &str) -> bool {
    matches!(
        v.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

/// Sections in order. A line that starts with a space continues the value
/// above it.
fn ini(text: &str) -> Vec<(String, HashMap<String, String>)> {
    let mut out: Vec<(String, HashMap<String, String>)> = Vec::new();
    let mut key = String::new();
    for line in text.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') || t.starts_with(';') {
            continue;
        }
        if let Some(s) = t.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            out.push((s.to_string(), HashMap::new()));
            key.clear();
            continue;
        }
        let Some((_, fields)) = out.last_mut() else {
            continue;
        };
        if line.starts_with([' ', '\t']) && !key.is_empty() {
            let v = fields.entry(key.clone()).or_default();
            v.push(' ');
            v.push_str(t);
        } else if let Some((k, v)) = t.split_once('=') {
            key = k.trim().to_ascii_lowercase();
            fields.insert(key.clone(), v.trim().to_string());
        }
    }
    out
}

/// The arguments of a change, the same for its simulation and for the real
/// run.
fn verb_and_names(change: &PackageChange) -> (&'static str, Option<&PackageNames>) {
    match change {
        PackageChange::Install { names } => ("install", Some(names)),
        PackageChange::Upgrade { names } => ("upgrade", Some(names)),
        PackageChange::UpgradeAll {} => ("upgrade", None),
        PackageChange::Remove { names } => ("remove", Some(names)),
    }
}

/// Reads the index of this one source afresh, and fails when it cannot.
pub fn fetch_only(id: &str) -> CommandSpec {
    [
        "-y".to_string(),
        "--refresh".into(),
        "--disablerepo=*".into(),
        format!("--enablerepo={id}"),
        format!("--setopt={id}.skip_if_unavailable=0"),
        "--setopt=exit_on_lock=1".into(),
        "--setopt=retries=2".into(),
        "--setopt=timeout=30".into(),
        "makecache".into(),
    ]
    .iter()
    .fold(CommandSpec::new(DNF), |s, a| s.arg(a))
}

/// The real run (ticket 021.2). It keeps to the package lists the
/// simulation just used. `-y` also accepts the signing key a source is set
/// up with; the source was set up by an administrator.
pub fn doing(change: &PackageChange) -> CommandSpec {
    let (verb, names) = verb_and_names(change);
    let spec = [
        "-y",
        "--setopt=metadata_expire=-1",
        "--setopt=exit_on_lock=1",
        "--setopt=protect_running_kernel=1",
        verb,
    ]
    .iter()
    .fold(CommandSpec::new(DNF), |s, a| s.arg(a));
    names
        .iter()
        .flat_map(|n| n.iter())
        .fold(spec, |s, n| s.arg(n))
}

pub async fn simulate(
    runner: &dyn CommandRunner,
    change: &PackageChange,
) -> Result<PackageSimulation, ActionError> {
    let (verb, names) = verb_and_names(change);
    let list: Vec<String> = names
        .iter()
        .flat_map(|n| n.iter())
        .map(str::to_string)
        .collect();
    let mut installed = HashMap::new();
    if !list.is_empty() {
        let (available, have) = both(runner, &list).await?;
        for n in &list {
            let offered = available.iter().any(|r| r.name == *n);
            match change {
                PackageChange::Install { .. } if !offered => {
                    return Err(no_package(n, "is in none of the host's sources"));
                }
                PackageChange::Upgrade { .. } | PackageChange::Remove { .. }
                    if !have.contains_key(n) =>
                {
                    return Err(no_package(n, "is not installed"));
                }
                _ => {}
            }
        }
        installed = have;
    }
    // `test` would keep even an accepted run from installing.
    let spec = ["--setopt=tsflags=test", verb]
        .iter()
        .chain(list.iter().map(String::as_str).collect::<Vec<_>>().iter())
        .fold(dnf(), |s, a| s.arg(a));
    let out = run(runner, spec).await?;
    let text = out.stdout_lossy();
    if out.truncated {
        return Err(ActionError::new("dnf answered too much"));
    }
    // dnf ends with 1 both when it answered itself "no" and when it failed.
    // Only a finished answer has the summary.
    let planned = text.lines().any(|l| l.starts_with("Transaction Summary"));
    if !planned && !out.success() {
        return Err(failed(DNF, &out));
    }
    let mut table = if planned {
        parse_table(&text)?
    } else {
        Table::default()
    };
    if table.upgrade.iter().any(|s| s.from.is_none()) && installed.is_empty() {
        installed = rows(runner, query().arg("--installed"))
            .await?
            .into_iter()
            .map(|r| (r.name.clone(), r))
            .collect();
    }
    for s in &mut table.upgrade {
        if s.from.is_none() {
            s.from = installed.get(&s.name).map(|r| r.evr.clone());
        }
    }
    let (mut download_bytes, disk_bytes) = if planned {
        sizes(&format!("{text}\n{}", out.stderr_lossy()))
    } else {
        (Some(0), Some(0))
    };
    if table.install.is_empty() && table.upgrade.is_empty() {
        download_bytes = Some(0);
    }
    Ok(PackageSimulation {
        manager: MANAGER,
        install: table.install,
        upgrade: table.upgrade,
        remove: table.remove,
        // dnf refuses to remove what the distribution protects.
        essential: vec![],
        download_bytes,
        disk_bytes,
        // Filled in by the caller: carrying out the change does not need them.
        services: None,
        reboot: vec![],
        refusal: None,
    })
}

#[derive(Debug, Default)]
struct Table {
    install: Vec<PackageStep>,
    upgrade: Vec<PackageStep>,
    remove: Vec<PackageStep>,
}

#[derive(Clone, Copy, PartialEq)]
enum Section {
    Install,
    Change,
    Remove,
    Ignored,
}

/// The transaction table: a heading without a leading space, then one
/// package per line with one leading space. dnf 4 wraps a long row onto a
/// line with more spaces. A heading nobody here knows is an error: a change
/// must not be shown with a part left out.
fn parse_table(text: &str) -> Result<Table, ActionError> {
    let mut t = Table::default();
    let mut section = None;
    let mut row: Vec<&str> = Vec::new();
    for line in text.lines() {
        if line.starts_with("Transaction Summary") {
            break;
        }
        if line.starts_with(' ') && section.is_some() {
            let words: Vec<&str> = line.split_whitespace().collect();
            if words.first() == Some(&"replacing") {
                flush(&mut t, section, &mut row)?;
                replaced(&mut t, &words[1..])?;
            } else if line.starts_with("  ") {
                row.extend(words);
            } else {
                flush(&mut t, section, &mut row)?;
                row = words;
            }
            continue;
        }
        flush(&mut t, section, &mut row)?;
        let Some(heading) = line.strip_suffix(':') else {
            continue;
        };
        section = Some(match heading {
            h if h.starts_with("Installing") => Section::Install,
            h if h.starts_with("Upgrading")
                || h.starts_with("Downgrading")
                || h.starts_with("Reinstalling") =>
            {
                Section::Change
            }
            h if h.starts_with("Removing") => Section::Remove,
            h if h.starts_with("Skipping") => Section::Ignored,
            // dnf 5 prints progress before the first heading.
            "Updating and loading repositories" => continue,
            h => {
                return Err(ActionError::new(format!(
                    "dnf plans a change HazelminX does not know: {h}"
                )));
            }
        });
    }
    flush(&mut t, section, &mut row)?;
    Ok(t)
}

/// A row is `name arch version repository size`.
fn flush(t: &mut Table, section: Option<Section>, row: &mut Vec<&str>) -> Result<(), ActionError> {
    let words = std::mem::take(row);
    if words.is_empty() || section == Some(Section::Ignored) {
        return Ok(());
    }
    let [name, _arch, version, _repo, ..] = words[..] else {
        return Err(ActionError::new(format!(
            "dnf wrote a row HazelminX cannot read: {}",
            words.join(" ")
        )));
    };
    let v = Some(version.to_string());
    match section {
        Some(Section::Install) => t.install.push(step(name, None, v)),
        Some(Section::Change) => t.upgrade.push(step(name, None, v)),
        Some(Section::Remove) => t.remove.push(step(name, v, None)),
        _ => {}
    }
    Ok(())
}

/// dnf 5: `replacing name arch version ...`; dnf 4: `replacing name.arch
/// version`. The same name is the old version of the row above; another name
/// is a package that goes away.
fn replaced(t: &mut Table, words: &[&str]) -> Result<(), ActionError> {
    let (name, version) = match words {
        [name, _arch, version, _, ..] => (*name, *version),
        [name, version] => (name.rsplit_once('.').map_or(*name, |(n, _)| n), *version),
        _ => {
            return Err(ActionError::new(format!(
                "dnf wrote a row HazelminX cannot read: replacing {}",
                words.join(" ")
            )));
        }
    };
    let version = Some(version.to_string());
    match t.upgrade.last_mut() {
        Some(last) if last.name == name => last.from = version,
        _ => t.remove.push(step(name, version, None)),
    }
    Ok(())
}

fn sizes(text: &str) -> (Option<u64>, Option<i64>) {
    let size = |rest: &str| {
        let mut w = rest.split_whitespace();
        let number = w.next()?;
        bytes(number, w.next().unwrap_or("").trim_end_matches('.'), 1024.0)
    };
    let signed = |b: u64| i64::try_from(b).ok();
    let (mut download, mut disk) = (None, None);
    for line in text.lines() {
        // dnf 4
        if let Some(r) = line.strip_prefix("Total download size: ") {
            download = size(r);
        } else if let Some(r) = line.strip_prefix("Installed size: ") {
            disk = size(r).and_then(signed);
        } else if let Some(r) = line.strip_prefix("Freed space: ") {
            disk = size(r).and_then(signed).map(|b| -b);
        // dnf 5
        } else if let Some((_, r)) = line.split_once("Need to download ") {
            download = size(r);
        } else if let Some(r) = line.strip_prefix("After this operation, ") {
            disk = size(r)
                .and_then(signed)
                .map(|b| if r.contains("freed") { -b } else { b });
        }
    }
    (download, disk)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::{RecordingRunner, output};
    use std::sync::Arc;

    const INSTALL4: &str = "Last metadata expiration check: 0:00:02 ago on Fri Dec 25 14:06:37 2026.\nDependencies resolved.\n====\n Package   Architecture  Version  Repository  Size\n====\nInstalling:\n jq                aarch64         1.6-21.el9_9            baseos         180 k\nInstalling dependencies:\n oniguruma         aarch64         6.9.6-1.el9.6           baseos         213 k\n\nTransaction Summary\n====\nInstall  2 Packages\n\nTotal download size: 394 k\nInstalled size: 1.2 M\nOperation aborted.\n";

    #[test]
    fn tables_of_dnf_4_and_5() {
        let t = parse_table(INSTALL4).unwrap();
        assert_eq!(t.install.len(), 2);
        assert_eq!(
            t.install[1],
            step("oniguruma", None, Some("6.9.6-1.el9.6".into()))
        );
        assert_eq!(sizes(INSTALL4), (Some(403_456), Some(1_258_291)));

        let five = "Package                   Arch    Version        Repository      Size\nUpgrading:\n openssl-libs             aarch64 1:3.2.6-4.fc42 updates      6.3 MiB\n   replacing openssl-libs aarch64 1:3.2.6-3.fc42 8850e92eaa   6.3 MiB\nInstalling:\n new-name                 noarch  2-1 updates      0.0   B\n   replacing old-name     noarch  1-1 fedora   1.0 KiB\n\nTransaction Summary:\n Upgrading:          1 package\n";
        let t = parse_table(five).unwrap();
        assert_eq!(
            t.upgrade,
            [step(
                "openssl-libs",
                Some("1:3.2.6-3.fc42".into()),
                Some("1:3.2.6-4.fc42".into())
            )]
        );
        assert_eq!(t.remove, [step("old-name", Some("1-1".into()), None)]);
        assert_eq!(
            sizes(
                "Total size of inbound packages is 2 MiB. Need to download 2 MiB.\nAfter this operation, 240 B extra will be used (install 6 MiB, remove 6 MiB).\n"
            ),
            (Some(2_097_152), Some(240))
        );
        assert_eq!(
            sizes("After this operation, 3 MiB will be freed (install 0 B, remove 3 MiB).\n").1,
            Some(-3_145_728)
        );
    }

    #[test]
    fn a_wrapped_row_and_an_unknown_heading() {
        let t = parse_table("Removing:\n java-latest-openjdk-headless-slowdebug\n       aarch64   2:1.34-13.el9_8      @System   3.0 M\n tar   aarch64   2:1.34   @x   3.0 M\nTransaction Summary\n").unwrap();
        assert_eq!(t.remove.len(), 2);
        assert_eq!(t.remove[0].from.as_deref(), Some("2:1.34-13.el9_8"));
        let err =
            parse_table("Enabling module streams:\n nodejs 20\nTransaction Summary\n").unwrap_err();
        assert!(err.message.contains("Enabling module streams"));
    }

    #[tokio::test]
    async fn a_failure_is_told_apart_from_a_declined_plan() {
        let c: PackageChange =
            serde_json::from_value(serde_json::json!({"op": "install", "names": ["jq"]})).unwrap();
        let jq = "jq|1.6-21.el9_9|aarch64|baseos|450261|JSON\n\n";
        let runner =
            RecordingRunner::with_replies([output(0, jq), output(0, ""), output(1, INSTALL4)]);
        let s = simulate(&runner, &c).await.unwrap();
        assert_eq!(s.install.len(), 2);
        for call in runner.calls() {
            for guard in ["--assumeno", "--setopt=assumeyes=0"] {
                assert!(call.args.iter().any(|a| a == guard), "{:?}", call.args);
            }
        }

        let runner = RecordingRunner::with_replies([
            output(0, jq),
            output(0, ""),
            output(1, "Failed to resolve the transaction:\n"),
        ]);
        assert!(simulate(&runner, &c).await.is_err());
        // Only a package that provides or resembles the name.
        let runner = RecordingRunner::with_replies([
            output(0, "jq-devel|1|aarch64|baseos|1|x\n"),
            output(0, ""),
        ]);
        assert!(simulate(&runner, &c).await.is_err());
        assert_eq!(runner.calls().len(), 2);
    }

    #[tokio::test]
    async fn an_update_an_advisory_covers_is_a_security_update() {
        let runner = RecordingRunner::with_replies([
            output(
                0,
                "curl|8|aarch64|baseos|1|c\nsecurity-tool|2|noarch|baseos|1|s\n",
            ),
            output(0, "curl|7.9|aarch64|baseos|1|c\n"),
            output(
                0,
                "curl|7|aarch64|@System|1|c\nsecurity-tool|1|noarch|@System|1|s\n",
            ),
        ]);
        let u = updates(&runner).await.unwrap().updates;
        assert!(u[0].security && !u[1].security);
        assert_eq!(u[0].current.as_deref(), Some("7"));
    }

    #[tokio::test]
    async fn sources_from_json_and_from_files() {
        let dir = tempfile::tempdir().unwrap();
        let json = r#"[{"id":"loose","name":"Loose","repo_file_path":"\/etc\/yum.repos.d\/l.repo","base_url":["https:\/\/u:p@h\/x"],"metalink":"","mirrorlist":"","gpg_key":[],"repo_gpgcheck":false,"pkg_gpgcheck":false}]"#;
        let runner = RecordingRunner::with_replies([output(0, json)]);
        let s = sources(&runner, dir.path()).await.unwrap().sources;
        assert_eq!(
            (s[0].url.as_str(), s[0].trust),
            ("https://h/x", SourceTrust::CheckOff)
        );

        let repos = dir.path().join("etc/yum.repos.d");
        std::fs::create_dir_all(&repos).unwrap();
        std::fs::create_dir_all(dir.path().join("etc/dnf")).unwrap();
        std::fs::write(dir.path().join("etc/dnf/dnf.conf"), "[main]\ngpgcheck=1\n").unwrap();
        std::fs::write(
            repos.join("a.repo"),
            "[base]\nname=Base $releasever\nmirrorlist=https://m/list?arch=x&token=t\ngpgkey=file:///k1\n  file:///k2\n[off]\nname=Off\nenabled=0\n[loose]\nbaseurl=http://h/a http://h/b\ngpgcheck = 0\n",
        )
        .unwrap();
        std::fs::write(dir.path().join("etc/os-release"), "VERSION_ID=\"9.6\"\n").unwrap();
        let runner = Arc::new(RecordingRunner::with_replies([output(1, "")]));
        let s = sources(&*runner, dir.path()).await.unwrap().sources;
        assert_eq!((s.len(), s[0].name.as_str()), (2, "Base 9"));
        assert_eq!(
            (s[0].url.as_str(), s[0].trust),
            ("https://m/list", SourceTrust::Verified)
        );
        assert_eq!(s[0].keys, ["file:///k1", "file:///k2"]);
        assert_eq!(
            (s[1].name.as_str(), s[1].url.as_str()),
            ("loose", "http://h/a")
        );
        assert_eq!(s[1].trust, SourceTrust::CheckOff);
    }
}
