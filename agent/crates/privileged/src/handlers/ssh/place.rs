//! Opening and replacing a file in a directory its owner controls.
//!
//! The executor is root and the home belongs to somebody else, who can swap
//! any part of the path for a link at any moment. So the path is walked one
//! directory at a time from `/`, each held open, and everything after that
//! happens in the directory that was reached and checked, whatever its name
//! leads to by then.

use crate::ledger::store::{random_id, sha256_hex};
use std::collections::VecDeque;
use std::ffi::{CString, OsStr, OsString};
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Component, Path, PathBuf};

pub const MAX_FILE: u64 = 1024 * 1024;
const MAX_LINKS: usize = 8;

/// Whose file it is.
#[derive(Clone)]
pub struct Owner {
    pub uid: u32,
    pub gid: u32,
    pub home: PathBuf,
}

/// A file as it was found.
#[derive(Default)]
pub struct Found {
    /// The directory it is in; `None` when that is not there either.
    dir: Option<File>,
    name: OsString,
    pub bytes: Option<Vec<u8>>,
    /// uid, gid and mode to give the next one.
    keep: Option<(u32, u32, u32)>,
    /// Why it is not to be changed.
    pub problem: Option<String>,
    /// The problem also kept it from being read.
    pub unread: bool,
}

fn c(name: &OsStr) -> io::Result<CString> {
    CString::new(name.as_bytes()).map_err(|_| io::ErrorKind::InvalidInput.into())
}

fn open_at(dir: &File, name: &OsStr, flags: i32, mode: u32) -> io::Result<File> {
    let name = c(name)?;
    let flags = flags | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    // SAFETY: `dir` is open and `name` ends with a NUL; a new descriptor is
    // owned by nobody else.
    unsafe {
        let fd = libc::openat(dir.as_raw_fd(), name.as_ptr(), flags, mode as libc::c_uint);
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(File::from_raw_fd(fd))
    }
}

fn ok(result: i32) -> io::Result<()> {
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn unlink_at(dir: &File, name: &OsStr) -> io::Result<()> {
    let name = c(name)?;
    // SAFETY: as above.
    ok(unsafe { libc::unlinkat(dir.as_raw_fd(), name.as_ptr(), 0) })
}

/// Where the link leads; `None` when it is no link.
fn read_link_at(dir: &File, name: &OsStr) -> Option<PathBuf> {
    let name = c(name).ok()?;
    let mut buf = vec![0u8; 4096];
    // SAFETY: as above; the length is that of the buffer.
    let n = unsafe {
        libc::readlinkat(
            dir.as_raw_fd(),
            name.as_ptr(),
            buf.as_mut_ptr().cast(),
            buf.len(),
        )
    };
    let n = usize::try_from(n).ok()?;
    buf.truncate(n);
    Some(PathBuf::from(OsString::from_vec(buf)))
}

fn is_empty(dir: &File) -> io::Result<bool> {
    let own = open_at(dir, OsStr::new("."), libc::O_RDONLY | libc::O_DIRECTORY, 0)?;
    // SAFETY: `fdopendir` takes the descriptor over and `closedir` closes it;
    // an entry is read only before the next call.
    unsafe {
        let d = libc::fdopendir(own.into_raw_fd());
        if d.is_null() {
            return Err(io::Error::last_os_error());
        }
        let mut empty = true;
        while empty {
            let e = libc::readdir(d);
            if e.is_null() {
                break;
            }
            let name = std::ffi::CStr::from_ptr((*e).d_name.as_ptr()).to_bytes();
            empty = name == b"." || name == b"..";
        }
        libc::closedir(d);
        Ok(empty)
    }
}

/// Hands a file over. Only root can, and only root needs to.
fn give(f: &File, uid: u32, gid: u32) -> io::Result<()> {
    // SAFETY: the descriptor is open.
    unsafe {
        if libc::geteuid() != 0 {
            return Ok(());
        }
        ok(libc::fchown(f.as_raw_fd(), uid, gid))
    }
}

fn set_mode(f: &File, mode: u32) -> io::Result<()> {
    // SAFETY: the descriptor is open.
    ok(unsafe { libc::fchmod(f.as_raw_fd(), mode as libc::mode_t) })
}

fn others_write(md: &std::fs::Metadata) -> bool {
    md.mode() & 0o022 != 0
}

fn names(p: &Path) -> impl DoubleEndedIterator<Item = OsString> + '_ {
    p.components().filter_map(|c| match c {
        Component::Normal(n) => Some(n.to_os_string()),
        Component::ParentDir => Some("..".into()),
        _ => None,
    })
}

enum Dir {
    At(File, Option<String>),
    Missing,
}

/// Opens the directory `path` below `root`. Links are followed only on the
/// way to the home, and only root's own (`/home` can be one).
fn open_dir(root: &File, path: &Path, who: &Owner, make: bool) -> Result<Dir, String> {
    let root_uid = root.metadata().map_err(|e| e.to_string())?.uid();
    let inside = path.strip_prefix(&who.home).map_or(0, |p| names(p).count());
    let mut todo: VecDeque<OsString> = names(path).collect();
    let mut stack = vec![root.try_clone().map_err(|e| e.to_string())?];
    let mut shown = vec![PathBuf::from("/")];
    let (mut links, mut problem) = (0, None);
    while let Some(name) = todo.pop_front() {
        if name == ".." {
            if stack.len() > 1 {
                stack.pop();
                shown.pop();
            }
            continue;
        }
        let in_home = todo.len() < inside;
        let at = stack.last().expect("the root stays");
        let here = shown.last().expect("the root stays").join(&name);
        let say = |e: io::Error| format!("{}: {e}", here.display());
        let dir = match open_at(at, &name, libc::O_RDONLY | libc::O_DIRECTORY, 0) {
            Ok(d) => d,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                if !make || !in_home {
                    return Ok(Dir::Missing);
                }
                let n = c(&name).map_err(say)?;
                // SAFETY: `at` is open and `n` ends with a NUL.
                ok(unsafe { libc::mkdirat(at.as_raw_fd(), n.as_ptr(), 0o700) }).map_err(say)?;
                let d = open_at(at, &name, libc::O_RDONLY | libc::O_DIRECTORY, 0).map_err(say)?;
                let md = d.metadata().map_err(say)?;
                if md.uid() != who.uid {
                    // The owner of the home can have put another of root's
                    // directories in its place; the one just made is empty.
                    if !is_empty(&d).map_err(say)? {
                        return Err(format!("{} was swapped just now", here.display()));
                    }
                    give(&d, who.uid, who.gid).map_err(say)?;
                }
                at.sync_all().map_err(say)?;
                d
            }
            Err(e) => {
                let Some(target) = read_link_at(at, &name) else {
                    return Err(say(e));
                };
                let md = at.metadata().map_err(say)?;
                links += 1;
                // Nobody but root can have put a link into such a directory.
                if in_home || md.uid() != root_uid || others_write(&md) || links > MAX_LINKS {
                    return Err(format!("{} is a symbolic link", here.display()));
                }
                if target.is_absolute() {
                    stack.truncate(1);
                    shown.truncate(1);
                }
                for n in names(&target).rev() {
                    todo.push_front(n);
                }
                continue;
            }
        };
        let md = dir.metadata().map_err(say)?;
        if problem.is_none() {
            problem = trouble(&here, &md, who.uid, root_uid);
        }
        stack.push(dir);
        shown.push(here);
    }
    Ok(Dir::At(stack.pop().expect("the root stays"), problem))
}

/// What sshd's own check (`StrictModes`) would mind.
fn trouble(p: &Path, md: &std::fs::Metadata, uid: u32, root_uid: u32) -> Option<String> {
    if md.uid() != uid && md.uid() != root_uid {
        Some(format!(
            "{} belongs to another account (uid {})",
            p.display(),
            md.uid()
        ))
    } else if others_write(md) {
        Some(format!("others can write to {}", p.display()))
    } else {
        None
    }
}

impl Found {
    fn unread(why: String) -> Self {
        Found {
            problem: Some(why),
            unread: true,
            ..Found::default()
        }
    }

    /// Reads `path` as it is below `root`. With `make`, directories that are
    /// missing in the home are made.
    pub fn look(root: &Path, path: &Path, who: &Owner, make: bool) -> Self {
        // Not `O_NOFOLLOW`: `/proc/1/root` is the kernel's own link.
        let root = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY)
            .open(root);
        let (root, parent, name) = match (root, path.parent(), path.file_name()) {
            (Ok(r), Some(p), Some(n)) => (r, p, n),
            (Err(e), ..) => return Found::unread(e.to_string()),
            _ => return Found::unread(format!("{} is not a file", path.display())),
        };
        let (dir, problem) = match open_dir(&root, parent, who, make) {
            Ok(Dir::At(d, p)) => (d, p),
            Ok(Dir::Missing) => return Found::default(),
            Err(why) => return Found::unread(why),
        };
        let root_uid = root.metadata().map_or(0, |m| m.uid());
        let mut found = Found {
            name: name.to_os_string(),
            problem,
            ..Found::default()
        };
        let say = |e: io::Error| format!("{}: {e}", path.display());
        // Without waiting, or a pipe put there would hold the executor.
        let f = match open_at(&dir, name, libc::O_RDONLY | libc::O_NONBLOCK, 0) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                found.dir = Some(dir);
                return found;
            }
            Err(_) if read_link_at(&dir, name).is_some() => {
                return Found::unread(format!("{} is a symbolic link", path.display()));
            }
            Err(e) => return Found::unread(say(e)),
        };
        let md = match f.metadata() {
            Ok(md) => md,
            Err(e) => return Found::unread(say(e)),
        };
        if !md.is_file() {
            return Found::unread(format!("{} is not a regular file", path.display()));
        }
        // A second name can be anywhere, on a file that is not theirs.
        if md.nlink() > 1 {
            return Found::unread(format!("{} is also there by another name", path.display()));
        }
        let mut bytes = Vec::new();
        match f.take(MAX_FILE + 1).read_to_end(&mut bytes) {
            Err(e) => return Found::unread(say(e)),
            Ok(n) if n as u64 > MAX_FILE => {
                return Found::unread(format!(
                    "{} is larger than {MAX_FILE} bytes",
                    path.display()
                ));
            }
            Ok(_) => {}
        }
        if found.problem.is_none() {
            found.problem = trouble(path, &md, who.uid, root_uid);
        }
        found.keep = Some((md.uid(), md.gid(), md.mode() & 0o7777));
        found.bytes = Some(bytes);
        found.dir = Some(dir);
        found
    }

    pub fn sha256(&self) -> Option<String> {
        self.bytes.as_deref().map(sha256_hex)
    }

    fn now(&self, dir: &File) -> io::Result<Option<Vec<u8>>> {
        match open_at(dir, &self.name, libc::O_RDONLY | libc::O_NONBLOCK, 0) {
            Ok(f) => {
                let mut b = Vec::new();
                f.take(MAX_FILE + 1).read_to_end(&mut b)?;
                Ok(Some(b))
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Puts `bytes` in the file's place in one step, if it is still as it was
    /// found. `new` is the owner and mode where there was none.
    pub fn replace(&self, bytes: &[u8], new: (u32, u32, u32)) -> Result<(), String> {
        let dir = self.dir.as_ref().ok_or("its directory is not there")?;
        let (uid, gid, mode) = self.keep.unwrap_or(new);
        let tmp = OsString::from(format!(
            ".hazelminx.{}.tmp",
            random_id().map_err(|e| e.to_string())?
        ));
        let flags = libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL;
        let mut f = open_at(dir, &tmp, flags, 0o600).map_err(|e| format!("create a file: {e}"))?;
        let done = (|| -> io::Result<()> {
            f.write_all(bytes)?;
            give(&f, uid, gid)?;
            set_mode(&f, mode)?;
            f.sync_all()?;
            if self.now(dir)? != self.bytes {
                return Err(io::Error::other("somebody else changed the file just now"));
            }
            let (from, to) = (c(&tmp)?, c(&self.name)?);
            let fd = dir.as_raw_fd();
            // SAFETY: `dir` is open and both names end with a NUL.
            ok(unsafe { libc::renameat(fd, from.as_ptr(), fd, to.as_ptr()) })
        })();
        if let Err(e) = done {
            let _ = unlink_at(dir, &tmp);
            return Err(e.to_string());
        }
        dir.sync_all().map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_empty_directory_passes_for_a_new_one() {
        let t = tempfile::tempdir().unwrap();
        let open = || File::open(t.path()).unwrap();
        assert!(is_empty(&open()).unwrap());
        std::fs::write(t.path().join(".x"), "").unwrap();
        let d = open();
        assert!(!is_empty(&d).unwrap() && !is_empty(&d).unwrap());
    }
}
