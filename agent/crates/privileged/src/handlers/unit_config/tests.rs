use super::*;
use crate::BoxFuture;
use crate::command::{CommandOutput, output};
use std::sync::Mutex;

const UNIT: &str = "nginx.service";
const NICE: &str = "[Service]\nNice=5\n";

type During = Box<dyn FnOnce(&Path) + Send>;

/// Answers `systemctl show` and `systemd-analyze` from the files that are
/// really there, and runs `during` while the new content is checked.
struct Host {
    root: tempfile::TempDir,
    id: String,
    /// LoadState after each `daemon-reload`, in order; then "loaded".
    after_reload: Mutex<Vec<&'static str>>,
    state: Mutex<&'static str>,
    during: Mutex<Option<During>>,
    ran: Mutex<Vec<String>>,
}

impl Host {
    fn new() -> Arc<Self> {
        Self::named(UNIT, vec![])
    }

    fn named(id: &str, after_reload: Vec<&'static str>) -> Arc<Self> {
        let root = tempfile::tempdir().unwrap();
        for d in ["run", "proc/self", "etc/systemd/system", "usr/lib"] {
            std::fs::create_dir_all(root.path().join(d)).unwrap();
        }
        std::fs::write(
            root.path().join("proc/self/cgroup"),
            "0::/system.slice/my-executor.service\n",
        )
        .unwrap();
        std::fs::write(
            root.path().join("usr/lib/nginx.service"),
            "[Service]\nExecStart=/usr/sbin/nginx\n",
        )
        .unwrap();
        Arc::new(Self {
            root,
            id: id.into(),
            after_reload: Mutex::new(after_reload),
            state: Mutex::new("loaded"),
            during: Mutex::new(None),
            ran: Mutex::new(Vec::new()),
        })
    }

    fn dir(&self) -> PathBuf {
        self.root.path().join("etc/systemd/system/nginx.service.d")
    }
    fn file(&self) -> PathBuf {
        self.dir().join(DROP_IN)
    }
    fn put(&self, text: &str) -> Option<Sha256Hex> {
        std::fs::create_dir_all(self.dir()).unwrap();
        std::fs::write(self.file(), text).unwrap();
        Some(Sha256Hex::try_from(sha256_hex(text.as_bytes())).unwrap())
    }
    fn on_disk(&self) -> Option<String> {
        std::fs::read_to_string(self.file()).ok()
    }
    fn reloads(&self) -> usize {
        let ran = self.ran.lock().unwrap();
        ran.iter().filter(|r| *r == "daemon-reload").count()
    }

    async fn write(
        self: &Arc<Self>,
        unit: &str,
        expected: Option<Sha256Hex>,
        content: Option<&str>,
    ) -> ActionResult {
        write(
            self.clone(),
            self.root.path(),
            Some(PathBuf::from("/ledger/backups")),
            RestartableUnit::try_from(unit.to_string()).unwrap(),
            expected,
            content.map(|c| UnitSettings::try_from(c.to_string()).unwrap()),
        )
        .await
    }

    async fn refused(
        self: &Arc<Self>,
        unit: &str,
        expected: Option<Sha256Hex>,
        content: Option<&str>,
        why: &str,
    ) {
        let e = self.write(unit, expected, content).await.unwrap_err();
        assert!(e.message.contains(why), "{e}");
        let left: Vec<_> = std::fs::read_dir(self.root.path().join("run"))
            .unwrap()
            .collect();
        assert!(left.is_empty(), "the trial directory is left behind");
    }
}

impl CommandRunner for Host {
    fn run(
        &self,
        spec: CommandSpec,
        _: OutputSink,
    ) -> BoxFuture<'static, io::Result<CommandOutput>> {
        let verb = spec.args[0].to_string_lossy().into_owned();
        self.ran.lock().unwrap().push(verb.clone());
        let out = match verb.as_str() {
            "show" => output(
                0,
                &format!(
                    "Id={}\nLoadState={}\nActiveState=active\nFragmentPath=/usr/lib/nginx.service\nDropInPaths=\nNeedDaemonReload=no\n",
                    self.id,
                    self.state.lock().unwrap()
                ),
            ),
            "daemon-reload" => {
                let mut next = self.after_reload.lock().unwrap();
                *self.state.lock().unwrap() = if next.is_empty() {
                    "loaded"
                } else {
                    next.remove(0)
                };
                output(0, "")
            }
            "verify" => {
                let path = &spec
                    .env
                    .iter()
                    .find(|(k, _)| k == "SYSTEMD_UNIT_PATH")
                    .unwrap()
                    .1;
                let trial = path.to_str().unwrap().strip_suffix(':').unwrap();
                let file = format!("{trial}/nginx.service.d/{DROP_IN}");
                let text = std::fs::read_to_string(&file).unwrap();
                // A complaint that has nothing to do with the change.
                let mut said = "other.service: Command 'x' failed\n".to_string();
                for (word, what) in [
                    (
                        "NoSuchKey",
                        "Unknown key 'NoSuchKey' in section [Service], ignoring.",
                    ),
                    (
                        "Environment",
                        "Invalid syntax, ignoring: \"A=1 DB_PASS=hunter2",
                    ),
                ] {
                    if text.contains(word) {
                        said += &format!("{file}:2: {what}\n");
                    }
                }
                if !text.is_empty()
                    && let Some(f) = self.during.lock().unwrap().take()
                {
                    f(&self.dir());
                }
                CommandOutput {
                    exit_code: Some(0),
                    stderr: said.into_bytes(),
                    ..Default::default()
                }
            }
            other => panic!("unexpected {other}"),
        };
        Box::pin(async move { Ok(out) })
    }
}

#[tokio::test]
async fn writes_changes_and_removes_only_its_own_file() {
    let h = Host::new();
    let r = h.write(UNIT, None, Some(NICE)).await.unwrap();
    assert_eq!(h.on_disk().as_deref(), Some(NICE));
    assert_eq!(r["sha256"], sha256_hex(NICE.as_bytes()));
    assert!(r["previousSha256"].is_null() && r["backupPath"].is_null());
    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!((mode(&h.file()), mode(&h.dir())), (0o644, 0o755));

    let was = Sha256Hex::try_from(sha256_hex(NICE.as_bytes())).unwrap();
    let r = h
        .write(UNIT, Some(was.clone()), Some("[Service]\nNice=6\n"))
        .await
        .unwrap();
    assert_eq!(r["previousSha256"], was.as_str());
    assert_eq!(r["backupPath"], format!("/ledger/backups/{}", was.as_str()));

    // Somebody else's drop-in keeps its place.
    std::fs::write(h.dir().join("override.conf"), "[Service]\nNice=1\n").unwrap();
    let now = Sha256Hex::try_from(sha256_hex(b"[Service]\nNice=6\n")).unwrap();
    let r = h.write(UNIT, Some(now), None).await.unwrap();
    assert!(r["sha256"].is_null());
    assert_eq!(h.on_disk(), None);
    assert!(h.dir().join("override.conf").exists());
    assert_eq!(h.reloads(), 3);
    assert_eq!(
        std::fs::read_to_string(h.root.path().join("usr/lib/nginx.service")).unwrap(),
        "[Service]\nExecStart=/usr/sbin/nginx\n"
    );
    assert_eq!(std::fs::read_dir(h.dir()).unwrap().count(), 1);
}

#[tokio::test]
async fn settings_systemd_complains_about_never_reach_etc() {
    let h = Host::new();
    let bad = Some("[Service]\nNoSuchKey=5\n");
    h.refused(UNIT, None, bad, "90-hazelminx.conf:2: Unknown key")
        .await;
    assert!(!h.dir().exists());
    let was = h.put(NICE);
    h.refused(UNIT, was.clone(), bad, "nothing was changed")
        .await;
    assert_eq!(h.on_disk().as_deref(), Some(NICE));
    assert_eq!(h.reloads(), 0);
    // An environment value is not repeated.
    let e = h
        .write(
            UNIT,
            was,
            Some("[Service]\nEnvironment=\"A=1 DB_PASS=hunter2\n"),
        )
        .await
        .unwrap_err();
    assert!(!e.message.contains("hunter2"), "{e}");
    assert!(
        e.message
            .ends_with(":2: systemd cannot read the value of Environment="),
        "{e}"
    );
}

/// What systemd 257 really prints for settings with a password in them.
#[test]
fn a_complaint_says_where_and_never_what() {
    let at = |n: usize, what: &str, text: &str| {
        without_values(&format!("/etc/x.conf:{n}: {what}"), "/etc/x.conf", text)
    };
    let value =
        |n: usize, key: &str| format!("/etc/x.conf:{n}: systemd cannot read the value of {key}=");
    let exec = "[Service]\nExecStart=\nExecStart=/bin/x \"--password=hunter2\n";
    let said = "Unbalanced quoting, ignoring: \"/bin/x \"--password=hunter2\"";
    assert_eq!(at(3, said, exec), value(3, "ExecStart"));
    let cred = "[Service]\nSetCredential = a:hunter2\\q\n";
    let said = "Can't unescape \"hunter2\\q\", ignoring: Invalid argument";
    assert_eq!(at(2, said, cred), value(2, "SetCredential"));
    // Named by the last line of a setting that goes over several.
    let long = "[Service]\nEnvironment=\"A=1 \\\n# note=1\n DB_PASS=hunter2 \\\n x\nNice=1\n";
    let said = "Invalid syntax, ignoring: \"A=1   DB_PASS=hunter2   x";
    assert_eq!(at(5, said, long), value(5, "Environment"));
    assert_eq!(
        at(6, "Failed to parse nice priority", long),
        value(6, "Nice")
    );
    // Nothing that can be named, and a place that is not in the text.
    let odd = "[Service]\nhunter2 x=1\n";
    for n in [1, 2, 99] {
        let s = at(n, "Bad hunter2", odd);
        assert_eq!(s, format!("/etc/x.conf:{n}: systemd cannot read this line"));
    }
    // What helps and holds no value stays as systemd wrote it.
    let l = "/etc/x.conf:2: Unknown key 'Nise' in section [Service], ignoring.";
    assert_eq!(without_values(l, "/etc/x.conf", "[Service]\nNise=1\n"), l);
}

#[tokio::test]
async fn a_file_changed_by_somebody_else_is_not_overwritten() {
    let h = Host::new();
    let why = "changed by somebody else";
    let was = h.put("[Service]\nNice=1\n");
    h.refused(UNIT, None, Some(NICE), why).await;
    h.put("[Service]\nNice=2\n");
    h.refused(UNIT, was, Some(NICE), why).await;
    // Between the check and the write.
    let was = h.put("[Service]\nNice=3\n");
    *h.during.lock().unwrap() = Some(Box::new(|dir| {
        std::fs::write(dir.join(DROP_IN), "[Service]\nNice=4\n").unwrap();
    }));
    h.refused(UNIT, was, Some(NICE), why).await;
    assert_eq!(h.on_disk().as_deref(), Some("[Service]\nNice=4\n"));
    assert_eq!(h.reloads(), 0);
}

#[tokio::test]
async fn the_old_settings_come_back_when_systemd_does_not_load_the_new_ones() {
    let h = Host::named(UNIT, vec!["bad-setting"]);
    let was = h.put("[Service]\nNice=1\n");
    h.refused(UNIT, was, Some(NICE), "previous settings were put back")
        .await;
    assert_eq!(h.on_disk().as_deref(), Some("[Service]\nNice=1\n"));
    assert_eq!(h.reloads(), 2);

    let h = Host::named(UNIT, vec!["bad-setting"]);
    h.refused(UNIT, None, Some(NICE), "previous settings were put back")
        .await;
    assert!(!h.dir().exists(), "the directory was made for this file");
}

#[tokio::test]
async fn links_are_not_followed() {
    let h = Host::new();
    let elsewhere = h.root.path().join("usr/lib/elsewhere");
    std::fs::create_dir(&elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, h.dir()).unwrap();
    h.refused(UNIT, None, Some(NICE), "is not a directory")
        .await;
    std::fs::remove_file(h.dir()).unwrap();
    std::fs::create_dir(h.dir()).unwrap();
    std::os::unix::fs::symlink(elsewhere.join("x"), h.file()).unwrap();
    h.refused(UNIT, None, Some(NICE), "symbolic link").await;
    assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);

    // Put there while the content is checked.
    let h = Host::new();
    let target = h.root.path().join("usr/lib/target");
    std::fs::create_dir(&target).unwrap();
    let to = target.clone();
    *h.during.lock().unwrap() = Some(Box::new(move |dir| {
        std::os::unix::fs::symlink(&to, dir).unwrap();
    }));
    h.refused(UNIT, None, Some(NICE), "is not a directory")
        .await;
    assert_eq!(std::fs::read_dir(&target).unwrap().count(), 0);
}

#[tokio::test]
async fn aliases_other_types_and_the_platform_are_refused() {
    for (id, asked, why) in [
        (
            "nginx.service",
            "www.service",
            "another name for nginx.service",
        ),
        ("home.mount", "home.mount", "not a service, timer or socket"),
        (
            "hazelminx-agent.service",
            "hazelminx-agent.service",
            "reaches this host",
        ),
        (
            "my-executor.service",
            "my-executor.service",
            "reaches this host",
        ),
    ] {
        let h = Host::named(id, vec![]);
        h.refused(asked, None, Some(NICE), why).await;
        assert_eq!(*h.ran.lock().unwrap(), ["show"], "{asked}");
    }
    let h = Host::new();
    *h.state.lock().unwrap() = "masked";
    h.refused(UNIT, None, Some(NICE), "is masked").await;
}

#[tokio::test]
async fn reading_shows_every_file_and_whether_it_can_be_changed() {
    let h = Host::new();
    let unit = |s: &str| RestartableUnit::try_from(s.to_string()).unwrap();
    let r: UnitConfig =
        serde_json::from_value(read(h.clone(), h.root.path(), unit(UNIT)).await.unwrap()).unwrap();
    assert_eq!(r.files.len(), 1);
    assert_eq!(r.files[0].path, "/usr/lib/nginx.service");
    assert!(r.files[0].content.as_ref().unwrap().contains("ExecStart"));
    assert_eq!((r.own, r.refusal), (None, None));
    assert_eq!(
        r.own_path,
        "/etc/systemd/system/nginx.service.d/90-hazelminx.conf"
    );
    // On disk, whether systemd has read it or not.
    h.put(NICE);
    let r: UnitConfig =
        serde_json::from_value(read(h.clone(), h.root.path(), unit(UNIT)).await.unwrap()).unwrap();
    assert_eq!(r.own.unwrap().content.as_deref(), Some(NICE));
    let r: UnitConfig = serde_json::from_value(
        read(h.clone(), h.root.path(), unit("www.service"))
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(r.refusal.unwrap().contains("another name"));
}
