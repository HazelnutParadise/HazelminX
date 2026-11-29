//! `host_power` (ticket 025.2): `systemctl reboot` or `systemctl poweroff`.
//! The mode is one of two fixed words, so nothing from the request reaches
//! the argument list.
//!
//! systemd only enqueues the job and returns: the answer here says the host
//! was asked to go down, not that it did. Whoever asked finds out from the
//! host's boot time after it comes back.

use crate::action::PowerMode;
use crate::command::{CommandRunner, CommandSpec, OutputSink};
use crate::executor::{ActionError, ActionResult};
use crate::handlers::systemd::SYSTEMCTL;
use serde::Serialize;
use std::sync::Arc;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PowerResult {
    pub mode: PowerMode,
    /// Always true in an answer: systemd accepted the request.
    pub requested: bool,
}

pub async fn run(
    runner: Arc<dyn CommandRunner>,
    sink: OutputSink,
    mode: PowerMode,
) -> ActionResult {
    let out = runner
        .run(CommandSpec::new(SYSTEMCTL).arg(mode.verb()), sink)
        .await
        .map_err(|e| ActionError::new(format!("spawn systemctl: {e}")))?;
    if !out.success() {
        return Err(ActionError::new(format!(
            "systemctl {} exited with {:?}: {}",
            mode.verb(),
            out.exit_code,
            out.stderr_lossy().trim()
        )));
    }
    let result = PowerResult {
        mode,
        requested: true,
    };
    Ok(serde_json::to_value(result).expect("PowerResult serializes"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command::{RecordingRunner, output};
    use std::ffi::OsString;

    #[tokio::test]
    async fn each_mode_is_one_fixed_systemctl_verb() {
        for (mode, verb) in [
            (PowerMode::Reboot, "reboot"),
            (PowerMode::Poweroff, "poweroff"),
        ] {
            let runner = Arc::new(RecordingRunner::with_replies([output(0, "")]));
            let v = run(runner.clone(), OutputSink::discard(), mode)
                .await
                .unwrap();
            assert_eq!(v["mode"], verb);
            assert_eq!(v["requested"], true);
            let calls = runner.calls();
            assert_eq!(calls.len(), 1);
            assert_eq!(calls[0].program.to_str().unwrap(), SYSTEMCTL);
            assert_eq!(calls[0].args, [verb].map(OsString::from));
            assert!(calls[0].env.is_empty());
        }
    }

    #[tokio::test]
    async fn a_refusal_by_systemd_is_an_error_with_its_reason() {
        let mut refused = output(1, "");
        refused.stderr = b"Operation inhibited by \"backup\" (PID 4242)\n".to_vec();
        let runner = Arc::new(RecordingRunner::with_replies([refused]));
        let err = run(runner.clone(), OutputSink::discard(), PowerMode::Reboot)
            .await
            .unwrap_err();
        assert!(err.message.contains("inhibited"), "{}", err.message);
        assert_eq!(runner.calls().len(), 1);
    }
}
