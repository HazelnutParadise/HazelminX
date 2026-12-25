//! Adding a package source and taking it away again (ticket 021.6).
//!
//! `dnf -y` accepts whatever key a source names, so whom to trust is decided
//! here, once. The key comes with the action and the grant is bound to it: the
//! host never fetches a key itself.
//!
//! The source trusts its own key only, and nothing else trusts that key. apt
//! has `Signed-By` for this. A key that dnf checks packages with goes into the
//! rpm database, where it counts for every source, so dnf checks the signed
//! index instead (`repo_gpgcheck`), and the index holds the digest of every
//! package. A source that does not sign its index cannot be added that way.
//!
//! The index is read before the source is kept. If that fails, or the action
//! is given up, everything written is removed. What the server answered is
//! never repeated: the address may lead to a service inside the network.

use super::*;
use crate::handlers::unit_config::create;
use crate::ledger::probe::under;
use crate::ledger::store::{sha256_hex, sync_dir};
use crate::params::ParamError;
use hazelminx_protocol::packages::{OwnSource, PackageSourceChanged, SourceTrust};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::PathBuf;

pub const MAX_KEY: usize = 64 * 1024;
const KEY_BEGIN: &str = "-----BEGIN PGP PUBLIC KEY BLOCK-----";
const KEY_END: &str = "-----END PGP PUBLIC KEY BLOCK-----";

/// What HazelminX calls a source; its files are named after it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct SourceName(String);

impl SourceName {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for SourceName {
    type Error = ParamError;
    fn try_from(v: String) -> Result<Self, ParamError> {
        let plain = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
        if v.is_empty()
            || v.len() > 32
            || !v.bytes().all(|b| plain(b) || b == b'-')
            || !plain(v.as_bytes()[0])
            || v.ends_with('-')
        {
            return Err(ParamError::new(
                "a source name is 1 to 32 of [a-z0-9-], with a letter or digit at both ends",
            ));
        }
        Ok(Self(v))
    }
}

impl From<SourceName> for String {
    fn from(v: SourceName) -> String {
        v.0
    }
}

/// Everything about a new source. Reading it checks every part: each one is
/// written into a settings file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "RawSource", into = "RawSource")]
pub struct NewSource {
    name: SourceName,
    url: String,
    suite: Option<String>,
    components: Vec<String>,
    key: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawSource {
    name: SourceName,
    url: String,
    /// apt only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    suite: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    components: Vec<String>,
    /// One armored public key block.
    key: String,
}

impl From<NewSource> for RawSource {
    fn from(s: NewSource) -> RawSource {
        RawSource {
            name: s.name,
            url: s.url,
            suite: s.suite,
            components: s.components,
            key: s.key,
        }
    }
}

fn check_url(url: &str) -> Result<(), ParamError> {
    let bad = |m: &str| Err(ParamError::new(m));
    let Some(rest) = url.strip_prefix("https://") else {
        return bad("a source's address starts with https://");
    };
    if url.len() > 512 {
        return bad("a source's address is 512 characters at most");
    }
    let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
    let (name, port) = host.split_once(':').unwrap_or((host, "443"));
    if name.is_empty()
        || name.starts_with(['-', '.'])
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.'))
        || !port.parse::<u16>().is_ok_and(|p| p > 0)
    {
        return bad("a source's address names a host, without user name or password");
    }
    // The two variables dnf fills in, and nothing else with a `$`.
    let plain = path.replace("$releasever", "").replace("$basearch", "");
    if !plain
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'.' | b'_' | b'-' | b'+' | b'~'))
        || path.split('/').any(|p| p == "." || p == "..")
        || path.contains("//")
    {
        return bad("a source's address holds only [A-Za-z0-9/._+~-], $releasever and $basearch");
    }
    Ok(())
}

/// A suite or component: a word that may have parts, as `stable/updates`.
fn is_word(w: &str) -> bool {
    w.len() <= 64
        && w.as_bytes()
            .first()
            .is_some_and(|b| b.is_ascii_alphanumeric())
        && w.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'.' | b'_' | b'-' | b'+'))
        && !w.contains("..")
        && !w.contains("//")
        && !w.ends_with('/')
}

fn check_key(key: &str) -> Result<(), ParamError> {
    let bad = |m: &str| Err(ParamError::new(m));
    if key.len() > MAX_KEY {
        return bad("the signing key is longer than 64 KiB");
    }
    let text = key.trim_end();
    if !text.starts_with(KEY_BEGIN)
        || !text.ends_with(KEY_END)
        || text.matches("-----BEGIN").count() != 1
        || text.matches("-----END").count() != 1
        || !key
            .bytes()
            .all(|b| b.is_ascii_graphic() || matches!(b, b' ' | b'\n'))
    {
        return bad("the signing key is one armored PGP public key block and nothing else");
    }
    Ok(())
}

impl TryFrom<RawSource> for NewSource {
    type Error = ParamError;
    fn try_from(s: RawSource) -> Result<Self, ParamError> {
        check_url(&s.url)?;
        check_key(&s.key)?;
        if !s.suite.iter().chain(&s.components).all(|w| is_word(w)) || s.components.len() > 16 {
            return Err(ParamError::new(
                "a suite or component is a word of [A-Za-z0-9/._+-], 16 components at most",
            ));
        }
        if s.suite.is_some() == s.components.is_empty() {
            return Err(ParamError::new(
                "an apt source has a suite and components, a dnf source neither",
            ));
        }
        Ok(NewSource {
            name: s.name,
            url: s.url,
            suite: s.suite,
            components: s.components,
            key: s.key,
        })
    }
}

impl NewSource {
    pub fn name(&self) -> &SourceName {
        &self.name
    }

    fn manager(&self) -> PackageManager {
        match self.suite {
            Some(_) => PackageManager::Apt,
            None => PackageManager::Dnf,
        }
    }

    fn entry(&self, files: &Files) -> String {
        let (name, url, key) = (self.name.as_str(), &self.url, &files.key);
        match &self.suite {
            Some(suite) => format!(
                "# Added by HazelminX.\nTypes: deb\nURIs: {url}\nSuites: {suite}\n\
                 Components: {}\nSigned-By: {key}\n",
                self.components.join(" ")
            ),
            // gpgcheck=0 does not mean unchecked; see the top of this file.
            // One source that fails must not keep the host from its updates.
            None => format!(
                "# Added by HazelminX. The signed index holds the digest of every package.\n\
                 [{PREFIX}{name}]\nname=HazelminX {name}\nbaseurl={url}\nenabled=1\n\
                 repo_gpgcheck=1\ngpgcheck=0\ngpgkey=file://{key}\nskip_if_unavailable=1\n"
            ),
        }
    }
}

const PREFIX: &str = "hazelminx-";

/// The two files of a source.
pub struct Files {
    pub entry: String,
    pub key: String,
}

pub fn files(manager: PackageManager, name: &SourceName) -> Files {
    let n = name.as_str();
    match manager {
        PackageManager::Apt => Files {
            entry: format!("/etc/apt/sources.list.d/{PREFIX}{n}.sources"),
            key: format!("/etc/apt/keyrings/{PREFIX}{n}.asc"),
        },
        PackageManager::Dnf => Files {
            entry: format!("/etc/yum.repos.d/{PREFIX}{n}.repo"),
            key: format!("/etc/pki/rpm-gpg/{PREFIX}{n}.asc"),
        },
    }
}

impl NewSource {
    pub fn files(&self) -> Files {
        files(self.manager(), &self.name)
    }
}

/// What a grant to add this source is bound to: where it is and whom it
/// trusts.
pub fn add_binding(s: &NewSource) -> String {
    let text = format!(
        "package_source_add:{}\n{}\n{}\n{}\n{}",
        s.name.as_str(),
        s.url,
        s.suite.as_deref().unwrap_or_default(),
        s.components.join(" "),
        sha256_hex(s.key.as_bytes()),
    );
    hex::encode(Sha256::digest(text.as_bytes()))
}

pub fn remove_binding(manager: PackageManager, name: &SourceName, digest: &str) -> String {
    let m = match manager {
        PackageManager::Apt => "apt",
        PackageManager::Dnf => "dnf",
    };
    let text = format!("package_source_remove:{m}:{}\n{digest}", name.as_str());
    hex::encode(Sha256::digest(text.as_bytes()))
}

fn fail(what: &str, path: &Path, e: std::io::Error) -> ActionError {
    ActionError::new(format!("{what} {}: {e}", path.display()))
}

/// A file of ours, without following a link. `None`: there is none.
fn read_file(full: &Path) -> Result<Option<Vec<u8>>, ActionError> {
    let f = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(full);
    let f = match f {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(fail("open", full, e)),
    };
    if !f.metadata().is_ok_and(|m| m.is_file()) {
        return Err(ActionError::new(format!(
            "{} is not a regular file",
            full.display()
        )));
    }
    let mut bytes = Vec::new();
    f.take(MAX_KEY as u64 * 2)
        .read_to_end(&mut bytes)
        .map_err(|e| fail("read", full, e))?;
    Ok(Some(bytes))
}

/// The name and the digest of a source that HazelminX added, by its file:
/// what a removal names.
pub fn own(sysroot: &Path, manager: PackageManager, file: &str) -> Option<OwnSource> {
    let stem = Path::new(file).file_stem()?.to_str()?;
    let name = SourceName::try_from(stem.strip_prefix(PREFIX)?.to_string()).ok()?;
    let f = files(manager, &name);
    if f.entry != file {
        return None;
    }
    let digest = digest(sysroot, &f).ok()??;
    Some(OwnSource {
        name: name.into(),
        digest,
    })
}

/// One digest over both files. `None`: there is no such source.
fn digest(sysroot: &Path, f: &Files) -> Result<Option<String>, ActionError> {
    let Some(entry) = read_file(&under(sysroot, Path::new(&f.entry)))? else {
        return Ok(None);
    };
    let key = read_file(&under(sysroot, Path::new(&f.key)))?.unwrap_or_default();
    let text = format!("{}\n{}", sha256_hex(&entry), sha256_hex(&key));
    Ok(Some(sha256_hex(text.as_bytes())))
}

/// Removes the files of a source, what was fetched from it, and directories
/// made for it, unless told to keep them.
struct Written {
    sysroot: PathBuf,
    files: Files,
    dirs: Vec<PathBuf>,
    fetched: Fetched,
    keep: bool,
}

impl Written {
    fn undo(&self) -> Result<(), ActionError> {
        let mut first = None;
        for f in [&self.files.entry, &self.files.key] {
            let full = under(&self.sysroot, Path::new(f));
            match std::fs::remove_file(&full) {
                Ok(()) => {
                    if let Some(d) = full.parent() {
                        let _ = sync_dir(d);
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => {
                    first.get_or_insert(fail("remove", &full, e));
                }
            }
        }
        self.fetched.remove(&self.sysroot);
        for d in &self.dirs {
            // Only when it is empty.
            let _ = std::fs::remove_dir(d);
        }
        first.map_or(Ok(()), Err)
    }
}

impl Drop for Written {
    fn drop(&mut self) {
        if !self.keep {
            let _ = self.undo();
        }
    }
}

/// What the package manager keeps of a source's index.
enum Fetched {
    /// Files in apt's lists that begin so.
    Apt(String),
    /// The id of the source.
    Dnf(String),
}

impl Fetched {
    fn apt(url: &str, suite: &str) -> Self {
        // As apt names them: `_` stands for `/`, and characters that would be
        // read as something else are written as their code.
        let quoted = |t: &str| t.replace('_', "%5f").replace('~', "%7e").replace('/', "_");
        let site = url.trim_start_matches("https://").trim_end_matches('/');
        Fetched::Apt(format!("{}_dists_{}_", quoted(site), quoted(suite)))
    }

    fn is_ours(&self, file: &str) -> bool {
        match self {
            Fetched::Apt(prefix) => file.starts_with(prefix.as_str()),
            Fetched::Dnf(id) => file.strip_prefix(id.as_str()).is_some_and(|rest| {
                // `<id>-<hash>` and `<id>.solv`, `<id>-filenames.solvx`. A
                // source may be called `<id>-something`.
                rest.strip_prefix('-')
                    .is_some_and(|h| h.len() == 16 && h.bytes().all(|b| b.is_ascii_hexdigit()))
                    || rest == ".solv"
                    || rest == "-filenames.solvx"
                    || rest == "-updateinfo.solvx"
            }),
        }
    }

    fn remove(&self, sysroot: &Path) {
        let dirs: &[&str] = match self {
            Fetched::Apt(_) => &["var/lib/apt/lists", "var/lib/apt/lists/partial"],
            Fetched::Dnf(_) => &["var/cache/dnf", "var/cache/libdnf5"],
        };
        for e in dirs
            .iter()
            .flat_map(|d| std::fs::read_dir(sysroot.join(d)).into_iter().flatten())
            .flatten()
        {
            if self.is_ours(&e.file_name().to_string_lossy()) {
                let _ = match e.file_type() {
                    Ok(t) if t.is_dir() => std::fs::remove_dir_all(e.path()),
                    _ => std::fs::remove_file(e.path()),
                };
            }
        }
    }
}

/// Makes the directory of `file` when there is none and says so.
fn make_dir(full: &Path) -> Result<Option<PathBuf>, ActionError> {
    let dir = full.parent().expect("a file is in a directory");
    match std::fs::symlink_metadata(dir) {
        Ok(m) if m.is_dir() => return Ok(None),
        Ok(_) => {
            return Err(ActionError::new(format!(
                "{} is not a directory; nothing was changed",
                dir.display()
            )));
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(fail("stat", dir, e)),
    }
    std::fs::DirBuilder::new()
        .mode(0o755)
        .create(dir)
        .and_then(|()| std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o755)))
        .map_err(|e| fail("create", dir, e))?;
    Ok(Some(dir.to_path_buf()))
}

pub async fn add(runner: Arc<dyn CommandRunner>, sysroot: &Path, s: NewSource) -> ActionResult {
    let manager = detect(sysroot)?;
    if manager != s.manager() {
        return Err(ActionError::new(match manager {
            PackageManager::Apt => "this host uses apt: name a suite and components",
            PackageManager::Dnf => "this host uses dnf: a source has no suite or components",
        }));
    }
    let f = s.files();
    let (entry, key) = (
        under(sysroot, Path::new(&f.entry)),
        under(sysroot, Path::new(&f.key)),
    );
    for p in [&entry, &key] {
        if std::fs::symlink_metadata(p).is_ok() {
            return Err(ActionError::new(format!(
                "{} is already there; nothing was changed",
                p.display()
            )));
        }
    }
    let there = match manager {
        PackageManager::Apt => apt::sources(&*runner, sysroot).await?,
        PackageManager::Dnf => dnf::sources(&*runner, sysroot).await?,
    };
    let plain = |u: &str| u.trim_end_matches('/').to_ascii_lowercase();
    if let Some(o) = there
        .sources
        .iter()
        .find(|o| plain(&o.url) == plain(&s.url))
    {
        return Err(ActionError::new(format!(
            "the host already has a source at this address, set up in {}; nothing was changed",
            o.file
        )));
    }

    let text = s.entry(&f);
    let entry_path = f.entry.clone();
    let mut written = Written {
        sysroot: sysroot.to_path_buf(),
        files: f,
        dirs: Vec::new(),
        fetched: match &s.suite {
            Some(suite) => Fetched::apt(&s.url, suite),
            None => Fetched::Dnf(format!("{PREFIX}{}", s.name.as_str())),
        },
        keep: false,
    };
    for (full, bytes) in [(&key, s.key.as_bytes()), (&entry, text.as_bytes())] {
        written.dirs.extend(make_dir(full)?);
        create(full, bytes)?;
        sync_dir(full.parent().expect("a file is in a directory"))
            .map_err(|e| ActionError::new(e.to_string()))?;
    }

    if let Err(why) = fetch(&runner, sysroot, manager, &s, &entry_path).await {
        written.keep = true;
        return Err(ActionError::new(match written.undo() {
            Ok(()) => format!("{why}; the source was not added"),
            Err(e) => format!("{why}; the source could NOT be removed again: {e}"),
        }));
    }
    written.keep = true;
    let digest = digest(sysroot, &written.files)?;
    json(PackageSourceChanged {
        manager,
        name: s.name.into(),
        file: written.files.entry.clone(),
        key_file: written.files.key.clone(),
        digest,
    })
}

/// Reads the index of this one source and no other, with its key alone.
async fn fetch(
    runner: &Arc<dyn CommandRunner>,
    sysroot: &Path,
    manager: PackageManager,
    s: &NewSource,
    entry: &str,
) -> Result<(), &'static str> {
    const UNREADABLE: &str = "the package index at this address could not be read from this host";
    let spec = match manager {
        PackageManager::Apt => apt::fetch_only(entry),
        PackageManager::Dnf => dnf::fetch_only(&format!("{PREFIX}{}", s.name.as_str())),
    };
    let end = apply::carry_out(runner.clone(), sysroot, &OutputSink::discard(), spec)
        .await
        .map_err(|_| "the package manager could not be started")?;
    if end.code != Some(0) {
        let said = |words: &[&str]| words.iter().any(|w| end.text.contains(w));
        return Err(if end.locked(manager, sysroot) {
            "another package manager is at work on this host; try again when it is done"
        } else if said(&[
            // Before the next one: apt calls such an index "not signed" too.
            "NO_PUBKEY",
            "BADSIG",
            "EXPKEYSIG",
            "REVKEYSIG",
            "signatures couldn't be verified",
            "signatures were invalid",
            "Sub-process /usr/bin/sqv returned",
            "signature verification error",
        ]) {
            "the package index at this address is not signed with this key"
        } else if said(&["signature is not available", "is not signed"]) {
            match manager {
                PackageManager::Apt => "the package index at this address is not signed",
                PackageManager::Dnf => {
                    "this source does not sign its package index; dnf would have to trust its key \
                     for every source of the host"
                }
            }
        } else {
            UNREADABLE
        });
    }
    if manager == PackageManager::Apt {
        // apt can end with 0 and only a warning.
        let now = apt::sources(&**runner, sysroot)
            .await
            .map_err(|_| UNREADABLE)?;
        let mut ours = now.sources.iter().filter(|o| o.file == entry).peekable();
        if ours.peek().is_none() || !ours.all(|o| o.trust == SourceTrust::Verified) {
            return Err(UNREADABLE);
        }
    }
    Ok(())
}

/// Removes a source that HazelminX added. Packages installed from it stay.
pub async fn remove(
    sysroot: &Path,
    manager: PackageManager,
    name: SourceName,
    expected: &str,
) -> ActionResult {
    if detect(sysroot)? != manager {
        return Err(ActionError::new("this host uses another package manager"));
    }
    let f = files(manager, &name);
    match digest(sysroot, &f)? {
        None => {
            return Err(ActionError::new(format!(
                "HazelminX has no source called {}; nothing was changed",
                name.as_str()
            )));
        }
        Some(now) if now != expected => {
            return Err(ActionError::new(format!(
                "{} or its key was changed by somebody else after it was read; nothing was changed",
                f.entry
            )));
        }
        Some(_) => {}
    }
    let text = std::fs::read_to_string(under(sysroot, Path::new(&f.entry))).unwrap_or_default();
    let get = |k: &str| {
        text.lines()
            .find_map(|l| l.strip_prefix(k))
            .unwrap_or_default()
            .trim()
            .to_string()
    };
    let gone = Written {
        sysroot: sysroot.to_path_buf(),
        fetched: match manager {
            PackageManager::Apt => Fetched::apt(&get("URIs:"), &get("Suites:")),
            PackageManager::Dnf => Fetched::Dnf(format!("{PREFIX}{}", name.as_str())),
        },
        files: f,
        dirs: Vec::new(),
        keep: true,
    };
    gone.undo()?;
    json(PackageSourceChanged {
        manager,
        name: name.into(),
        file: gone.files.entry.clone(),
        key_file: gone.files.key.clone(),
        digest: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const KEY: &str = "-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nmDMEAAAA\n=abcd\n-----END PGP PUBLIC KEY BLOCK-----\n";

    fn apt() -> serde_json::Value {
        json!({"name": "docker", "url": "https://download.example/linux/debian",
            "suite": "trixie", "components": ["stable"], "key": KEY})
    }

    fn with(k: &str, v: serde_json::Value) -> Result<NewSource, serde_json::Error> {
        let mut s = apt();
        s[k] = v;
        serde_json::from_value(s)
    }

    #[test]
    fn nothing_can_be_written_past_its_line() {
        assert!(serde_json::from_value::<NewSource>(apt()).is_ok());
        assert!(
            with(
                "url",
                json!("https://r.example:8443/$releasever/$basearch/")
            )
            .is_ok()
        );
        for (k, v) in [
            ("name", json!("Docker")),
            ("name", json!("a/../b")),
            ("name", json!("-a")),
            ("url", json!("http://r.example/x")),
            ("url", json!("https://bob:pw@r.example/x")),
            ("url", json!("https://r.example/x\nTrusted: yes")),
            ("url", json!("https://r.example/x [trusted=yes]")),
            ("url", json!("https://r.example/x?token=1")),
            ("url", json!("https://r.example/a/../b")),
            ("url", json!("https://r.example/$(id)")),
            ("url", json!("https://r.example:0/x")),
            ("url", json!("https:///x")),
            ("url", json!("file:///etc")),
            ("suite", json!("trixie\nTrusted: yes")),
            ("suite", json!("../x")),
            ("components", json!(["main\nTrusted: yes"])),
            ("components", json!([])),
            ("key", json!("")),
            ("key", json!(KEY.replace("PUBLIC", "PRIVATE"))),
            ("key", json!(format!("{KEY}{KEY}"))),
            ("key", json!(format!("x\n{KEY}"))),
            ("key", json!(format!("{KEY}\u{7f}"))),
            ("trusted", json!("yes")),
        ] {
            assert!(with(k, v.clone()).is_err(), "{k} {v}");
        }
    }

    #[test]
    fn a_grant_fits_one_key_and_one_address() {
        let base = add_binding(&serde_json::from_value(apt()).unwrap());
        for (k, v) in [
            ("name", json!("docker2")),
            ("url", json!("https://download.example/linux/ubuntu")),
            ("suite", json!("sid")),
            ("components", json!(["stable", "test"])),
            ("key", json!(KEY.replace("mDME", "mDMF"))),
        ] {
            assert_ne!(add_binding(&with(k, v).unwrap()), base, "{k}");
        }
        // Core's hostpackages.SourceAddBinding gives the same value.
        assert_eq!(
            base,
            "6b77b48ca720d6339d92aa82bde6766dabf048841e4993c0580911527a9a573f"
        );
        let n = SourceName::try_from("docker".to_string()).unwrap();
        assert_eq!(
            remove_binding(PackageManager::Apt, &n, &"a".repeat(64)),
            "4ea9d24f25a9ba1ff20af230cd155d7ced809dd95291c2f2b64523935ee031b5"
        );
    }

    #[test]
    fn only_what_was_fetched_from_this_source_is_thrown_away() {
        let a = Fetched::apt("https://r.example:8443/my_repo/", "stable/x");
        assert!(a.is_ours("r.example:8443_my%5frepo_dists_stable_x_InRelease"));
        assert!(!a.is_ours("r.example:8443_my%5frepo_dists_stable_InRelease"));
        assert!(!a.is_ours("deb.debian.org_debian_dists_stable_InRelease"));
        let d = Fetched::Dnf("hazelminx-a".into());
        for f in [
            "hazelminx-a.solv",
            "hazelminx-a-filenames.solvx",
            "hazelminx-a-93ef0015ed0ae167",
        ] {
            assert!(d.is_ours(f), "{f}");
        }
        for f in [
            "hazelminx-a-b.solv",
            "hazelminx-a-b-93ef0015ed0ae167",
            "hazelminx-ab.solv",
            "fedora.solv",
        ] {
            assert!(!d.is_ours(f), "{f}");
        }
    }
}
