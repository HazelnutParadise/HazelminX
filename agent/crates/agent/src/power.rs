//! `host.power` (ticket 025.2): hands a restart or a power-off to the
//! privileged executor with the grant Core issued for that mode. The agent
//! decides nothing here: the mode is checked by the executor's own types and
//! the grant is bound to it.
//!
//! The executor answers as soon as systemd accepted the request. The agent
//! usually stops with the host before that answer reaches Core; Core reads
//! the outcome from the boot time the host reports afterwards.

use hazelminx_privileged::action::Action;
use hazelminx_privileged::client::{Client, ClientError};
use hazelminx_privileged::grant::Grant;
use hazelminx_protocol::{ExecutorGrant, Resource, StepFailure};
use serde_json::{Map, Value};

pub const NAME: &str = "host.power";
/// The one resource this action touches: the host itself.
pub const RESOURCE_KIND: &str = "host";
pub const RESOURCE_ID: &str = "self";

pub struct Params {
    pub grant: Grant,
    pub action: Action,
}

pub fn parse(p: &Map<String, Value>) -> Result<Params, String> {
    for k in p.keys() {
        if !matches!(k.as_str(), "grant" | "mode") {
            return Err(format!("unknown param {k:?}"));
        }
    }
    let grant: ExecutorGrant =
        serde_json::from_value(p.get("grant").cloned().ok_or("grant is missing")?)
            .map_err(|e| format!("grant: {e}"))?;
    let grant: Grant = serde_json::to_value(&grant)
        .and_then(serde_json::from_value)
        .map_err(|e| format!("grant: {e}"))?;
    let mode = p.get("mode").cloned().ok_or("mode is missing")?;
    let action: Action =
        serde_json::from_value(serde_json::json!({"kind": "host_power", "mode": mode}))
            .map_err(|_| "mode is reboot or poweroff".to_string())?;
    Ok(Params { grant, action })
}

pub fn validate(p: &Map<String, Value>) -> Result<(), String> {
    parse(p).map(|_| ())
}

pub fn touches(_: &Map<String, Value>) -> Vec<Resource> {
    vec![Resource {
        kind: RESOURCE_KIND.into(),
        id: RESOURCE_ID.into(),
    }]
}

pub async fn run(
    client: &Client,
    request_id: &str,
    job_id: &str,
    params: &Map<String, Value>,
    log: impl FnMut(Vec<String>),
) -> Result<Value, StepFailure> {
    let p = parse(params).map_err(|e| StepFailure {
        code: "INVALID_PARAMS".into(),
        summary: e,
        retryable: false,
    })?;
    let _ = log;
    client
        .execute_for_job(request_id, Some(job_id), &p.grant, &p.action, |_, _| {})
        .await
        .map_err(classify)
}

/// The executor took the request and closed the connection without an
/// answer. For this action that is what a host going down looks like:
/// systemd stops the executor before it can reply. Core does not read it as a
/// failure; it waits for what the host reports next (decision 0042).
pub const EXECUTOR_WENT_AWAY: &str = "EXECUTOR_WENT_AWAY";

fn classify(e: ClientError) -> StepFailure {
    let (code, summary) = match e {
        // A definite no: nothing was asked of systemd.
        ClientError::Rejected(body) => {
            let code = serde_json::to_value(body.code)
                .ok()
                .and_then(|v| v.as_str().map(str::to_uppercase))
                .unwrap_or_else(|| "REFUSED".into());
            (format!("EXECUTOR_{code}"), body.message)
        }
        ClientError::Protocol(m) => (
            EXECUTOR_WENT_AWAY.to_string(),
            format!("the privileged executor closed the connection without an answer: {m}"),
        ),
        // Could not reach it at all: nothing was asked.
        ClientError::Io(e) => (
            "EXECUTOR_UNREACHABLE".to_string(),
            format!("the privileged executor could not be reached: {e}"),
        ),
    };
    StepFailure {
        code,
        summary,
        retryable: false,
    }
}

#[cfg(test)]
pub fn sample_params() -> Map<String, Value> {
    serde_json::json!({"grant": crate::compose::sample_params()["grant"].clone(), "mode": "reboot"})
        .as_object()
        .cloned()
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use hazelminx_privileged::action::PowerMode;
    use serde_json::json;

    fn with(mode: Value) -> Map<String, Value> {
        let mut p = sample_params();
        p.insert("mode".into(), mode);
        p
    }

    #[test]
    fn the_two_modes_become_the_executor_action_and_nothing_else_does() {
        for (mode, want) in [
            ("reboot", PowerMode::Reboot),
            ("poweroff", PowerMode::Poweroff),
        ] {
            let p = parse(&with(json!(mode))).unwrap();
            assert_eq!(p.action, Action::HostPower { mode: want });
        }
        for bad in [
            json!("halt"),
            json!("kexec"),
            json!("reboot --force"),
            json!("Reboot"),
            json!(""),
            json!(["reboot"]),
            json!({"mode": "reboot"}),
            json!(null),
        ] {
            assert!(validate(&with(bad.clone())).is_err(), "{bad}");
        }
    }

    #[test]
    fn unknown_or_missing_params_are_refused() {
        let mut extra = sample_params();
        extra.insert("force".into(), json!(true));
        assert!(validate(&extra).is_err());
        let mut no_grant = sample_params();
        no_grant.remove("grant");
        assert!(validate(&no_grant).is_err());
        let mut no_mode = sample_params();
        no_mode.remove("mode");
        assert!(validate(&no_mode).is_err());
        let mut bad_grant = sample_params();
        bad_grant.insert("grant".into(), json!({"id": "x"}));
        assert!(validate(&bad_grant).is_err());
    }

    #[test]
    fn only_a_connection_closed_without_an_answer_reads_as_the_host_going_down() {
        use hazelminx_privileged::protocol::{ErrorBody, ErrorCode};
        let gone = classify(ClientError::Protocol(
            "connection closed before a terminal frame".into(),
        ));
        assert_eq!(gone.code, EXECUTOR_WENT_AWAY);
        assert!(!gone.retryable);
        let unreachable = classify(ClientError::Io(std::io::Error::from(
            std::io::ErrorKind::NotFound,
        )));
        assert_eq!(unreachable.code, "EXECUTOR_UNREACHABLE");
        let refused = classify(ClientError::Rejected(ErrorBody {
            code: ErrorCode::PermissionDenied,
            message: "grant does not include permission host.power".into(),
        }));
        assert_ne!(refused.code, EXECUTOR_WENT_AWAY);
        assert!(refused.code.starts_with("EXECUTOR_"));
        assert!(refused.summary.contains("host.power"));
    }

    #[test]
    fn it_touches_the_host_whatever_the_params_say() {
        let want = vec![Resource {
            kind: "host".into(),
            id: "self".into(),
        }];
        assert_eq!(touches(&sample_params()), want);
        assert_eq!(touches(&Map::new()), want);
    }
}
