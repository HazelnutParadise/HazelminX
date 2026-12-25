//! systemd units (ticket 022.2): relays the privileged executor's readings
//! (`units_request`) and the `host.unit` step, which does one verb to one
//! unit. The agent decides nothing: the executor checks the unit and the
//! grant is bound to the unit and the verb.

use hazelminx_privileged::action::Action;
use hazelminx_privileged::client::{Client, ClientError};
use hazelminx_privileged::grant::Grant;
use hazelminx_privileged::protocol::ErrorCode;
use hazelminx_protocol::units::UnitReport;
use hazelminx_protocol::{
    ExecutorGrant, Message, Resource, StepFailure, storage_usage_unavailable_code as code,
};
use serde_json::{Map, Value, json};

pub const NAME: &str = "host.unit";
pub const RESOURCE_KIND: &str = "systemd-unit";

fn grant_of(g: Value) -> Result<Grant, String> {
    let g: ExecutorGrant = serde_json::from_value(g).map_err(|e| format!("grant: {e}"))?;
    serde_json::to_value(&g)
        .and_then(serde_json::from_value)
        .map_err(|e| format!("grant: {e}"))
}

/// The answer to one `units_request`: the executor's report, or
/// `units_unavailable` saying why there is none.
pub async fn answer(
    client: &Client,
    request_id: String,
    grant: ExecutorGrant,
    unit: Option<String>,
) -> Message {
    match read(client, &request_id, grant, unit).await {
        Ok(report) => fit(request_id, report),
        Err((code, message)) => Message::UnitsUnavailable {
            request_id,
            code: code.to_string(),
            message,
        },
    }
}

async fn read(
    client: &Client,
    request_id: &str,
    grant: ExecutorGrant,
    unit: Option<String>,
) -> Result<UnitReport, (&'static str, String)> {
    let grant = serde_json::to_value(&grant)
        .map_err(|e| e.to_string())
        .and_then(grant_of)
        .map_err(|e| (code::EXECUTOR_REFUSED, e))?;
    let action = match unit {
        None => json!({"kind": "unit_list"}),
        Some(u) => json!({"kind": "unit_inspect", "unit": u}),
    };
    let action: Action =
        serde_json::from_value(action).map_err(|e| (code::EXECUTOR_REFUSED, e.to_string()))?;
    let value = client
        .execute(request_id, &grant, &action, |_, _| {})
        .await
        .map_err(|e| match e {
            ClientError::Io(e) => (
                code::EXECUTOR_UNREACHABLE,
                format!("cannot reach the privileged executor: {e}"),
            ),
            ClientError::Rejected(b) if b.code == ErrorCode::ActionFailed => {
                (code::MEASURE_FAILED, b.message)
            }
            ClientError::Rejected(b) => (
                code::EXECUTOR_REFUSED,
                format!("{:?}: {}", b.code, b.message),
            ),
            ClientError::Protocol(m) => (
                code::MEASURE_FAILED,
                format!("executor answered unexpectedly: {m}"),
            ),
        })?;
    serde_json::from_value(value).map_err(|e| {
        (
            code::MEASURE_FAILED,
            format!("executor returned an unreadable report: {e}"),
        )
    })
}

/// Cuts a list that does not fit one message, and counts what was cut.
fn fit(request_id: String, mut report: UnitReport) -> Message {
    loop {
        let len = report.units.len();
        let msg = Message::UnitsReport {
            request_id: request_id.clone(),
            report: Box::new(report),
        };
        if len <= 1 || hazelminx_protocol::encode(&msg).len() <= crate::storage::INVENTORY_BYTES {
            return msg;
        }
        let Message::UnitsReport { report: r, .. } = msg else {
            unreachable!()
        };
        report = *r;
        let keep = len - (len / 10).max(1);
        report.units.truncate(keep);
        report.skipped += (len - keep) as u64;
    }
}

struct Params {
    grant: Grant,
    action: Action,
}

fn parse(p: &Map<String, Value>) -> Result<Params, String> {
    if let Some(k) = p
        .keys()
        .find(|k| !matches!(k.as_str(), "grant" | "unit" | "verb"))
    {
        return Err(format!("unknown param {k:?}"));
    }
    let get = |k: &str| p.get(k).cloned().ok_or(format!("{k} is missing"));
    let grant = grant_of(get("grant")?)?;
    let action = json!({"kind": "unit_control", "unit": get("unit")?, "verb": get("verb")?});
    let action = serde_json::from_value(action).map_err(|e| e.to_string())?;
    Ok(Params { grant, action })
}

pub fn validate(p: &Map<String, Value>) -> Result<(), String> {
    parse(p).map(|_| ())
}

pub fn touches(p: &Map<String, Value>) -> Vec<Resource> {
    vec![Resource {
        kind: RESOURCE_KIND.into(),
        id: p
            .get("unit")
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
    let fail = |code: String, summary: String| StepFailure {
        code,
        summary,
        retryable: false,
    };
    let p = parse(params).map_err(|e| fail("INVALID_PARAMS".into(), e))?;
    client
        .execute_for_job(request_id, Some(job_id), &p.grant, &p.action, |_, _| {})
        .await
        .map_err(|e| match e {
            // systemd or the executor's own check said no; the message says
            // which and what state the unit is in.
            ClientError::Rejected(b) if b.code == ErrorCode::ActionFailed => {
                fail("UNIT_ACTION_FAILED".into(), b.message)
            }
            ClientError::Rejected(b) => fail(
                "EXECUTOR_REFUSED".into(),
                format!("{:?}: {}", b.code, b.message),
            ),
            ClientError::Io(e) => fail(
                "EXECUTOR_UNREACHABLE".into(),
                format!("the privileged executor could not be reached: {e}"),
            ),
            ClientError::Protocol(m) => fail(
                "EXECUTOR_WENT_AWAY".into(),
                format!("the privileged executor closed the connection without an answer: {m}"),
            ),
        })
}

#[cfg(test)]
pub fn sample_params() -> Map<String, Value> {
    json!({"grant": crate::compose::sample_params()["grant"].clone(), "unit": "nginx.service", "verb": "reload"})
        .as_object()
        .cloned()
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use hazelminx_protocol::units::Unit;
    use time::OffsetDateTime;

    #[test]
    fn one_verb_on_one_unit_and_nothing_else() {
        assert!(validate(&sample_params()).is_ok());
        assert_eq!(touches(&sample_params())[0].id, "nginx.service");
        for (k, v) in [
            ("verb", json!("mask")),
            ("verb", json!("stop; reboot")),
            ("unit", json!("reboot.target")),
            ("unit", json!("--now")),
            ("unit", json!(["a.service", "b.service"])),
            ("unit", json!(null)),
            ("force", json!(true)),
            ("grant", json!({"id": "x"})),
        ] {
            let mut p = sample_params();
            p.insert(k.into(), v.clone());
            assert!(validate(&p).is_err(), "{k} {v}");
        }
        for k in ["grant", "unit", "verb"] {
            let mut p = sample_params();
            p.remove(k);
            assert!(validate(&p).is_err(), "without {k}");
        }
    }

    #[test]
    fn a_list_too_long_for_one_message_is_cut_and_says_so() {
        let unit = |i: usize| Unit {
            name: format!("u{i}.service"),
            description: "\u{202e}".repeat(200),
            load_state: "loaded".into(),
            active_state: "active".into(),
            sub_state: "running".into(),
            unit_file_state: "enabled".into(),
            can_start: true,
            can_stop: true,
            can_reload: false,
            next_run: None,
            last_run: None,
            triggers: vec![],
            triggered_by: vec![],
        };
        let msg = fit(
            "r1".into(),
            UnitReport {
                collected_at: OffsetDateTime::now_utc(),
                units: (0..2000).map(unit).collect(),
                skipped: 3,
                dependencies: None,
            },
        );
        assert!(hazelminx_protocol::encode(&msg).len() <= crate::storage::INVENTORY_BYTES);
        let Message::UnitsReport { report, .. } = msg else {
            panic!()
        };
        assert!(!report.units.is_empty());
        assert_eq!(report.units.len() as u64 + report.skipped, 2003);
    }

    #[tokio::test]
    async fn without_the_executor_the_answer_says_so() {
        let d = tempfile::tempdir().unwrap();
        let client = Client::new(d.path().join("absent.sock"));
        let grant: ExecutorGrant =
            serde_json::from_value(sample_params()["grant"].clone()).unwrap();
        for (unit, want) in [
            (None, "EXECUTOR_UNREACHABLE"),
            (Some("nginx.service".to_string()), "EXECUTOR_UNREACHABLE"),
            (Some("a b; reboot".to_string()), "EXECUTOR_REFUSED"),
        ] {
            match answer(&client, "r1".into(), grant.clone(), unit).await {
                Message::UnitsUnavailable { code, .. } => assert_eq!(code, want),
                other => panic!("{other:?}"),
            }
        }
        let e = run(&client, "r", "j", &sample_params()).await.unwrap_err();
        assert_eq!(e.code, "EXECUTOR_UNREACHABLE");
    }
}
