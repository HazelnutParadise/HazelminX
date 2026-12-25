use super::*;
use crate::command::{CommandOutput, RecordingRunner, output};
use std::ffi::OsString;

fn block(id: &str, extra: &[(&str, &str)]) -> String {
    let mut p: BTreeMap<&str, &str> = BTreeMap::from([
        ("Id", id),
        ("Description", "A service"),
        ("LoadState", "loaded"),
        ("ActiveState", "active"),
        ("SubState", "running"),
        ("UnitFileState", "enabled"),
        ("CanStart", "yes"),
        ("CanStop", "yes"),
        ("CanReload", "yes"),
    ]);
    p.extend(extra.iter().copied());
    p.iter().map(|(k, v)| format!("{k}={v}\n")).collect()
}

fn unit(s: &str) -> RestartableUnit {
    RestartableUnit::try_from(s.to_string()).unwrap()
}

async fn act(
    replies: Vec<CommandOutput>,
    name: &str,
    verb: UnitVerb,
) -> (ActionResult, Vec<Vec<OsString>>) {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("proc/self")).unwrap();
    std::fs::write(
        root.path().join("proc/self/cgroup"),
        "0::/system.slice/my-executor.service\n",
    )
    .unwrap();
    let runner = Arc::new(RecordingRunner::with_replies(replies));
    let r = control(
        runner.clone(),
        root.path(),
        OutputSink::discard(),
        unit(name),
        verb,
    )
    .await;
    (r, runner.calls().into_iter().map(|c| c.args).collect())
}

#[tokio::test]
async fn lists_each_unit_once_with_what_it_can_do() {
    let runner = Arc::new(RecordingRunner::with_replies([
        output(
            0,
            "nginx.service loaded active running A\nssh.service loaded active running B\ngone.service not-found inactive dead\n",
        ),
        output(
            0,
            "nginx.service enabled enabled\nsshd.service alias -\ngetty@.service enabled enabled\nlogrotate.timer enabled enabled\n$(reboot).service enabled\n",
        ),
        output(
            0,
            &[
                block("gone.service", &[("LoadState", "not-found")]),
                block(
                    "logrotate.timer",
                    &[
                        ("CanReload", "no"),
                        ("NextElapseUSecRealtime", "Sat 2026-12-26 00:00:00 UTC"),
                        ("LastTriggerUSec", "n/a"),
                        ("Triggers", "logrotate.service"),
                    ],
                ),
                block("nginx.service", &[]),
                block("ssh.service", &[]),
                block("ssh.service", &[]),
            ]
            .join("\n"),
        ),
    ]));
    let v = list(runner.clone()).await.unwrap();
    let names: Vec<&str> = v["units"]
        .as_array()
        .unwrap()
        .iter()
        .map(|u| u["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["logrotate.timer", "nginx.service", "ssh.service"]);
    assert_eq!(v["units"][0]["nextRun"], "Sat 2026-12-26 00:00:00 UTC");
    assert!(v["units"][0]["lastRun"].is_null());
    assert_eq!(v["units"][0]["canReload"], false);
    assert_eq!(v["units"][1]["canReload"], true);
    assert_eq!(v["skipped"], 0);
    // Templates and names that are not unit names are never asked about.
    let asked = &runner.calls()[2].args[3..];
    assert_eq!(
        asked,
        [
            "gone.service",
            "logrotate.timer",
            "nginx.service",
            "ssh.service",
            "sshd.service"
        ]
        .map(OsString::from)
    );
}

#[tokio::test]
async fn inspect_reads_dependencies_both_ways() {
    let runner = Arc::new(RecordingRunner::with_replies([
        output(
            0,
            &block(
                "docker.service",
                &[
                    ("Requires", "docker.socket sysinit.target"),
                    ("BindsTo", "containerd.service"),
                    ("RequiredBy", "shop.service"),
                    ("ConsistsOf", "part.service"),
                    ("TriggeredBy", "docker.socket"),
                    ("FragmentPath", "/usr/lib/systemd/system/docker.service"),
                ],
            ),
        ),
        output(
            0,
            &[
                block(
                    "part.service",
                    &[("RequiredBy", "far.service docker.service")],
                ),
                block(
                    "shop.service",
                    &[("ActiveState", "inactive"), ("RequiredBy", "x.service")],
                ),
            ]
            .join("\n"),
        ),
        output(0, &block("far.service", &[])),
    ]));
    let v = inspect(
        runner,
        Path::new("/nonexistent"),
        UnitName::try_from("docker.service".to_string()).unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(v["units"][0]["name"], "docker.service");
    assert_eq!(
        v["dependencies"]["requires"],
        serde_json::json!(["containerd.service", "docker.socket", "sysinit.target"])
    );
    assert_eq!(
        v["dependencies"]["requiredBy"],
        serde_json::json!(["part.service", "shop.service"])
    );
    assert_eq!(
        v["units"][0]["triggeredBy"],
        serde_json::json!(["docker.socket"])
    );
    // Through part to far; shop is not running, so nothing stops with it.
    assert_eq!(
        v["dependencies"]["alsoStops"],
        serde_json::json!(["far.service", "part.service"])
    );
}

#[tokio::test]
async fn an_action_that_takes_the_platform_down_indirectly_is_refused() {
    for (verb, props) in [
        (UnitVerb::Stop, ("RequiredBy", "middle.service")),
        (UnitVerb::Restart, ("BoundBy", "middle.service")),
        (UnitVerb::Start, ("Conflicts", "hazelminx-agent.service")),
        (UnitVerb::Restart, ("ConflictedBy", "my-executor.service")),
    ] {
        let (r, calls) = act(
            vec![
                output(0, &block("dep.service", &[props])),
                output(
                    0,
                    &block(
                        "middle.service",
                        &[("RequiredBy", "hazelminx-agent.service")],
                    ),
                ),
                output(0, &block("hazelminx-agent.service", &[])),
            ],
            "dep.service",
            verb,
        )
        .await;
        let err = r.unwrap_err().message;
        assert!(err.contains("would also stop"), "{verb:?} {props:?}: {err}");
        assert!(calls.iter().all(|c| c[0] == "show"), "{calls:?}");
    }
}

#[tokio::test]
async fn each_verb_is_one_fixed_word_on_systemds_own_name_for_the_unit() {
    for verb in UnitVerb::ALL {
        let after = match verb {
            UnitVerb::Stop => vec![("ActiveState", "inactive"), ("SubState", "dead")],
            UnitVerb::Disable => vec![("UnitFileState", "disabled")],
            _ => vec![],
        };
        let (r, calls) = act(
            vec![
                output(0, &block("ssh.service", &[])),
                output(0, ""),
                output(0, &block("ssh.service", &after)),
            ],
            "sshd.service",
            verb,
        )
        .await;
        assert_eq!(r.unwrap()["unit"], "ssh.service", "{verb:?}");
        assert_eq!(
            calls[1],
            [verb.verb(), "--", "ssh.service"].map(OsString::from)
        );
    }
}

#[tokio::test]
async fn what_the_unit_does_not_support_is_refused_and_nothing_is_sent() {
    let static_unit = [("UnitFileState", "static")];
    type Case<'a> = (UnitVerb, &'a str, &'a [(&'a str, &'a str)], &'a str);
    let cases: &[Case] = &[
        (
            UnitVerb::Reload,
            "a.service",
            &[("CanReload", "no")],
            "does not support reload",
        ),
        (
            UnitVerb::Reload,
            "a.service",
            &[("ActiveState", "inactive")],
            "not running",
        ),
        (
            UnitVerb::Enable,
            "a.service",
            &static_unit,
            "no start-at-boot setting",
        ),
        (
            UnitVerb::Disable,
            "a.service",
            &static_unit,
            "no start-at-boot setting",
        ),
        (
            UnitVerb::Start,
            "a.service",
            &[("LoadState", "masked")],
            "masked",
        ),
        (
            UnitVerb::Stop,
            "a.service",
            &[("CanStop", "no")],
            "cannot be stopped",
        ),
        (
            UnitVerb::Start,
            "a.service",
            &[("LoadState", "not-found")],
            "no unit",
        ),
        (
            UnitVerb::Stop,
            "system.slice",
            &[],
            "not a service, timer or socket",
        ),
        // An alias of something that powers the host off.
        (UnitVerb::Start, "poweroff.target", &[], "target"),
        (UnitVerb::Restart, "systemd-reboot.service", &[], "power"),
        // The platform's own services, by name or because this is one of them.
        (
            UnitVerb::Stop,
            "hazelminx-agent.service",
            &[],
            "how HazelminX reaches",
        ),
        (
            UnitVerb::Disable,
            "hazelminx-privileged.service",
            &[],
            "how HazelminX reaches",
        ),
        (
            UnitVerb::Restart,
            "my-executor.service",
            &[],
            "how HazelminX reaches",
        ),
    ];
    for (verb, id, props, want) in cases {
        let (r, calls) = act(
            vec![output(0, &block(id, props))],
            "harmless.service",
            *verb,
        )
        .await;
        let err = r.unwrap_err().message;
        assert!(err.contains(want), "{verb:?} {id}: {err}");
        assert_eq!(calls.len(), 1, "{verb:?} {id}: something was sent");
    }
}

#[tokio::test]
async fn success_is_what_systemd_says_afterwards_not_the_exit_code() {
    for (verb, after) in [
        (UnitVerb::Start, ("ActiveState", "failed")),
        (UnitVerb::Stop, ("ActiveState", "active")),
        (UnitVerb::Enable, ("UnitFileState", "disabled")),
        (UnitVerb::Disable, ("UnitFileState", "enabled")),
    ] {
        let (r, _) = act(
            vec![
                output(0, &block("a.service", &[])),
                output(0, ""),
                output(0, &block("a.service", &[after])),
            ],
            "a.service",
            verb,
        )
        .await;
        let err = r.unwrap_err().message;
        assert!(err.contains("reported success, but"), "{verb:?}: {err}");
    }
}

#[tokio::test]
async fn a_failed_start_says_why_and_what_state_the_unit_is_in() {
    let mut failed = output(1, "");
    failed.stderr = b"Job for a.service failed because the control process exited".to_vec();
    let (r, _) = act(
        vec![
            output(0, &block("a.service", &[("ActiveState", "inactive")])),
            failed,
            output(
                0,
                &block(
                    "a.service",
                    &[("ActiveState", "failed"), ("SubState", "failed")],
                ),
            ),
        ],
        "a.service",
        UnitVerb::Start,
    )
    .await;
    let err = r.unwrap_err().message;
    assert!(
        err.contains("control process exited") && err.contains("failed (failed)"),
        "{err}"
    );
}

#[tokio::test]
async fn a_stop_names_what_can_start_the_unit_again() {
    let (r, _) = act(
        vec![
            output(0, &block("docker.service", &[])),
            output(0, ""),
            output(
                0,
                &block(
                    "docker.service",
                    &[
                        ("ActiveState", "inactive"),
                        ("TriggeredBy", "docker.socket"),
                    ],
                ),
            ),
        ],
        "docker.service",
        UnitVerb::Stop,
    )
    .await;
    assert_eq!(
        r.unwrap()["triggeredBy"],
        serde_json::json!(["docker.socket"])
    );
}
