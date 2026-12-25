//! Operating system packages (ticket 021.3): relays Core's questions
//! (`packages_request`) to the privileged executor, and the `host.packages`
//! step, which carries out one approved change. The agent decides nothing:
//! the grant is bound to every package and version of the change.

use crate::compose::Lines;
use hazelminx_privileged::action::Action;
use hazelminx_privileged::client::{Client, ClientError};
use hazelminx_privileged::command::StreamKind;
use hazelminx_privileged::grant::Grant;
use hazelminx_privileged::protocol::ErrorCode;
use hazelminx_protocol::packages::{
    PackageAnswer, PackageQuestion, PackageSourceChanged, PackagesApplied,
};
use hazelminx_protocol::{
    ExecutorGrant, Message, Resource, StepFailure, storage_usage_unavailable_code as code,
};
use serde_json::{Map, Value, json};
use time::OffsetDateTime;

pub const NAME: &str = "host.packages";
/// Adds or removes one package source (ticket 021.6).
pub const SOURCE: &str = "host.package-source";
/// The one resource a change touches: a host has one package database.
pub const RESOURCE_KIND: &str = "host-packages";
pub const RESOURCE_ID: &str = "all";
/// The longest answer sent. Core reads messages of up to 1 MiB.
const MAX_ANSWER: usize = 768 << 10;

/// The answer to one `packages_request`: the executor's, or
/// `packages_unavailable` saying why there is none.
pub async fn answer(
    client: &Client,
    request_id: String,
    grant: ExecutorGrant,
    question: PackageQuestion,
) -> Message {
    let unavailable = |code: &str, message: String| Message::PackagesUnavailable {
        request_id: request_id.clone(),
        code: code.to_string(),
        message,
    };
    match ask(client, &request_id, grant, question).await {
        Ok(answer) => {
            let msg = Message::PackagesReport {
                request_id: request_id.clone(),
                collected_at: OffsetDateTime::now_utc(),
                answer: Box::new(answer),
            };
            if hazelminx_protocol::encode(&msg).len() > MAX_ANSWER {
                return unavailable(
                    code::MEASURE_FAILED,
                    "the host's answer is too long to send".into(),
                );
            }
            msg
        }
        Err((code, message)) => unavailable(code, message),
    }
}

async fn ask(
    client: &Client,
    request_id: &str,
    grant: ExecutorGrant,
    question: PackageQuestion,
) -> Result<PackageAnswer, (&'static str, String)> {
    let action = serde_json::to_value(&question).expect("a question serializes");
    macro_rules! ask {
        ($as:path) => {
            crate::units::ask(client, request_id, grant, action)
                .await
                .map($as)
        };
    }
    match question {
        PackageQuestion::ListPackageUpdates {} => ask!(PackageAnswer::Updates),
        PackageQuestion::PackageSearch { .. } => ask!(PackageAnswer::Search),
        PackageQuestion::PackageShow { .. } => ask!(PackageAnswer::Detail),
        PackageQuestion::PackageSources {} => ask!(PackageAnswer::Sources),
        PackageQuestion::PackageSimulate { .. } => ask!(PackageAnswer::Simulation),
        PackageQuestion::PackageState { .. } => ask!(PackageAnswer::State),
    }
}

fn parse(p: &Map<String, Value>) -> Result<(Grant, Action), String> {
    if let Some(k) = p
        .keys()
        .find(|k| !matches!(k.as_str(), "grant" | "change" | "plan"))
    {
        return Err(format!("unknown param {k:?}"));
    }
    let get = |k: &str| p.get(k).cloned().ok_or(format!("{k} is missing"));
    let grant = crate::units::grant_of(get("grant")?)?;
    let action = json!({"kind": "package_apply", "change": get("change")?, "plan": get("plan")?});
    let action = serde_json::from_value(action).map_err(|e| e.to_string())?;
    Ok((grant, action))
}

pub fn validate(p: &Map<String, Value>) -> Result<(), String> {
    parse(p).map(|_| ())
}

/// `source` adds one, `remove` takes one away.
fn parse_source(p: &Map<String, Value>) -> Result<(Grant, Action), String> {
    if let Some(k) = p
        .keys()
        .find(|k| !matches!(k.as_str(), "grant" | "source" | "remove"))
    {
        return Err(format!("unknown param {k:?}"));
    }
    let grant = crate::units::grant_of(p.get("grant").cloned().ok_or("grant is missing")?)?;
    let action = match (p.get("source"), p.get("remove")) {
        (Some(s), None) => json!({"kind": "package_source_add", "source": s}),
        (None, Some(Value::Object(o))) => {
            if let Some(k) = o
                .keys()
                .find(|k| !matches!(k.as_str(), "manager" | "name" | "digest"))
            {
                return Err(format!("unknown field {k:?} in remove"));
            }
            let mut o = o.clone();
            o.insert("kind".into(), "package_source_remove".into());
            Value::Object(o)
        }
        _ => return Err("params hold either source or remove".into()),
    };
    let action = serde_json::from_value(action).map_err(|e| e.to_string())?;
    Ok((grant, action))
}

pub fn validate_source(p: &Map<String, Value>) -> Result<(), String> {
    parse_source(p).map(|_| ())
}

pub fn touches(_: &Map<String, Value>) -> Vec<Resource> {
    vec![Resource {
        kind: RESOURCE_KIND.into(),
        id: RESOURCE_ID.into(),
    }]
}

/// Carries out one package change or source change. `log` receives the package manager's own output
/// line by line.
pub async fn run(
    client: &Client,
    request_id: &str,
    job_id: &str,
    name: &str,
    params: &Map<String, Value>,
    mut log: impl FnMut(Vec<String>),
) -> Result<Value, StepFailure> {
    let fail = |code: &str, summary: String| StepFailure {
        code: code.into(),
        summary,
        retryable: false,
    };
    let source = name == SOURCE;
    let (grant, action) = if source {
        parse_source(params)
    } else {
        parse(params)
    }
    .map_err(|e| fail("INVALID_PARAMS", e))?;
    let mut lines = Lines::default();
    let result = client
        .execute_for_job(request_id, Some(job_id), &grant, &action, |stream, data| {
            if matches!(stream, StreamKind::Stdout | StreamKind::Stderr) {
                let l = lines.push(&data);
                if !l.is_empty() {
                    log(l);
                }
            }
        })
        .await;
    if let Some(l) = lines.finish() {
        log(vec![l]);
    }
    match result {
        Ok(v) if source => serde_json::from_value::<PackageSourceChanged>(v.clone())
            .map(|_| v)
            .map_err(|e| fail("EXECUTOR_WENT_AWAY", format!("unreadable result: {e}"))),
        Ok(v) => summary(v).map_err(|e| fail("EXECUTOR_WENT_AWAY", e)),
        Err(ClientError::Rejected(b)) if b.code == ErrorCode::ActionFailed => {
            let code = if source {
                "PACKAGE_SOURCE_FAILED"
            } else {
                "PACKAGE_CHANGE_FAILED"
            };
            Err(fail(code, b.message))
        }
        Err(ClientError::Rejected(b)) => Err(fail(
            "EXECUTOR_REFUSED",
            format!("{:?}: {}", b.code, b.message),
        )),
        Err(ClientError::Io(e)) => Err(fail(
            "EXECUTOR_UNREACHABLE",
            format!("the privileged executor could not be reached: {e}"),
        )),
        // The package manager outlives the executor, so this says nothing
        // about the change. Core reads the packages again.
        Err(ClientError::Protocol(m)) => Err(fail(
            "EXECUTOR_WENT_AWAY",
            format!("the privileged executor closed the connection without an answer: {m}"),
        )),
    }
}

/// The result without its steps: Core knows them, and a big update would be
/// longer than a result may be.
fn summary(v: Value) -> Result<Value, String> {
    let mut done: PackagesApplied =
        serde_json::from_value(v).map_err(|e| format!("unreadable result: {e}"))?;
    done.settings.truncate(200);
    Ok(json!({
        "settings": done.settings,
        "outdated": done.outdated,
    }))
}

#[cfg(test)]
pub fn sample_params() -> Map<String, Value> {
    json!({"grant": crate::compose::sample_params()["grant"].clone(),
        "change": {"op": "install", "names": ["jq"]},
        "plan": {"install": [{"name": "jq", "from": null, "to": "1.7"}], "upgrade": [], "remove": []}})
    .as_object()
    .cloned()
    .unwrap()
}

#[cfg(test)]
pub fn sample_source_params() -> Map<String, Value> {
    json!({"grant": crate::compose::sample_params()["grant"].clone(),
        "remove": {"manager": "apt", "name": "docker", "digest": "0".repeat(64)}})
    .as_object()
    .cloned()
    .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn params_are_read_strictly() {
        assert!(validate(&sample_params()).is_ok());
        for (k, v) in [
            ("plan", json!({"install": [], "upgrade": [], "remove": []})),
            ("change", json!({"op": "install", "names": ["jq; reboot"]})),
            ("change", json!({"op": "purge", "names": ["jq"]})),
            ("force", json!(true)),
        ] {
            let mut p = sample_params();
            p.insert(k.into(), v);
            assert!(validate(&p).is_err(), "{k}");
        }
        for k in ["grant", "change", "plan"] {
            let mut p = sample_params();
            p.remove(k);
            assert!(validate(&p).is_err(), "without {k}");
        }
    }

    #[test]
    fn a_source_step_adds_or_removes_and_nothing_else() {
        let grant = sample_params()["grant"].clone();
        let ok = |v: Value| validate_source(v.as_object().unwrap());
        let key =
            "-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nxsBN\n-----END PGP PUBLIC KEY BLOCK-----\n";
        let source = json!({"name": "docker", "url": "https://download.docker.com/linux/debian",
            "suite": "trixie", "components": ["stable"], "key": key});
        let remove = sample_source_params()["remove"].clone();
        ok(json!({"grant": grant, "source": source})).unwrap();
        ok(json!({"grant": grant, "remove": remove})).unwrap();
        let with = |v: &Value, k: &str, x: Value| {
            let mut v = v.clone();
            v[k] = x;
            v
        };
        for bad in [
            json!({"grant": grant}),
            json!({"grant": grant, "source": source, "remove": remove}),
            json!({"source": source}),
            json!({"grant": grant, "source": with(&source, "url", json!("http://a.example/x"))}),
            json!({"grant": grant, "source": with(&source, "suite", json!("trixie\nTrusted: yes"))}),
            json!({"grant": grant, "source": with(&source, "trusted", json!(true))}),
            json!({"grant": grant, "source": with(&source, "key", json!(""))}),
            json!({"grant": grant, "remove": with(&remove, "name", json!("../debian"))}),
            // `remove` must not turn into another action.
            json!({"grant": grant, "remove": with(&remove, "kind", json!("package_sources"))}),
        ] {
            assert!(ok(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_big_result_still_fits() {
        let step = |i: usize| json!({"name": format!("p{i}"), "from": "1".repeat(100), "to": "2".repeat(100)});
        let v = summary(json!({"manager": "apt", "install": [], "remove": [], "outdated": null,
            "upgrade": (0..3000).map(step).collect::<Vec<_>>(),
            "settings": (0..3000).map(|i| json!({"file": format!("/etc/{i}"), "copy": format!("/etc/{i}.dpkg-dist"), "edition": "new"})).collect::<Vec<_>>()}))
        .unwrap();
        assert!(serde_json::to_vec(&v).unwrap().len() < crate::connection::MAX_RESULT_BYTES);
        assert!(v["outdated"].is_null());
    }

    #[tokio::test]
    async fn every_question_reaches_the_executor_as_its_action() {
        let d = tempfile::tempdir().unwrap();
        let client = Client::new(d.path().join("absent.sock"));
        let grant: ExecutorGrant =
            serde_json::from_value(sample_params()["grant"].clone()).unwrap();
        for (q, want) in [
            (
                json!({"kind": "list_package_updates"}),
                "EXECUTOR_UNREACHABLE",
            ),
            (
                json!({"kind": "package_search", "query": "jq"}),
                "EXECUTOR_UNREACHABLE",
            ),
            (
                json!({"kind": "package_search", "query": "-o x"}),
                "EXECUTOR_REFUSED",
            ),
            (
                json!({"kind": "package_show", "name": "jq"}),
                "EXECUTOR_UNREACHABLE",
            ),
            (
                json!({"kind": "package_show", "name": "openssl-"}),
                "EXECUTOR_REFUSED",
            ),
            (json!({"kind": "package_sources"}), "EXECUTOR_UNREACHABLE"),
            (
                json!({"kind": "package_state", "names": ["jq"]}),
                "EXECUTOR_UNREACHABLE",
            ),
            (
                json!({"kind": "package_state", "names": []}),
                "EXECUTOR_REFUSED",
            ),
            (
                json!({"kind": "package_simulate", "change": {"op": "upgrade_all"}}),
                "EXECUTOR_UNREACHABLE",
            ),
            (
                json!({"kind": "package_simulate", "change": {"op": "remove", "names": ["a b"]}}),
                "EXECUTOR_REFUSED",
            ),
        ] {
            let question = serde_json::from_value(q.clone()).unwrap();
            match answer(&client, "r1".into(), grant.clone(), question).await {
                Message::PackagesUnavailable { code, .. } => assert_eq!(code, want, "{q}"),
                other => panic!("{other:?}"),
            }
        }
        for (name, p) in [(NAME, sample_params()), (SOURCE, sample_source_params())] {
            let e = run(&client, "r", "j", name, &p, |_| {}).await.unwrap_err();
            assert_eq!(e.code, "EXECUTOR_UNREACHABLE");
        }
    }
}
