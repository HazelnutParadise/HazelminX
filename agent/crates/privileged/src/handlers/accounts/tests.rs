use super::apply::{AccountAct, apply, binding, sudo_file};
use super::*;
use crate::BoxFuture;
use crate::action::{Action, PERM_HOST_ACCOUNTS_MANAGE, PERM_HOST_ACCOUNTS_READ};
use crate::ledger::store::sha256_hex;
use serde_json::{Value, json};
use std::sync::Mutex;

const HASH: &str = "$6$salt$not-a-real-hash";

/// A host whose tools do what the test says. `answer` gets the program's
/// file name and its arguments.
struct Host {
    dir: tempfile::TempDir,
    calls: Mutex<Vec<CommandSpec>>,
    answer: Box<Answer>,
}

type Answer = dyn Fn(&Path, &str, &[String]) -> (i32, String) + Send + Sync;

impl CommandRunner for Host {
    fn run(
        &self,
        spec: CommandSpec,
        _sink: OutputSink,
    ) -> BoxFuture<'static, std::io::Result<CommandOutput>> {
        let program = spec.program.file_name().unwrap().to_str().unwrap();
        let args: Vec<String> = spec
            .args
            .iter()
            .map(|a| a.to_str().unwrap().to_string())
            .collect();
        let (code, text) = (self.answer)(self.dir.path(), program, &args);
        self.calls.lock().unwrap().push(spec.clone());
        let out = CommandOutput {
            exit_code: Some(code),
            stdout: text.clone().into_bytes(),
            stderr: text.into_bytes(),
            truncated: false,
        };
        Box::pin(async move { Ok(out) })
    }
}

fn host(
    answer: impl Fn(&Path, &str, &[String]) -> (i32, String) + Send + Sync + 'static,
) -> Arc<Host> {
    let dir = tempfile::tempdir().unwrap();
    let put = |p: &str, text: &str| {
        let f = dir.path().join(p);
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(f, text).unwrap();
    };
    put(
        "etc/passwd",
        "root:x:0:0:root:/root:/bin/bash\ndaemon:x:1:1::/usr/sbin:/usr/sbin/nologin\nann:x:1000:1000:Ann,,,:/home/ann:/bin/bash\nbob:x:1001:1001::/home/bob:/bin/bash\nin.ann:x:1002:1002::/home/ann/inner:/bin/bash\ntwin:x:1001:1001::/x:/bin/bash\n",
    );
    put(
        "etc/group",
        "root:x:0:\nadm:x:4:\nops:x:50:\nann:x:1000:\nbob:x:1001:\ndocker:x:990:bob\n",
    );
    put(
        "etc/shadow",
        &format!(
            "root:*:1::::::\ndaemon:*:1::::::\nann:{HASH}:20000::::::\nbob:!{HASH}:20000:::::1:\nin.ann:!:1::::::\n"
        ),
    );
    put("etc/shells", "# shells\n/bin/bash\n/usr/sbin/nologin\n");
    put(
        "etc/sudoers",
        "# %commented ALL=(ALL) ALL\n%ops\tALL=(ALL) ALL\n",
    );
    put("usr/bin/sudo", "");
    std::fs::create_dir_all(dir.path().join("etc/sudoers.d")).unwrap();
    std::fs::create_dir_all(dir.path().join("proc")).unwrap();
    Arc::new(Host {
        dir,
        calls: Mutex::default(),
        answer: Box::new(answer),
    })
}

fn entry(users: &str, options: &str, commands: &str) -> String {
    format!(
        "Matching Defaults entries for x on h:\n    env_reset\n\nUser x may run the following commands on h:\n\nSudoers entry: /etc/sudoers.d/a\n{users}{options}    Commands:\n{commands}"
    )
}

const ALL: &str = "    RunAsUsers: ALL\n";
const NOTHING: &str = "User x is not allowed to run sudo on h.\n";

/// Ann may do everything, nobody else anything; the settings are fine.
fn usual(_: &Path, program: &str, args: &[String]) -> (i32, String) {
    match program {
        "sudo" if args.last().unwrap() == "ann" => (0, entry(ALL, "", "\tALL\n")),
        "sudo" => (0, NOTHING.into()),
        _ => (0, String::new()),
    }
}

async fn read(h: &Arc<Host>) -> AccountReport {
    collect(
        &(h.clone() as Arc<dyn CommandRunner>),
        h.dir.path(),
        Some(1),
    )
    .await
    .unwrap()
}

async fn change(h: &Arc<Host>, name: &str, uid: Option<u32>, act: Value) -> Result<Value, String> {
    let act: AccountAct = serde_json::from_value(act).unwrap();
    let name = UserName::try_from(name.to_string()).unwrap();
    apply(h.clone(), h.dir.path(), None, name, uid, act)
        .await
        .map_err(|e| e.message)
}

/// The tools that change something, as they were called.
fn changes(h: &Host) -> Vec<String> {
    h.calls
        .lock()
        .unwrap()
        .iter()
        .map(|c| {
            let p = c.program.file_name().unwrap().to_str().unwrap();
            let a: Vec<_> = c.args.iter().map(|a| a.to_str().unwrap()).collect();
            format!("{p} {}", a.join(" "))
        })
        .filter(|c| !c.starts_with("sudo ") && !c.starts_with("visudo"))
        .collect()
}

#[test]
fn sudo_is_understood_in_every_form_it_answers_in() {
    let of = |t: &str| parse_sudo(t);
    let one = |t: &str| {
        let r = of(t).unwrap();
        assert_eq!(r.len(), 1, "{r:?}");
        (r[0].all, r[0].no_password)
    };
    assert_eq!(of(NOTHING), Some(vec![]));
    assert_eq!(one(&entry(ALL, "", "\tALL\n")), (true, false));
    let free = "    RunAsGroups: ALL\n    Options: setenv, !authenticate\n";
    assert_eq!(one(&entry(ALL, free, "\tALL\n")), (true, true));
    assert_eq!(one(&entry("", "", "\tALL\n")), (true, false));
    // Not as root, not everything, or taken away again.
    let other = "    RunAsUsers: www-data, postgres\n";
    assert!(!one(&entry(other, "", "\tALL\n")).0);
    assert!(!one(&entry(ALL, "", "\t/usr/bin/id\n")).0);
    assert!(!one(&entry(ALL, "", "\tALL\n\t!ALL\n")).0);
    assert!(one(&entry(ALL, "", "\tALL\n\t!/bin/su\n")).0);
    // sudo-rs names no file.
    let rs = entry(ALL, "", "\tALL\n").replace(" /etc/sudoers.d/a", "");
    assert_eq!(of(&rs).unwrap()[0].file, None);
    let two = entry(other, "", "\tALL\n") + "\nSudoers entry: /etc/sudoers\n    Commands:\n\tALL\n";
    let r = of(&two).unwrap();
    assert_eq!((r[0].all, r[1].all), (false, true));
    assert_eq!(r[1].file.as_deref(), Some("/etc/sudoers"));
    // No answer is not the same as "nothing".
    for t in [
        "",
        "sudo: unable to resolve host h",
        "/etc/sudoers:1: syntax error",
    ] {
        assert_eq!(of(t), None, "{t}");
    }
}

#[test]
fn a_password_field_and_an_expiry_date_are_told_apart() {
    let state = |f: &str| parse_shadow(&format!("x:{f}:1::::::"))["x"].state();
    assert_eq!(state(""), PasswordState::Empty);
    assert_eq!(state(HASH), PasswordState::Set);
    assert_eq!(state(&format!("!{HASH}")), PasswordState::Locked);
    for none in ["!", "!!", "*", "!*"] {
        assert_eq!(state(none), PasswordState::None, "{none}");
    }
    let expired = |d: &str| parse_shadow(&format!("x:!:1:::::{d}:"))["x"].expired(20_000);
    assert!(expired("1") && expired("0") && expired("20000"));
    assert!(!expired("") && !expired("-1") && !expired("20001"));
}

#[test]
fn a_key_counts_only_where_sshd_takes_it() {
    let base = "pubkeyauthentication yes\npermitrootlogin prohibit-password\nauthorizedkeysfile .ssh/authorized_keys .ssh/authorized_keys2\n";
    let lets = |extra: &str, name: &str, uid| {
        SshKeys::parse(&format!("{base}{extra}")).lets_in(name, uid, &["ops".to_string()])
    };
    assert!(lets("", "ann", 1000) && lets("", "root", 0));
    assert!(!lets("permitrootlogin no\n", "root", 0));
    assert!(!lets("permitrootlogin forced-commands-only\n", "root", 0));
    assert!(!lets("pubkeyauthentication no\n", "ann", 1000));
    assert!(!lets("authorizedkeysfile /etc/keys/%u\n", "ann", 1000));
    assert!(
        !lets("allowusers bob\n", "ann", 1000)
            && lets("allowusers bob\nallowusers ann\n", "ann", 1000)
    );
    assert!(!lets("denyusers a*\n", "ann", 1000) && !lets("denygroups ops\n", "ann", 1000));
    assert!(
        !lets("allowgroups staff\n", "ann", 1000) && lets("allowgroups staff ops\n", "ann", 1000)
    );
    assert!(!SshKeys::parse("").lets_in("ann", 1000, &[]));
}

#[test]
fn the_last_login_is_read_from_either_record() {
    let l = parse_lastlog2(
        "Username  Port  From  Latest\nann  pts/0  192.0.2.1  Fri Dec 26 10:00:00 +0200 2026\nbob   Sat Jan  3 01:02:03 +0000 2026\nroot  **Never logged in**\n",
    );
    assert_eq!(l["ann"].unix_timestamp(), 1_798_272_000);
    assert_eq!(l["bob"].unix_timestamp(), 1_767_402_123);
    assert_eq!(l.len(), 2);

    let dir = tempfile::tempdir().unwrap();
    let f = dir.path().join("lastlog");
    let mut bytes = vec![0u8; 292 * 3];
    bytes[292 * 2..292 * 2 + 4].copy_from_slice(&1_700_000_000i32.to_ne_bytes());
    std::fs::write(&f, bytes).unwrap();
    let mut l = Logins::File(std::fs::File::open(&f).unwrap());
    let mut of = |uid| {
        l.of(&Passwd {
            name: "x".into(),
            uid,
            gid: 0,
            full_name: String::new(),
            home: String::new(),
            shell: String::new(),
        })
    };
    assert_eq!(of(2).unwrap().unix_timestamp(), 1_700_000_000);
    assert_eq!((of(1), of(9)), (None, None));
}

#[test]
fn a_schedule_is_the_accounts_only_in_the_user_column() {
    for (line, is) in [
        ("5 4 * * * bob /bin/true", true),
        ("*/5 * * * *\tbob\t/bin/true", true),
        ("@daily bob /bin/true", true),
        ("5 4 * * * ann /bin/echo bob", false),
        ("# 5 4 * * * bob /bin/true", false),
        ("MAILTO=bob", false),
    ] {
        assert_eq!(runs_as(line, "bob"), is, "{line}");
    }
}

#[tokio::test]
async fn the_report_tells_who_leads_to_root_and_holds_no_hash() {
    let h = host(usual);
    let r = read(&h).await;
    let of = |n: &str| r.accounts.iter().find(|a| a.name == n).unwrap();
    assert!(of("ann").reaches_root && !of("bob").reaches_root && !of("root").reaches_root);
    assert_eq!(
        (of("ann").full_name.as_str(), of("ann").ssh_keys),
        ("Ann", Some(0))
    );
    assert!(of("bob").expired && of("bob").password == PasswordState::Locked);
    assert_eq!(of("root").protection, Some(AccountProtection::Root));
    // The agent's own uid is the platform's, whatever its name.
    assert_eq!(of("daemon").protection, Some(AccountProtection::Platform));
    assert_eq!(of("ann").protection, None);
    let gives: Vec<_> = r
        .groups
        .iter()
        .filter(|g| g.gives_root)
        .map(|g| g.name.as_str())
        .collect();
    assert_eq!(gives, ["docker", "ops", "root"]);
    assert_eq!(r.shells, ["/bin/bash"]);
    assert!(r.last_login_unavailable.is_some());
    let text = serde_json::to_string(&r).unwrap();
    assert!(!text.contains("$6$") && !text.contains("salt"));
}

#[tokio::test]
async fn sudo_that_does_not_answer_is_not_taken_for_no_sudo() {
    let h = host(|_, p, _| (i32::from(p == "sudo"), "syntax error".into()));
    let r = read(&h).await;
    assert!(r.accounts.iter().all(|a| a.sudo.is_none()));
    assert!(r.sudo_unavailable.unwrap().contains("syntax error"));
    let e = change(
        &h,
        "bob",
        Some(1001),
        json!({"verb": "sudo", "allow": true}),
    )
    .await;
    assert!(e.unwrap_err().contains("nothing was changed"));
    assert!(changes(&h).is_empty());
}

#[tokio::test]
async fn what_must_stay_is_refused_before_anything_runs() {
    let h = host(usual);
    let disable = json!({"verb": "disable"});
    for (name, uid, act, why) in [
        ("ann", Some(1000), disable.clone(), "lock everybody out"),
        (
            "ann",
            Some(1000),
            json!({"verb": "delete"}),
            "lock everybody out",
        ),
        ("ann", Some(1001), disable.clone(), "another account"),
        ("gone", Some(7), disable.clone(), "no account"),
        ("root", Some(0), disable.clone(), "is root"),
        (
            "root",
            Some(0),
            json!({"verb": "sudo", "allow": false}),
            "is root",
        ),
        (
            "daemon",
            Some(1),
            json!({"verb": "password", "password": "x"}),
            "belongs to the system",
        ),
        ("bob", Some(1001), json!({"verb": "enable"}), "same account"),
        (
            "ann",
            Some(1000),
            json!({"verb": "groups", "add": ["nosuch"], "remove": []}),
            "no group",
        ),
        (
            "ann",
            Some(1000),
            json!({"verb": "groups", "add": [], "remove": ["ann"]}),
            "main group",
        ),
        (
            "ann",
            Some(1000),
            json!({"verb": "groups", "add": [], "remove": ["ops"]}),
            "lock everybody out",
        ),
        (
            "ann",
            Some(1000),
            json!({"verb": "sudo", "allow": false}),
            "gave ann no sudo",
        ),
        ("ann", None, disable, "without a uid"),
        (
            "new",
            None,
            json!({"verb": "create", "full_name": "", "shell": "/usr/sbin/nologin", "groups": []}),
            "shells",
        ),
        (
            "New",
            None,
            json!({"verb": "create", "full_name": "", "shell": "/bin/bash", "groups": []}),
            "cannot be a new",
        ),
        (
            "hazelminx-x",
            None,
            json!({"verb": "create", "full_name": "", "shell": "/bin/bash", "groups": []}),
            "cannot be a new",
        ),
    ] {
        let e = change(&h, name, uid, act.clone()).await.unwrap_err();
        assert!(
            e.contains(why) && e.contains("nothing was changed"),
            "{name} {act}: {e}"
        );
    }
    assert!(changes(&h).is_empty(), "{:?}", changes(&h));
}

#[tokio::test]
async fn a_group_change_that_stops_halfway_says_where_it_is() {
    let h = host(|root, p, a| match p {
        "usermod" => {
            let f = root.join("etc/group");
            let t = std::fs::read_to_string(&f).unwrap();
            std::fs::write(f, t.replace("adm:x:4:", "adm:x:4:in.ann")).unwrap();
            (0, String::new())
        }
        "gpasswd" => (1, "cannot lock /etc/group".into()),
        _ => usual(root, p, a),
    });
    let f = h.dir.path().join("etc/group");
    let t = std::fs::read_to_string(&f).unwrap();
    std::fs::write(f, t.replace("docker:x:990:bob", "docker:x:990:in.ann")).unwrap();
    let act = json!({"verb": "groups", "add": ["adm"], "remove": ["docker"]});
    let e = change(&h, "in.ann", Some(1002), act).await.unwrap_err();
    assert!(e.contains("cannot lock"), "{e}");
    assert!(
        e.ends_with("in.ann is in these groups now: adm, docker"),
        "{e}"
    );
}

#[tokio::test]
async fn a_home_others_live_in_is_not_removed() {
    // Two accounts lead to root, so deleting one is not refused for that.
    let h = host(|r, p, a| match p {
        "sudo" => (0, entry(ALL, "    Options: !authenticate\n", "\tALL\n")),
        _ => usual(r, p, a),
    });
    std::fs::write(
        h.dir.path().join("etc/shadow"),
        format!("ann:{HASH}:1::::::\nin.ann:{HASH}:1::::::\n"),
    )
    .unwrap();
    let e = change(
        &h,
        "ann",
        Some(1000),
        json!({"verb": "delete", "home": "/home/ann"}),
    )
    .await;
    assert!(e.unwrap_err().contains("also the home of in.ann"));
    let e = change(
        &h,
        "ann",
        Some(1000),
        json!({"verb": "delete", "home": "/srv"}),
    )
    .await;
    assert!(e.unwrap_err().contains("another one now"));
    assert!(changes(&h).is_empty());
}

#[tokio::test]
async fn a_password_reaches_the_tool_by_its_input_alone() {
    const NEW: &str = "Tr0ub4dor&3:$HOME";
    let h = host(|root, p, a| {
        if p == "chpasswd" {
            let f = root.join("etc/shadow");
            let t = std::fs::read_to_string(&f).unwrap();
            std::fs::write(f, t.replace(HASH, "$6$new$new")).unwrap();
        }
        usual(root, p, a)
    });
    let act = json!({"verb": "password", "password": NEW});
    let r = change(&h, "ann", Some(1000), act.clone()).await.unwrap();
    assert_eq!(r["account"]["password"], "set");
    assert!(!r.to_string().contains("Tr0ub4dor"));
    let calls = h.calls.lock().unwrap().clone();
    let c = calls
        .iter()
        .find(|c| c.program.ends_with("chpasswd"))
        .unwrap();
    let input = c.stdin.as_ref().unwrap();
    assert_eq!(input.expose(), format!("ann:{NEW}\n").as_bytes());
    assert!(c.args.is_empty());
    assert!(!format!("{calls:?}").contains("Tr0ub4dor"));

    // Nor does an error repeat it, whatever the tool prints.
    let h = host(|r, p, a| match p {
        "chpasswd" => (1, format!("BAD PASSWORD: {NEW}")),
        _ => usual(r, p, a),
    });
    let e = change(&h, "ann", Some(1000), act.clone())
        .await
        .unwrap_err();
    assert!(
        e.contains("did not accept") && !e.contains("Tr0ub4dor"),
        "{e}"
    );
    // A tool that says it is done and did nothing is not believed.
    let e = change(&host(usual), "ann", Some(1000), act.clone())
        .await
        .unwrap_err();
    assert!(e.contains("still the old one"), "{e}");

    let action = json!({"kind": "account_apply", "name": "ann", "uid": 1000, "act": act});
    let action: Action = serde_json::from_value(action).unwrap();
    assert!(!format!("{action:?} {:?}", action.ledger_decl()).contains("Tr0ub4dor"));
    // One line, one account.
    for bad in ["", "a\nroot:owned", "a\0", &"x".repeat(512)] {
        let v = json!({"verb": "password", "password": bad});
        let e = serde_json::from_value::<AccountAct>(v)
            .unwrap_err()
            .to_string();
        assert!(!e.contains("owned"), "{e}");
    }
}

#[tokio::test]
async fn a_rule_that_fails_after_it_is_in_place_is_taken_back() {
    // Fine on its own, and the whole is not once it is there.
    let h = host(|root, p, a| match p {
        "visudo" if a.len() == 1 => {
            let there = root.join("etc/sudoers.d/90-hazelminx-in%2eann").exists();
            (i32::from(there), "duplicate alias".into())
        }
        _ => usual(root, p, a),
    });
    let files = || {
        std::fs::read_dir(h.dir.path().join("etc/sudoers.d"))
            .unwrap()
            .count()
    };
    let allow = json!({"verb": "sudo", "allow": true});
    let e = change(&h, "in.ann", Some(1002), allow.clone())
        .await
        .unwrap_err();
    assert!(
        e.contains("duplicate alias") && e.contains("put back"),
        "{e}"
    );
    assert_eq!(files(), 0, "something was left behind");

    // sudo takes it and gives nothing: this host does not read the folder.
    let h = host(usual);
    let e = change(&h, "in.ann", Some(1002), allow).await.unwrap_err();
    assert!(e.contains("does not read") && e.contains("put back"), "{e}");
    let left = std::fs::read_dir(h.dir.path().join("etc/sudoers.d")).unwrap();
    assert_eq!(left.count(), 0);
}

#[tokio::test]
async fn a_rule_file_that_is_a_link_is_not_written_through() {
    let h = host(usual);
    let target = h.dir.path().join("etc/other");
    std::fs::write(&target, "keep").unwrap();
    let link = h.dir.path().join("etc/sudoers.d/90-hazelminx-in%2eann");
    std::os::unix::fs::symlink(&target, &link).unwrap();
    let allow = json!({"verb": "sudo", "allow": true});
    change(&h, "in.ann", Some(1002), allow).await.unwrap_err();
    assert_eq!(std::fs::read_to_string(target).unwrap(), "keep");
}

#[tokio::test]
async fn where_systemd_is_homes_are_made_outside_the_executors_own_unit() {
    let h = host(usual);
    std::fs::create_dir_all(h.dir.path().join("run/systemd/system")).unwrap();
    let act = json!({"verb": "create", "full_name": "A $HOME", "shell": "/bin/bash", "groups": ["adm", "ops"]});
    // The fake adds nobody, and that is noticed.
    let e = change(&h, "new", None, act).await.unwrap_err();
    assert!(e.contains("not as it was asked for"), "{e}");
    let c = changes(&h);
    assert_eq!(c.len(), 1);
    assert!(
        c[0].starts_with("systemd-run ") && !c[0].contains("--uid"),
        "{c:?}"
    );
    assert!(
        c[0].ends_with("-- /usr/sbin/useradd -m -s /bin/bash -c A $$HOME -G adm,ops -- new"),
        "{c:?}"
    );
}

#[test]
fn a_grant_is_for_one_change_to_one_account() {
    let of = |name: &str, uid: Option<u32>, act: Value| -> Action {
        serde_json::from_value(
            json!({"kind": "account_apply", "name": name, "uid": uid, "act": act}),
        )
        .unwrap()
    };
    let raw = |a: Action| {
        let Action::AccountApply { name, uid, act } = &a else {
            panic!()
        };
        assert_eq!(a.required_permission(), PERM_HOST_ACCOUNTS_MANAGE);
        assert_eq!(a.binding().unwrap(), binding(name, *uid, act));
        a.binding().unwrap()
    };
    // Core gives the same values.
    let create = json!({"verb": "create", "full_name": "Ann", "shell": "/bin/bash", "groups": ["ops", "adm", "ops"]});
    let secret = sha256_hex(b"pw");
    let all = [
        (
            of("ann", None, create),
            "account_apply:ann:new:create:/bin/bash:adm,ops:Ann".to_string(),
        ),
        (
            of("ann", Some(7), json!({"verb": "disable"})),
            "account_apply:ann:7:disable".into(),
        ),
        (
            of("ann", Some(8), json!({"verb": "disable"})),
            "account_apply:ann:8:disable".into(),
        ),
        (
            of("bob", Some(7), json!({"verb": "disable"})),
            "account_apply:bob:7:disable".into(),
        ),
        (
            of("ann", Some(7), json!({"verb": "enable"})),
            "account_apply:ann:7:enable".into(),
        ),
        (
            of("ann", Some(7), json!({"verb": "delete"})),
            "account_apply:ann:7:delete".into(),
        ),
        (
            of(
                "ann",
                Some(7),
                json!({"verb": "delete", "home": "/home/ann"}),
            ),
            "account_apply:ann:7:delete:/home/ann".into(),
        ),
        (
            of(
                "ann",
                Some(7),
                json!({"verb": "groups", "add": ["b", "a"], "remove": []}),
            ),
            "account_apply:ann:7:groups:a,b:".into(),
        ),
        (
            of(
                "ann",
                Some(7),
                json!({"verb": "groups", "add": [], "remove": ["a", "b"]}),
            ),
            "account_apply:ann:7:groups::a,b".into(),
        ),
        (
            of(
                "ann",
                Some(7),
                json!({"verb": "password", "password": "pw"}),
            ),
            format!("account_apply:ann:7:password:{secret}"),
        ),
        (
            of("ann", Some(7), json!({"verb": "sudo", "allow": true})),
            "account_apply:ann:7:sudo:true".into(),
        ),
        (
            of("ann", Some(7), json!({"verb": "sudo", "allow": false})),
            "account_apply:ann:7:sudo:false".into(),
        ),
    ];
    let mut seen = BTreeSet::new();
    for (a, text) in all {
        let b = raw(a);
        assert_eq!(b, sha256_hex(text.as_bytes()), "{text}");
        assert!(seen.insert(b), "{text} is not told apart");
    }
    for kind in ["account_list", "account_inspect"] {
        assert_eq!(
            Action::permission_for_kind(kind),
            Some(PERM_HOST_ACCOUNTS_READ)
        );
    }
    let shell =
        |s: &str, n: &str| json!({"verb": "create", "full_name": n, "shell": s, "groups": []});
    for bad in [
        shell("/bin/bash", "a:0:0"),
        shell("/bin/bash", "a\nroot::0:0"),
        shell("bash", "a"),
        json!({"verb": "disable", "force": true}),
        json!({"verb": "groups", "add": ["a,b"], "remove": []}),
        json!({"verb": "groups", "add": ["-x"], "remove": []}),
        json!({"verb": "sudo", "allow": true, "rule": "ALL"}),
        json!({"verb": "delete", "home": "/home/../etc"}),
    ] {
        assert!(
            serde_json::from_value::<AccountAct>(bad.clone()).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn a_rule_file_has_a_name_sudo_reads_and_no_other_account_shares() {
    let of = |n: &str| sudo_file(&UserName::try_from(n.to_string()).unwrap());
    assert_eq!(of("ann"), "/etc/sudoers.d/90-hazelminx-ann");
    assert_eq!(of("a.b"), "/etc/sudoers.d/90-hazelminx-a%2eb");
    assert_ne!(of("a.b"), of("a_b"));
}
