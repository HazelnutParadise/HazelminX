//! The SSH actions with the sshd of the host this runs on (ticket 026.1):
//! what HazelminX writes is what lets somebody in. It adds accounts and runs
//! sshd, so it runs only in a throwaway container of each distribution, as
//! root: `accounts_host.sh <static binary> <log directory> ssh`.
#![cfg(target_os = "linux")]

use hazelminx_privileged::action::Action;
use hazelminx_privileged::command::{HostRunner, OutputSink};
use hazelminx_privileged::executor::{Executor, HostExecutor};
use hazelminx_protocol::ssh::*;
use serde_json::{Value, json};
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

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

async fn report() -> SshReport {
    let v = ask(json!({"kind": "ssh_read"})).await.unwrap();
    serde_json::from_value(v).unwrap()
}

async fn keys_of(name: &str) -> AccountKeys {
    let v = ask(json!({"kind": "ssh_read", "name": name}))
        .await
        .unwrap();
    let r: SshReport = serde_json::from_value(v).unwrap();
    r.accounts.into_iter().next().unwrap()
}

/// One change to the first file sshd reads, from what is there now.
async fn change(name: &str, act: Value) -> Result<KeyFile, String> {
    let a = keys_of(name).await;
    change_from(&a, a.files[0].sha256.clone(), act).await
}

async fn change_from(a: &AccountKeys, was: Option<String>, act: Value) -> Result<KeyFile, String> {
    ask(
        json!({"kind": "ssh_key_apply", "name": a.name, "uid": a.uid,
        "file": a.files[0].path, "expected": was, "act": act}),
    )
    .await
    .map(|v| serde_json::from_value::<SshKeysChanged>(v).unwrap().file)
}

/// Logs in over SSH and tells who one is then.
fn login(key: &str, user: &str) -> String {
    sh(&format!(
        "ssh -p 2222 -i /run/k/{key} -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=no \
         -o UserKnownHostsFile=/dev/null -o ConnectTimeout=5 {user}@127.0.0.1 id -un 2>/run/k/err"
    ))
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "adds accounts and runs sshd; run in a throwaway container"]
async fn a_key_that_is_added_logs_in_and_one_that_is_taken_away_does_not() {
    assert_eq!(
        std::env::var("HAZELMINX_DISPOSABLE_HOST").as_deref(),
        Ok("1"),
        "set HAZELMINX_DISPOSABLE_HOST=1 only in a throwaway container"
    );
    // The homes are outside the sandbox, so accounts are made there too.
    let outside = std::path::Path::new("/run/systemd/system").exists();
    let useradd = |n: &str| {
        let add = format!("useradd -m -s /bin/bash {n}");
        if outside {
            sh(&format!("systemd-run --quiet --wait --pipe {add}"));
        } else {
            sh(&add);
        }
        // Locked passwords keep keys out on some of them.
        sh(&format!("usermod -p '*' {n}"));
    };
    sh(
        "usermod -p '*' root; mkdir -p /run/k /run/sshd; rm -f /run/nologin
for t in ed25519 rsa ecdsa; do ssh-keygen -q -t $t -N '' -C \"$t key\" -f /run/k/$t; done
ssh-keygen -q -t ed25519 -N '' -f /run/k/cmd
printf 'ann ALL=(ALL) NOPASSWD: ALL\\n' > /etc/sudoers.d/95-ann; chmod 440 /etc/sudoers.d/95-ann",
    );
    for n in ["ann", "bob", "eve"] {
        useradd(n);
    }
    let home = "/proc/1/root/home";
    let public = |k: &str| sh(&format!("cat /run/k/{k}.pub"));
    let print = |k: &str| sh(&format!("ssh-keygen -lf /run/k/{k}.pub | cut -d' ' -f2"));
    // Where people log in, not in this sandbox. Port 2222 is not in the file.
    let serve = || {
        let run = "/usr/sbin/sshd -D -p 2222 -o PidFile=/run/k/pid";
        sh(&if outside {
            format!(
                "systemctl stop hzxt-sshd; systemd-run --quiet --collect --unit=hzxt-sshd {run}"
            )
        } else {
            format!("kill $(cat /run/k/pid); sleep 0.3; {run} >/dev/null 2>&1 &")
        });
        std::thread::sleep(std::time::Duration::from_millis(700));
    };
    serve();

    // Settings and host keys as OpenSSH's own tools tell them.
    let r = report().await;
    let s = r.settings.as_ref().unwrap();
    assert!(r.installed && r.problem.is_none());
    assert_eq!(s.ports, [22]);
    assert_eq!(
        (s.root_login.as_str(), s.key_login),
        ("prohibit-password", true)
    );
    assert!(!s.host_keys.is_empty());
    for k in &s.host_keys {
        let theirs = sh(&format!("ssh-keygen -lf {} | cut -d' ' -f2", k.path));
        assert_eq!(k.fingerprint.as_deref(), Some(theirs.as_str()), "{k:?}");
    }

    // Added, and it really opens the door; so does every type of key.
    assert_eq!(login("ed25519", "ann"), "");
    for k in ["ed25519", "rsa", "ecdsa"] {
        let act = json!({"verb": "add", "key": public(k), "label": format!("{k} 筆電")});
        change("ann", act).await.unwrap();
        assert_eq!(login(k, "ann"), "ann", "{k}: {}", sh("cat /run/k/err"));
    }
    assert_eq!(
        sh(&format!(
            "stat -c '%a %U:%G' {home}/ann/.ssh {home}/ann/.ssh/authorized_keys"
        )),
        "700 ann:ann\n600 ann:ann"
    );
    let a = keys_of("ann").await;
    assert_eq!(a.files[0].keys[1].fingerprint, print("rsa"));
    assert_eq!(a.files[0].keys[1].label.as_deref(), Some("rsa 筆電"));
    assert_eq!(
        (a.key_login, a.files[0].problem.clone()),
        (Some(true), None)
    );

    // Off, on and away.
    let one = |verb: &str, k: &str| json!({"verb": verb, "fingerprint": print(k)});
    change("ann", one("disable", "rsa")).await.unwrap();
    assert_eq!(login("rsa", "ann"), "");
    assert_eq!(login("ed25519", "ann"), "ann");
    change("ann", one("enable", "rsa")).await.unwrap();
    assert_eq!(login("rsa", "ann"), "ann");
    change("ann", one("remove", "rsa")).await.unwrap();
    assert_eq!(login("rsa", "ann"), "");

    // What a person wrote stays, and goes on working: the option as well.
    let file = format!("{home}/ann/.ssh/authorized_keys");
    sh(&format!(
        "printf '# mine\\r\\n\\ncommand=\"echo only this\",no-pty %s' \"$(cat /run/k/cmd.pub)\" >> {file}"
    ));
    let before = sh(&format!("sed -n '/# mine/,$p' {file} | sha256sum"));
    change("ann", one("disable", "ecdsa")).await.unwrap();
    change("ann", one("remove", "ecdsa")).await.unwrap();
    assert_eq!(
        sh(&format!("sed -n '/# mine/,$p' {file} | sha256sum")),
        before
    );
    assert_eq!(login("cmd", "ann"), "only this");

    // ann is the only way to root, and only with the ed25519 key.
    for verb in ["disable", "remove"] {
        let e = change("ann", one(verb, "ed25519")).await.unwrap_err();
        assert!(e.contains("locked out"), "{e}");
    }
    assert_eq!(login("ed25519", "ann"), "ann");

    // Changed by somebody else since it was read.
    let read = keys_of("ann").await;
    sh(&format!("printf '\\n# later\\n' >> {file}"));
    let e = change_from(&read, read.files[0].sha256.clone(), one("remove", "cmd")).await;
    assert!(e.unwrap_err().contains("not what it was"));

    // Somebody else's file, one others can write to, and links.
    let bob = keys_of("bob").await;
    let add = json!({"verb": "add", "key": public("rsa")});
    let ssh = format!("{home}/bob/.ssh");
    for (make, why) in [
        (
            format!("mkdir -m 700 {ssh}; chown eve {ssh}"),
            "belongs to another account",
        ),
        (
            format!("mkdir {ssh}; chown bob {ssh}; chmod 775 {ssh}"),
            "others can write",
        ),
        (
            format!("ln -s /etc/ssh {ssh}; chown -h bob {ssh}"),
            "symbolic link",
        ),
        (
            format!(
                "mkdir -m 700 {ssh}; ln -s /etc/shadow {ssh}/authorized_keys; chown -hR bob {ssh}"
            ),
            "symbolic link",
        ),
        (
            format!("mkdir -m 700 {ssh}; mkfifo {ssh}/authorized_keys; chown -R bob {ssh}"),
            "not a regular file",
        ),
    ] {
        sh(&make);
        let e = change_from(&bob, None, add.clone()).await.unwrap_err();
        assert!(
            e.contains(why) && e.contains("nothing was changed"),
            "{make}: {e}"
        );
        sh(&format!("rm -rf {ssh}"));
    }

    // The owner keeps swapping the directory for a link to one of root's
    // while keys are written: nothing outside the home is ever touched.
    sh("mkdir -p /proc/1/root/opt/trap; echo root > /proc/1/root/opt/trap/authorized_keys");
    sh(&format!("mkdir -m 700 {ssh}; chown bob:bob {ssh}"));
    let stop = Arc::new(AtomicBool::new(false));
    let (halt, dir) = (stop.clone(), ssh.clone());
    let pause = |us: u32| std::thread::sleep(std::time::Duration::from_micros(us.into()));
    let swapper = std::thread::spawn(move || {
        let (away, link) = (format!("{dir}.away"), format!("{dir}.link"));
        std::os::unix::fs::symlink("/opt/trap", &link).unwrap();
        let mut n = 0u32;
        while !halt.load(Ordering::Relaxed) {
            std::fs::rename(&dir, &away).unwrap();
            let _ = std::fs::rename(&link, &dir);
            pause(n * 7 % 400);
            let _ = std::fs::rename(&dir, &link);
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::rename(&away, &dir).unwrap();
            // Long enough for some writes to get through, and never in step.
            pause(n * 131 % 3000);
            n += 1;
        }
        n
    });
    let (mut wrote, mut refused) = (0, 0);
    for _ in 0..200 {
        let now = keys_of("bob").await.files.remove(0);
        let verb = if now.keys.is_empty() {
            add.clone()
        } else {
            one("remove", "rsa")
        };
        let was = now.sha256;
        match change_from(&bob, was, verb).await {
            Ok(_) => wrote += 1,
            Err(_) => refused += 1,
        }
    }
    stop.store(true, Ordering::Relaxed);
    let swaps = swapper.join().unwrap();
    println!("SWAPS {swaps}, wrote {wrote}, refused {refused}");
    assert!(swaps > 100 && wrote > 10 && refused > 10);
    assert_eq!(
        sh(
            "ls -A /proc/1/root/opt/trap; cat /proc/1/root/opt/trap/authorized_keys; stat -c %U /proc/1/root/opt/trap /proc/1/root/opt/trap/authorized_keys"
        ),
        "authorized_keys\nroot\nroot\nroot"
    );
    sh(&format!("rm -rf {ssh} {ssh}.link {ssh}.away"));

    // A directory of root's in the home, which its owner may rename: put where
    // the new `.ssh` was just made, it must not be handed over.
    use std::os::unix::fs::MetadataExt;
    let held = format!("{home}/bob/held");
    let (mut swaps, mut got) = (0, 0);
    for _ in 0..300 {
        std::fs::create_dir(&held).unwrap();
        std::fs::write(format!("{held}/secret"), "root's").unwrap();
        let ino = std::fs::metadata(&held).unwrap().ino();
        let stop = Arc::new(AtomicBool::new(false));
        let (halt, dir, from) = (stop.clone(), ssh.clone(), held.clone());
        let thief = std::thread::spawn(move || {
            while !halt.load(Ordering::Relaxed) {
                if std::fs::rename(&dir, format!("{dir}.away")).is_ok() {
                    return std::fs::rename(&from, &dir).is_ok();
                }
            }
            false
        });
        let _ = change_from(&bob, None, add.clone()).await;
        stop.store(true, Ordering::Relaxed);
        swaps += u32::from(thief.join().unwrap());
        let of_root = [&held, &ssh]
            .into_iter()
            .filter_map(|d| std::fs::metadata(d).ok())
            .find(|m| m.ino() == ino)
            .unwrap();
        got += u32::from(of_root.uid() != 0);
        for d in [&held, &ssh, &format!("{ssh}.away")] {
            let _ = std::fs::remove_dir_all(d);
        }
    }
    println!("THIEF swapped {swaps}, got {got}");
    assert!(swaps > 100 && got == 0, "swapped {swaps}, got {got}");

    // Another place for one account only, made by root and read by eve.
    sh(
        "mkdir -m 755 /etc/ssh/keys; printf '\\nMatch User eve\\n AuthorizedKeysFile /etc/ssh/keys/%%u\\n PasswordAuthentication no\\n' >> /etc/ssh/sshd_config",
    );
    serve();
    let eve = keys_of("eve").await;
    assert_eq!(eve.files[0].path, "/etc/ssh/keys/eve");
    change("eve", add.clone()).await.unwrap();
    assert_eq!(login("rsa", "eve"), "eve", "{}", sh("cat /run/k/err"));
    assert_eq!(sh("stat -c '%a %U' /etc/ssh/keys/eve"), "644 root");

    // Settings sshd does not take are said to be so.
    sh("echo junk >> /etc/ssh/sshd_config");
    let r = report().await;
    assert!(r.installed && r.settings.is_none(), "{r:?}");
    assert!(r.problem.unwrap().contains("sshd_config"));
    let e = change_from(&eve, None, add).await.unwrap_err();
    assert!(e.contains("not known where"), "{e}");
    sh("kill $(cat /run/k/pid)");
    println!("SSH ok: {}", sh("ssh -V 2>&1"));
}
