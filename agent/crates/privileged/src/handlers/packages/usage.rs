//! Which running services a package change reaches (ticket 021.3, SYS-002).
//!
//! A service keeps running the program and libraries it loaded when it
//! started. So the files each running service has loaded are read from
//! `/proc` and compared with the files of the packages that are replaced or
//! removed. Names decide nothing here: a web server is found through the
//! TLS library it loaded.

use super::*;
use std::collections::{BTreeMap, HashMap};
use std::os::unix::fs::MetadataExt;
use std::path::PathBuf;

/// Packages whose files one rpm command lists; its output has a limit.
const RPM_CHUNK: usize = 25;
const RPM: &str = "/usr/bin/rpm";
const DELETED: &str = " (deleted)";

/// Files loaded as code, by service.
type Loaded = BTreeMap<String, BTreeSet<String>>;

/// The system services that run, each with the code it has loaded.
///
/// Left out: processes of containers (another root directory), of logged-in
/// users, and whatever ended while it was read. `Err` when `/proc` cannot be
/// read at all.
fn loaded(sysroot: &Path) -> std::io::Result<Loaded> {
    let proc = sysroot.join("proc");
    let host = std::fs::metadata(if sysroot == Path::new("/") {
        PathBuf::from("/")
    } else {
        sysroot.to_path_buf()
    })?;
    let mut out = Loaded::new();
    for entry in std::fs::read_dir(&proc)?.flatten() {
        let dir = entry.path();
        if !entry
            .file_name()
            .to_string_lossy()
            .bytes()
            .all(|b| b.is_ascii_digit())
        {
            continue;
        }
        let Some(service) = std::fs::read_to_string(dir.join("cgroup"))
            .ok()
            .and_then(|t| service_of(&t))
        else {
            continue;
        };
        match std::fs::metadata(dir.join("root")) {
            Ok(m) if (m.dev(), m.ino()) == (host.dev(), host.ino()) => {}
            _ => continue,
        }
        let Ok(maps) = std::fs::read(dir.join("maps")) else {
            continue;
        };
        out.entry(service)
            .or_default()
            .extend(code_in(&String::from_utf8_lossy(&maps)));
    }
    Ok(out)
}

/// `0::/system.slice/nginx.service` → `nginx.service`. The first service in
/// the path is the one systemd started; a user's own manager is none.
fn service_of(cgroup: &str) -> Option<String> {
    let path = cgroup
        .lines()
        .filter_map(|l| {
            let mut p = l.splitn(3, ':');
            let (_, controller, path) = (p.next()?, p.next()?, p.next()?);
            matches!(controller, "" | "name=systemd").then_some(path)
        })
        .find(|p| *p != "/")?;
    let mut parts = path.split('/').filter(|p| !p.is_empty());
    if path.starts_with("/user.slice") {
        return None;
    }
    parts.find(|p| p.ends_with(".service")).map(str::to_string)
}

/// The files mapped as code. `/proc` marks one that was replaced on disk
/// with ` (deleted)`; the mark is kept.
fn code_in(maps: &str) -> impl Iterator<Item = String> + '_ {
    maps.lines().filter_map(|l| {
        let mut f = l.splitn(6, ' ');
        let perms = f.nth(1)?;
        let path = f.nth(3)?.trim_start();
        (perms.contains('x') && path.starts_with('/')).then(|| path.to_string())
    })
}

/// Services that run code no longer on disk: replaced by an update, and
/// still in use until the service restarts.
pub fn outdated(sysroot: &Path) -> Option<Vec<String>> {
    // Memory files and the like are shown as deleted too, and never were on
    // disk below these.
    let packaged = |f: &str| {
        ["/usr/", "/lib", "/bin/", "/sbin/", "/opt/"]
            .iter()
            .any(|p| f.starts_with(p))
    };
    Some(
        loaded(sysroot)
            .ok()?
            .into_iter()
            .filter(|(_, files)| files.iter().any(|f| f.ends_with(DELETED) && packaged(f)))
            .map(|(s, _)| s)
            .collect(),
    )
}

/// Running services that use a file of a package the change replaces or
/// removes. `None` when that could not be worked out.
pub async fn services(
    runner: &dyn CommandRunner,
    sysroot: &Path,
    manager: PackageManager,
    changed: &[&PackageStep],
) -> Option<Vec<String>> {
    if changed.is_empty() {
        return Some(vec![]);
    }
    let root = sysroot.to_path_buf();
    let running = tokio::task::spawn_blocking(move || loaded(&root))
        .await
        .ok()?
        .ok()?;
    if running.is_empty() {
        return Some(vec![]);
    }
    let names: BTreeSet<&str> = changed.iter().map(|s| s.name.as_str()).collect();
    let files = match manager {
        PackageManager::Apt => dpkg_files(sysroot, &names)?,
        PackageManager::Dnf => rpm_files(runner, &names).await?,
    };
    let root = sysroot.to_path_buf();
    tokio::task::spawn_blocking(move || using(&root, &running, &files))
        .await
        .ok()
}

fn using(sysroot: &Path, running: &Loaded, files: &[String]) -> Vec<String> {
    let mut real = RealDirs::new(sysroot);
    let files: BTreeSet<String> = files.iter().map(|f| real.path(f)).collect();
    running
        .iter()
        .filter(|(service, code)| {
            code.iter()
                .any(|f| files.contains(&real.path(f.strip_suffix(DELETED).unwrap_or(f))))
                || unit_files(service).iter().any(|f| files.contains(f))
        })
        .map(|(service, _)| service.clone())
        .collect()
}

/// Where a package puts the unit file of this service: a script's service
/// has loaded only its interpreter.
fn unit_files(service: &str) -> Vec<String> {
    let mut names = vec![service.to_string()];
    if let Some((template, _)) = service.split_once('@') {
        names.push(format!("{template}@.service"));
    }
    names
        .iter()
        .map(|n| format!("/usr/lib/systemd/system/{n}"))
        .collect()
}

/// Resolves the directory of a path. Packages list `/lib/x` where `/lib` is
/// a link to `/usr/lib`, and `/proc` shows the place it leads to.
struct RealDirs<'a> {
    sysroot: &'a Path,
    known: HashMap<String, String>,
}

impl<'a> RealDirs<'a> {
    fn new(sysroot: &'a Path) -> Self {
        RealDirs {
            sysroot,
            known: HashMap::new(),
        }
    }

    fn path(&mut self, file: &str) -> String {
        let Some((dir, name)) = file.rsplit_once('/') else {
            return file.to_string();
        };
        let sysroot = self.sysroot;
        let dir = self.known.entry(dir.to_string()).or_insert_with(|| {
            let root = std::fs::canonicalize(sysroot).unwrap_or_else(|_| sysroot.to_path_buf());
            std::fs::canonicalize(sysroot.join(dir.trim_start_matches('/')))
                .ok()
                .and_then(|p| {
                    let p = p.strip_prefix(&root).ok()?.to_str()?;
                    Some(format!("/{p}"))
                })
                .unwrap_or_else(|| dir.to_string())
        });
        format!("{}/{name}", dir.trim_end_matches('/'))
    }
}

/// dpkg keeps one list for each package: `jq.list`, and `libc6:amd64.list`
/// for one that may be installed for several architectures.
fn dpkg_files(sysroot: &Path, names: &BTreeSet<&str>) -> Option<Vec<String>> {
    let mut out = vec![];
    let mut found = BTreeSet::new();
    for entry in std::fs::read_dir(sysroot.join("var/lib/dpkg/info"))
        .ok()?
        .flatten()
    {
        let file = entry.file_name();
        let Some(package) = file.to_str().and_then(|f| f.strip_suffix(".list")) else {
            continue;
        };
        let plain = package.split(':').next().unwrap_or(package);
        let Some(name) = names.get(package).or_else(|| names.get(plain)) else {
            continue;
        };
        found.insert(*name);
        let text = std::fs::read(entry.path()).ok()?;
        out.extend(
            String::from_utf8_lossy(&text)
                .lines()
                .filter(|l| l.starts_with('/'))
                .map(str::to_string),
        );
    }
    // An installed package without a list: the answer would leave services
    // out and not say so.
    (found.len() == names.len()).then_some(out)
}

async fn rpm_files(runner: &dyn CommandRunner, names: &BTreeSet<&str>) -> Option<Vec<String>> {
    let names: Vec<&str> = names.iter().copied().collect();
    let mut out = vec![];
    for chunk in names.chunks(RPM_CHUNK) {
        let spec = chunk.iter().fold(
            CommandSpec::new(RPM).arg("-q").arg("-l").arg("--"),
            |s, n| s.arg(*n),
        );
        let text = run_ok(runner, spec).await.ok()?;
        out.extend(
            text.lines()
                .filter(|l| l.starts_with('/'))
                .map(str::to_string),
        );
    }
    Some(out)
}

/// Packages of the change whose new version is in full use only after the
/// host restarts.
pub fn needs_reboot(steps: &[&PackageStep]) -> Vec<String> {
    let mut out: Vec<String> = steps
        .iter()
        .filter(|s| s.to.is_some() && restarts_host(&s.name))
        .map(|s| bare(&s.name).to_string())
        .collect();
    out.sort();
    out.dedup();
    out
}

/// The kernel, its firmware, and what every program on the host has loaded.
/// The list is that of `dnf needs-restarting -r`, with Debian's names for the
/// same things. apt names an update of the kernel after the package that
/// brings it (`linux-image-amd64`): the versioned one is new, not updated.
pub fn restarts_host(name: &str) -> bool {
    let n = bare(name);
    matches!(
        n,
        "kernel"
            | "kernel-core"
            | "kernel-rt"
            | "kernel-rt-core"
            | "glibc"
            | "libc6"
            | "linux-firmware"
            | "systemd"
            | "dbus"
            | "dbus-broker"
            | "dbus-daemon"
            | "microcode_ctl"
            | "intel-microcode"
            | "amd64-microcode"
    ) || n.starts_with("linux-image-")
}

/// The name without apt's `:arch`.
fn bare(name: &str) -> &str {
    name.split(':').next().unwrap_or(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::RecordingRunner;
    use std::fs;
    use std::os::unix::fs::symlink;

    const NGINX: &str = "\
5581e000-5582 r--p 00000000 fe:01 1  /usr/sbin/nginx
5582e000-5583 r-xp 00001000 fe:01 1  /usr/sbin/nginx
7f00-7f01 r-xp 00000000 fe:01 2                 /usr/lib/x/libssl.so.3
7f02-7f03 r--p 00000000 fe:01 3  /usr/lib/locale/locale-archive
7f04-7f05 rw-p 00000000 00:00 0
7f06-7f07 r-xp 00000000 00:00 0  [vdso]
";

    fn process(root: &Path, pid: u32, cgroup: &str, maps: &str, own_root: bool) {
        let p = root.join(format!("proc/{pid}"));
        fs::create_dir_all(&p).unwrap();
        fs::write(p.join("cgroup"), format!("0::{cgroup}\n")).unwrap();
        fs::write(p.join("maps"), maps).unwrap();
        if own_root {
            fs::create_dir(p.join("root")).unwrap();
        } else {
            symlink(root, p.join("root")).unwrap();
        }
    }

    fn host() -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        for dir in [
            "usr/lib/x",
            "usr/sbin",
            "usr/lib/systemd/system",
            "var/lib/dpkg/info",
        ] {
            fs::create_dir_all(r.join(dir)).unwrap();
        }
        symlink("usr/lib", r.join("lib")).unwrap();
        process(r, 10, "/system.slice/nginx.service", NGINX, false);
        // The same library in a container, a login and a user's own service.
        process(r, 11, "/system.slice/web.service/libpod-1", NGINX, true);
        process(
            r,
            12,
            "/user.slice/user-1.slice/session-3.scope",
            NGINX,
            false,
        );
        process(
            r,
            13,
            "/user.slice/user-1.slice/user@1.service/app.slice/x.service",
            NGINX,
            false,
        );
        process(
            r,
            14,
            "/system.slice/system-getty.slice/getty@tty1.service",
            "",
            false,
        );
        process(
            r,
            15,
            "/system.slice/old.service",
            "1-2 r-xp 0 fe:01 9  /usr/lib/x/libz.so.1 (deleted)\n",
            false,
        );
        process(
            r,
            16,
            "/system.slice/memfd.service",
            "1-2 r-xp 0 00:01 9  /memfd:jit (deleted)\n",
            false,
        );
        fs::write(r.join("proc/uptime"), "1").unwrap();
        let list = |n: &str, t: &str| fs::write(r.join("var/lib/dpkg/info").join(n), t).unwrap();
        list(
            "libssl3:amd64.list",
            "/.\n/lib\n/lib/x\n/lib/x/libssl.so.3\n",
        );
        list("locales.list", "/usr/lib/locale/locale-archive\n");
        list("util-linux.list", "/lib/systemd/system/getty@.service\n");
        list("zlib1g:amd64.list", "/usr/lib/x/libz.so.1\n");
        d
    }

    async fn reached(d: &tempfile::TempDir, names: &[&str]) -> Option<Vec<String>> {
        let steps: Vec<_> = names
            .iter()
            .map(|n| step(n, Some("1".into()), Some("2".into())))
            .collect();
        services(
            &RecordingRunner::with_replies([]),
            d.path(),
            PackageManager::Apt,
            &steps.iter().collect::<Vec<_>>(),
        )
        .await
    }

    #[tokio::test]
    async fn a_service_is_reached_through_what_it_loaded() {
        let d = host();
        let got = |v: &[&str]| Some(v.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        assert_eq!(reached(&d, &["libssl3"]).await, got(&["nginx.service"]));
        assert_eq!(
            reached(&d, &["libssl3:amd64"]).await,
            got(&["nginx.service"])
        );
        // Data is not code, and a template's unit file belongs to its instances.
        assert_eq!(reached(&d, &["locales"]).await, got(&[]));
        assert_eq!(
            reached(&d, &["util-linux"]).await,
            got(&["getty@tty1.service"])
        );
        assert_eq!(reached(&d, &["zlib1g"]).await, got(&["old.service"]));
        assert_eq!(reached(&d, &[]).await, got(&[]));
        // Not known is not "none".
        assert_eq!(reached(&d, &["libssl3", "ghost"]).await, None);
        fs::remove_dir_all(d.path().join("proc")).unwrap();
        assert_eq!(reached(&d, &["libssl3"]).await, None);
        assert_eq!(outdated(d.path()), None);
    }

    #[test]
    fn a_service_on_replaced_files_is_outdated() {
        assert_eq!(outdated(host().path()).unwrap(), ["old.service"]);
    }

    #[test]
    fn services_are_found_in_both_cgroup_layouts() {
        let s = |t: &str| service_of(t);
        assert_eq!(
            s("12:cpu:/\n1:name=systemd:/system.slice/a.service\n0::/\n").as_deref(),
            Some("a.service")
        );
        assert_eq!(s("0::/init.scope\n"), None);
        assert_eq!(s("0::/docker/abc\n"), None);
        assert_eq!(s(""), None);
    }

    #[test]
    fn a_new_kernel_or_c_library_needs_a_reboot() {
        let up = |n: &str| step(n, Some("1".into()), Some("2".into()));
        let gone = step("linux-image-6.1.0-9-amd64", Some("1".into()), None);
        let steps = [
            up("libc6:amd64"),
            up("jq"),
            up("linux-image-6.1.0-10-amd64"),
            up("linux-image-amd64"),
            up("kernel-core"),
            up("libc6-dev"),
            gone,
        ];
        assert_eq!(
            needs_reboot(&steps.iter().collect::<Vec<_>>()),
            [
                "kernel-core",
                "libc6",
                "linux-image-6.1.0-10-amd64",
                "linux-image-amd64"
            ]
        );
    }
}
