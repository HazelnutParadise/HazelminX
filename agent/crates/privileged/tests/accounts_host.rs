//! The account actions with the account tools of the host this runs on
//! (ticket 023.2). It adds and removes accounts and sudo rules, so it runs
//! only in a throwaway container of each distribution, as root:
//! `accounts_host.sh <static binary>` runs it everywhere.
#![cfg(target_os = "linux")]

use hazelminx_privileged::action::Action;
use hazelminx_privileged::command::{HostRunner, OutputSink};
use hazelminx_privileged::executor::{Executor, HostExecutor};
use hazelminx_protocol::accounts::*;
use serde_json::{Value, json};
use std::process::{Command, Stdio};
use std::sync::Arc;

const PASSWORD: &str = "S3cret: horse, battery $1 'staple'";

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

async fn list() -> AccountReport {
    let v = ask(json!({"kind": "account_list"})).await.unwrap();
    let text = v.to_string();
    assert!(
        !text.contains("$6$") && !text.contains("$y$"),
        "a hash left the host"
    );
    serde_json::from_value(v).unwrap()
}

async fn of(name: &str) -> Account {
    let all = list().await.accounts;
    all.into_iter().find(|a| a.name == name).unwrap()
}

async fn apply(name: &str, uid: Option<u32>, act: Value) -> Result<AccountChanged, String> {
    ask(json!({"kind": "account_apply", "name": name, "uid": uid, "act": act}))
        .await
        .map(|v| serde_json::from_value(v).unwrap())
}

async fn inspect(name: &str) -> AccountUse {
    let v = ask(json!({"kind": "account_inspect", "name": name})).await;
    serde_json::from_value(v.unwrap()).unwrap()
}

fn create(groups: &[&str]) -> Value {
    json!({"verb": "create", "full_name": "Ann $HOME %n", "shell": "/bin/bash", "groups": groups})
}

#[tokio::test]
#[ignore = "changes the host's accounts; run in a throwaway container"]
async fn accounts_are_changed_and_the_way_in_is_kept() {
    assert_eq!(
        std::env::var("HAZELMINX_DISPOSABLE_HOST").as_deref(),
        Ok("1"),
        "set HAZELMINX_DISPOSABLE_HOST=1 only in a throwaway container"
    );
    let admins = if sh("getent group wheel").is_empty() {
        "sudo"
    } else {
        "wheel"
    };
    sh("printf 'files:x:3000:\\n' >> /etc/group");
    // As on a cloud host: root cannot log in.
    sh("usermod -p '*' root");
    let sudoers = || sh("cat /etc/sudoers | sha256sum; ls -A /etc/sudoers.d");
    let untouched = sudoers();
    let r = list().await;
    let root = r.accounts.iter().find(|a| a.name == "root").unwrap();
    assert_eq!(root.protection, Some(AccountProtection::Root));
    assert!(
        root.sudo.as_ref().unwrap().iter().any(|s| s.all),
        "{root:?}"
    );
    assert!(!root.reaches_root);
    assert!(
        r.groups.iter().any(|g| g.name == admins && g.gives_root),
        "{r:?}"
    );
    assert_eq!(r.sudo_unavailable, None);

    // Create: nobody can log in with it yet.
    let a = apply("ann", None, create(&[admins]))
        .await
        .unwrap()
        .account
        .unwrap();
    assert_eq!(
        (a.password, a.expired, a.ssh_keys),
        (PasswordState::None, false, Some(0))
    );
    assert_eq!(
        (a.full_name.as_str(), a.home.as_str()),
        ("Ann $HOME %n", "/home/ann")
    );
    let rule = &a.sudo.as_ref().unwrap()[0];
    assert!(rule.all && !rule.no_password && !a.reaches_root, "{a:?}");
    assert!(!sh("ls -d /proc/1/root/home/ann").is_empty());
    let ann = Some(a.uid);
    apply("ann", None, create(&[])).await.unwrap_err();
    // One that has no password is disabled and enabled again.
    let d = apply("ann", ann, json!({"verb": "disable"})).await.unwrap();
    assert!(d.account.unwrap().expired);
    let e = apply("ann", ann, json!({"verb": "enable"})).await.unwrap();
    assert!(!e.account.unwrap().expired);

    let password = json!({"verb": "password", "password": PASSWORD});
    let a = apply("ann", ann, password.clone())
        .await
        .unwrap()
        .account
        .unwrap();
    assert!(a.password == PasswordState::Set && a.reaches_root, "{a:?}");
    // The host itself takes the password for the right one, and no other.
    let takes = |p: &str| {
        let mut c = Command::new("sudo")
            .args(["-u", "ann", "sudo", "-S", "-k", "-p", "", "id", "-u"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        use std::io::Write;
        let _ = c
            .stdin
            .take()
            .unwrap()
            .write_all(format!("{p}\n").as_bytes());
        String::from_utf8_lossy(&c.wait_with_output().unwrap().stdout).trim() == "0"
    };
    assert!(takes(PASSWORD), "sudo does not accept the new password");
    assert!(!takes("something else"));

    // A key counts as well, once it leads to root without a password.
    let key = apply("key", None, create(&[])).await.unwrap();
    let key = key.account.unwrap();
    sh("H=/proc/1/root/home/key; mkdir -p $H/.ssh; echo 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl key' > $H/.ssh/authorized_keys
printf 'key ALL=(ALL) NOPASSWD: ALL\\n' > /etc/sudoers.d/95-key; chmod 440 /etc/sudoers.d/95-key");
    let k = of("key").await;
    assert!(k.ssh_keys == Some(1) && k.reaches_root, "{k:?}");
    let delete = json!({"verb": "delete", "home": "/home/key"});
    apply("key", Some(key.uid), delete).await.unwrap();
    sh("rm /etc/sudoers.d/95-key");

    // The only way in stays open.
    for act in [
        json!({"verb": "disable"}),
        json!({"verb": "delete", "home": "/home/ann"}),
        json!({"verb": "groups", "add": [], "remove": [admins]}),
    ] {
        let e = apply("ann", ann, act.clone()).await.unwrap_err();
        assert!(e.contains("lock everybody out"), "{act}: {e}");
    }
    assert!(of("ann").await.reaches_root);

    // sudo by HazelminX's own file.
    let bob = apply("bob", None, create(&[]))
        .await
        .unwrap()
        .account
        .unwrap();
    assert_eq!(bob.sudo, Some(vec![]));
    let b = Some(bob.uid);
    let b_password = json!({"verb": "password", "password": "another one 2"});
    apply("bob", b, b_password).await.unwrap();
    let r = apply("bob", b, json!({"verb": "sudo", "allow": true}))
        .await
        .unwrap();
    let bob = r.account.unwrap();
    assert!(bob.reaches_root, "{bob:?}");
    println!("RULE {:?}", bob.sudo);
    assert_eq!(
        sh("stat -c '%a %U:%G' /etc/sudoers.d/90-hazelminx-bob"),
        "440 root:root"
    );
    // Now ann is not the only one any more, and then bob is.
    let a = apply("ann", ann, json!({"verb": "disable"}))
        .await
        .unwrap()
        .account
        .unwrap();
    assert!(a.expired && a.password == PasswordState::Locked && !a.reaches_root);
    let e = apply("bob", b, json!({"verb": "sudo", "allow": false}))
        .await
        .unwrap_err();
    assert!(e.contains("lock everybody out"), "{e}");
    let a = apply("ann", ann, json!({"verb": "enable"}))
        .await
        .unwrap()
        .account
        .unwrap();
    assert!(a.password == PasswordState::Set && a.reaches_root, "{a:?}");
    assert!(takes(PASSWORD), "the old password works again");
    let r = apply("bob", b, json!({"verb": "sudo", "allow": false}))
        .await
        .unwrap();
    assert_eq!(r.account.unwrap().sudo, Some(vec![]));
    assert_eq!(sudoers(), untouched, "something was left behind");

    // sudo settings that are broken already, and ones that skip the folder.
    sh("printf 'x ALL=(ALL ALL\\n' > /etc/sudoers.d/00-broken; chmod 440 /etc/sudoers.d/00-broken");
    let e = apply("bob", b, json!({"verb": "sudo", "allow": true}))
        .await
        .unwrap_err();
    assert!(e.contains("nothing was changed"), "{e}");
    sh(
        "rm /etc/sudoers.d/00-broken; cp -p /etc/sudoers /tmp/s; sed -i '/includedir/d' /etc/sudoers",
    );
    let e = apply("bob", b, json!({"verb": "sudo", "allow": true}))
        .await
        .unwrap_err();
    assert!(e.contains("does not read") && e.contains("put back"), "{e}");
    sh("cp -p /tmp/s /etc/sudoers");
    assert_eq!(sudoers(), untouched, "something was left behind");

    // Groups.
    let g = json!({"verb": "groups", "add": ["files"], "remove": []});
    let r = apply("bob", b, g).await.unwrap().account.unwrap();
    assert!(r.groups.contains(&"files".to_string()));
    let g = json!({"verb": "groups", "add": [], "remove": ["files"]});
    let r = apply("bob", b, g).await.unwrap().account.unwrap();
    assert_eq!(r.groups, ["bob"]);
    let g = json!({"verb": "groups", "add": ["nosuch"], "remove": []});
    assert!(apply("bob", b, g).await.unwrap_err().contains("no group"));

    // What still uses it, and what is refused because of that.
    sh("mkdir -p /srv/data /var/spool/cron; touch /srv/data/x; chown -R bob /srv/data
echo '5 4 * * * bob /bin/true' > /etc/cron.d/job; echo '5 4 * * * ann /bin/echo bob' > /etc/cron.d/other");
    // Services: one that runs, one that is only there, and one by its uid.
    let systemd = std::path::Path::new("/run/systemd/system").exists();
    if systemd {
        sh(&format!(
            "cd /etc/systemd/system
for s in run=bob off=bob uid={} other=ann; do
printf '[Service]\\nUser=%s\\nExecStart=/bin/sleep 300\\n' ${{s#*=}} > hzxt-${{s%%=*}}.service; done
systemctl daemon-reload; systemctl start hzxt-run hzxt-other",
            bob.uid
        ));
    }
    let mut run = Command::new("sudo")
        .args(["-u", "bob", "sleep", "300"])
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    std::thread::sleep(std::time::Duration::from_millis(500));
    let u = inspect("bob").await;
    assert!(
        u.processes
            .iter()
            .any(|p| p.name == "sleep" || p.name == "coreutils"),
        "{u:?}"
    );
    assert_eq!(u.schedules, ["/etc/cron.d/job"]);
    if systemd {
        let named = ["hzxt-off.service", "hzxt-run.service", "hzxt-uid.service"];
        let mut found = u.services.clone();
        found.sort();
        assert_eq!(found, named);
        println!("SERVICES {found:?}");
        sh(
            "systemctl stop hzxt-run hzxt-other; rm /etc/systemd/system/hzxt-*; systemctl daemon-reload",
        );
    } else {
        assert!(u.services.is_empty());
    }
    let places: Vec<&str> = u.files.iter().map(|f| f.directory.as_str()).collect();
    assert!(
        places.contains(&"/home/bob") && places.contains(&"/srv/data"),
        "{places:?}"
    );
    assert!(u.files_complete && u.others_reach_root);
    let delete = json!({"verb": "delete", "home": "/home/bob"});
    let e = apply("bob", b, delete.clone()).await.unwrap_err();
    assert!(e.contains("still runs"), "{e}");
    for p in &u.processes {
        sh(&format!("kill {}", p.process.pid));
    }
    run.wait().unwrap();

    // Not the uid that was planned for, and accounts that are not people's.
    let e = apply("bob", Some(bob.uid + 7), delete.clone())
        .await
        .unwrap_err();
    assert!(e.contains("another account"), "{e}");
    let e = apply("bob", b, json!({"verb": "delete", "home": "/srv"}))
        .await
        .unwrap_err();
    assert!(e.contains("home"), "{e}");
    for (name, uid) in [("root", 0), ("daemon", of("daemon").await.uid)] {
        for act in [json!({"verb": "disable"}), json!({"verb": "delete"})] {
            apply(name, Some(uid), act).await.unwrap_err();
        }
    }
    sh("useradd -r -M hazelminx-agent");
    let own = of("hazelminx-agent").await;
    assert_eq!(own.protection, Some(AccountProtection::Platform));
    apply("hazelminx-agent", Some(own.uid), json!({"verb": "disable"}))
        .await
        .unwrap_err();

    // Deleted with its sudo rule and its home.
    apply("bob", b, json!({"verb": "sudo", "allow": true}))
        .await
        .unwrap();
    let r = apply("bob", b, delete).await.unwrap();
    assert_eq!(
        r,
        AccountChanged {
            account: None,
            home_kept: false
        }
    );
    assert_eq!(
        sh("getent passwd bob; ls -d /proc/1/root/home/bob 2>/dev/null"),
        ""
    );
    assert_eq!(
        sudoers(),
        untouched,
        "its sudo rule was left for the next bob"
    );
    println!(
        "ACCOUNTS ok on {}",
        sh(". /etc/os-release; echo $PRETTY_NAME")
    );
}
