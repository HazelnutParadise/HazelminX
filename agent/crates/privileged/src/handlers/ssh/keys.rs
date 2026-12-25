//! The text of an `authorized_keys` file. Everything works on bytes, line by
//! line: what a change is not about stays exactly as it was.
//!
//! HazelminX keeps two kinds of comment lines in it. One names a key, the
//! other holds a key that is turned off, with its line unchanged behind the
//! mark.

use base64::Engine;
use base64::alphabet::STANDARD;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use hazelminx_protocol::ssh::AuthorizedKey;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const LABEL: &[u8] = b"# hazelminx-label ";
const DISABLED: &[u8] = b"# hazelminx-disabled ";
const B64: GeneralPurpose = GeneralPurpose::new(
    &STANDARD,
    GeneralPurposeConfig::new()
        .with_encode_padding(false)
        .with_decode_padding_mode(DecodePaddingMode::Indifferent),
);
const MIN_RSA_BITS: usize = 2048;
const MAX_TEXT: usize = 200;

/// `SHA256:…` of a key, as OpenSSH prints it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Fingerprint(String);

impl TryFrom<String> for Fingerprint {
    type Error = String;
    fn try_from(s: String) -> Result<Self, String> {
        let bytes = s.strip_prefix("SHA256:").and_then(|b| B64.decode(b).ok());
        match bytes {
            Some(b) if b.len() == 32 && s.len() == 50 => Ok(Fingerprint(s)),
            _ => Err("not a SHA256 fingerprint".into()),
        }
    }
}

impl From<Fingerprint> for String {
    fn from(v: Fingerprint) -> String {
        v.0
    }
}

impl Fingerprint {
    fn of(blob: &[u8]) -> Self {
        Fingerprint(format!("SHA256:{}", B64.encode(Sha256::digest(blob))))
    }
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// What a person calls a key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct KeyLabel(String);

impl TryFrom<String> for KeyLabel {
    type Error = String;
    fn try_from(s: String) -> Result<Self, String> {
        let s = s.trim().to_string();
        if s.is_empty() || s.chars().count() > 100 || s.chars().any(char::is_control) {
            return Err("a label has 1 to 100 characters and no line breaks".into());
        }
        Ok(KeyLabel(s))
    }
}

impl From<KeyLabel> for String {
    fn from(v: KeyLabel) -> String {
        v.0
    }
}

/// A public key to add: type, key and comment, and no options.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct PublicKey {
    line: String,
    fingerprint: Fingerprint,
}

impl TryFrom<String> for PublicKey {
    type Error = String;
    fn try_from(s: String) -> Result<Self, String> {
        let s = s.trim();
        if s.contains("PRIVATE KEY") {
            return Err("this is a private key; only the public one belongs here".into());
        }
        if s.len() > 16 * 1024 || s.chars().any(|c| c.is_control() && c != '\t') {
            return Err("a public key is one line".into());
        }
        let key = parse(s.as_bytes()).ok_or("not a public key in OpenSSH's format")?;
        if !key.options.is_empty() {
            return Err("a key is added without options".into());
        }
        usable(&key.kind, &key.blob)?;
        let words: Vec<&str> = s.split_whitespace().collect();
        Ok(PublicKey {
            line: words.join(" "),
            fingerprint: Fingerprint::of(&key.blob),
        })
    }
}

impl From<PublicKey> for String {
    fn from(v: PublicKey) -> String {
        v.line
    }
}

impl PublicKey {
    pub fn as_str(&self) -> &str {
        &self.line
    }
}

/// Takes one length-prefixed part off a key.
fn part<'a>(b: &mut &'a [u8]) -> Option<&'a [u8]> {
    let (len, rest) = b.split_first_chunk::<4>()?;
    let (part, rest) = rest.split_at_checked(u32::from_be_bytes(*len) as usize)?;
    *b = rest;
    Some(part)
}

/// Whether sshd can use a key of this type and it is worth using.
fn usable(kind: &str, blob: &[u8]) -> Result<(), String> {
    let mut b = blob;
    let mut parts = Vec::new();
    while !b.is_empty() {
        parts.push(part(&mut b).ok_or("the key is not complete")?);
    }
    let point = |curve: &str, len: usize| {
        parts.get(1) == Some(&curve.as_bytes())
            && parts.get(2).is_some_and(|p| p.len() == len && p[0] == 4)
    };
    let ok = match kind {
        "ssh-ed25519" => parts.len() == 2 && parts[1].len() == 32,
        "sk-ssh-ed25519@openssh.com" => parts.len() == 3 && parts[1].len() == 32,
        "ecdsa-sha2-nistp256" => parts.len() == 3 && point("nistp256", 65),
        "ecdsa-sha2-nistp384" => parts.len() == 3 && point("nistp384", 97),
        "ecdsa-sha2-nistp521" => parts.len() == 3 && point("nistp521", 133),
        "sk-ecdsa-sha2-nistp256@openssh.com" => parts.len() == 4 && point("nistp256", 65),
        "ssh-rsa" => {
            let n = parts.get(2).copied().unwrap_or_default();
            let zeros = n.iter().take_while(|b| **b == 0).count();
            let bits = n
                .get(zeros)
                .map_or(0, |f| (n.len() - zeros) * 8 - f.leading_zeros() as usize);
            if parts.len() == 3 && bits < MIN_RSA_BITS {
                return Err(format!(
                    "an RSA key of {bits} bits is too weak; {MIN_RSA_BITS} is the least"
                ));
            }
            parts.len() == 3
        }
        _ => return Err(format!("keys of the type {kind} are not accepted")),
    };
    ok.then_some(())
        .ok_or_else(|| "the key is not complete".into())
}

struct Key {
    kind: String,
    blob: Vec<u8>,
    options: Vec<String>,
    comment: String,
}

fn blank(b: &u8) -> bool {
    matches!(b, b' ' | b'\t')
}

fn word(s: &[u8]) -> (&[u8], &[u8]) {
    let end = s.iter().position(blank).unwrap_or(s.len());
    let rest = &s[end..];
    let next = rest.iter().position(|b| !blank(b)).unwrap_or(rest.len());
    (&s[..end], &rest[next..])
}

fn shown(b: &[u8]) -> String {
    String::from_utf8_lossy(b).chars().take(MAX_TEXT).collect()
}

fn plain_key(s: &[u8]) -> Option<Key> {
    let (kind, rest) = word(s);
    let (blob, comment) = word(rest);
    let blob = B64.decode(blob).ok()?;
    let inner = part(&mut blob.as_slice())?;
    (!kind.is_empty() && inner == kind).then(|| Key {
        kind: shown(kind),
        options: Vec::new(),
        comment: shown(comment),
        blob,
    })
}

/// Reads one line the way sshd does: a key, or options and then a key.
fn parse(line: &[u8]) -> Option<Key> {
    let line = line.trim_ascii();
    if line.starts_with(b"#") {
        return None;
    }
    if let Some(k) = plain_key(line) {
        return Some(k);
    }
    let (mut quoted, mut names, mut start, mut i) = (false, Vec::new(), 0, 0);
    let mut name = |s: &[u8]| {
        let end = s.iter().position(|b| *b == b'=').unwrap_or(s.len());
        names.push(shown(&s[..end]).to_ascii_lowercase());
    };
    while i < line.len() && (quoted || !blank(&line[i])) {
        match line[i] {
            b'\\' if line.get(i + 1) == Some(&b'"') => i += 1,
            b'"' => quoted = !quoted,
            b',' if !quoted => {
                name(&line[start..i]);
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    let i = i.min(line.len());
    name(&line[start..i]);
    let mut k = plain_key(line[i..].trim_ascii_start())?;
    k.options = names;
    Some(k)
}

/// Type and fingerprint of a `.pub` file.
pub fn public_half(text: &[u8]) -> Option<(String, String)> {
    let k = text.split(|b| *b == b'\n').find_map(plain_key)?;
    Some((k.kind, Fingerprint::of(&k.blob).0))
}

enum Line {
    Key { key: Key, disabled: bool },
    Label { of: Vec<u8>, text: String },
    Nothing,
    Unknown,
}

fn read_line(line: &[u8]) -> Line {
    let line = line.trim_ascii();
    if let Some(key) = line.strip_prefix(DISABLED).and_then(parse) {
        return Line::Key {
            key,
            disabled: true,
        };
    }
    if let Some(rest) = line.strip_prefix(LABEL) {
        let (of, text) = word(rest);
        return Line::Label {
            of: of.to_vec(),
            text: shown(text),
        };
    }
    if line.is_empty() || line.starts_with(b"#") {
        return Line::Nothing;
    }
    match parse(line) {
        Some(key) => Line::Key {
            key,
            disabled: false,
        },
        None => Line::Unknown,
    }
}

/// The keys of a file, and how many lines sshd cannot use.
pub fn read(text: &[u8]) -> (Vec<AuthorizedKey>, u32) {
    let lines: Vec<Line> = text.split(|b| *b == b'\n').map(read_line).collect();
    let label = |f: &Fingerprint| {
        lines.iter().find_map(|l| match l {
            Line::Label { of, text } if of == f.0.as_bytes() => Some(text.clone()),
            _ => None,
        })
    };
    let keys = lines
        .iter()
        .filter_map(|l| match l {
            Line::Key { key, disabled } => {
                let f = Fingerprint::of(&key.blob);
                Some(AuthorizedKey {
                    kind: key.kind.clone(),
                    label: label(&f),
                    fingerprint: f.0,
                    comment: key.comment.clone(),
                    options: key.options.clone(),
                    disabled: *disabled,
                })
            }
            _ => None,
        })
        .collect();
    let unknown = lines.iter().filter(|l| matches!(l, Line::Unknown)).count();
    (keys, unknown as u32)
}

/// A key somebody can get a shell with, now and from somewhere.
pub fn opens_a_shell(k: &AuthorizedKey) -> bool {
    const LIMITS: &[&str] = &[
        "command",
        "cert-authority",
        "expiry-time",
        "restrict",
        "no-pty",
    ];
    !k.disabled && !k.options.iter().any(|o| LIMITS.contains(&o.as_str()))
}

/// What `ssh_key_apply` does to one key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "verb", rename_all = "snake_case", deny_unknown_fields)]
pub enum KeyAct {
    Add {
        key: PublicKey,
        #[serde(default)]
        label: Option<KeyLabel>,
    },
    /// Without a label its name is taken away.
    Label {
        fingerprint: Fingerprint,
        #[serde(default)]
        label: Option<KeyLabel>,
    },
    /// Keeps the line as a comment, so that it can be put back as it was.
    Disable {
        fingerprint: Fingerprint,
    },
    Enable {
        fingerprint: Fingerprint,
    },
    Remove {
        fingerprint: Fingerprint,
    },
}

impl KeyAct {
    pub fn fingerprint(&self) -> &Fingerprint {
        match self {
            KeyAct::Add { key, .. } => &key.fingerprint,
            KeyAct::Label { fingerprint, .. }
            | KeyAct::Disable { fingerprint }
            | KeyAct::Enable { fingerprint }
            | KeyAct::Remove { fingerprint } => fingerprint,
        }
    }

    pub fn binding(&self) -> String {
        let label = |l: &Option<KeyLabel>| l.as_ref().map_or(String::new(), |l| l.0.clone());
        let f = self.fingerprint().as_str();
        match self {
            KeyAct::Add { key, label: l } => format!("add:{}\n{}", key.line, label(l)),
            KeyAct::Label { label: l, .. } => format!("label:{f}\n{}", label(l)),
            KeyAct::Disable { .. } => format!("disable:{f}"),
            KeyAct::Enable { .. } => format!("enable:{f}"),
            KeyAct::Remove { .. } => format!("remove:{f}"),
        }
    }
}

fn label_line(f: &Fingerprint, l: &KeyLabel) -> Vec<u8> {
    [LABEL, f.0.as_bytes(), b" ", l.0.as_bytes(), b"\n"].concat()
}

/// The file after the change. A key that is there more than once is changed
/// everywhere, or it would still let somebody in.
pub fn edit(text: &[u8], act: &KeyAct) -> Result<Vec<u8>, String> {
    let f = act.fingerprint();
    let lines: Vec<&[u8]> = text.split_inclusive(|b| *b == b'\n').collect();
    // `Some(disabled)` for the lines that hold this key.
    let ours: Vec<Option<bool>> = lines
        .iter()
        .map(|l| match read_line(l) {
            Line::Key { key, disabled } if Fingerprint::of(&key.blob) == *f => Some(disabled),
            _ => None,
        })
        .collect();
    let is_label =
        |l: &[u8]| matches!(read_line(l), Line::Label { of, .. } if of == f.0.as_bytes());
    let (on, off) = (ours.contains(&Some(false)), ours.contains(&Some(true)));
    let missing = || Err(format!("the key {} is not in the file", f.as_str()));
    let mut out = Vec::with_capacity(text.len() + 256);
    match act {
        KeyAct::Add { key, label } => {
            if on || off {
                let how = if on { "" } else { ", turned off" };
                return Err(format!("the key {} is there already{how}", f.as_str()));
            }
            for l in lines.iter().filter(|l| !is_label(l)) {
                out.extend_from_slice(l);
            }
            if out.last().is_some_and(|b| *b != b'\n') {
                out.push(b'\n');
            }
            if let Some(l) = label {
                out.extend(label_line(f, l));
            }
            out.extend_from_slice(key.line.as_bytes());
            out.push(b'\n');
        }
        KeyAct::Label { label, .. } => {
            let Some(first) = ours.iter().position(Option::is_some) else {
                return missing();
            };
            for (i, l) in lines.iter().enumerate() {
                if i == first
                    && let Some(new) = label
                {
                    out.extend(label_line(f, new));
                }
                if !is_label(l) {
                    out.extend_from_slice(l);
                }
            }
        }
        KeyAct::Disable { .. } => {
            if !on {
                return if off {
                    Err(format!("the key {} is turned off already", f.as_str()))
                } else {
                    missing()
                };
            }
            for (l, o) in lines.iter().zip(&ours) {
                if *o == Some(false) {
                    out.extend_from_slice(DISABLED);
                }
                out.extend_from_slice(l);
            }
        }
        KeyAct::Enable { .. } => {
            if on || !off {
                return if on {
                    Err(format!("the key {} is turned on already", f.as_str()))
                } else {
                    missing()
                };
            }
            for (l, o) in lines.iter().zip(&ours) {
                let at = if *o == Some(true) {
                    // Somebody may have indented the comment since.
                    l.len() - l.trim_ascii_start().len() + DISABLED.len()
                } else {
                    0
                };
                out.extend_from_slice(&l[at..]);
            }
        }
        KeyAct::Remove { .. } => {
            if !on && !off {
                return missing();
            }
            for (l, o) in lines.iter().zip(&ours) {
                if o.is_none() && !is_label(l) {
                    out.extend_from_slice(l);
                }
            }
        }
    }
    Ok(out)
}
