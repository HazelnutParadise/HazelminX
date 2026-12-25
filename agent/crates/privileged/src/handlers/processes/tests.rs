use super::*;
use std::io::{Error, Result};
use std::path::PathBuf;
use std::sync::Mutex;

const BOOT: &str = "5f0c6d0e-0000-4000-8000-000000000001";
const SCALE: Scale = Scale {
    ticks: 100,
    page: 4096,
};
const OWN: u32 = 900;

struct Host(tempfile::TempDir);

impl Host {
    fn new() -> Self {
        let h = Host(tempfile::tempdir().unwrap());
        h.put("proc/sys/kernel/random/boot_id", &format!("{BOOT}\n"));
        h.put("proc/stat", "cpu  1 2 3\nbtime 1700000000\n");
        h.put(
            "etc/passwd",
            "root:x:0:0::/root:/bin/sh\npostgres:x:70:70::/:/bin/sh\ntoor:x:0:0::/:/bin/sh\n",
        );
        h.put("proc/self/cgroup", "0::/system.slice/hzx-priv.service\n");
        h.process(1, 0, 1, "systemd", &["/sbin/init"], "0::/init.scope");
        h.process(
            OWN,
            1,
            50,
            "hazelminx-privi",
            &["/opt/hzx/priv"],
            "0::/system.slice/hzx-priv.service",
        );
        h
    }

    fn root(&self) -> &Path {
        self.0.path()
    }

    fn put(&self, rel: &str, body: &str) {
        let p = self.root().join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, body).unwrap();
    }

    /// `rest` is the CPU ticks used and the kernel's flags.
    fn stat(&self, pid: u32, ppid: u32, start: u64, comm: &str, rest: (u64, u64)) {
        let (cpu, flags) = rest;
        self.put(
            &format!("proc/{pid}/stat"),
            &format!("{pid} ({comm}) S {ppid} 1 1 0 -1 {flags} 0 0 0 0 {cpu} 0 0 0 20 0 3 0 {start} 9000 25 0\n"),
        );
    }

    fn process(&self, pid: u32, ppid: u32, start: u64, comm: &str, args: &[&str], cgroup: &str) {
        self.stat(pid, ppid, start, comm, (0, 0));
        self.put(
            &format!("proc/{pid}/status"),
            "Name:\tx\nUid:\t70\t0\t0\t0\n",
        );
        self.put(&format!("proc/{pid}/cmdline"), &(args.join("\0") + "\0"));
        self.put(&format!("proc/{pid}/cgroup"), &format!("{cgroup}\n"));
        self.put(&format!("proc/{pid}/task/{pid}/stat"), "");
        self.put(&format!("proc/{pid}/task/{}/stat", pid + 5000), "");
    }
}

/// Records what is done. `on_open` runs when a process is taken hold of,
/// which is where a PID can change hands.
#[derive(Default)]
struct FakeKernel {
    calls: Arc<Mutex<Vec<String>>>,
    on_open: Option<Box<dyn Fn() + Send + Sync>>,
    already_gone: bool,
    ignores_terminate: bool,
    /// Writes the new priority to this `/proc`.
    root: Option<PathBuf>,
}

struct FakeHeld {
    pid: u32,
    calls: Arc<Mutex<Vec<String>>>,
    gone: Mutex<bool>,
    stubborn: bool,
    root: Option<PathBuf>,
}

impl Kernel for FakeKernel {
    fn open(&self, pid: u32) -> Result<Box<dyn Held>> {
        if let Some(f) = &self.on_open {
            f();
        }
        Ok(Box::new(FakeHeld {
            pid,
            calls: self.calls.clone(),
            gone: Mutex::new(self.already_gone),
            stubborn: self.ignores_terminate,
            root: self.root.clone(),
        }))
    }
}

impl Held for FakeHeld {
    fn terminate(&self) -> Result<()> {
        self.calls.lock().unwrap().push("terminate".into());
        *self.gone.lock().unwrap() = !self.stubborn;
        Ok(())
    }
    fn kill(&self) -> Result<()> {
        self.calls.lock().unwrap().push("kill".into());
        *self.gone.lock().unwrap() = true;
        Ok(())
    }
    fn exited(&self, _: Duration) -> Result<bool> {
        Ok(*self.gone.lock().unwrap())
    }
    fn set_nice(&self, tid: u32, nice: i32) -> Result<()> {
        self.calls
            .lock()
            .unwrap()
            .push(format!("nice {tid} {nice}"));
        if let Some(root) = &self.root
            && tid == self.pid
        {
            let p = root.join(format!("proc/{tid}/stat"));
            let s = std::fs::read_to_string(&p).unwrap();
            std::fs::write(&p, s.replace(" 20 0 3 ", &format!(" 20 {nice} 3 "))).unwrap();
        }
        Ok(())
    }
}

fn target(pid: u32, start: u64) -> ProcessRef {
    ProcessRef {
        pid,
        start_ticks: start,
        boot_id: BOOT.into(),
    }
}

fn act(
    h: &Host,
    k: &FakeKernel,
    t: ProcessRef,
    a: ProcessAct,
) -> std::result::Result<ControlResult, String> {
    control_now(h.root(), k, t, a, OWN).map_err(|e| e.message)
}

fn report(h: &Host, before: &Sample) -> ProcessReport {
    collect(
        h.root(),
        None,
        before,
        Duration::from_millis(500),
        SCALE,
        OWN,
    )
    .unwrap()
}

#[test]
fn a_stat_line_survives_a_name_with_spaces_and_parentheses() {
    let s =
        parse_stat("7 (a) b (c)) S 3 1 1 0 -1 0 0 0 0 0 10 5 0 0 20 -5 4 0 777 9000 25 0").unwrap();
    assert_eq!(
        (
            s.comm.as_str(),
            s.ppid,
            s.cpu_ticks,
            s.nice,
            s.threads,
            s.start_ticks,
            s.rss_pages
        ),
        ("a) b (c)", 3, 15, -5, 4, 777, 25)
    );
    assert_eq!(parse_stat("7 (x) S 3"), None);
    assert_eq!(parse_stat(""), None);
}

#[test]
fn the_list_has_what_the_ticket_asks_and_the_busiest_first() {
    let h = Host::new();
    h.process(
        200,
        1,
        300,
        "postgres",
        &["postgres: writer"],
        "0::/system.slice/postgresql.service",
    );
    h.process(
        201,
        1,
        400,
        "node",
        &["node", "/srv/server.js"],
        &format!("0::/system.slice/docker-{}.scope", "a".repeat(64)),
    );
    h.stat(300, 2, 5, "kworker/0:1", (0, KERNEL_THREAD));
    let before = cpu_sample(h.root()).unwrap();
    h.stat(201, 1, 400, "node", (19, 0));
    // One that took a PID over since the first sample has no share yet.
    h.stat(200, 1, 999, "postgres", (5000, 0));
    let r = report(&h, &before);
    let names: Vec<_> = r.processes.iter().map(|p| p.name.as_str()).collect();
    assert_eq!(names[0], "node server.js");
    let node = &r.processes[0];
    assert_eq!(node.cpu_percent, Some(38.0));
    assert_eq!(node.memory_bytes, 25 * 4096);
    // The real uid, not the effective one.
    assert_eq!(
        (node.uid, node.user.as_deref()),
        (Some(70), Some("postgres"))
    );
    assert_eq!(node.started_at.unwrap().unix_timestamp(), 1_700_000_004);
    assert_eq!(node.container_id, Some("a".repeat(64)));
    assert_eq!(node.unit, None);
    let pg = r.processes.iter().find(|p| p.process.pid == 200).unwrap();
    assert_eq!(
        (pg.cpu_percent, pg.unit.as_deref()),
        (None, Some("postgresql.service"))
    );
    assert_eq!(r.kernel_threads, 1);
    assert!(r.processes.iter().all(|p| p.process.pid != 300));
    let by = |pid| {
        r.processes
            .iter()
            .find(|p| p.process.pid == pid)
            .unwrap()
            .protection
    };
    assert_eq!(by(1), Some(Protection::Init));
    assert_eq!(by(OWN), Some(Protection::Platform));
    assert_eq!(by(200), None);
}

#[test]
fn asked_for_one_pid_the_answer_is_that_one_or_nothing() {
    let h = Host::new();
    h.process(200, 1, 300, "a", &["a"], "0::/");
    h.process(201, 1, 400, "b", &["b"], "0::/");
    h.stat(300, 2, 5, "kworker/0:1", (0, KERNEL_THREAD));
    let ask = |pid| {
        let before = cpu_sample(h.root()).unwrap();
        let took = Duration::from_millis(500);
        let r = collect(
            h.root(),
            Some(&HashSet::from([pid])),
            &before,
            took,
            SCALE,
            OWN,
        )
        .unwrap();
        let pids: Vec<_> = r.processes.iter().map(|p| p.process.pid).collect();
        (pids, r.kernel_threads, r.skipped)
    };
    assert_eq!(ask(201), (vec![201], 0, 0));
    assert_eq!(ask(999), (vec![], 0, 0));
    assert_eq!(ask(300), (vec![], 1, 0));
}

#[test]
fn arguments_never_leave_because_they_can_hold_passwords() {
    let cases: &[(&str, &[&str], &str)] = &[
        ("mysql", &["mysql", "-uroot", "-pS3cret"], "mysql"),
        ("bash", &["bash", "-c", "PGPASSWORD=S3cret psql"], "bash"),
        ("sh", &["sh", "PGPASSWORD=S3cret psql"], "sh"),
        ("node", &["/usr/bin/node", "https://u:S3cret@h/x y"], "node"),
        (
            "python3",
            &["python3.12", "/srv/app.py", "--token=S3cret"],
            "python3.12 app.py",
        ),
        ("curl", &["curl", "S3cret"], "curl"),
        (
            "postgres",
            &["postgres: tim db 10.0.0.1(5) S3cret"],
            "postgres",
        ),
        ("login", &["-bash"], "bash"),
        ("odd", &["\u{1b}[31mS3cret"], "odd"),
        ("empty", &[""], "empty"),
    ];
    for (comm, args, want) in cases {
        let got = display_name(comm, (args.join("\0") + "\0").as_bytes());
        assert_eq!(&got, want, "{args:?}");
        assert!(!got.contains("S3cret"));
    }
}

#[test]
fn a_persons_own_units_are_not_the_hosts() {
    let h = Host::new();
    let of = |s: &str| {
        h.put("proc/200/cgroup", s);
        belongs_to(&cgroup_path(h.root(), 200), "").0
    };
    assert_eq!(
        of("0::/system.slice/nginx.service"),
        Some("nginx.service".into())
    );
    assert_eq!(
        of("0::/system.slice/nginx.service/worker"),
        Some("nginx.service".into())
    );
    assert_eq!(
        of("0::/user.slice/user-1000.slice/user@1000.service/app.slice/foo.service"),
        None
    );
    assert_eq!(of("0::/user.slice/user-1000.slice/session-3.scope"), None);
    assert_eq!(
        of("12:pids:/x\n1:name=systemd:/system.slice/old.service"),
        Some("old.service".into())
    );
    assert_eq!(of(""), None);
}

#[test]
fn a_containers_own_services_are_not_the_hosts() {
    let (a, b) = ("a".repeat(64), "b".repeat(64));
    let docker = format!("/system.slice/docker-{a}.scope");
    // systemd inside a container: the host has another nginx.service.
    assert_eq!(
        belongs_to(&format!("{docker}/system.slice/nginx.service"), ""),
        (None, Some(a.clone()))
    );
    assert_eq!(
        belongs_to(&format!("/docker/{a}"), ""),
        (None, Some(a.clone()))
    );
    // A host that is itself a container is not "in a container" to itself.
    let h = Host::new();
    h.put("proc/1/cgroup", &format!("0::{docker}/init.scope\n"));
    let host = host_cgroup(h.root());
    assert_eq!(
        belongs_to(&format!("{docker}/system.slice/shop.service"), &host),
        (Some("shop.service".into()), None)
    );
    assert_eq!(
        belongs_to(&format!("{docker}/system.slice/docker-{b}.scope"), &host),
        (None, Some(b))
    );
}

#[test]
fn a_pid_that_changed_hands_is_left_alone() {
    let h = Host::new();
    h.process(200, 1, 300, "a", &["a"], "0::/x");
    let k = FakeKernel::default();
    let e = act(&h, &k, target(200, 299), ProcessAct::Kill {}).unwrap_err();
    assert!(
        e.contains("another process") && e.contains("nothing was done"),
        "{e}"
    );
    let mut other_boot = target(200, 300);
    other_boot.boot_id = "5f0c6d0e-0000-4000-8000-000000000002".into();
    let e = act(&h, &k, other_boot, ProcessAct::Kill {}).unwrap_err();
    assert!(e.contains("restarted"), "{e}");
    assert!(k.calls.lock().unwrap().is_empty());
}

#[test]
fn a_pid_that_changes_hands_just_before_it_is_held_is_left_alone() {
    let h = Host::new();
    h.process(200, 1, 300, "a", &["a"], "0::/x");
    let root = h.root().to_path_buf();
    let k = FakeKernel {
        on_open: Some(Box::new(move || {
            let p = root.join("proc/200/stat");
            let s = std::fs::read_to_string(&p).unwrap();
            std::fs::write(&p, s.replace(" 0 300 ", " 0 301 ")).unwrap();
        })),
        ..Default::default()
    };
    assert!(act(&h, &k, target(200, 300), ProcessAct::Terminate {}).is_err());
    assert!(k.calls.lock().unwrap().is_empty());
}

#[test]
fn one_that_ended_once_held_is_not_signalled() {
    let h = Host::new();
    h.process(200, 1, 300, "a", &["a"], "0::/x");
    let k = FakeKernel {
        already_gone: true,
        ..Default::default()
    };
    let e = act(&h, &k, target(200, 300), ProcessAct::Kill {}).unwrap_err();
    assert!(e.contains("not there any more"), "{e}");
    assert!(k.calls.lock().unwrap().is_empty());
}

#[test]
fn init_the_kernel_and_the_platform_are_refused() {
    let h = Host::new();
    h.process(
        400,
        1,
        60,
        "agent",
        &["agent"],
        "0::/system.slice/hazelminx-agent.service",
    );
    h.stat(300, 2, 5, "kworker/0:1", (0, KERNEL_THREAD));
    let k = FakeKernel::default();
    for (pid, start) in [(1, 1), (OWN, 50), (400, 60), (300, 5)] {
        for a in [
            ProcessAct::Terminate {},
            ProcessAct::Kill {},
            ProcessAct::Priority { nice: Nice(19) },
        ] {
            let e = act(&h, &k, target(pid, start), a).unwrap_err();
            assert!(e.contains("nothing was done"), "{e}");
        }
    }
    assert!(k.calls.lock().unwrap().is_empty());
}

#[test]
fn a_process_that_does_not_end_is_reported_as_still_there() {
    let h = Host::new();
    h.process(200, 1, 300, "a", &["a"], "0::/x");
    let k = FakeKernel {
        ignores_terminate: true,
        ..Default::default()
    };
    let r = act(&h, &k, target(200, 300), ProcessAct::Terminate {}).unwrap();
    assert!(!r.exited);
    // It is asked and not killed: that is another decision.
    assert_eq!(*k.calls.lock().unwrap(), ["terminate"]);
    assert!(
        act(&h, &k, target(200, 300), ProcessAct::Kill {})
            .unwrap()
            .exited
    );
}

#[test]
fn a_priority_reaches_every_thread_and_is_read_back() {
    let h = Host::new();
    h.process(200, 1, 300, "a", &["a"], "0::/x");
    let mut k = FakeKernel {
        root: Some(h.root().to_path_buf()),
        ..Default::default()
    };
    let r = act(
        &h,
        &k,
        target(200, 300),
        ProcessAct::Priority { nice: Nice(10) },
    )
    .unwrap();
    assert_eq!((r.exited, r.nice), (false, Some(10)));
    let mut calls = k.calls.lock().unwrap().clone();
    calls.sort();
    assert_eq!(calls, ["nice 200 10", "nice 5200 10"]);
    // The kernel said yes and nothing changed: that is not a success.
    k.root = None;
    let e = act(
        &h,
        &k,
        target(200, 300),
        ProcessAct::Priority { nice: Nice(3) },
    )
    .unwrap_err();
    assert!(e.contains("has priority"), "{e}");
}

#[test]
fn a_long_list_is_cut_and_says_so() {
    let h = Host::new();
    for i in 0..(MAX_PROCESSES as u32 + 3) {
        h.stat(10_000 + i, 1, 300, "a", (0, 0));
    }
    let r = report(&h, &Sample::new());
    // Two more: PID 1 and the executor.
    assert_eq!((r.processes.len(), r.skipped), (MAX_PROCESSES, 5));
}

#[test]
fn the_kernel_error_of_a_vanished_process_reads_as_gone() {
    struct Gone;
    impl Kernel for Gone {
        fn open(&self, _: u32) -> Result<Box<dyn Held>> {
            Err(Error::from_raw_os_error(ESRCH))
        }
    }
    let h = Host::new();
    let e = control_now(h.root(), &Gone, target(200, 300), ProcessAct::Kill {}, OWN).unwrap_err();
    assert!(e.message.contains("not there any more"), "{}", e.message);
}
