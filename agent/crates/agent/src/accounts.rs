//! The host's accounts (ticket 023.3): relays the privileged executor's
//! readings (`accounts_request`) and the `host.account` step, which makes one
//! change to one account. The agent decides nothing: the executor checks the
//! account and the grant is bound to the whole change. A step can hold a new
//! password, so its parameters are never logged.

use crate::units::{ask, execute, grant_of};
use hazelminx_privileged::action::Action;
use hazelminx_privileged::client::Client;
use hazelminx_privileged::grant::Grant;
use hazelminx_protocol::accounts::{AccountReport, AccountUse};
use hazelminx_protocol::{
    ExecutorGrant, Message, Resource, StepFailure, storage_usage_unavailable_code as code,
};
use serde_json::{Map, Value, json};

pub const NAME: &str = "host.account";
pub const RESOURCE_KIND: &str = "account";

/// The answer to one `accounts_request`: every account, or what still uses
/// the one called `name`.
pub async fn answer(
    client: &Client,
    request_id: String,
    grant: ExecutorGrant,
    name: Option<String>,
) -> Message {
    let read = match name {
        None => ask::<AccountReport>(client, &request_id, grant, json!({"kind": "account_list"}))
            .await
            .and_then(|report| fit_list(request_id.clone(), report)),
        Some(n) => {
            let action = json!({"kind": "account_inspect", "name": n});
            ask::<AccountUse>(client, &request_id, grant, action)
                .await
                .and_then(|used| fit_use(request_id.clone(), used))
        }
    };
    read.unwrap_or_else(|(code, message)| Message::AccountsUnavailable {
        request_id,
        code: code.to_string(),
        message,
    })
}

fn fits(m: &Message) -> bool {
    hazelminx_protocol::encode(m).len() <= crate::storage::INVENTORY_BYTES
}

type Unread = (&'static str, String);

/// A list is never cut: whoever reads it decides from it who can still log in.
fn fit_list(request_id: String, report: AccountReport) -> Result<Message, Unread> {
    let n = report.accounts.len();
    let msg = Message::AccountsReport {
        request_id,
        report: Box::new(report),
    };
    if fits(&msg) {
        return Ok(msg);
    }
    Err((
        code::MEASURE_FAILED,
        format!("this host has {n} accounts, more than one message holds"),
    ))
}

/// Cuts the processes until it fits, and counts what was cut.
fn fit_use(request_id: String, mut used: AccountUse) -> Result<Message, Unread> {
    loop {
        let len = used.processes.len();
        let msg = Message::AccountUseReport {
            request_id: request_id.clone(),
            report: Box::new(used),
        };
        if fits(&msg) {
            return Ok(msg);
        }
        if len == 0 {
            return Err((
                code::MEASURE_FAILED,
                "what uses this account is more than one message holds".into(),
            ));
        }
        let Message::AccountUseReport { report: r, .. } = msg else {
            unreachable!()
        };
        used = *r;
        let keep = len - (len / 10).max(1);
        used.processes.truncate(keep);
        used.skipped_processes += (len - keep) as u64;
    }
}

fn parse(p: &Map<String, Value>) -> Result<(Grant, Action), String> {
    if let Some(k) = p
        .keys()
        .find(|k| !matches!(k.as_str(), "grant" | "name" | "uid" | "act"))
    {
        return Err(format!("unknown param {k:?}"));
    }
    // `uid` must be there, `null` for a new account: a missing one must not
    // read as "whoever has the name now".
    let get = |k: &str| p.get(k).cloned().ok_or(format!("{k} is missing"));
    let grant = grant_of(get("grant")?)?;
    let action = json!({"kind": "account_apply", "name": get("name")?, "uid": get("uid")?, "act": get("act")?});
    let action = serde_json::from_value(action).map_err(|e| e.to_string())?;
    Ok((grant, action))
}

pub fn validate(p: &Map<String, Value>) -> Result<(), String> {
    parse(p).map(|_| ())
}

pub fn touches(p: &Map<String, Value>) -> Vec<Resource> {
    vec![Resource {
        kind: RESOURCE_KIND.into(),
        id: p
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .into(),
    }]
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
        "ACCOUNT_CHANGE_FAILED",
    )
    .await
}

#[cfg(test)]
pub fn sample_params() -> Map<String, Value> {
    json!({"grant": crate::compose::sample_params()["grant"].clone(),
        "name": "ann", "uid": 1000, "act": {"verb": "disable"}})
    .as_object()
    .cloned()
    .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use hazelminx_protocol::accounts::*;
    use hazelminx_protocol::processes::{Process, ProcessRef};
    use time::OffsetDateTime;

    #[test]
    fn a_step_names_one_account_and_one_change() {
        let ok = sample_params();
        assert_eq!(validate(&ok), Ok(()));
        assert_eq!(touches(&ok)[0].id, "ann");
        for (key, bad) in [
            ("act", json!({"verb": "rename"})),
            ("act", json!({"verb": "disable", "force": true})),
            ("act", json!({"verb": "password", "password": "a\nroot:x"})),
            ("name", json!("-rf")),
            ("name", json!("a:b")),
            ("uid", json!(-1)),
            ("argv", json!("x")),
        ] {
            let mut p = ok.clone();
            p.insert(key.into(), bad.clone());
            assert!(validate(&p).is_err(), "{key}: {bad}");
        }
        for key in ["grant", "name", "uid", "act"] {
            let mut p = ok.clone();
            p.remove(key);
            assert!(validate(&p).is_err(), "without {key}");
        }
    }

    #[test]
    fn a_refused_password_is_not_repeated() {
        let mut p = sample_params();
        for bad in [json!("hunter2\nroot:hunter2"), json!(["hunter2"])] {
            p.insert("act".into(), json!({"verb": "password", "password": bad}));
            let e = validate(&p).unwrap_err();
            assert!(!e.contains("hunter2"), "{e}");
        }
    }

    fn account() -> Account {
        Account {
            name: "a".repeat(32),
            uid: 1000,
            gid: 1000,
            full_name: String::new(),
            groups: vec!["a".repeat(32)],
            home: "/home/a".into(),
            shell: "/bin/bash".into(),
            login_shell: true,
            password: PasswordState::Set,
            expired: false,
            ssh_keys: None,
            sudo: None,
            reaches_root: false,
            last_login: None,
            protection: None,
        }
    }

    #[test]
    fn a_long_list_is_refused_and_long_use_is_cut_and_counted() {
        let now = OffsetDateTime::UNIX_EPOCH;
        let report = |n| AccountReport {
            collected_at: now,
            accounts: vec![account(); n],
            groups: vec![],
            shells: vec![],
            sudo_unavailable: None,
            last_login_unavailable: None,
        };
        assert!(fit_list("r".into(), report(200)).is_ok());
        let e = fit_list("r".into(), report(5000)).unwrap_err();
        assert!(e.1.contains("5000 accounts"), "{e:?}");

        let process = Process {
            process: ProcessRef {
                pid: 1,
                start_ticks: 1,
                boot_id: "b".into(),
            },
            parent_pid: 1,
            name: "x".repeat(200),
            uid: None,
            user: None,
            started_at: None,
            cpu_percent: None,
            memory_bytes: 0,
            state: "S".into(),
            nice: 0,
            threads: 1,
            unit: None,
            container_id: None,
            protection: None,
        };
        let used = AccountUse {
            collected_at: now,
            account: account(),
            processes: vec![process; 1000],
            skipped_processes: 5,
            services: vec![],
            schedules: vec![],
            files: vec![],
            files_complete: true,
            shares_home_with: vec![],
            others_reach_root: true,
        };
        let msg = fit_use("r".into(), used).unwrap();
        assert!(fits(&msg));
        let Message::AccountUseReport { report, .. } = msg else {
            panic!()
        };
        assert_eq!(
            report.processes.len() as u64 + report.skipped_processes,
            1005
        );
        assert!(report.skipped_processes > 5);
    }
}
