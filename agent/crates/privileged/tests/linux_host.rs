//! Real-host checks for the host change ledger (ticket 113). They change the
//! host (units, users, files under /etc and /var/lib), so they are ignored by
//! default and refuse to run unless the host is marked disposable:
//!
//! ```text
//! # as root, on a throwaway Linux host or container booted with systemd
//! HAZELMINX_DISPOSABLE_HOST=1 cargo test -p hazelminx-privileged \
//!     --test linux_host -- --ignored --test-threads=1
//! ```
#![cfg(target_os = "linux")]

use ed25519_dalek::SigningKey;
use ed25519_dalek::pkcs8::EncodePublicKey;
use hazelminx_privileged::action::{
    Action, PERM_HOST_LEDGER_READ, PERM_HOST_POWER, PERM_HOST_PROCESSES_MANAGE,
    PERM_HOST_PROCESSES_READ, PERM_HOST_SERVICES_MANAGE, PERM_HOST_SERVICES_READ, PowerMode,
};
use hazelminx_privileged::client::Client;
use hazelminx_privileged::command::HostRunner;
use hazelminx_privileged::grant::Grant;
use hazelminx_privileged::handlers::units::UnitVerb;
use hazelminx_privileged::ledger::entry::{ChangeKind, Ownership, Phase, Target, TargetState};
use hazelminx_privileged::ledger::probe::{Capture, HostProbe, Probe};
use hazelminx_privileged::ledger::recorder::{ChangeContext, Declared, Recorder};
use hazelminx_privileged::ledger::store::{Ledger, Security};
use hazelminx_privileged::ledger::sync::LedgerBatch;
use hazelminx_privileged::params::{HostPath, PackageName, RestartableUnit, UnitName, UserName};
use hazelminx_privileged::protocol::ErrorCode;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;
use time::OffsetDateTime;

const BIN: &str = env!("CARGO_BIN_EXE_hazelminx-privileged");
const UNIT: &str = "hzx-e2e.service";

fn require_disposable_root_host() {
    assert_eq!(
        std::env::var("HAZELMINX_DISPOSABLE_HOST").as_deref(),
        Ok("1"),
        "these tests change the host; set HAZELMINX_DISPOSABLE_HOST=1 only on a throwaway host"
    );
    let uid = String::from_utf8(Command::new("id").arg("-u").output().unwrap().stdout).unwrap();
    assert_eq!(uid.trim(), "0", "run as root");
    assert!(
        Path::new("/run/systemd/system").exists(),
        "host must be booted with systemd"
    );
}

fn sh(cmd: &str) -> std::process::Output {
    let out = Command::new("/bin/sh").arg("-c").arg(cmd).output().unwrap();
    assert!(
        out.status.success(),
        "{cmd}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    out
}

fn fresh_root_dir(name: &str) -> PathBuf {
    let base = PathBuf::from("/var/lib").join(name);
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir(&base).unwrap();
    // Explicit mode: the ledger refuses ancestors writable by others, and
    // `docker exec` shells run with umask 0.
    std::fs::set_permissions(&base, std::fs::Permissions::from_mode(0o755)).unwrap();
    base
}

fn grant(key: &SigningKey, id: &str, perms: &[&str]) -> Grant {
    let mut g = Grant::new(
        id,
        "e2e",
        perms.iter().map(|s| s.to_string()).collect(),
        OffsetDateTime::now_utc(),
        time::Duration::minutes(10),
    );
    g.sign(key);
    g
}

struct Executor {
    child: std::process::Child,
    client: Client,
    log: PathBuf,
}

impl Executor {
    fn start(base: &Path, ledger: &Path, key: &SigningKey, tag: &str) -> Executor {
        let sock = base.join(format!("{tag}.sock"));
        let key_path = base.join("issuer.pub");
        let pem = key
            .verifying_key()
            .to_public_key_pem(ed25519_dalek::pkcs8::spki::der::pem::LineEnding::LF)
            .unwrap();
        std::fs::write(&key_path, pem).unwrap();
        let log = base.join(format!("{tag}.log"));
        let child = Command::new(BIN)
            .args(["--config", "/nonexistent.toml", "--allowed-uid", "0"])
            .arg("--socket")
            .arg(&sock)
            .arg("--issuer-key")
            .arg(&key_path)
            .arg("--ledger-dir")
            .arg(ledger)
            .arg("run")
            .stderr(Stdio::null())
            .stdout(std::fs::File::create(&log).unwrap())
            .spawn()
            .unwrap();
        for _ in 0..200 {
            if sock.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(sock.exists(), "socket did not appear");
        Executor {
            child,
            client: Client::new(&sock),
            log,
        }
    }

    fn stop(mut self) -> String {
        let _ = Command::new("kill")
            .arg(self.child.id().to_string())
            .status();
        let _ = self.child.wait();
        std::fs::read_to_string(&self.log).unwrap()
    }
}

fn unit_state(s: &TargetState) -> (&str, &str) {
    let TargetState::SystemdUnit(u) = s else {
        panic!("{s:?}")
    };
    (
        u.active_state.as_deref().unwrap_or(""),
        u.unit_file_state.as_deref().unwrap_or(""),
    )
}

/// UNX-001 / T-250 / UNX-002 through the real executable on a real host.
#[tokio::test]
#[ignore = "changes the host; see the module docs"]
async fn executor_records_refuses_and_snapshots_on_a_real_host() {
    require_disposable_root_host();
    let base = fresh_root_dir("hazelminx-e2e");
    // Parent does not exist yet, as on a fresh host.
    let ledger_dir = base.join("state").join("ledger");
    // A pre-existing, stopped unit for the platform to restart.
    std::fs::write(
        format!("/etc/systemd/system/{UNIT}"),
        "[Unit]\nDescription=hazelminx e2e\n[Service]\nExecStart=/bin/sleep infinity\n",
    )
    .unwrap();
    sh("systemctl daemon-reload && systemctl stop hzx-e2e.service || true");

    // UNX-002: snapshot before anything else.
    let out = Command::new(BIN)
        .arg("--ledger-dir")
        .arg(&ledger_dir)
        .args(["snapshot", "capture", "--path", "/etc/hzx-e2e", "--path"])
        .arg(base.join("state"))
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let snap = ledger_dir.join("preinstall-snapshot.json");
    let text = std::fs::read_to_string(&snap).unwrap();
    // The ledger's own directory is recorded as it was before capture.
    let v: serde_json::Value = serde_json::from_str(&text).unwrap();
    let state = base.join("state").display().to_string();
    let entry = v["platform_paths"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["path"] == state.as_str())
        .unwrap();
    assert_eq!(entry["exists"], false);
    for section in [
        "packages",
        "enabled_units",
        "listening",
        "users",
        "groups",
        "firewall",
    ] {
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(
            v[section]["status"], "captured",
            "{section}: {}",
            v[section]
        );
    }
    let again = Command::new(BIN)
        .arg("--ledger-dir")
        .arg(&ledger_dir)
        .args(["snapshot", "capture"])
        .output()
        .unwrap();
    assert!(!again.status.success(), "snapshot is taken once");

    // UNX-001: a real restart is recorded before and after.
    let key = SigningKey::generate(&mut rand::rngs::OsRng);
    let ex = Executor::start(&base, &ledger_dir, &key, "a");
    assert!(ex.client.health().await.unwrap().ledger_ready);
    let g = grant(
        &key,
        "g-e2e",
        &[PERM_HOST_SERVICES_MANAGE, PERM_HOST_LEDGER_READ],
    );
    let unit = RestartableUnit::try_from(UNIT.to_string()).unwrap();
    let r = ex
        .client
        .execute_for_job(
            "req-e2e-1",
            Some("job-e2e-1"),
            &g,
            &Action::RestartService { unit: unit.clone() },
            |_, _| {},
        )
        .await
        .unwrap();
    assert_eq!(r["activeState"], "active");
    let batch: LedgerBatch = serde_json::from_value(
        ex.client
            .execute(
                "req-e2e-2",
                &g,
                &Action::LedgerExport {
                    after_seq: 0,
                    limit: None,
                    max_bytes: None,
                },
                |_, _| {},
            )
            .await
            .unwrap(),
    )
    .unwrap();
    batch.verify(None).unwrap();
    let e = batch.entries().unwrap();
    assert_eq!(e.len(), 2, "{e:#?}");
    assert_eq!((e[0].phase, e[1].phase), (Phase::Intent, Phase::Result));
    assert_eq!(
        e[0].target,
        Target::SystemdUnit {
            unit: unit.into_unit()
        }
    );
    assert_eq!(e[1].job_id.as_deref(), Some("job-e2e-1"));
    assert_eq!(unit_state(&e[0].before).0, "inactive");
    assert_eq!(unit_state(e[1].after.as_ref().unwrap()).0, "active");
    assert_eq!(e[1].ownership, Ownership::PlatformModified);
    let log = ex.stop();
    assert!(log.contains("action_executed"), "{log}");

    // Root-only: another account can neither read nor append.
    for (p, m) in [
        (&ledger_dir, 0o700),
        (&ledger_dir.join("ledger.jsonl"), 0o600),
    ] {
        use std::os::unix::fs::MetadataExt;
        let md = std::fs::metadata(p).unwrap();
        assert_eq!((md.uid(), md.mode() & 0o777), (0, m), "{}", p.display());
    }
    let ledger_file = ledger_dir.join("ledger.jsonl");
    for cmd in [
        format!("cat {}", ledger_file.display()),
        format!("echo x >> {}", ledger_file.display()),
    ] {
        let out = Command::new("setpriv")
            .args([
                "--reuid=65534",
                "--regid=65534",
                "--clear-groups",
                "/bin/sh",
                "-c",
            ])
            .arg(&cmd)
            .output()
            .unwrap();
        assert!(!out.status.success(), "nobody could run: {cmd}");
    }

    // T-250: a ledger that fails its check makes every host change refused,
    // and the refusal is in the security log.
    let original = std::fs::read_to_string(&ledger_file).unwrap();
    std::fs::write(
        &ledger_file,
        original.replacen("\"inactive\"", "\"active\"", 1),
    )
    .unwrap();
    let verify = Command::new(BIN)
        .arg("--ledger-dir")
        .arg(&ledger_dir)
        .args(["ledger", "verify"])
        .output()
        .unwrap();
    assert!(!verify.status.success());
    assert!(String::from_utf8_lossy(&verify.stderr).contains("integrity"));
    sh("systemctl stop hzx-e2e.service");
    let ex = Executor::start(&base, &ledger_dir, &key, "b");
    assert!(!ex.client.health().await.unwrap().ledger_ready);
    let err = ex
        .client
        .execute(
            "req-e2e-3",
            &g,
            &Action::RestartService {
                unit: RestartableUnit::try_from(UNIT.to_string()).unwrap(),
            },
            |_, _| {},
        )
        .await
        .unwrap_err();
    assert_eq!(err.code(), Some(ErrorCode::LedgerRefused));
    let log = ex.stop();
    assert!(log.contains("ledger_refused"), "{log}");
    let state = sh("systemctl is-active hzx-e2e.service || true");
    assert_eq!(
        String::from_utf8_lossy(&state.stdout).trim(),
        "inactive",
        "nothing ran"
    );
    std::fs::write(&ledger_file, &original).unwrap();

    // UNX-002: compare after changes, then after undoing them.
    sh("useradd --system --no-create-home hzx-e2e-user && mkdir -p /etc/hzx-e2e");
    let cmp = Command::new(BIN)
        .arg("--ledger-dir")
        .arg(&ledger_dir)
        .args(["snapshot", "compare", "--path", "/etc/hzx-e2e"])
        .output()
        .unwrap();
    assert_eq!(cmp.status.code(), Some(3));
    let v: serde_json::Value = serde_json::from_slice(&cmp.stdout).unwrap();
    assert_eq!(v["identical"], false);
    assert_eq!(
        v["sections"]["users"]["added"],
        serde_json::json!(["hzx-e2e-user"])
    );
    assert_eq!(
        v["sections"]["platform_paths"]["added"],
        serde_json::json!(["/etc/hzx-e2e"])
    );
    sh("userdel hzx-e2e-user && rmdir /etc/hzx-e2e");
    let cmp = Command::new(BIN)
        .arg("--ledger-dir")
        .arg(&ledger_dir)
        .args(["snapshot", "compare", "--path", "/etc/hzx-e2e"])
        .output()
        .unwrap();
    assert_eq!(
        cmp.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&cmp.stdout)
    );

    sh(&format!(
        "systemctl stop {UNIT}; rm -f /etc/systemd/system/{UNIT}; systemctl daemon-reload"
    ));
    std::fs::remove_dir_all(&base).unwrap();
}

/// Real probes (dpkg, systemd, /etc) and drift detection on real files.
#[tokio::test]
#[ignore = "changes the host; see the module docs"]
async fn real_probes_and_user_edit_detection() {
    require_disposable_root_host();
    let base = fresh_root_dir("hazelminx-e2e-drift");
    let (ledger, _) = Ledger::open(&base.join("ledger"), &Security::root()).unwrap();
    let ledger = Arc::new(ledger);
    let probe = Arc::new(HostProbe::new(
        Arc::new(HostRunner),
        "/",
        Some(ledger.backup_dir()),
    ));

    let pkg = |n: &str| Target::Package {
        name: PackageName::try_from(n.to_string()).unwrap(),
    };
    let TargetState::Package(p) = probe.probe(&pkg("systemd"), Capture::Before).await.unwrap()
    else {
        panic!()
    };
    assert!(p.installed && p.version.is_some(), "{p:?}");
    let TargetState::Package(p) = probe
        .probe(&pkg("hzx-no-such-package"), Capture::Before)
        .await
        .unwrap()
    else {
        panic!()
    };
    assert!(!p.installed);
    let TargetState::User(u) = probe
        .probe(
            &Target::User {
                name: UserName::try_from("root".to_string()).unwrap(),
            },
            Capture::Before,
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(u.uid, Some(0));
    let TargetState::SystemdUnit(s) = probe
        .probe(
            &Target::SystemdUnit {
                unit: UnitName::try_from("hzx-no-such.service".to_string()).unwrap(),
            },
            Capture::Before,
        )
        .await
        .unwrap()
    else {
        panic!()
    };
    assert!(!s.exists);

    // The platform writes a drop-in; the user edits it afterwards.
    let dir = Path::new("/etc/hzx-e2e-drift");
    let _ = std::fs::remove_dir_all(dir);
    std::fs::create_dir(dir).unwrap();
    let file = dir.join("50-hazelminx.conf");
    std::fs::write(&file, "PasswordAuthentication yes\n").unwrap();
    let rec = Recorder::new(Ok(ledger.clone()), probe.clone());
    let target = Target::Path {
        path: HostPath::try_from(file.display().to_string()).unwrap(),
    };
    let pending = rec
        .begin(
            &ChangeContext {
                job_id: Some("job-e2e-drift".into()),
                action: "write_sshd_dropin".into(),
                ..Default::default()
            },
            &[Declared {
                target: target.clone(),
                change: ChangeKind::Modify,
            }],
        )
        .await
        .unwrap();
    // The original content is backed up before the change.
    let TargetState::Path(before) = &pending.intents()[0].before else {
        panic!()
    };
    let kept = ledger.backup_dir().join(before.sha256.as_ref().unwrap());
    assert_eq!(
        std::fs::read(&kept).unwrap(),
        b"PasswordAuthentication yes\n"
    );
    std::fs::write(&file, "PasswordAuthentication no\n").unwrap();
    let results = rec.finish(pending, &Ok(())).await.unwrap();
    assert_eq!(results[0].ownership, Ownership::PlatformModified);
    drop(rec);
    drop(ledger);

    let drift = || {
        let out = Command::new(BIN)
            .arg("--ledger-dir")
            .arg(base.join("ledger"))
            .args(["ledger", "drift"])
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        serde_json::from_slice::<serde_json::Value>(&out.stdout).unwrap()
    };
    assert_eq!(drift()["modified"], serde_json::json!([]));
    sh(&format!("echo 'PermitRootLogin yes' >> {}", file.display()));
    let v = drift();
    assert_eq!(v["modified"].as_array().unwrap().len(), 1, "{v}");
    assert_eq!(
        v["modified"][0]["differences"],
        serde_json::json!(["content"])
    );
    assert_eq!(v["modified"][0]["job_id"], "job-e2e-drift");

    std::fs::remove_dir_all(dir).unwrap();
    std::fs::remove_dir_all(&base).unwrap();
}

/// Ticket 025.2: a grant with `host.power` restarts the host for real, and
/// a grant without it does not. The host goes down at the end of this test,
/// so it asks for a second switch and runs alone:
///
/// ```text
/// HAZELMINX_DISPOSABLE_HOST=1 HAZELMINX_ALLOW_HOST_REBOOT=1 cargo test \
///     -p hazelminx-privileged --test linux_host host_power -- --ignored
/// ```
#[tokio::test]
#[ignore = "restarts the host; see the test docs"]
async fn host_power_restarts_a_real_host_only_with_its_own_permission() {
    // CI runs this file's ignored tests on its own runner, which must not
    // be restarted: without the second switch the test does nothing.
    if std::env::var("HAZELMINX_ALLOW_HOST_REBOOT").as_deref() != Ok("1") {
        eprintln!("skipped: set HAZELMINX_ALLOW_HOST_REBOOT=1 to restart this host");
        return;
    }
    require_disposable_root_host();
    let base = fresh_root_dir("hazelminx-e2e-power");
    let ledger_dir = base.join("state").join("ledger");
    let out = Command::new(BIN)
        .arg("--ledger-dir")
        .arg(&ledger_dir)
        .args(["snapshot", "capture"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let key = SigningKey::generate(&mut rand::rngs::OsRng);
    let ex = Executor::start(&base, &ledger_dir, &key, "p");
    let reboot = Action::HostPower {
        mode: PowerMode::Reboot,
    };

    // Managing services is not the permission to restart the host.
    let services = grant(&key, "g-power-0", &[PERM_HOST_SERVICES_MANAGE]);
    let refused = ex
        .client
        .execute("req-power-0", &services, &reboot, |_, _| {})
        .await
        .unwrap_err();
    println!("POWER without host.power: {refused:?}");
    assert_eq!(
        sh("systemctl is-system-running || true").status.code(),
        Some(0)
    );
    let jobs = String::from_utf8(sh("systemctl list-jobs --no-legend").stdout).unwrap();
    assert!(!jobs.contains("reboot.target"), "{jobs}");

    // The right permission, bound to the other mode, is not enough either.
    let mut wrong = grant(&key, "g-power-w", &[PERM_HOST_POWER]);
    wrong.binding = Action::HostPower {
        mode: PowerMode::Poweroff,
    }
    .binding();
    wrong.sign(&key);
    let refused = ex
        .client
        .execute("req-power-w", &wrong, &reboot, |_, _| {})
        .await
        .unwrap_err();
    println!("POWER with a grant bound to poweroff: {refused:?}");

    let mut g = grant(&key, "g-power-1", &[PERM_HOST_POWER]);
    g.binding = reboot.binding();
    g.sign(&key);
    let r = ex
        .client
        .execute_for_job("req-power-1", Some("job-power-1"), &g, &reboot, |_, _| {})
        .await
        .unwrap();
    println!("POWER with host.power: {r}");
    assert_eq!(r["mode"], "reboot");
    assert_eq!(r["requested"], true);
    // The intent is on disk before systemd was asked.
    let ledger = std::fs::read_to_string(ledger_dir.join("ledger.jsonl")).unwrap();
    println!("POWER ledger lines: {}", ledger.lines().count());
    assert!(ledger.contains("reboot.target"), "{ledger}");
    assert!(ledger.contains("job-power-1"), "{ledger}");
}

/// Ticket 022.1 against the real systemd: what it lists, each verb, and what
/// is refused before anything is sent.
#[tokio::test]
#[ignore = "changes the host; see the module docs"]
async fn unit_actions_do_what_systemd_then_reports() {
    require_disposable_root_host();
    let base = fresh_root_dir("hazelminx-e2e-units");
    let write = |name: &str, body: &str| {
        std::fs::write(format!("/etc/systemd/system/{name}"), body).unwrap();
    };
    write(
        "hzx-u-full.service",
        "[Unit]\nDescription=hzx full\n[Service]\nExecStart=/bin/sleep infinity\nExecReload=/bin/true\n[Install]\nWantedBy=multi-user.target\n",
    );
    write(
        "hzx-u-static.service",
        "[Unit]\nDescription=hzx static\n[Service]\nExecStart=/bin/sleep infinity\n",
    );
    write(
        "hzx-u-broken.service",
        "[Service]\nType=oneshot\nExecStart=/bin/false\n",
    );
    write(
        "hzx-u-static.timer",
        "[Timer]\nOnCalendar=daily\n[Install]\nWantedBy=timers.target\n",
    );
    write("hzx-u-tpl@.service", "[Service]\nExecStart=/bin/true\n");
    sh(
        "ln -sf /usr/lib/systemd/system/systemd-poweroff.service /etc/systemd/system/hzx-u-alias.service
        systemctl daemon-reload
        systemctl disable --now hzx-u-full.service hzx-u-static.timer
        systemctl stop hzx-u-static.service
        systemctl reset-failed hzx-u-broken.service || true",
    );

    let key = SigningKey::generate(&mut rand::rngs::OsRng);
    let ledger_dir = base.join("state").join("ledger");
    let out = Command::new(BIN)
        .arg("--ledger-dir")
        .arg(&ledger_dir)
        .args(["snapshot", "capture"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let ex = Executor::start(&base, &ledger_dir, &key, "u");
    let run = async |id: &str, action: Action| {
        let mut g = grant(
            &key,
            &format!("g-{id}"),
            &[PERM_HOST_SERVICES_READ, PERM_HOST_SERVICES_MANAGE],
        );
        g.binding = action.binding();
        g.sign(&key);
        ex.client
            .execute(&format!("req-{id}"), &g, &action, |_, _| {})
            .await
    };
    let control = |unit: &str, verb: UnitVerb| Action::UnitControl {
        unit: RestartableUnit::try_from(unit.to_string()).unwrap(),
        verb,
    };

    // The list, against what systemd itself says.
    let list = run("list", Action::UnitList {}).await.unwrap();
    let units = list["units"].as_array().unwrap();
    let find = |name: &str| units.iter().find(|u| u["name"] == name);
    println!("UNITS listed: {}", units.len());
    let full = find("hzx-u-full.service").unwrap();
    assert_eq!(full["description"], "hzx full");
    assert_eq!(full["unitFileState"], "disabled");
    assert_eq!(full["activeState"], "inactive");
    assert_eq!(full["canReload"], true);
    assert_eq!(
        find("hzx-u-static.service").unwrap()["unitFileState"],
        "static"
    );
    assert_eq!(
        find("hzx-u-static.timer").unwrap()["triggers"],
        serde_json::json!(["hzx-u-static.service"])
    );
    assert!(find("hzx-u-tpl@.service").is_none());
    assert!(
        find("hzx-u-alias.service").is_none(),
        "an alias is not a unit"
    );
    let mut names: Vec<_> = units.iter().map(|u| u["name"].as_str().unwrap()).collect();
    names.dedup();
    assert_eq!(names.len(), units.len(), "a unit is listed twice");

    // Every verb.
    for (verb, field, want) in [
        (UnitVerb::Start, "activeState", "active"),
        (UnitVerb::Reload, "activeState", "active"),
        (UnitVerb::Restart, "activeState", "active"),
        (UnitVerb::Enable, "unitFileState", "enabled"),
        (UnitVerb::Disable, "unitFileState", "disabled"),
        (UnitVerb::Stop, "activeState", "inactive"),
    ] {
        let r = run(verb.verb(), control("hzx-u-full.service", verb))
            .await
            .unwrap_or_else(|e| panic!("{verb:?}: {e:?}"));
        assert_eq!(r[field], want, "{verb:?}: {r}");
    }

    // A running timer says when it runs next, and that it can start the
    // service again after a stop.
    run("timer", control("hzx-u-static.timer", UnitVerb::Start))
        .await
        .unwrap();
    let t = run(
        "inspect",
        Action::UnitInspect {
            unit: UnitName::try_from("hzx-u-static.timer".to_string()).unwrap(),
        },
    )
    .await
    .unwrap();
    println!("UNITS timer: {t}");
    assert!(
        t["units"][0]["nextRun"].as_str().unwrap().ends_with("UTC"),
        "{t}"
    );
    run("svc", control("hzx-u-static.service", UnitVerb::Start))
        .await
        .unwrap();
    let r = run("svc-stop", control("hzx-u-static.service", UnitVerb::Stop))
        .await
        .unwrap();
    assert_eq!(r["triggeredBy"], serde_json::json!(["hzx-u-static.timer"]));

    // Refused, or failed, with the reason. The alias is asked to reload, so
    // that a broken check could not power this host off.
    for (id, unit, verb, want) in [
        (
            "r1",
            "hzx-u-static.service",
            UnitVerb::Enable,
            "no start-at-boot",
        ),
        (
            "r2",
            "hzx-u-static.service",
            UnitVerb::Reload,
            "does not support reload",
        ),
        ("r3", "hzx-u-none.service", UnitVerb::Start, "no unit"),
        (
            "r4",
            "hzx-u-broken.service",
            UnitVerb::Start,
            "failed (failed)",
        ),
        (
            "r5",
            "hzx-u-alias.service",
            UnitVerb::Reload,
            "systemd-poweroff.service",
        ),
    ] {
        let e = format!("{:?}", run(id, control(unit, verb)).await.unwrap_err());
        println!("UNITS {verb:?} {unit}: {e}");
        assert!(e.contains(want), "{verb:?} {unit}: {e}");
    }

    // `restart_service` asks the same questions. The alias leads to a
    // harmless stand-in here, so a broken check leaves a file, not a dead
    // host.
    write(
        "systemd-poweroff.service",
        "[Service]\nType=oneshot\nExecStart=/bin/touch /run/hzx-u-power-ran\n",
    );
    sh(
        "rm -f /run/hzx-u-power-ran /etc/systemd/system/hzx-u-alias.service
        ln -s /etc/systemd/system/systemd-poweroff.service /etc/systemd/system/hzx-u-alias.service
        systemctl daemon-reload",
    );
    let e = run(
        "alias-restart",
        Action::RestartService {
            unit: RestartableUnit::try_from("hzx-u-alias.service".to_string()).unwrap(),
        },
    )
    .await;
    println!("UNITS restart_service of an alias: {e:?}");
    let ran = Path::new("/run/hzx-u-power-ran").exists();
    sh(
        "rm -f /etc/systemd/system/systemd-poweroff.service /etc/systemd/system/hzx-u-alias.service /run/hzx-u-power-ran; systemctl daemon-reload",
    );
    assert!(!ran, "restart_service ran the power unit through its alias");
    assert!(format!("{:?}", e.unwrap_err()).contains("systemd-poweroff.service"));

    // Stopping what the agent needs would stop the agent, two steps away.
    write(
        "hzx-u-mid.service",
        "[Unit]\nRequires=hzx-u-full.service\n[Service]\nExecStart=/bin/sleep infinity\n",
    );
    write(
        "hazelminx-agent.service",
        "[Unit]\nRequires=hzx-u-mid.service\n[Service]\nExecStart=/bin/sleep infinity\n",
    );
    sh("systemctl daemon-reload; systemctl start hazelminx-agent.service");
    for (id, verb) in [("p1", UnitVerb::Stop), ("p2", UnitVerb::Restart)] {
        let e = run(id, control("hzx-u-full.service", verb))
            .await
            .unwrap_err();
        println!("UNITS {verb:?} what the agent needs: {e:?}");
        assert!(format!("{e:?}").contains("would also stop"), "{e:?}");
        sh("systemctl is-active hazelminx-agent.service hzx-u-full.service");
    }
    let d = run(
        "inspect2",
        Action::UnitInspect {
            unit: UnitName::try_from("hzx-u-full.service".to_string()).unwrap(),
        },
    )
    .await
    .unwrap();
    assert_eq!(
        d["dependencies"]["alsoStops"],
        serde_json::json!(["hazelminx-agent.service", "hzx-u-mid.service"])
    );
    assert_eq!(d["dependencies"]["carriesPlatform"], true);
    assert_eq!(t["dependencies"]["carriesPlatform"], false);

    // Reading is not managing.
    let stop = control("hzx-u-full.service", UnitVerb::Stop);
    let mut g = grant(&key, "g-read", &[PERM_HOST_SERVICES_READ]);
    g.binding = stop.binding();
    g.sign(&key);
    ex.client
        .execute("req-read", &g, &stop, |_, _| {})
        .await
        .unwrap_err();

    ex.stop();
    sh(
        "systemctl stop hzx-u-static.timer hzx-u-full.service; rm -f /etc/systemd/system/hzx-u-* /etc/systemd/system/hazelminx-agent.service; systemctl daemon-reload",
    );
}

/// Ticket 022.3 against the real systemd: settings are checked before `/etc`
/// is touched, take effect after a restart, and are kept by the ledger.
#[tokio::test]
#[ignore = "changes the host; see the module docs"]
async fn unit_settings_are_checked_written_and_put_back() {
    require_disposable_root_host();
    let base = fresh_root_dir("hazelminx-e2e-unit-config");
    let unit = "hzx-c-app.service";
    let dir = "/etc/systemd/system/hzx-c-app.service.d";
    let own = format!("{dir}/90-hazelminx.conf");
    let body = "[Unit]\nDescription=hzx config\n[Service]\nExecStart=/bin/sleep infinity\n";
    sh(&format!("rm -rf {dir}; systemctl stop {unit}; true"));
    std::fs::write(format!("/etc/systemd/system/{unit}"), body).unwrap();
    sh(&format!(
        "chmod 644 /etc/systemd/system/{unit}; ln -sf /etc/systemd/system/{unit} /etc/systemd/system/hzx-c-alias.service
        systemctl daemon-reload; systemctl start {unit}"
    ));
    let show = |p: &str| {
        String::from_utf8_lossy(&sh(&format!("systemctl show -P {p} {unit}")).stdout)
            .trim()
            .to_string()
    };

    let key = SigningKey::generate(&mut rand::rngs::OsRng);
    let ledger_dir = base.join("state").join("ledger");
    let out = Command::new(BIN)
        .arg("--ledger-dir")
        .arg(&ledger_dir)
        .args(["snapshot", "capture"])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let ex = Executor::start(&base, &ledger_dir, &key, "c");
    let n = std::cell::Cell::new(0);
    let run = async |action: &Action, perms: &[&str], binding: Option<String>| {
        n.set(n.get() + 1);
        let mut g = grant(&key, &format!("g-c{}", n.get()), perms);
        g.binding = binding;
        g.sign(&key);
        ex.client
            .execute(&format!("req-c{}", n.get()), &g, action, |_, _| {})
            .await
            .map_err(|e| format!("{e:?}"))
    };
    let write = |unit: &str, expected: Option<&str>, content: Option<&str>| -> Action {
        serde_json::from_value(serde_json::json!({
            "kind": "unit_config_write", "unit": unit, "expected": expected, "content": content
        }))
        .unwrap()
    };
    let sha = |s: &str| hazelminx_privileged::ledger::store::sha256_hex(s.as_bytes());
    let configure = &["host.services.configure"][..];
    let go = async |a: Action| run(&a, configure, a.binding()).await;

    // The grant must carry the permission and be for exactly this content.
    let nice5 = "[Service]\nNice=5\n";
    let a = write(unit, None, Some(nice5));
    let e = run(
        &a,
        &[PERM_HOST_SERVICES_READ, PERM_HOST_SERVICES_MANAGE],
        a.binding(),
    )
    .await
    .unwrap_err();
    println!("CONFIG no permission: {e}");
    assert!(e.contains("Permission"), "{e}");
    let other = write(unit, None, Some("[Service]\nExecStartPre=/bin/id\n"));
    let e = run(&a, configure, other.binding()).await.unwrap_err();
    println!("CONFIG other content's grant: {e}");
    assert!(!Path::new(dir).exists());

    // What systemd would take with a warning, or not at all.
    for (bad, want) in [
        ("[Service]\nNoSuchKey=5\n", "Unknown key"),
        ("[Service]\nNice=abc\n", "value of Nice="),
        ("[Servce]\nNice=5\n", "Unknown section"),
        ("nonsense\n", "outside of section"),
        ("[Service]\nExecStart=\n", "no ExecStart"),
        (
            "[Service]\nExecStart=\nExecStart=/no/such\n",
            "not executable",
        ),
        // systemd repeats these, and they can hold a password.
        (
            "[Service]\nEnvironment=\"A=1 \\\n DB_PASS=hunter2\n",
            "value of Environment=",
        ),
        (
            "[Service]\nExecStart=\nExecStart=/bin/sleep \"--password=hunter2\n",
            "value of ExecStart=",
        ),
        (
            "[Service]\nSetCredential=a:hunter2\\q\n",
            "value of SetCredential=",
        ),
    ] {
        let e = go(write(unit, None, Some(bad))).await.unwrap_err();
        println!("CONFIG refused: {e}");
        assert!(e.contains(want) && e.contains("nothing was changed"), "{e}");
        assert!(!e.contains("hunter2"), "{e}");
        assert!(!Path::new(dir).exists());
    }

    // Good settings: loaded, but the running process keeps the old ones.
    let r = go(a).await.unwrap();
    println!("CONFIG written: {r}");
    assert_eq!(std::fs::read_to_string(&own).unwrap(), nice5);
    assert_eq!(
        (show("Nice"), show("NeedDaemonReload")),
        ("5".into(), "no".into())
    );
    assert_eq!(show("ActiveState"), "active");

    // Changed by hand since: refused, and the hand's work stays.
    let hand = "[Service]\nNice=7\n";
    std::fs::write(&own, hand).unwrap();
    let nice6 = "[Service]\nNice=6\n";
    let e = go(write(unit, Some(&sha(nice5)), Some(nice6)))
        .await
        .unwrap_err();
    println!("CONFIG conflict: {e}");
    assert!(e.contains("changed by somebody else"), "{e}");
    assert_eq!(std::fs::read_to_string(&own).unwrap(), hand);
    let read: Action =
        serde_json::from_value(serde_json::json!({"kind": "unit_config_read", "unit": unit}))
            .unwrap();
    let r = go(read).await.unwrap();
    assert_eq!(r["own"]["content"], hand);
    assert_eq!(r["files"][0]["content"], body);
    assert_eq!(r["needsReload"], true, "{r}");

    // The ledger keeps what is replaced, where the answer says it is.
    let r = go(write(unit, Some(&sha(hand)), Some(nice6)))
        .await
        .unwrap();
    println!("CONFIG replaced: {r}");
    let backup = r["backupPath"].as_str().unwrap();
    assert_eq!(std::fs::read_to_string(backup).unwrap(), hand);
    let r = go(write(unit, Some(&sha(nice6)), None)).await.unwrap();
    assert!(r["sha256"].is_null());
    assert!(!Path::new(dir).exists());
    assert_eq!(show("Nice"), "0");
    assert_eq!(
        std::fs::read_to_string(format!("/etc/systemd/system/{unit}")).unwrap(),
        body
    );

    for (u, want) in [
        ("hzx-c-alias.service", "another name"),
        ("hzx-c-none.service", "no unit"),
    ] {
        let e = go(write(u, None, Some(nice5))).await.unwrap_err();
        println!("CONFIG {u}: {e}");
        assert!(e.contains(want), "{e}");
    }
    let left = sh("ls -d /run/hazelminx-verify-* 2>/dev/null | wc -l");
    assert_eq!(String::from_utf8_lossy(&left.stdout).trim(), "0");
    let log = ex.stop();
    let ledger = std::fs::read_to_string(ledger_dir.join("ledger.jsonl")).unwrap();
    assert!(ledger.contains(&own), "{ledger}");
    // Names of settings may be there (why one was refused), values may not.
    for v in ["Nice=5", "Nice=6", "Nice=7", "Nice=abc", "hunter2"] {
        assert!(!ledger.contains(v), "the ledger holds {v}: {log}");
    }
}

/// A cgroup outside every systemd unit, removed once it is empty.
struct OwnCgroup(PathBuf);

impl OwnCgroup {
    fn new() -> Self {
        let dir = PathBuf::from("/sys/fs/cgroup/hzx-processes-test");
        let _ = std::fs::remove_dir(&dir);
        std::fs::create_dir(&dir).unwrap();
        OwnCgroup(dir)
    }

    fn take(&self, pid: u32) {
        std::fs::write(self.0.join("cgroup.procs"), pid.to_string()).unwrap();
    }
}

impl Drop for OwnCgroup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir(&self.0);
    }
}

/// Ends its process however the test ends.
struct Spawned(std::process::Child);

impl Drop for Spawned {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[tokio::test]
#[ignore = "changes the host; see the module docs"]
async fn a_process_is_ended_only_while_it_is_the_one_that_was_named() {
    require_disposable_root_host();
    let base = fresh_root_dir("hzx-processes");
    let key = SigningKey::generate(&mut rand::rngs::OsRng);
    let ledger_dir = base.join("state").join("ledger");
    let out = Command::new(BIN)
        .arg("--ledger-dir")
        .arg(&ledger_dir)
        .args(["snapshot", "capture"])
        .output()
        .unwrap();
    assert!(out.status.success());
    let ex = Executor::start(&base, &ledger_dir, &key, "p");
    let run_with = async |id: &str, perms: &[&str], action: Action| {
        let mut g = grant(&key, &format!("g-{id}"), perms);
        g.binding = action.binding();
        g.sign(&key);
        ex.client
            .execute(&format!("req-{id}"), &g, &action, |_, _| {})
            .await
    };
    let all = &[PERM_HOST_PROCESSES_READ, PERM_HOST_PROCESSES_MANAGE];
    let action = |process: &serde_json::Value, act: serde_json::Value| -> Action {
        serde_json::from_value(
            serde_json::json!({"kind": "process_control", "process": process, "act": act}),
        )
        .unwrap()
    };
    let term = || serde_json::json!({"verb": "terminate"});
    // In a cgroup of their own: a process in the service the executor runs in
    // is protected, and CI runs this whole test inside one service.
    let cgroup = OwnCgroup::new();
    let spawn = |cmd: &str| {
        let p = Spawned(
            Command::new("/bin/sh")
                .args(["-c", cmd, "S3cretArgument"])
                .stdin(Stdio::null())
                .spawn()
                .unwrap(),
        );
        cgroup.take(p.0.id());
        p
    };

    let mut gentle = spawn("while :; do sleep 0.1; done");
    let mut stubborn = spawn("trap '' TERM; while :; do sleep 0.1; done");
    let list = run_with("list", all, Action::ProcessList { pid: None })
        .await
        .unwrap();
    let text = list.to_string();
    assert!(
        !text.contains("S3cret") && !text.contains("while"),
        "arguments left the host"
    );
    let find = |pid: u32| {
        list["processes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["process"]["pid"] == pid)
            .unwrap_or_else(|| panic!("{pid} is not listed"))
            .clone()
    };
    println!(
        "PROCESSES listed: {}",
        list["processes"].as_array().unwrap().len()
    );
    let g = find(gentle.0.id());
    assert_eq!(g["user"], "root");
    assert!(g["memoryBytes"].as_u64().unwrap() > 0);
    assert!(g["cpuPercent"].is_number() && g["protection"].is_null());
    let started = OffsetDateTime::parse(
        g["startedAt"].as_str().unwrap(),
        &time::format_description::well_known::Rfc3339,
    )
    .unwrap();
    assert!(
        (OffsetDateTime::now_utc() - started).whole_seconds().abs() < 30,
        "{started}"
    );
    assert_eq!(find(1)["protection"], "init");
    assert_eq!(find(std::process::id())["protection"], "platform");

    // PID 1 and the platform stay, and reading is not managing.
    for pid in [1, std::process::id()] {
        let e = run_with(
            &format!("no-{pid}"),
            all,
            action(&find(pid)["process"], term()),
        )
        .await
        .unwrap_err();
        assert!(e.to_string().contains("nothing was done"), "{e}");
    }
    let read_only = &[PERM_HOST_PROCESSES_READ];
    run_with("read", read_only, action(&g["process"], term()))
        .await
        .unwrap_err();
    assert!(gentle.0.try_wait().unwrap().is_none());

    // The priority, as the kernel reads it back.
    let nice = serde_json::json!({"verb": "priority", "nice": 7});
    let r = run_with("nice", all, action(&g["process"], nice))
        .await
        .unwrap();
    assert_eq!(r["nice"], 7);
    let stat = std::fs::read_to_string(format!("/proc/{}/stat", gentle.0.id())).unwrap();
    assert_eq!(stat.split(' ').nth(18), Some("7"), "{stat}");

    // One that ignores the request is reported as still there.
    let s = find(stubborn.0.id())["process"].clone();
    let r = run_with("term", all, action(&s, term())).await.unwrap();
    assert_eq!(r["exited"], false);
    let kill = serde_json::json!({"verb": "kill"});
    let r = run_with("kill", all, action(&s, kill.clone()))
        .await
        .unwrap();
    assert_eq!(r["exited"], true);
    stubborn.0.wait().unwrap();

    let r = run_with("gentle", all, action(&g["process"], term()))
        .await
        .unwrap();
    assert_eq!(r["exited"], true);
    gentle.0.wait().unwrap();

    // The same PID for another process: the kernel is told which to give out.
    let pid = gentle.0.id();
    let mut heir = None;
    for _ in 0..200 {
        std::fs::write("/proc/sys/kernel/ns_last_pid", (pid - 1).to_string()).unwrap();
        let p = Spawned(Command::new("/bin/sleep").arg("60").spawn().unwrap());
        if p.0.id() == pid {
            heir = Some(p);
            break;
        }
    }
    let mut heir = heir.expect("the PID was given out again");
    for (id, act) in [("heir-1", term()), ("heir-2", kill)] {
        let e = run_with(id, all, action(&g["process"], act))
            .await
            .unwrap_err();
        assert!(e.to_string().contains("belongs to another process"), "{e}");
    }
    assert!(heir.0.try_wait().unwrap().is_none(), "the heir was harmed");
    println!("PID {pid} was reused and its new owner left alone");
}
