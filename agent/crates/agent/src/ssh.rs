//! SSH on the host (ticket 026.2): relays the privileged executor's reading
//! (`ssh_request`) and the `host.ssh-key` step, which changes one public key
//! of one account. The agent decides nothing: the executor checks the file and
//! the grant is bound to the whole change.

use crate::units::{ask, execute, grant_of};
use hazelminx_privileged::action::Action;
use hazelminx_privileged::client::Client;
use hazelminx_privileged::grant::Grant;
use hazelminx_protocol::ssh::SshReport;
use hazelminx_protocol::{
    ExecutorGrant, Message, Resource, StepFailure, storage_usage_unavailable_code as code,
};
use serde_json::{Map, Value, json};

pub const NAME: &str = "host.ssh-key";

/// The answer to one `ssh_request`.
pub async fn answer(
    client: &Client,
    request_id: String,
    grant: ExecutorGrant,
    name: Option<String>,
) -> Message {
    let mut action = json!({"kind": "ssh_read"});
    if let Some(n) = name {
        action["name"] = n.into();
    }
    ask::<SshReport>(client, &request_id, grant, action)
        .await
        .and_then(|report| fit(request_id.clone(), report))
        .unwrap_or_else(|(code, message)| Message::SshUnavailable {
            request_id,
            code: code.to_string(),
            message,
        })
}

/// A list is never cut: a key that is left out would look revoked.
fn fit(request_id: String, report: SshReport) -> Result<Message, (&'static str, String)> {
    let files = report.accounts.iter().flat_map(|a| &a.files);
    let n: usize = files.map(|f| f.keys.len()).sum();
    let msg = Message::SshReport {
        request_id,
        report: Box::new(report),
    };
    if hazelminx_protocol::encode(&msg).len() <= crate::storage::INVENTORY_BYTES {
        return Ok(msg);
    }
    Err((
        code::MEASURE_FAILED,
        format!("this host has {n} public keys, more than one message holds"),
    ))
}

fn parse(p: &Map<String, Value>) -> Result<(Grant, Action), String> {
    const KEYS: [&str; 6] = ["grant", "name", "uid", "file", "expected", "act"];
    if let Some(k) = p.keys().find(|k| !KEYS.contains(&k.as_str())) {
        return Err(format!("unknown param {k:?}"));
    }
    // `expected` must be there, `null` for a file that is not: a missing one
    // must not read as "there is none".
    let get = |k: &str| p.get(k).cloned().ok_or(format!("{k} is missing"));
    let grant = grant_of(get("grant")?)?;
    let action = json!({"kind": "ssh_key_apply", "name": get("name")?, "uid": get("uid")?,
        "file": get("file")?, "expected": get("expected")?, "act": get("act")?});
    let action = serde_json::from_value(action).map_err(|e| e.to_string())?;
    Ok((grant, action))
}

pub fn validate(p: &Map<String, Value>) -> Result<(), String> {
    parse(p).map(|_| ())
}

/// The account: taking a key away and disabling the account it opens both
/// decide who can still log in.
pub fn touches(p: &Map<String, Value>) -> Vec<Resource> {
    crate::accounts::touches(p)
}

pub async fn run(
    client: &Client,
    request_id: &str,
    job_id: &str,
    params: &Map<String, Value>,
) -> Result<Value, StepFailure> {
    let (grant, action) = parse(params).map_err(|e| StepFailure {
        code: "INVALID_PARAMS".into(),
        summary: e,
        retryable: false,
    })?;
    execute(
        client,
        request_id,
        job_id,
        &grant,
        &action,
        "SSH_KEY_CHANGE_FAILED",
    )
    .await
}

#[cfg(test)]
pub fn sample_params() -> Map<String, Value> {
    json!({"grant": crate::compose::sample_params()["grant"].clone(),
        "name": "ann", "uid": 1000, "file": "/home/ann/.ssh/authorized_keys", "expected": null,
        "act": {"verb": "remove", "fingerprint": "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU"}})
    .as_object()
    .cloned()
    .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use hazelminx_protocol::ssh::{AccountKeys, AuthorizedKey, KeyFile};
    use time::OffsetDateTime;

    #[test]
    fn a_step_names_one_file_of_one_account_and_one_change() {
        let ok = sample_params();
        assert_eq!(validate(&ok), Ok(()));
        assert_eq!(touches(&ok), crate::accounts::touches(&ok));
        for (key, bad) in [
            ("act", json!({"verb": "rename"})),
            ("act", json!({"verb": "remove"})),
            ("act", json!({"verb": "remove", "fingerprint": "MD5:aa"})),
            (
                "act",
                json!({"verb": "add", "key": "command=\"x\" ssh-ed25519 AAAA"}),
            ),
            ("name", json!("a:b")),
            ("uid", json!(null)),
            ("file", json!("../authorized_keys")),
            ("expected", json!("abc")),
            ("argv", json!("x")),
        ] {
            let mut p = ok.clone();
            p.insert(key.into(), bad.clone());
            assert!(validate(&p).is_err(), "{key}: {bad}");
        }
        for key in ["grant", "name", "uid", "file", "expected", "act"] {
            let mut p = ok.clone();
            p.remove(key);
            assert!(validate(&p).is_err(), "without {key}");
        }
    }

    #[test]
    fn a_list_that_is_too_long_is_refused_whole() {
        let key = AuthorizedKey {
            kind: "ssh-ed25519".into(),
            fingerprint: "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU".into(),
            label: None,
            comment: "ann@laptop".into(),
            options: vec![],
            disabled: false,
        };
        let report = |n| SshReport {
            collected_at: OffsetDateTime::UNIX_EPOCH,
            installed: true,
            settings: None,
            problem: None,
            accounts: vec![AccountKeys {
                name: "ann".into(),
                uid: 1000,
                protection: None,
                key_login: None,
                password_login: None,
                files: vec![KeyFile {
                    path: "/home/ann/.ssh/authorized_keys".into(),
                    sha256: None,
                    keys: vec![key.clone(); n],
                    unknown_lines: 0,
                    problem: None,
                }],
            }],
        };
        assert!(fit("r".into(), report(200)).is_ok());
        let e = fit("r".into(), report(9000)).unwrap_err();
        assert!(e.1.contains("9000 public keys"), "{e:?}");
    }
}
