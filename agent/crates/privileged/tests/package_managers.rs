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
//!
//! The change (ticket 021.2) also runs where systemd is, inside the
//! sandbox of the executor's own service. `package_managers.sh <binary>`
//! runs both tests everywhere.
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

const REPO: &str = r#"set -e
ver() { # name version script
  if [ -x /usr/bin/apt-get ]; then
    b=$(mktemp -d); mkdir -p $b/DEBIAN $b/etc; echo "shipped $2" > $b/etc/$1.conf; echo /etc/$1.conf > $b/DEBIAN/conffiles
    printf 'Package: %s\nVersion: %s\nArchitecture: all\nMaintainer: t <t@example.org>\nDescription: test\n' $1 $2 > $b/DEBIAN/control
    printf '#!/bin/sh\n%s\n' "$3" > $b/DEBIAN/postinst; chmod 755 $b $b/DEBIAN $b/DEBIAN/postinst $b/etc
    dpkg-deb -b $b /srv/r/$1_$2.deb >/dev/null
    { cat $b/DEBIAN/control; echo "Filename: ./$1_$2.deb"; echo "Size: $(stat -c %s /srv/r/$1_$2.deb)"; echo "SHA256: $(sha256sum /srv/r/$1_$2.deb | cut -d' ' -f1)"; echo; } >> /srv/r/Packages
  else
    mkdir -p /srv/b; s=/srv/b/$1.spec
    printf 'Name: %s\nVersion: %s\nRelease: 1\nSummary: test\nLicense: MIT\nBuildArch: noarch\n%%description\ntest\n%%install\nmkdir -p %%{buildroot}/etc; echo "shipped %s" > %%{buildroot}/etc/%s.conf\n%%files\n%%config(noreplace) /etc/%s.conf\n%%pre\n%s\n' $1 $2 $2 $1 $1 "$3" > $s
    rpmbuild -bb --define "_rpmdir /srv/r" $s >/dev/null 2>&1
  fi
}
mkdir -p /srv/r
if [ -x /usr/bin/apt-get ]; then
  apt-get update -qq
  echo 'Dpkg::Options { "--force-confnew"; };' > /etc/apt/apt.conf.d/91new
  echo 'deb [trusted=yes] file:/srv/r ./' > /etc/apt/sources.list.d/t.list
else
  dnf -y -q install rpm-build createrepo_c >/dev/null 2>&1
  printf '[t]\nname=t\nbaseurl=file:///srv/r\ngpgcheck=0\nenabled=1\n' > /etc/yum.repos.d/t.repo
fi
ver hzxt 1.0 'echo made > /var/lib/hzxt.made'
ver hzxbad 1.0 'echo x >> /var/lib/hzxbad.runs; echo it went wrong; exit 1'
"#;

/// The plan as Core would send it back: the simulation's steps.
async fn planned(change: &Value) -> Value {
    let s = simulate(change.clone())
        .await
        .unwrap_or_else(|e| panic!("{change}: {e}"));
    json!({"install": s.install, "upgrade": s.upgrade, "remove": s.remove})
}

async fn apply(change: &Value, plan: &Value, wait: u64) -> Result<PackagesApplied, String> {
    // Through the action, so its parameters are read as in production.
    let a = json!({"kind": "package_apply", "change": change, "plan": plan});
    let Action::PackageApply { change, plan } = serde_json::from_value(a).unwrap() else {
        unreachable!()
    };
    let (sink, mut rx) = OutputSink::channel();
    let shown = tokio::spawn(async move {
        let mut all = vec![];
        while let Some(c) = rx.recv().await {
            all.extend(c.data);
        }
        String::from_utf8_lossy(&all).into_owned()
    });
    let r = hazelminx_privileged::handlers::packages::apply::apply_within(
        Arc::new(HostRunner),
        std::path::Path::new("/"),
        sink,
        change,
        plan,
        std::time::Duration::from_secs(wait),
    )
    .await;
    println!("OUTPUT {} bytes", shown.await.unwrap().len());
    r.map(|v| serde_json::from_value(v).unwrap())
        .map_err(|e| e.message)
}

/// Holds a lock the way a package manager does.
struct Held(std::fs::File);
fn hold(path: &str) -> Held {
    use std::os::fd::AsRawFd;
    let f = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .unwrap();
    // SAFETY: an all-zero flock is valid: the whole file from its start.
    let mut l: libc::flock = unsafe { std::mem::zeroed() };
    l.l_type = libc::F_WRLCK as _;
    // SAFETY: the descriptor is open and `l` outlives the call.
    assert_eq!(unsafe { libc::fcntl(f.as_raw_fd(), libc::F_SETLK, &l) }, 0);
    Held(f)
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "installs and removes packages; run in a throwaway container"]
async fn a_change_does_exactly_what_was_approved() {
    assert_eq!(
        std::env::var("HAZELMINX_DISPOSABLE_HOST").as_deref(),
        Ok("1"),
        "set HAZELMINX_DISPOSABLE_HOST=1 only in a throwaway container"
    );
    let apt = std::path::Path::new("/usr/bin/apt-get").exists();
    let refresh = if apt {
        "chmod -R a+rX /srv/r; apt-get update -qq"
    } else {
        "createrepo_c -q /srv/r; dnf -q clean expire-cache"
    };
    sh(&format!("umask 022\n{REPO}\n{refresh}"));
    let everything = || {
        sh(if apt {
            "dpkg-query -W -f '${Package} ${Version} ${db:Status-Status}\n' | sort | sha256sum"
        } else {
            "rpm -qa | sort | sha256sum"
        })
    };
    let has = |n: &str| {
        !sh(&if apt {
            format!("dpkg-query -W -f '${{db:Status-Status}}' {n} | grep -x installed")
        } else {
            format!("rpm -q {n} | grep -v 'not installed'")
        })
        .is_empty()
    };
    let start = everything();

    // A plan that is no longer what would happen.
    let jq = json!({"op": "install", "names": ["jq"]});
    let plan = planned(&jq).await;
    let mut old = plan.clone();
    old["install"][0]["to"] = json!("0.1");
    println!("STALE {}", apply(&jq, &old, 5).await.unwrap_err());
    assert_eq!(everything(), start);

    // Another package manager at work: told who, nothing touched, then the
    // change goes through once it is done.
    let lock = if apt {
        "/var/lib/dpkg/lock-frontend"
    } else if std::path::Path::new("/usr/lib/sysimage/rpm/.rpm.lock").exists() {
        "/usr/lib/sysimage/rpm/.rpm.lock"
    } else {
        "/var/lib/rpm/.rpm.lock"
    };
    let held = hold(lock);
    let e = apply(&jq, &plan, 2).await.unwrap_err();
    println!("LOCKED {e}");
    assert!(e.contains(&format!("held by process {}", std::process::id())));
    assert_eq!(everything(), start);
    let release = tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        drop(held.0);
    });
    let done = apply(&jq, &plan, 60).await.unwrap();
    release.await.unwrap();
    println!("INSTALLED {done:?}");
    assert!(has("jq") && done.install.iter().any(|s| s.name == "jq"));
    let state: PackageState = read(json!({"kind": "package_state", "names": ["jq", "hzxt"]})).await;
    assert_eq!(state.installed.len(), 1);
    assert_eq!(
        Some(&state.installed[0].version),
        done.install
            .iter()
            .find(|s| s.name == "jq")
            .unwrap()
            .to
            .as_ref()
    );
    assert!(state.unfinished.is_empty() && !state.changing);

    // SYS-002: a running service that uses the package is named before the
    // change, and after it as still running the old files.
    let systemd = std::path::Path::new("/run/systemd/system").exists();
    if systemd {
        sh("systemd-run -q --unit=hzx-uses-jq sh -c 'sleep 600 | jq .'; sleep 1");
    }
    let rm = json!({"op": "remove", "names": ["jq"]});
    let will = simulate(rm.clone()).await.unwrap();
    println!("SERVICES {:?} REBOOT {:?}", will.services, will.reboot);
    let uses = if systemd {
        vec!["hzx-uses-jq.service".to_string()]
    } else {
        vec![]
    };
    assert_eq!(will.services.as_ref(), Some(&uses));
    assert!(will.reboot.is_empty() && will.refusal.is_none());
    let done = apply(&rm, &planned(&rm).await, 5).await.unwrap();
    println!("REMOVED {done:?}");
    assert_eq!(done.outdated.as_ref(), Some(&uses));
    sh("systemctl stop hzx-uses-jq 2>/dev/null");
    assert!(!has("jq") && done.install.is_empty());

    // Files a package's script writes are readable, whatever the umask of
    // the executor.
    let t = json!({"op": "install", "names": ["hzxt"]});
    apply(&t, &planned(&t).await, 5).await.unwrap();
    assert_eq!(sh("stat -c %a /var/lib/hzxt.made"), "644");

    // An update keeps the edited settings, also on a host that says not to.
    sh(&format!(
        "umask 022\necho mine > /etc/hzxt.conf\nsleep 1\n{}\nver hzxt 2.0 true\n{refresh}",
        REPO.replace("ver hzx", "#")
    ));
    let up = json!({"op": "upgrade", "names": ["hzxt"]});
    let done = apply(&up, &planned(&up).await, 5).await.unwrap();
    println!("UPDATED {done:?}");
    assert_eq!(sh("cat /etc/hzxt.conf"), "mine");
    assert_eq!(done.settings.len(), 1);
    assert_eq!(done.settings[0].file, "/etc/hzxt.conf");
    assert_eq!(done.settings[0].edition, SettingsEdition::New);
    assert_eq!(sh(&format!("cat {}", done.settings[0].copy)), "shipped 2.0");

    // A package whose script fails: its own words, and the state left.
    let bad = json!({"op": "install", "names": ["hzxbad"]});
    let e = apply(&bad, &planned(&bad).await, 5).await.unwrap_err();
    println!("BROKEN {e}");
    if apt {
        let state: PackageState = read(json!({"kind": "package_state", "names": ["hzxbad"]})).await;
        assert_eq!(state.unfinished, ["hzxbad"]);
    }
    assert!(e.contains("it went wrong") && e.contains("exited with"));
    assert_eq!(
        sh("wc -l < /var/lib/hzxbad.runs"),
        "1",
        "the script ran again"
    );
    if apt {
        assert!(e.contains("not fully set up: hzxbad"));
        // The host stays repairable from here.
        let rm = json!({"op": "remove", "names": ["hzxbad"]});
        let done = apply(&rm, &planned(&rm).await, 5).await;
        println!("REPAIR {done:?}");
        let bash = json!({"op": "remove", "names": ["bash"]});
        let e = apply(&bash, &planned(&bash).await, 5).await.unwrap_err();
        println!("ESSENTIAL {e}");
        assert!(e.contains("essential") && has("bash"));
    } else {
        assert!(!has("hzxbad"));
    }
}

/// A signed repository of one package, served over https by this container.
const SERVE: &str = r#"set -e
# The executor's service makes private files; this stands for somebody else's server.
umask 022
mkdir -p /srv; exec 3>&1 2>/srv/setup.log
trap '[ $? = 0 ] || tail -n 20 /srv/setup.log >&3' EXIT
if command -v apt-get >/dev/null; then
  { command -v gpg && command -v python3 && command -v openssl && command -v apt-ftparchive && command -v update-ca-certificates; } || {
    apt-get update -qq; apt-get install -y -qq --no-install-recommends gnupg python3 openssl ca-certificates apt-utils dpkg-dev; }
else
  { command -v gpg && command -v python3 && command -v openssl && command -v createrepo_c && command -v rpmbuild; } ||
    dnf -y -q install --allowerasing gnupg2 python3 openssl ca-certificates createrepo_c rpm-build
fi >/dev/null
mkdir -p /srv/tls /srv/www/unsigned /srv/www/inside; cd /srv/tls
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout ca.key -out ca.pem -subj /CN=t-ca
openssl req -newkey rsa:2048 -nodes -keyout s.key -out s.csr -subj /CN=repo.hzx.test
printf 'subjectAltName=DNS:repo.hzx.test\nauthorityKeyIdentifier=keyid\n' > ext
openssl x509 -req -in s.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 2 -extfile ext -out s.pem
echo '127.0.0.1 repo.hzx.test' >> /etc/hosts
export GNUPGHOME=/srv/gnupg; mkdir -p -m 700 $GNUPGHOME
for k in good bad; do
  gpg --batch -q --passphrase '' --quick-gen-key "$k@example.test" rsa3072 sign never
  gpg --armor --export "$k@example.test" > /srv/$k.asc
done
if command -v apt-get >/dev/null; then
  cp ca.pem /usr/local/share/ca-certificates/hzx.crt; update-ca-certificates >&2
  a=$(dpkg --print-architecture); d=/srv/www/signed/dists/stable; mkdir -p $d/main/binary-$a /srv/deb/DEBIAN
  printf 'Package: hzxhello\nVersion: 1\nArchitecture: all\nMaintainer: t <t@example.test>\nDescription: t\n' > /srv/deb/DEBIAN/control
  dpkg-deb -b /srv/deb /srv/www/signed/hzxhello.deb
  (cd /srv/www/signed && apt-ftparchive packages . > $d/main/binary-$a/Packages)
  (cd $d && apt-ftparchive -o APT::FTPArchive::Release::Suite=stable -o APT::FTPArchive::Release::Components=main -o APT::FTPArchive::Release::Architectures=$a release . > /srv/Release && mv /srv/Release Release)
  cp -r /srv/www/signed/. /srv/www/unsigned/
  gpg --batch -q -u good@example.test --clearsign -o $d/InRelease $d/Release
else
  cp ca.pem /etc/pki/ca-trust/source/anchors/hzx.pem; update-ca-trust
  printf 'Name: hzxhello\nVersion: 1\nRelease: 1\nSummary: t\nLicense: MIT\nBuildArch: noarch\n%%description\nt\n%%files\n' > /srv/h.spec
  rpmbuild -bb --define '_topdir /srv/rpm' /srv/h.spec
  mkdir -p /srv/www/signed; cp /srv/rpm/RPMS/noarch/*.rpm /srv/www/signed/
  createrepo_c -q /srv/www/signed; cp -r /srv/www/signed/. /srv/www/unsigned/
  gpg --batch -q -u good@example.test --detach-sign --armor /srv/www/signed/repodata/repomd.xml
fi >/dev/null
cat > /srv/serve.py <<'EOS'
import http.server, os, ssl
os.chdir("/srv/www")
class H(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if not self.path.startswith("/inside"):
            return super().do_GET()
        b = b"INTERNAL-SECRET-42\n"
        self.send_response(200, "INTERNAL-SECRET-42")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)
    def finish(self):
        super().finish()
        # apt 3 calls a connection that just ends a broken one.
        try: self.connection.unwrap()
        except OSError: pass
    def log_message(self, *a): pass
s = http.server.ThreadingHTTPServer(("127.0.0.1", 443), H)
c = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
c.load_cert_chain("/srv/tls/s.pem", "/srv/tls/s.key")
s.socket = c.wrap_socket(s.socket, server_side=True)
s.serve_forever()
EOS
nohup python3 /srv/serve.py >/srv/serve.log 2>&1 3>&- &
echo $! > /srv/serve.pid
for i in $(seq 50); do
  python3 -c 'import socket; socket.create_connection(("127.0.0.1", 443), 1)' 2>/dev/null && break
  sleep 0.1
done
echo ready"#;

/// Every file of `/etc`, the keys all sources share, and whatever is named
/// after a source of ours or its address.
const STATE: &str = r#"find /etc \( -type f -o -type d -o -type l \) | sort | while read -r f; do
  if [ -f "$f" ]; then echo "$f $(stat -c %a "$f") $(sha256sum < "$f")"; else echo "$f"; fi
done
rpm -qa 'gpg-pubkey*' 2>/dev/null | sort
find /var /usr/share/keyrings \( -name '*hazelminx-*' -o -name '*hzx.test*' \) 2>/dev/null | sort
ls /var/lib/apt/lists 2>/dev/null | grep -v '^partial$\|^lock$\|^auxfiles$'"#;

#[tokio::test]
#[ignore = "adds package sources to the host; run in a throwaway container"]
async fn a_source_is_trusted_with_its_own_key_alone() {
    assert_eq!(
        std::env::var("HAZELMINX_DISPOSABLE_HOST").as_deref(),
        Ok("1"),
        "set HAZELMINX_DISPOSABLE_HOST=1 only in a throwaway container"
    );
    assert_eq!(sh(SERVE), "ready");
    let apt = std::path::Path::new("/usr/bin/apt-get").exists();
    if apt {
        sh("apt-get update -qq");
    }
    let source = |name: &str, place: &str, k: &str| {
        let key = std::fs::read_to_string(format!("/srv/{k}.asc")).unwrap();
        let mut s =
            json!({"name": name, "url": format!("https://repo.hzx.test/{place}"), "key": key});
        if apt {
            s["suite"] = json!("stable");
            s["components"] = json!(["main"]);
        }
        json!({"kind": "package_source_add", "source": s})
    };
    let clean = sh(STATE);

    // None of these leaves anything behind or repeats what a server said.
    let unsigned = if apt {
        "not signed"
    } else {
        "does not sign its package index"
    };
    for (place, k, why) in [
        ("signed", "bad", "not signed with this key"),
        ("unsigned", "good", unsigned),
        ("inside", "good", ""),
        ("nothing-here", "good", ""),
    ] {
        let e = ask(source("t", place, k)).await.unwrap_err();
        println!("REFUSED {place} {k}: {e}");
        assert!(
            e.contains(why) && e.ends_with("the source was not added"),
            "{e}"
        );
        assert!(!e.contains("SECRET") && !e.contains("404"), "{e}");
        assert_eq!(sh(STATE), clean, "{place} {k}");
    }

    let added = ask(source("t", "signed", "good")).await.unwrap();
    println!("ADDED {added}");
    let s: PackageSources = read(json!({"kind": "package_sources"})).await;
    let ours = s.sources.into_iter().find(|s| s.own.is_some()).unwrap();
    assert_eq!(ours.trust, SourceTrust::Verified, "{ours:?}");
    assert_eq!(
        ours.url.trim_end_matches('/'),
        "https://repo.hzx.test/signed"
    );
    let own = ours.own.unwrap();
    assert_eq!(own.name, "t");
    assert_eq!(Some(own.digest.as_str()), added["digest"].as_str());
    let file = added["file"].as_str().unwrap();
    for f in [file, added["keyFile"].as_str().unwrap()] {
        assert_eq!(sh(&format!("stat -c '%a %U' {f}")), "644 root", "{f}");
    }

    // The same place under another name, and the same name again.
    for (name, place) in [("u", "signed/"), ("t", "unsigned")] {
        let e = ask(source(name, place, "good")).await.unwrap_err();
        assert!(e.contains("already"), "{e}");
    }

    // Its package can be planned and installed, without a new shared key.
    let shared = "rpm -qa 'gpg-pubkey*' 2>/dev/null | sort; ls /etc/apt/trusted.gpg.d /etc/apt/trusted.gpg 2>/dev/null";
    let keys = sh(shared);
    let change = json!({"op": "install", "names": ["hzxhello"]});
    let sim = simulate(change.clone()).await.unwrap();
    assert_eq!(sim.install.len(), 1);
    let plan = json!({"install": sim.install, "upgrade": [], "remove": []});
    ask(json!({"kind": "package_apply", "change": change, "plan": plan}))
        .await
        .unwrap();
    assert_eq!(
        sh(shared),
        keys,
        "the key went to the ones all sources share"
    );
    sh("dpkg -P hzxhello || rpm -e hzxhello");

    // A source that stopped working does not keep the host from its updates.
    sh(
        "kill $(cat /srv/serve.pid); rm -rf /var/cache/dnf/hazelminx-t* /var/cache/libdnf5/hazelminx-t*",
    );
    let u: PackageUpdates = read(json!({"kind": "list_package_updates"})).await;
    println!("UPDATES with a dead source: {}", u.updates.len());
    simulate(json!({"op": "install", "names": ["jq"]}))
        .await
        .unwrap();

    let remove = || {
        ask(
            json!({"kind": "package_source_remove", "name": "t", "digest": own.digest,
            "manager": if apt { "apt" } else { "dnf" }}),
        )
    };
    sh(&format!("cp {file} /srv/kept; echo '# mine' >> {file}"));
    let e = remove().await.unwrap_err();
    assert!(e.contains("changed by somebody else"), "{e}");
    sh(&format!("cat /srv/kept > {file}"));
    remove().await.unwrap();
    assert_eq!(sh(STATE), clean, "something was left after the removal");
    let e = remove().await.unwrap_err();
    assert!(e.contains("no source called t"), "{e}");
}
