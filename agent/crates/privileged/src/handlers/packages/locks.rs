//! Who holds the package manager's locks (T-007). dnf 5 says only that its
//! transaction failed, so the kernel's list of locks is read instead of the
//! package manager's error text. Nothing here takes, breaks or removes a
//! lock.

use std::os::unix::fs::MetadataExt;
use std::path::Path;

/// Locks as POSIX record locks on a file.
const FILES: &[&str] = &[
    "/var/lib/dpkg/lock-frontend",
    "/var/lib/dpkg/lock",
    "/var/cache/apt/archives/lock",
    "/usr/lib/sysimage/rpm/.rpm.lock",
    "/var/lib/rpm/.rpm.lock",
    "/run/dnf/rpmtransaction.lock",
];
/// dnf 4 writes its process id into `*_lock.pid` files instead.
const PID_DIRS: &[&str] = &["/var/cache/dnf", "/var/lib/dnf"];

/// The process holding a lock, as text for the user.
pub fn holder(sysroot: &Path) -> Option<String> {
    let at = |abs: &str| sysroot.join(abs.trim_start_matches('/'));
    let proc = at("/proc");
    let table = std::fs::read_to_string(proc.join("locks")).unwrap_or_default();
    // `1: POSIX  ADVISORY  WRITE 2915 00:2f:12345 0 EOF`; a waiting one has
    // `->` after the number and holds nothing.
    let held: Vec<(u32, u64)> = table
        .lines()
        .filter_map(|l| {
            let mut w = l.split_whitespace().skip(1);
            if w.next()? == "->" {
                return None;
            }
            let mut w = w.skip(2);
            Some((
                w.next()?.parse().ok()?,
                w.next()?.rsplit(':').next()?.parse().ok()?,
            ))
        })
        .collect();
    for file in FILES {
        let Ok(lock) = std::fs::metadata(at(file)) else {
            continue;
        };
        for (pid, inode) in &held {
            // An inode number alone may belong to another filesystem.
            if *inode == lock.ino() && has_open(&proc, *pid, &lock) {
                return Some(describe(&proc, file, *pid));
            }
        }
    }
    for dir in PID_DIRS {
        for e in std::fs::read_dir(at(dir)).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if !name.ends_with("_lock.pid") {
                continue;
            }
            let pid = std::fs::read_to_string(e.path())
                .ok()
                .and_then(|t| t.trim().parse::<u32>().ok());
            // dnf leaves the file behind when it is killed, and the number
            // may since belong to something else.
            if let Some(pid) = pid
                && ["dnf", "yum", "packagekitd"].contains(&command(&proc, pid).as_str())
            {
                return Some(describe(&proc, &format!("{dir}/{name}"), pid));
            }
        }
    }
    None
}

fn has_open(proc: &Path, pid: u32, lock: &std::fs::Metadata) -> bool {
    std::fs::read_dir(proc.join(pid.to_string()).join("fd"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| std::fs::metadata(e.path()).ok())
        .any(|m| m.ino() == lock.ino() && m.dev() == lock.dev())
}

fn command(proc: &Path, pid: u32) -> String {
    std::fs::read_to_string(proc.join(pid.to_string()).join("comm"))
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn describe(proc: &Path, file: &str, pid: u32) -> String {
    let name = command(proc, pid);
    let name = if name.is_empty() { "unknown" } else { &name };
    format!("{file} is held by process {pid} ({name})")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pid_file_counts_only_while_dnf_runs() {
        let dir = tempfile::tempdir().unwrap();
        let put = |p: &str, t: &str| {
            let p = dir.path().join(p);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, t).unwrap();
        };
        assert_eq!(holder(dir.path()), None);
        put("var/cache/dnf/download_lock.pid", "55");
        assert_eq!(holder(dir.path()), None, "the process is gone");
        put("proc/55/comm", "sshd\n");
        assert_eq!(holder(dir.path()), None, "the number was reused");
        put("proc/55/comm", "dnf\n");
        assert_eq!(
            holder(dir.path()).unwrap(),
            "/var/cache/dnf/download_lock.pid is held by process 55 (dnf)"
        );
    }

    #[test]
    fn a_lock_needs_the_process_to_have_that_very_file_open() {
        let dir = tempfile::tempdir().unwrap();
        let lock = dir.path().join("var/lib/dpkg/lock-frontend");
        std::fs::create_dir_all(lock.parent().unwrap()).unwrap();
        std::fs::write(&lock, "").unwrap();
        let ino = std::fs::metadata(&lock).unwrap().ino();
        let proc = dir.path().join("proc");
        std::fs::create_dir_all(proc.join("7/fd")).unwrap();
        std::fs::write(proc.join("7/comm"), "apt-get\n").unwrap();
        let table = |wait: &str| {
            std::fs::write(
                proc.join("locks"),
                format!("1:{wait} POSIX  ADVISORY  WRITE 7 00:2f:{ino} 0 EOF\n"),
            )
            .unwrap();
        };
        table("");
        assert_eq!(holder(dir.path()), None, "same number, another file");
        std::os::unix::fs::symlink(&lock, proc.join("7/fd/3")).unwrap();
        assert_eq!(
            holder(dir.path()).unwrap(),
            "/var/lib/dpkg/lock-frontend is held by process 7 (apt-get)"
        );
        table(" ->");
        assert_eq!(holder(dir.path()), None, "it only waits");
    }
}
