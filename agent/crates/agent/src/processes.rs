//! The host's processes (ticket 023.1): relays the privileged executor's
//! reading (`processes_request`) and the `host.process` step, which ends one
//! process or changes its priority. The agent decides nothing: the executor
//! compares the process and the grant is bound to it and to the act.

use crate::units::{ask, execute, grant_of};
use hazelminx_privileged::action::Action;
use hazelminx_privileged::client::Client;
use hazelminx_privileged::grant::Grant;
use hazelminx_protocol::processes::ProcessReport;
use hazelminx_protocol::{ExecutorGrant, Message, Resource, StepFailure};
use serde_json::{Map, Value, json};

pub const NAME: &str = "host.process";
pub const RESOURCE_KIND: &str = "process";

/// The answer to one `processes_request`.
pub async fn answer(
    client: &Client,
    request_id: String,
    grant: ExecutorGrant,
    pid: Option<u32>,
) -> Message {
    let action = json!({"kind": "process_list", "pid": pid});
    match ask::<ProcessReport>(client, &request_id, grant, action).await {
        Ok(report) => fit(request_id, report),
        Err((code, message)) => Message::ProcessesUnavailable {
            request_id,
            code: code.to_string(),
            message,
        },
    }
}

/// Cuts a list that does not fit one message, the quietest first, and counts
/// what was cut.
fn fit(request_id: String, mut report: ProcessReport) -> Message {
    loop {
        let len = report.processes.len();
        let msg = Message::ProcessesReport {
            request_id: request_id.clone(),
            report: Box::new(report),
        };
        if len <= 1 || hazelminx_protocol::encode(&msg).len() <= crate::storage::INVENTORY_BYTES {
            return msg;
        }
        let Message::ProcessesReport { report: r, .. } = msg else {
            unreachable!()
        };
        report = *r;
        let keep = len - (len / 10).max(1);
        report.processes.truncate(keep);
        report.skipped += (len - keep) as u64;
    }
}

fn parse(p: &Map<String, Value>) -> Result<(Grant, Action), String> {
    if let Some(k) = p
        .keys()
        .find(|k| !matches!(k.as_str(), "grant" | "process" | "act"))
    {
        return Err(format!("unknown param {k:?}"));
    }
    let get = |k: &str| p.get(k).cloned().ok_or(format!("{k} is missing"));
    let grant = grant_of(get("grant")?)?;
    let action = json!({"kind": "process_control", "process": get("process")?, "act": get("act")?});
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
            .get("process")
            .and_then(|p| p.get("pid"))
            .and_then(Value::as_u64)
            .map(|n| n.to_string())
            .unwrap_or_default(),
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
        "PROCESS_ACTION_FAILED",
    )
    .await
}

#[cfg(test)]
pub fn sample_params() -> Map<String, Value> {
    json!({"grant": crate::compose::sample_params()["grant"].clone(),
        "process": {"pid": 42, "startTicks": 7, "bootId": "b1"}, "act": {"verb": "terminate"}})
    .as_object()
    .cloned()
    .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use hazelminx_protocol::processes::{Process, ProcessRef};

    #[test]
    fn a_step_names_one_process_and_one_act() {
        let ok = sample_params();
        assert_eq!(validate(&ok), Ok(()));
        assert_eq!(touches(&ok)[0].id, "42");
        for (key, bad) in [
            ("act", json!({"verb": "hangup"})),
            ("act", json!({"verb": "priority", "nice": -21})),
            ("act", json!({"verb": "kill", "nice": 1})),
            ("process", json!({"pid": 42})),
            (
                "process",
                json!({"pid": -1, "startTicks": 7, "bootId": "b1"}),
            ),
            ("argv", json!("x")),
        ] {
            let mut p = ok.clone();
            p.insert(key.into(), bad.clone());
            assert!(validate(&p).is_err(), "{key}: {bad}");
        }
        for key in ["grant", "process", "act"] {
            let mut p = ok.clone();
            p.remove(key);
            assert!(validate(&p).is_err(), "without {key}");
        }
    }

    #[test]
    fn a_list_too_long_for_one_message_is_cut_from_the_end_and_counted() {
        let one = |pid| Process {
            process: ProcessRef {
                pid,
                start_ticks: 7,
                boot_id: "b".repeat(36),
            },
            parent_pid: 1,
            name: "n".repeat(100),
            uid: Some(0),
            user: Some("u".repeat(2000)),
            started_at: None,
            cpu_percent: None,
            memory_bytes: 1,
            state: "S".into(),
            nice: 0,
            threads: 1,
            unit: None,
            container_id: None,
            protection: None,
        };
        let report = ProcessReport {
            collected_at: time::OffsetDateTime::UNIX_EPOCH,
            processes: (1..=1000).map(one).collect(),
            skipped: 5,
            kernel_threads: 0,
        };
        let msg = fit("r".into(), report);
        assert!(hazelminx_protocol::encode(&msg).len() <= crate::storage::INVENTORY_BYTES);
        let Message::ProcessesReport { report, .. } = msg else {
            panic!("not a report")
        };
        assert_eq!(report.processes[0].process.pid, 1);
        assert!(report.processes.len() < 1000);
        assert_eq!(report.processes.len() as u64 + report.skipped, 1005);
    }
}
