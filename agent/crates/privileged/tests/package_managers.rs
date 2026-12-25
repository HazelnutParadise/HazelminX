//! The package actions against the package manager of the host this runs on
//! (ticket 021.1). It writes package manager settings and sources, so it
//! runs only in a throwaway container of each distribution, as root:
//!
//! ```text
//! RUSTFLAGS="-C target-feature=+crt-static" cargo test --no-run \
//!   -p hazelminx-privileged --test package_managers --target <arch>-unknown-linux-gnu
//! docker run --rm -e HAZELMINX_DISPOSABLE_HOST=1 -v <binary>:/t:ro debian:trixie \
//!   /t --ignored --nocapture
//! ```
#![cfg(target_os = "linux")]

use hazelminx_privileged::action::Action;
use hazelminx_privileged::command::{HostRunner, OutputSink};
use hazelminx_privileged::executor::{Executor, HostExecutor};
use hazelminx_protocol::packages::*;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::process::Command;
use std::sync::Arc;

fn sh(script: &str) -> String {
    let out = Command::new("sh")
        .args(["-c", script])
        .env("LC_ALL", "C")
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

async fn ask(action: Value) -> Result<Value, String> {
    let action: Action = serde_json::from_value(action).map_err(|e| e.to_string())?;
    HostExecutor::new(Arc::new(HostRunner), "/", None)
        .execute(action, OutputSink::discard())
        .await
        .map_err(|e| e.message)
}

/// The answer as Core will read it: unknown fields are errors.
async fn read<T: DeserializeOwned>(action: Value) -> T {
    let v = ask(action.clone())
        .await
        .unwrap_or_else(|e| panic!("{action}: {e}"));
    serde_json::from_value(v).unwrap()
}

async fn simulate(change: Value) -> Result<PackageSimulation, String> {
    ask(json!({"kind": "package_simulate", "change": change}))
        .await
        .map(|v| serde_json::from_value(v).unwrap())
}

#[tokio::test]
#[ignore = "changes the host's package settings; run in a throwaway container"]
async fn the_host_package_manager_is_read_and_never_changed() {
    assert_eq!(
        std::env::var("HAZELMINX_DISPOSABLE_HOST").as_deref(),
        Ok("1"),
        "set HAZELMINX_DISPOSABLE_HOST=1 only in a throwaway container"
    );
    let apt = std::path::Path::new("/usr/bin/apt-get").exists();
    // A host set to answer yes to everything, and one unchecked source.
    if apt {
        sh(r#"apt-get update -qq
printf 'APT::Get::Assume-Yes "true";\nquiet "2";\n' > /etc/apt/apt.conf.d/90yes
. /etc/os-release
echo "deb [trusted=yes] http://bob:s3cret@127.0.0.1:9/x $VERSION_CODENAME main" > /etc/apt/sources.list.d/loose.list
echo "deb http://127.0.0.1:9/new $VERSION_CODENAME main" > /etc/apt/sources.list.d/new.list"#);
    } else {
        sh("mkdir -p /etc/dnf; grep -qs '^\\[main\\]' /etc/dnf/dnf.conf || echo '[main]' > /etc/dnf/dnf.conf
echo 'assumeyes=True' >> /etc/dnf/dnf.conf
printf '[loose]\\nname=Loose\\nbaseurl=http://bob:s3cret@127.0.0.1:9/x?token=s3cret\\ngpgcheck=0\\nenabled=1\\nskip_if_unavailable=1\\n' > /etc/yum.repos.d/loose.repo");
    }
    let everything = if apt {
        "dpkg-query -W -f '${Package} ${Version} ${db:Status-Status}\\n' | sort | sha256sum"
    } else {
        "rpm -qa | sort | sha256sum"
    };
    let installed = |n: &str| {
        sh(&if apt {
            format!("dpkg-query -W -f '${{Version}}' {n}")
        } else {
            format!("rpm -q --qf '%{{EVR}}' {n}")
        })
    };
    let before = sh(everything);
    let manager = if apt {
        PackageManager::Apt
    } else {
        PackageManager::Dnf
    };

    // Search: the exact name first, with its versions.
    let s: PackageSearch = read(json!({"kind": "package_search", "query": "jq"})).await;
    assert_eq!((s.manager, s.packages[0].name.as_str()), (manager, "jq"));
    assert_eq!(s.packages[0].installed, None);
    assert!(s.packages[0].candidate.is_some());
    println!("SEARCH jq: {} found, more {}", s.packages.len(), s.more);
    let s: PackageSearch = read(json!({"kind": "package_search", "query": "zzqqxxyy"})).await;
    assert!(s.packages.is_empty() && !s.more);

    // One package, installed and not.
    let d: PackageDetail = read(json!({"kind": "package_show", "name": "bash"})).await;
    let have = installed("bash");
    assert_eq!(
        d.package.installed.as_deref(),
        Some(have.trim_start_matches("(none):"))
    );
    let d: PackageDetail = read(json!({"kind": "package_show", "name": "jq"})).await;
    println!("SHOW {d:?}");
    assert_eq!(d.package.installed, None);
    assert!(!d.versions.is_empty() && !d.depends.is_empty());
    assert!(d.installed_bytes.unwrap() > 10_000);
    for unknown in ["zzqqxxyy", "libonig.", "jq+"] {
        assert!(
            ask(json!({"kind": "package_show", "name": unknown}))
                .await
                .is_err(),
            "{unknown}"
        );
    }

    // Updates, each checked against the package manager's own simulation.
    let u: PackageUpdates = read(json!({"kind": "list_package_updates"})).await;
    let security = u.updates.iter().filter(|x| x.security).count();
    println!(
        "UPDATES {} of them security {security}, lists {:?}",
        u.updates.len(),
        u.lists_refreshed_at
    );
    assert!(u.updates.iter().all(|x| x.current.is_some()));
    assert_eq!(u.lists_refreshed_at.is_some(), apt);
    let all = simulate(json!({"op": "upgrade_all"})).await.unwrap();
    println!(
        "UPGRADE ALL +{} ~{} -{} download {:?} disk {:?}",
        all.install.len(),
        all.upgrade.len(),
        all.remove.len(),
        all.download_bytes,
        all.disk_bytes
    );
    assert!(all.upgrade.iter().all(|x| x.from.is_some()));
    if apt {
        assert!(all.remove.is_empty());
        assert_eq!(all.upgrade.len(), u.updates.len());
    }
    if let Some(one) = u.updates.first() {
        let s = simulate(json!({"op": "upgrade", "names": [one.name]}))
            .await
            .unwrap();
        let step = s.upgrade.iter().find(|x| x.name == one.name).unwrap();
        assert_eq!(step.from, one.current);
        assert_eq!(step.to.as_ref(), Some(&one.candidate));
        assert!(s.download_bytes.unwrap() > 0);
    }

    // An install brings its dependencies; sizes are there.
    let i = simulate(json!({"op": "install", "names": ["jq"]}))
        .await
        .unwrap();
    println!("INSTALL {i:?}");
    assert!(i.install.len() >= 2 && i.install.iter().any(|x| x.name == "jq"));
    assert!(i.upgrade.is_empty() && i.remove.is_empty());
    assert!(i.download_bytes.unwrap() > 50_000 && i.disk_bytes.unwrap() > 100_000);

    // A removal frees space; what holds the system together is told or refused.
    let r = simulate(json!({"op": "remove", "names": ["tar"]})).await;
    let tar = installed("tar");
    println!("REMOVE tar ({tar}) {r:?}");
    if apt {
        let r = simulate(json!({"op": "remove", "names": ["bash"]}))
            .await
            .unwrap();
        assert!(r.essential.contains(&"bash".to_string()), "{r:?}");
        assert!(r.disk_bytes.unwrap() < 0);
    } else {
        let r = r.unwrap();
        assert!(r.remove.iter().any(|x| x.name == "tar"));
        assert!(r.disk_bytes.unwrap() < 0);
        let protected = if sh("rpm -q dnf5 >/dev/null && echo 5") == "5" {
            "dnf5"
        } else {
            "dnf"
        };
        let e = simulate(json!({"op": "remove", "names": [protected]}))
            .await
            .unwrap_err();
        println!("PROTECTED {e}");
    }

    // Names the package manager would read as something else.
    for (op, name) in [
        ("install", "openssl-"),
        ("install", "./x.deb"),
        ("install", "-oDPkg::Pre-Invoke::=id"),
        ("install", "jq=1.0"),
        ("install", "jq/sid"),
        ("install", "lib*"),
        ("install", "libonig."),
        ("install", "zzqqxxyy"),
        ("remove", "jq+"),
        ("remove", "jq"),
        ("upgrade", "jq"),
    ] {
        let r = simulate(json!({"op": op, "names": [name]})).await;
        println!("REFUSED {op} {name}: {}", r.unwrap_err());
    }

    // Sources: the unchecked one says so, and no secret comes along.
    let s: PackageSources = read(json!({"kind": "package_sources"})).await;
    for x in &s.sources {
        println!(
            "SOURCE {:?} {} {} {:?} {}",
            x.trust, x.name, x.url, x.keys, x.file
        );
    }
    assert!(s.sources.iter().any(|x| x.trust == SourceTrust::Verified));
    let loose = s.sources.iter().find(|x| x.file.contains("loose")).unwrap();
    assert_eq!(loose.trust, SourceTrust::CheckOff);
    if apt {
        let new = s.sources.iter().find(|x| x.file.contains("new.list"));
        assert_eq!(new.unwrap().trust, SourceTrust::NotFetched);
    }
    let official = |x: &&PackageSource| x.trust == SourceTrust::Verified;
    assert!(
        s.sources
            .iter()
            .filter(official)
            .all(|x| !x.keys.is_empty())
    );
    assert!(s.sources.iter().all(|x| !x.name.contains('$')));
    assert!(!serde_json::to_string(&s).unwrap().contains("s3cret"));

    assert_eq!(sh(everything), before, "the host changed");
}
