use super::keys::{edit, opens_a_shell, read as read_keys};
use super::*;
use crate::BoxFuture;
use crate::action::{Action, PERM_HOST_SSH_KEYS_MANAGE, PERM_HOST_SSH_READ};
use crate::command::CommandOutput;
use base64::Engine;
use serde_json::{Value, json};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::sync::Mutex;

fn blob(parts: &[&[u8]]) -> String {
    let b: Vec<u8> = parts
        .iter()
        .flat_map(|p| [&(p.len() as u32).to_be_bytes()[..], p].concat())
        .collect();
    base64::engine::general_purpose::STANDARD.encode(b)
}

/// An ed25519 key that differs by `n`.
fn key(n: u8) -> String {
    format!("ssh-ed25519 {}", blob(&[b"ssh-ed25519", &[n; 32]]))
}

fn print_of(n: u8) -> String {
    let (keys, _) = read_keys(key(n).as_bytes());
    keys[0].fingerprint.clone()
}

fn act(v: Value) -> KeyAct {
    serde_json::from_value(v).unwrap()
}

fn on(verb: &str, n: u8) -> KeyAct {
    act(json!({"verb": verb, "fingerprint": print_of(n)}))
}

const MACHINE: &[u8] =
    b"# kept by hand\r\n\n  from=\"10.0.0.0/8, x\",command=\"echo \\\"hi, there\\\"\",no-pty ";

/// Everything a change must leave alone, with keys 1 and 2 in it.
fn hand_made() -> Vec<u8> {
    [
        MACHINE,
        key(1).as_bytes(),
        b"  ann@work \xff\t\nnot a key at all\n",
        key(2).as_bytes(),
        b" two",
    ]
    .concat()
}

#[test]
fn keys_are_read_the_way_sshd_reads_them() {
    let (keys, unknown) = read_keys(&hand_made());
    assert_eq!((keys.len(), unknown), (2, 1));
    assert_eq!(keys[0].options, ["from", "command", "no-pty"]);
    assert_eq!(keys[0].comment, "ann@work \u{fffd}");
    assert!(!opens_a_shell(&keys[0]) && opens_a_shell(&keys[1]));
    assert_eq!(
        (keys[1].kind.as_str(), keys[1].comment.as_str()),
        ("ssh-ed25519", "two")
    );
    // A line whose type and key do not belong together is no key.
    let wrong = key(1).replace("ssh-ed25519 ", "ssh-rsa ");
    for l in [
        wrong.as_str(),
        "ssh-ed25519",
        "ssh-ed25519 AAAA x",
        "from=\"a ssh-ed25519",
    ] {
        assert_eq!(read_keys(l.as_bytes()), (vec![], 1), "{l}");
    }
}

#[test]
fn a_fingerprint_is_the_one_openssh_shows() {
    // `ssh-keygen -lf` on this line.
    let line =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl github";
    let (keys, _) = read_keys(line.as_bytes());
    assert_eq!(
        keys[0].fingerprint,
        "SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU"
    );
    assert!(Fingerprint::try_from(keys[0].fingerprint.clone()).is_ok());
    for bad in [
        "",
        "SHA256:",
        "MD5:aa",
        "SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOq",
    ] {
        assert!(Fingerprint::try_from(bad.to_string()).is_err(), "{bad}");
    }
}

#[test]
fn a_change_leaves_every_other_byte_alone() {
    let was = hand_made();
    let add = act(
        json!({"verb": "add", "key": format!("{}  new   one ", key(3)), "label": " 我的筆電 "}),
    );
    let added = edit(&was, &add).unwrap();
    let line = format!(
        "\n# hazelminx-label {} 我的筆電\n{} new one\n",
        print_of(3),
        key(3)
    );
    assert_eq!(added, [&was[..], line.as_bytes()].concat());
    let (keys, _) = read_keys(&added);
    assert_eq!(keys[2].label.as_deref(), Some("我的筆電"));
    // Taken out again, only the line break it needed is left.
    assert_eq!(
        edit(&added, &on("remove", 3)).unwrap(),
        [&was[..], b"\n"].concat()
    );

    // Off and on again gives the same bytes, options and all.
    for n in [1, 2] {
        let off = edit(&was, &on("disable", n)).unwrap();
        let (keys, _) = read_keys(&off);
        assert_eq!(keys.iter().filter(|k| k.disabled).count(), 1);
        assert!(
            !off.windows(key(n).len() + 1)
                .any(|w| w == [b"\n", key(n).as_bytes()].concat())
        );
        assert_eq!(edit(&off, &on("enable", n)).unwrap(), was);
        edit(&off, &on("disable", n)).unwrap_err();
    }
    edit(&was, &on("enable", 1)).unwrap_err();

    // A name, another name, and none again.
    let named = |l: Value| act(json!({"verb": "label", "fingerprint": print_of(2), "label": l}));
    let a = edit(&was, &named(json!("a"))).unwrap();
    let b = edit(&a, &named(json!("b"))).unwrap();
    let (keys, _) = read_keys(&b);
    assert_eq!(keys[1].label.as_deref(), Some("b"));
    assert_eq!(edit(&b, &named(Value::Null)).unwrap(), was);
}

#[test]
fn one_key_is_never_there_twice_and_goes_from_everywhere() {
    let again = |n| act(json!({"verb": "add", "key": key(n)}));
    // With other options and another comment it is still the same key.
    let e = edit(&hand_made(), &again(1)).unwrap_err();
    assert!(e.contains("already"), "{e}");
    let off = edit(&hand_made(), &on("disable", 2)).unwrap();
    assert!(edit(&off, &again(2)).unwrap_err().contains("turned off"));

    let twice = format!("{0} a\nno-pty {0} b\n{1}\n", key(1), key(2));
    let gone = edit(twice.as_bytes(), &on("remove", 1)).unwrap();
    assert_eq!(gone, format!("{}\n", key(2)).as_bytes());
    let off = edit(twice.as_bytes(), &on("disable", 1)).unwrap();
    assert!(read_keys(&off).0.iter().filter(|k| k.disabled).count() == 2);
    edit(&gone, &on("remove", 1)).unwrap_err();
}

#[test]
fn only_a_usable_public_key_is_added() {
    let take = |s: &str| PublicKey::try_from(s.to_string());
    assert_eq!(
        take(&format!(" {}\tme \n", key(1))).unwrap().as_str(),
        format!("{} me", key(1))
    );
    let rsa = |bytes: usize| {
        let mut n = vec![0u8];
        n.extend(vec![0xffu8; bytes]);
        format!("ssh-rsa {}", blob(&[b"ssh-rsa", &[1, 0, 1], &n]))
    };
    take(&rsa(256)).unwrap();
    assert!(take(&rsa(128)).unwrap_err().contains("1024 bits"));
    let point = [&[4u8][..], &[9; 64]].concat();
    let ec = |curve: &[u8]| blob(&[b"ecdsa-sha2-nistp256", curve, &point]);
    take(&format!("ecdsa-sha2-nistp256 {}", ec(b"nistp256"))).unwrap();
    for (bad, why) in [
        (
            format!("ecdsa-sha2-nistp256 {}", ec(b"nistp384")),
            "not complete",
        ),
        (
            format!("ssh-ed25519 {}", blob(&[b"ssh-ed25519", &[1; 31]])),
            "not complete",
        ),
        (
            format!("ssh-dss {}", blob(&[b"ssh-dss", b"x"])),
            "not accepted",
        ),
        (format!("command=\"x\" {}", key(1)), "without options"),
        (format!("{}\n{}", key(1), key(2)), "one line"),
        (format!("{} a\rb", key(1)), "one line"),
        ("-----BEGIN OPENSSH PRIVATE KEY-----".into(), "private key"),
        ("ssh-ed25519".into(), "not a public key"),
        (format!("# {}", key(1)), "not a public key"),
    ] {
        let e = take(&bad).unwrap_err();
        assert!(e.contains(why), "{bad}: {e}");
    }
    for bad in ["", "  ", "a\nb", &"x".repeat(101)] {
        assert!(KeyLabel::try_from(bad.to_string()).is_err());
    }
}

const BASE: &str = "port 22\nport 2222\nlistenaddress 0.0.0.0:22\npubkeyauthentication yes\npasswordauthentication no\nkbdinteractiveauthentication no\nusepam yes\npermitrootlogin without-password\nauthorizedkeysfile .ssh/authorized_keys .ssh/authorized_keys2\nauthenticationmethods any\nauthorizedkeyscommand none\nhostkey /etc/ssh/a\nhostkey /etc/ssh/b\n";

#[test]
fn a_key_counts_only_where_sshd_takes_it() {
    let lets = |extra: &str, name: &str, uid| {
        SshKeys::parse(&format!("{BASE}{extra}")).lets_in(name, uid, &["ops".to_string()])
    };
    assert!(lets("", "ann", 1000) && lets("", "root", 0));
    assert!(!lets("permitrootlogin no\n", "root", 0));
    assert!(!lets("permitrootlogin forced-commands-only\n", "root", 0));
    assert!(!lets("pubkeyauthentication no\n", "ann", 1000));
    assert!(lets("authorizedkeysfile /etc/keys/%u\n", "ann", 1000));
    assert!(!lets("authorizedkeysfile none\n", "ann", 1000));
    assert!(!lets(
        "authenticationmethods publickey,password\n",
        "ann",
        1000
    ));
    assert!(lets(
        "authenticationmethods publickey,password publickey\n",
        "ann",
        1000
    ));
    assert!(!lets("allowusers bob\n", "ann", 1000));
    assert!(lets("allowusers bob\nallowusers ann\n", "ann", 1000));
    assert!(!lets("denyusers a*\n", "ann", 1000) && !lets("denygroups ops\n", "ann", 1000));
    assert!(!lets("allowgroups staff\n", "ann", 1000));
    assert!(lets("allowgroups staff ops\n", "ann", 1000));
    assert!(!SshKeys::parse("").lets_in("ann", 1000, &[]));

    let typed =
        |extra: &str, uid| SshKeys::parse(&format!("{BASE}{extra}")).takes_password("x", uid, &[]);
    assert!(!typed("", 1000) && typed("passwordauthentication yes\n", 1000));
    assert!(typed("kbdinteractiveauthentication yes\n", 1000));
    assert!(!typed("passwordauthentication yes\n", 0));
}

#[test]
fn the_files_are_the_ones_sshd_names() {
    let u = Passwd::for_test("ann", 1000, "/home/ann");
    let of = |files: &str| {
        let s = SshKeys::parse(&format!("authorizedkeysfile {files}\n"));
        let f = s.files_of(&u);
        f.iter()
            .map(|p| p.display().to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(
        of(".ssh/a %h/b /etc/keys/%u/%U-100%%"),
        ["/home/ann/.ssh/a", "/home/ann/b", "/etc/keys/ann/1000-100%"]
    );
    assert!(of("none").is_empty() && of("/k/%x").is_empty());
    assert_eq!(
        SshKeys::parse("").files_of(&u),
        [Path::new("/home/ann/.ssh/authorized_keys")]
    );
}

#[test]
fn a_socket_counts_only_while_it_listens() {
    let text = "Listen=0.0.0.0:2200 (Stream)\nListen=[::]:2200 (Stream)\nListen=/run/x (FIFO)\nActiveState=";
    assert_eq!(
        parse_listen(&format!("{text}active\n")),
        ["0.0.0.0:2200", "[::]:2200"]
    );
    assert!(parse_listen(&format!("{text}inactive\n")).is_empty());
}

type Sshds = dyn Fn(&str) -> Result<String, String> + Send + Sync;

/// A host with ann (sudo without a password, keys only) and bob.
struct Host {
    dir: tempfile::TempDir,
    calls: Mutex<Vec<String>>,
    sshd: Box<Sshds>,
}

impl CommandRunner for Host {
    fn run(
        &self,
        spec: CommandSpec,
        _sink: OutputSink,
    ) -> BoxFuture<'static, std::io::Result<CommandOutput>> {
        let program = spec
            .program
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        let args: Vec<&str> = spec.args.iter().map(|a| a.to_str().unwrap()).collect();
        self.calls
            .lock()
            .unwrap()
            .push(format!("{program} {}", args.join(" ")));
        let said = match program.as_str() {
            "sudo" if args.last() == Some(&"ann") => Ok("User ann may run the following commands on h:\n\nSudoers entry: /etc/sudoers\n    Options: !authenticate\n    Commands:\n\tALL\n".to_string()),
            "sudo" => Ok("User x is not allowed to run sudo on h.\n".into()),
            "sshd" => (self.sshd)(args.last().unwrap()),
            _ => Ok(String::new()),
        };
        let (code, text) = match said {
            Ok(t) => (0, t),
            Err(t) => (255, t),
        };
        let out = CommandOutput {
            exit_code: Some(code),
            stdout: text.clone().into_bytes(),
            stderr: text.into_bytes(),
            truncated: false,
        };
        Box::pin(async move { Ok(out) })
    }
}

const FILE: &str = "/home/ann/.ssh/authorized_keys";

impl Host {
    fn new(sshd: impl Fn(&str) -> Result<String, String> + Send + Sync + 'static) -> Arc<Self> {
        let dir = tempfile::tempdir().unwrap();
        let h = Host {
            dir,
            calls: Mutex::default(),
            sshd: Box::new(sshd),
        };
        h.put("etc/passwd", "root:x:0:0:root:/root:/bin/bash\ndaemon:x:1:1::/usr/sbin:/usr/sbin/nologin\nann:x:1000:1000::/home/ann:/bin/bash\nbob:x:1001:1001::/home/bob:/bin/bash\n");
        h.put("etc/group", "root:x:0:\nann:x:1000:\nbob:x:1001:\n");
        h.put(
            "etc/shadow",
            "root:*:1::::::\nann:!:1::::::\nbob:!:1::::::\n",
        );
        h.put("usr/sbin/sshd", "");
        h.put("usr/bin/sudo", "");
        h.put("etc/ssh/a.pub", &format!("{} root@h\n", key(9)));
        h.put("home/bob/x", "");
        h.put(&FILE[1..], &format!("{} ann\n", key(1)));
        Arc::new(h)
    }
    fn usual() -> Arc<Self> {
        Host::new(|_| Ok(BASE.into()))
    }
    fn at(&self, p: &str) -> PathBuf {
        self.dir.path().join(p.trim_start_matches('/'))
    }
    fn put(&self, p: &str, text: &str) {
        std::fs::create_dir_all(self.at(p).parent().unwrap()).unwrap();
        std::fs::write(self.at(p), text).unwrap();
        self.mode(p, 0o644);
    }
    fn mode(&self, p: &str, mode: u32) {
        std::fs::set_permissions(self.at(p), std::fs::Permissions::from_mode(mode)).unwrap();
    }
    fn text(&self, p: &str) -> String {
        std::fs::read_to_string(self.at(p)).unwrap()
    }
    async fn report(self: &Arc<Self>, name: Option<&str>) -> SshReport {
        let name = name.map(|n| UserName::try_from(n.to_string()).unwrap());
        let v = read(self.clone(), self.dir.path(), None, name)
            .await
            .unwrap();
        serde_json::from_value(v).unwrap()
    }
    async fn change(
        self: &Arc<Self>,
        name: &str,
        uid: u32,
        file: &str,
        a: KeyAct,
    ) -> Result<KeyFile, String> {
        let was = std::fs::read(self.at(file)).ok().map(|b| sha256_hex(&b));
        self.change_from(name, uid, file, was, a).await
    }
    async fn change_from(
        self: &Arc<Self>,
        name: &str,
        uid: u32,
        file: &str,
        was: Option<String>,
        a: KeyAct,
    ) -> Result<KeyFile, String> {
        let who = (UserName::try_from(name.to_string()).unwrap(), uid);
        let file = HostPath::try_from(file.to_string()).unwrap();
        let was = was.map(|w| Sha256Hex::try_from(w).unwrap());
        let v = apply(self.clone(), self.dir.path(), None, who, file, was, a)
            .await
            .map_err(|e| e.message)?;
        Ok(serde_json::from_value::<SshKeysChanged>(v).unwrap().file)
    }
}

fn add(n: u8) -> KeyAct {
    act(json!({"verb": "add", "key": key(n)}))
}

#[tokio::test]
async fn the_report_shows_settings_host_keys_and_whose_keys_open_what() {
    let h = Host::new(|arg| {
        Ok(if arg.starts_with("user=bob,") {
            format!("{BASE}passwordauthentication yes\nauthorizedkeysfile /etc/keys/%u\n")
        } else {
            BASE.into()
        })
    });
    h.put(
        "etc/keys/bob",
        &format!("command=\"secret-token\" {}\n", key(2)),
    );
    h.put("usr/sbin/.ssh/authorized_keys", &format!("{}\n", key(3)));
    let r = h.report(None).await;
    let s = r.settings.as_ref().unwrap();
    assert_eq!(
        (s.ports.as_slice(), s.root_login.as_str()),
        (&[22, 2222][..], "prohibit-password")
    );
    assert!(!s.password_login && s.key_login && !s.keys_command);
    assert_eq!(s.host_keys[0].fingerprint, Some(print_of(9)));
    assert!(
        s.host_keys[1]
            .problem
            .as_ref()
            .unwrap()
            .contains("not there")
    );
    let of = |n: &str| r.accounts.iter().find(|a| a.name == n).unwrap();
    // bob's own block in the settings counts.
    assert_eq!(
        (of("bob").password_login, of("ann").password_login),
        (Some(true), Some(false))
    );
    assert_eq!(of("bob").files[0].path, "/etc/keys/bob");
    assert_eq!(of("bob").files[0].keys[0].options, ["command"]);
    assert_eq!(of("ann").files.len(), 2);
    assert_eq!(of("ann").files[1].sha256, None);
    // A service that a key opens is shown, but nobody logs in with it.
    assert_eq!(of("daemon").key_login, Some(false));
    assert!(!serde_json::to_string(&r).unwrap().contains("secret-token"));
    assert_eq!(h.report(Some("ann")).await.accounts.len(), 1);
}

#[tokio::test]
async fn settings_sshd_does_not_accept_are_not_taken_for_the_usual_ones() {
    let h = Host::new(|_| Err("/etc/ssh/sshd_config line 3: bad".into()));
    let r = h.report(None).await;
    assert!(r.installed && r.settings.is_none());
    assert!(r.problem.unwrap().contains("line 3"));
    assert!(r.accounts.iter().all(|a| a.key_login.is_none()));
    let e = h.change("ann", 1000, FILE, add(5)).await.unwrap_err();
    assert!(
        e.contains("line 3") && e.contains("nothing was changed"),
        "{e}"
    );

    std::fs::remove_file(h.at("usr/sbin/sshd")).unwrap();
    let r = h.report(None).await;
    assert!(!r.installed && r.settings.is_none() && r.problem.is_some());
}

#[tokio::test]
async fn a_key_is_added_named_turned_off_and_removed() {
    let h = Host::usual();
    h.mode(FILE, 0o600);
    let f = h.change("ann", 1000, FILE, add(2)).await.unwrap();
    assert_eq!(f.keys.len(), 2);
    assert_eq!(f.sha256.unwrap(), sha256_hex(h.text(FILE).as_bytes()));
    assert_eq!(
        std::fs::metadata(h.at(FILE)).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let f = h.change("ann", 1000, FILE, on("disable", 1)).await.unwrap();
    assert!(f.keys[0].disabled);
    h.change("ann", 1000, FILE, on("enable", 1)).await.unwrap();
    h.change("ann", 1000, FILE, on("remove", 1)).await.unwrap();
    assert_eq!(h.text(FILE), format!("{}\n", key(2)));

    // An account that never had one gets the directory as well.
    let bobs = "/home/bob/.ssh/authorized_keys";
    h.change("bob", 1001, bobs, add(3)).await.unwrap();
    let mode = |p: &str| std::fs::metadata(h.at(p)).unwrap().permissions().mode() & 0o777;
    assert_eq!((mode("home/bob/.ssh"), mode(bobs)), (0o700, 0o600));
    let left: Vec<_> = std::fs::read_dir(h.at("home/bob/.ssh")).unwrap().collect();
    assert_eq!(left.len(), 1, "a temporary file stayed");
    // The same key in the second file would open it all the same.
    let second = "/home/bob/.ssh/authorized_keys2";
    let e = h.change("bob", 1001, second, add(3)).await.unwrap_err();
    assert!(e.contains("already"), "{e}");
}

#[tokio::test]
async fn the_last_way_in_is_kept() {
    let h = Host::usual();
    let e = |r: Result<KeyFile, String>| r.unwrap_err();
    for verb in ["remove", "disable"] {
        let why = e(h.change("ann", 1000, FILE, on(verb, 1)).await);
        assert!(why.contains("locked out"), "{why}");
    }
    // One that only runs a command is no way in.
    let limited = format!("{}\ncommand=\"x\" {}\n", key(1), key(2));
    h.put(FILE, &limited);
    assert!(e(h.change("ann", 1000, FILE, on("remove", 1)).await).contains("locked out"));
    h.change("ann", 1000, FILE, on("remove", 2)).await.unwrap();
    // Where its keys cannot be judged, it is kept too.
    h.put(FILE, &format!("command=\"x\" {}\n", key(1)));
    assert!(e(h.change("ann", 1000, FILE, on("remove", 1)).await).contains("locked out"));
    // Root with a key is another way in.
    h.put("root/.ssh/authorized_keys", &format!("{}\n", key(7)));
    h.change("ann", 1000, FILE, on("remove", 1)).await.unwrap();
    // bob leads nowhere.
    let bobs = "/home/bob/.ssh/authorized_keys";
    h.put(bobs, &format!("{}\n", key(4)));
    h.change("bob", 1001, bobs, on("remove", 4)).await.unwrap();
}

#[tokio::test]
async fn keys_in_another_place_count_as_a_way_in() {
    let h = Host::new(|_| Ok(format!("{BASE}authorizedkeysfile /etc/keys/%u\n")));
    h.put("etc/keys/ann", &format!("{}\n", key(1)));
    let e = h
        .change("ann", 1000, "/etc/keys/ann", on("remove", 1))
        .await
        .unwrap_err();
    assert!(e.contains("locked out"), "{e}");
    let e = h.change("ann", 1000, FILE, add(2)).await.unwrap_err();
    assert!(e.contains("does not look"), "{e}");
    h.change("bob", 1001, "/etc/keys/bob", add(2))
        .await
        .unwrap();
    // The account that reads it is not the one that made it.
    assert_eq!(
        std::fs::metadata(h.at("etc/keys/bob"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o644
    );

    let h = Host::new(|_| Ok(format!("{BASE}authorizedkeysfile /etc/keys/all\n")));
    h.put("etc/keys/all", "");
    let e = h
        .change("ann", 1000, "/etc/keys/all", add(2))
        .await
        .unwrap_err();
    assert!(e.contains("opens root as well"), "{e}");
}

#[tokio::test]
async fn what_is_not_safe_to_write_is_refused_and_says_why() {
    let h = Host::usual();
    let was = h.text(FILE);
    let e = h.change("ann", 1001, FILE, add(2)).await.unwrap_err();
    assert!(e.contains("another account"), "{e}");
    let e = h
        .change("daemon", 1, "/usr/sbin/.ssh/authorized_keys", add(2))
        .await
        .unwrap_err();
    assert!(e.contains("belongs to the system"), "{e}");
    // Changed since the plan, or there although it was not.
    for from in [None, Some(sha256_hex(b"before"))] {
        let e = h
            .change_from("ann", 1000, FILE, from, add(2))
            .await
            .unwrap_err();
        assert!(e.contains("not what it was"), "{e}");
    }
    for (p, mode) in [(FILE, 0o664), ("home/ann/.ssh", 0o777), ("home/ann", 0o775)] {
        let before = std::fs::metadata(h.at(p)).unwrap().permissions().mode();
        h.mode(p, mode);
        let e = h.change("ann", 1000, FILE, add(2)).await.unwrap_err();
        assert!(e.contains("others can write"), "{p}: {e}");
        h.mode(p, before);
    }
    assert_eq!(h.text(FILE), was);

    // The file, or its directory, is a link to somewhere else.
    h.put("etc/other/authorized_keys", "root's\n");
    std::fs::remove_file(h.at(FILE)).unwrap();
    symlink(h.at("etc/other/authorized_keys"), h.at(FILE)).unwrap();
    let e = h.change("ann", 1000, FILE, add(2)).await.unwrap_err();
    assert!(e.contains("symbolic link"), "{e}");
    std::fs::remove_dir_all(h.at("home/ann/.ssh")).unwrap();
    symlink(h.at("etc/other"), h.at("home/ann/.ssh")).unwrap();
    let e = h.change("ann", 1000, FILE, add(2)).await.unwrap_err();
    assert!(e.contains("symbolic link"), "{e}");
    let r = h.report(Some("ann")).await;
    let f = &r.accounts[0].files[0];
    assert!(f.keys.is_empty() && f.sha256.is_none() && f.problem.is_some());
    assert_eq!(h.text("etc/other/authorized_keys"), "root's\n");

    // Another name for a file that may be anybody's.
    std::fs::remove_file(h.at("home/ann/.ssh")).unwrap();
    std::fs::create_dir(h.at("home/ann/.ssh")).unwrap();
    std::fs::hard_link(h.at("etc/shadow"), h.at(FILE)).unwrap();
    let e = h.change("ann", 1000, FILE, add(2)).await.unwrap_err();
    assert!(e.contains("another name"), "{e}");
}

#[test]
fn a_directory_swapped_for_a_link_while_writing_leads_nowhere() {
    let h = Host::usual();
    h.put("etc/other/authorized_keys", "root's\n");
    let who = owner(&Passwd::for_test("ann", 1000, "/home/ann"));
    let found = Found::look(h.dir.path(), Path::new(FILE), &who, false);
    assert!(found.problem.is_none());
    std::fs::rename(h.at("home/ann/.ssh"), h.at("home/ann/moved")).unwrap();
    symlink(h.at("etc/other"), h.at("home/ann/.ssh")).unwrap();
    found.replace(b"new\n", (1000, 1000, 0o600)).unwrap();
    assert_eq!(h.text("etc/other/authorized_keys"), "root's\n");
    assert_eq!(h.text("home/ann/moved/authorized_keys"), "new\n");

    // Changed between reading and writing: it stays as they left it.
    let h = Host::usual();
    let found = Found::look(h.dir.path(), Path::new(FILE), &who, false);
    h.put(FILE, "theirs\n");
    let e = found.replace(b"new\n", (1000, 1000, 0o600)).unwrap_err();
    assert!(e.contains("somebody else"), "{e}");
    assert_eq!(h.text(FILE), "theirs\n");
    assert_eq!(std::fs::read_dir(h.at("home/ann/.ssh")).unwrap().count(), 1);
}

#[test]
fn a_link_on_the_way_to_the_homes_is_followed_when_root_made_it() {
    let h = Host::usual();
    std::fs::create_dir(h.at("data")).unwrap();
    std::fs::rename(h.at("home"), h.at("data/home")).unwrap();
    symlink("data/x/../home", h.at("home")).unwrap();
    std::fs::create_dir(h.at("data/x")).unwrap();
    let who = owner(&Passwd::for_test("ann", 1000, "/home/ann"));
    let look = || Found::look(h.dir.path(), Path::new(FILE), &who, false);
    assert!(look().problem.is_none() && look().bytes.is_some());
    // Round and round.
    std::fs::remove_file(h.at("home")).unwrap();
    symlink("home", h.at("home")).unwrap();
    assert!(look().unread);
}

#[test]
fn a_grant_is_for_one_change_to_one_file() {
    let of = |v: Value| -> Action { serde_json::from_value(v).unwrap() };
    let base = json!({"kind": "ssh_key_apply", "name": "ann", "uid": 1000, "file": FILE,
        "expected": "a".repeat(64), "act": {"verb": "disable", "fingerprint": print_of(1)}});
    let digest = |v: &Value| of(v.clone()).binding().unwrap();
    let first = digest(&base);
    for (field, other) in [
        ("name", json!("bob")),
        ("uid", json!(1001)),
        ("file", json!("/home/ann/.ssh/authorized_keys2")),
        ("expected", Value::Null),
        ("act", json!({"verb": "remove", "fingerprint": print_of(1)})),
        (
            "act",
            json!({"verb": "disable", "fingerprint": print_of(2)}),
        ),
        ("act", json!({"verb": "add", "key": key(1)})),
    ] {
        let mut v = base.clone();
        v[field] = other;
        assert_ne!(digest(&v), first, "{field}");
    }
    assert_eq!(of(base).required_permission(), PERM_HOST_SSH_KEYS_MANAGE);
    assert_eq!(
        of(json!({"kind": "ssh_read"})).required_permission(),
        PERM_HOST_SSH_READ
    );
}
